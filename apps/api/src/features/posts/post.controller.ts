import { Request, Response } from "express";
import { getSessionUserId } from "../../lib/auth";
import * as PostService from "./post.service";
import { activeSparkCondition, SPARK_LIFETIME_MS, visiblePostExpiryCondition } from "./postExpiry";
import { accessiblePostCondition, authorStandingCondition, interactablePostCondition, notArchivedGroupCondition, postVisibilityCondition, publicPostCondition, } from "./postVisibility";
import { db } from "@workspace/db";
import {
  postsTable, likesTable, commentsTable, followsTable,
  postSharesTable, repostsTable, savedPostsTable,
  commentLikesTable, userTrustScoresTable, usersTable,
  groupPostDetailsTable, groupsTable, groupMembersTable,
  postTopicsTable, topicFollowsTable, topicsTable, creatorProfilesTable,
} from "@workspace/db/schema";
import { eq, and, desc, inArray, notInArray, sql, isNull, gte, lte, gt, or, ne } from "drizzle-orm";
import { enrichPosts, getUserWithCounts, getUsersWithCounts } from "../profiles/profile.service";
import { resolveTrustBadges } from "../trust/trustVisibility";
import { recordPostView } from "../analytics/analytics.service";
import { updateUserTrustScoreSafe } from "../trust/trust.service";
import { getCache, setCache, deleteCachePattern } from "../../lib/cache";
import { memGet, memSet, memDeletePattern } from "../../lib/memCache";
import { addReputationEvent } from "../trust/reputation.service";
import { buildFeedCacheKey, calculateMeaningfulEngagementScore, calculateRankingScore, getFeedCandidateWindow, selectRankedPage } from "./ranking.service";
import { logger } from "../../lib/logger";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { parsePostAttachments, sparkMediaUrl, validateSparkAttachments, type SparkAttachment } from "../uploads/upload.logic";
import { seriesTable } from "@workspace/db/schema";
import { hasPermission } from "../../middleware/admin";
import { assessGroupReputation, groupReputationDeniedMessage } from "../groups/groupReputation";
import { fetchActiveBoostMap, fetchBoostedPostIds } from "../boost/activeBoosts";
import { mergeBoostedCandidates } from "../boost/boost.logic";
import { applyFeedDiversity } from "./feedDiversity";
import { listSavedPosts } from "./savedPosts";
import { isReactionType, nextReactionAction, parseReactionType, summarizeReactionCounts } from "./reactions";
import { sanitizedPostFields, sanitizePlain } from "../../lib/sanitize";
import { dispatchWebhook } from "../distribution/webhooks.service";

function refreshTrustForUsers(...userIds: Array<number | null | undefined>) {
  for (const userId of [...new Set(userIds.filter(Boolean) as number[])]) {
    void updateUserTrustScoreSafe(userId);
  }
}

async function optionalRankingQuery<T>(query: PromiseLike<T>, fallback: T, signal: string): Promise<T> {
  try {
    return await query;
  } catch (err) {
    logger.warn({ err, signal }, "Optional feed ranking signal unavailable");
    return fallback;
  }
}

async function getRankingContext(postIds: number[], authorIds: number[]) {
  if (postIds.length === 0) return { authors: new Map(), trust: new Map(), boosts: new Map() };
  const now = new Date();
  try {
    const [authors, trustScores, boostMap] = await Promise.all([
      db.select({ id: usersTable.id, isOfficialAccount: usersTable.isOfficialAccount, role: usersTable.role, reachMultiplier: usersTable.reachMultiplier })
        .from(usersTable).where(inArray(usersTable.id, [...new Set(authorIds)])),
      db.select({ userId: userTrustScoresTable.userId, uti: userTrustScoresTable.uti, visibilityMultiplier: userTrustScoresTable.visibilityMultiplier, tier: userTrustScoresTable.tier, creatorLevel: userTrustScoresTable.creatorLevel })
        .from(userTrustScoresTable).where(inArray(userTrustScoresTable.userId, [...new Set(authorIds)])),
      fetchActiveBoostMap(postIds, now),
    ]);
    return {
      authors: new Map(authors.map(author => [author.id, author])),
      trust: new Map(trustScores.map(score => [score.userId, score])),
      boosts: boostMap,
    };
  } catch (err) {
    logger.warn({ err }, "Optional ranking context unavailable; continuing with base feed order");
    return { authors: new Map(), trust: new Map(), boosts: new Map() };
  }
}

function getViewerId(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

async function checkGroupCommentPermission(postId: number, userId: number): Promise<string | null> {
  const [post] = await db.select({ groupId: postsTable.groupId }).from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.isDeleted, false)));
  if (!post) return "Post not found";
  if (post.groupId === null) return null;

  const [group] = await db.select({ minPostReputation: groupsTable.minPostReputation, isArchived: groupsTable.isArchived, isDeleted: groupsTable.isDeleted })
    .from(groupsTable).where(eq(groupsTable.id, post.groupId));
  if (!group || group.isDeleted) return "Group not found";
  if (group.isArchived) return "This group is archived and its posts are locked for comments";
  const [membership] = await db.select({ status: groupMembersTable.status })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, post.groupId), eq(groupMembersTable.userId, userId)));
  if (membership?.status !== "active") return "Only active group members can comment";

  if (group.minPostReputation !== null) {
    const reputation = await assessGroupReputation(userId, group.minPostReputation);
    if (reputation.status !== "meets") return groupReputationDeniedMessage(reputation.status, group.minPostReputation);
  }
  return null;
}

async function getAccessibleComment(commentId: number, viewerId: number) {
  const [comment] = await db.select({
    id: commentsTable.id,
    postId: commentsTable.postId,
    authorId: commentsTable.authorId,
    parentCommentId: commentsTable.parentCommentId,
    depth: commentsTable.depth,
  }).from(commentsTable)
    .innerJoin(postsTable, eq(postsTable.id, commentsTable.postId))
    .where(and(
      eq(commentsTable.id, commentId),
      interactablePostCondition(viewerId),
    ));
  return comment ?? null;
}

export const saveDraft = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const { draftId, title, content, type, visibility, tags, imageUrl, attachments } = req.body as {
    draftId?: number; title?: string; content: string; type?: string; visibility?: "public" | "followers" | "private"; tags?: string[]; imageUrl?: string; attachments?: unknown[];
  };

  const draftOwnership = await assertOwnedMediaUrls(viewerId, [
    imageUrl,
    ...(Array.isArray(attachments) ? attachments.map((a: any) => a?.url) : []),
  ]);
  if (!draftOwnership.ok) return res.status(draftOwnership.status).json({ error: draftOwnership.error });

  const VALID_TYPES = ["post", "article", "story", "poem", "novel", "artwork", "spark"];
  const resolvedType = type === "blog" || type === "note" ? "post" : type && VALID_TYPES.includes(type) ? type : "post";
  // Drafts are stored in the same posts table and later published by
  // flipping isPublished, so they are sanitised on save exactly like a
  // published post, never raw.
  const clean = sanitizedPostFields({ type: resolvedType, title: title ?? null, content });
  const cleanTags = (tags ?? []).map((tag) => sanitizePlain(tag).slice(0, 40)).filter(Boolean);

  if (draftId) {
    const [existing] = await db
      .select({ id: postsTable.id, authorId: postsTable.authorId, isPublished: postsTable.isPublished })
      .from(postsTable)
      .where(eq(postsTable.id, draftId));
    if (!existing || existing.authorId !== viewerId || existing.isPublished) {
      return res.status(404).json({ error: "Draft not found" });
    }
    await db.update(postsTable).set({
      title: clean.title,
      content: clean.content,
      type: resolvedType,
      visibility: resolvedType === "spark" ? visibility ?? "public" : "public",
      tags: JSON.stringify(cleanTags),
      imageUrl: imageUrl ?? null,
      attachments: JSON.stringify(attachments ?? []),
      updatedAt: new Date(),
    }).where(eq(postsTable.id, draftId));
    return res.json({ draftId });
  }

  const [created] = await db.insert(postsTable).values({
    authorId: viewerId,
    title: clean.title,
    content: clean.content,
    type: resolvedType,
    visibility: resolvedType === "spark" ? visibility ?? "public" : "public",
    tags: JSON.stringify(cleanTags),
    imageUrl: imageUrl ?? null,
    attachments: JSON.stringify(attachments ?? []),
    isPublished: false,
  }).returning({ id: postsTable.id });

  return res.json({ draftId: created.id });
};

export const listMyDrafts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const drafts = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      type: postsTable.type,
      visibility: postsTable.visibility,
      content: postsTable.content,
      updatedAt: postsTable.updatedAt,
      createdAt: postsTable.createdAt,
    })
    .from(postsTable)
    .where(and(eq(postsTable.authorId, viewerId), eq(postsTable.isPublished, false), eq(postsTable.isDeleted, false)))
    .orderBy(desc(postsTable.updatedAt))
    .limit(50);

  return res.status(200).json({ drafts: drafts ?? [] });
};

export const deleteDraft = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const draftId = parseInt(req.params.id, 10);
  if (!draftId || isNaN(draftId)) return res.status(400).json({ error: "Invalid draft id" });

  const [existing] = await db
    .select({ id: postsTable.id, authorId: postsTable.authorId, isPublished: postsTable.isPublished })
    .from(postsTable)
    .where(and(eq(postsTable.id, draftId), eq(postsTable.isDeleted, false)));

  if (!existing) return res.status(404).json({ error: "Draft not found" });
  if (existing.authorId !== viewerId) return res.status(403).json({ error: "Forbidden" });
  if (existing.isPublished) return res.status(400).json({ error: "Cannot delete a published post via this endpoint" });

  await PostService.deletePostsPermanently([draftId]);
  return res.json({ ok: true });
};

export const getDraft = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const draftId = parseInt(req.params.id, 10);
  if (!draftId || isNaN(draftId)) return res.status(400).json({ error: "Invalid draft id" });

  const [draft] = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      type: postsTable.type,
      visibility: postsTable.visibility,
      content: postsTable.content,
      tags: postsTable.tags,
      imageUrl: postsTable.imageUrl,
      attachments: postsTable.attachments,
      updatedAt: postsTable.updatedAt,
      createdAt: postsTable.createdAt,
    })
    .from(postsTable)
    .where(and(eq(postsTable.id, draftId), eq(postsTable.isPublished, false), eq(postsTable.isDeleted, false)));

  if (!draft) return res.status(404).json({ error: "Draft not found" });

  const [row] = await db.select({ authorId: postsTable.authorId }).from(postsTable).where(eq(postsTable.id, draftId));
  if (!row || row.authorId !== viewerId) return res.status(403).json({ error: "Forbidden" });

  return res.json({ draft });
};

export const listPosts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const type = req.query.type as string | undefined;
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20));
  const feed = req.query.feed as string | undefined;
  const mine = req.query.mine === "true";

  if (mine) {
    if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
    const posts = await db
      .select(PostService.stablePostSelection)
      .from(postsTable)
      .where(and(
        eq(postsTable.authorId, viewerId),
        eq(postsTable.isPublished, true),
        eq(postsTable.isArchived, false),
        eq(postsTable.isDeleted, false),
        visiblePostExpiryCondition(),
        postVisibilityCondition(viewerId),
      ))
      .orderBy(desc(postsTable.createdAt))
      .limit(Math.min(limit, 50));
    return res.json({ posts: await enrichPosts(posts, viewerId) });
  }

  const result = await PostService.listPosts(viewerId, { type, feed, page, limit });
  return res.json(result);
};

export const listArchivedPosts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const page = Math.max(1, Number.parseInt(req.query.page as string, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit as string, 10) || 20));
  const [viewer] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId));
  const conditions = [
    eq(postsTable.isArchived, true),
    eq(postsTable.isDeleted, false),
    viewer?.role === "super_admin"
      ? sql`TRUE`
      : and(eq(postsTable.authorId, viewerId), eq(postsTable.archiveType, "owner"))!,
  ];
  const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`count(*)::int` })
    .from(postsTable).where(and(...conditions));
  const rows = await db.select(PostService.stablePostSelection).from(postsTable)
    .where(and(...conditions))
    .orderBy(desc(postsTable.updatedAt), desc(postsTable.createdAt))
    .limit(limit).offset((page - 1) * limit);
  const posts = await enrichPosts(rows, viewerId);
  return res.json({ posts, total, page, limit, hasMore: page * limit < total });
};

export const updatePostArchive = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const postId = Number(req.params.id);
  const archived = req.method === "POST";
  const [post] = await db.select({
    id: postsTable.id,
    authorId: postsTable.authorId,
    groupId: postsTable.groupId,
    isDeleted: postsTable.isDeleted,
    archiveType: postsTable.archiveType,
  }).from(postsTable).where(eq(postsTable.id, postId));
  if (!post || post.isDeleted) return res.status(404).json({ error: "Post not found" });
  const [viewer] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId));
  const isSuperAdmin = viewer?.role === "super_admin";
  const isOwner = post.authorId === viewerId;
  let canModerateGroup = false;
  if (post.groupId !== null) {
    const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, post.groupId));
    if (group?.creatorId === viewerId) canModerateGroup = true;
    if (!canModerateGroup) {
      const [membership] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status })
        .from(groupMembersTable).where(and(eq(groupMembersTable.groupId, post.groupId), eq(groupMembersTable.userId, viewerId)));
      canModerateGroup = ["admin", "moderator"].includes(membership?.role ?? "") && ["active", "muted"].includes(membership?.status ?? "");
    }
  }
  if (archived && !isOwner && !isSuperAdmin) return res.status(403).json({ error: "Only the author can archive this post" });
  if (!archived && !isSuperAdmin && !(isOwner && post.archiveType === "owner") && !(canModerateGroup && post.archiveType === "moderation")) {
    return res.status(403).json({ error: "You cannot restore this archived post" });
  }
  await db.update(postsTable).set({
    isArchived: archived,
    archiveType: archived ? "owner" : post.archiveType,
    updatedAt: new Date(),
  }).where(eq(postsTable.id, postId));
  await deleteCachePattern("feed:*");
  await memDeletePattern("feed:*");
  return res.json({ archived, postId });
};

/** Ignite: author turns a 24h Spark into a full permanent post. */
export const igniteSpark = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const [post] = await db.select({ authorId: postsTable.authorId, type: postsTable.type })
    .from(postsTable).where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Spark not found" });
  if (post.authorId !== viewerId) return res.status(403).json({ error: "Only the author can ignite this Spark" });
  if (post.type !== "spark") return res.status(400).json({ error: "This is already a full post" });
  await db.update(postsTable).set({ type: "post", expiresAt: null }).where(eq(postsTable.id, id));
  return res.json({ id, type: "post", ignited: true });
};

/** Save to profile: author keeps the Spark past 24h on their profile. */
export const saveSparkToProfile = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const [post] = await db.select({ authorId: postsTable.authorId, type: postsTable.type })
    .from(postsTable).where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Spark not found" });
  if (post.authorId !== viewerId) return res.status(403).json({ error: "Only the author can save this Spark to their profile" });
  if (post.type !== "spark") return res.status(400).json({ error: "Only Sparks can be saved this way" });
  await db.update(postsTable).set({ expiresAt: null }).where(eq(postsTable.id, id));
  return res.json({ id, savedToProfile: true });
};

export const listRecentSparks = async (req: Request, res: Response) => {
  // Sparks off means off: no rail payload while quick_posts is disabled.
  if (!(await isFeatureEnabled("quick_posts_enabled"))) return res.json({ stories: [] });
  const viewerId = (req as any).currentUser.id as number;
  const now = new Date();
  const following = await db
    .select({ userId: followsTable.followingId })
    .from(followsTable)
    .where(eq(followsTable.followerId, viewerId));
  const authorIds = [...new Set([viewerId, ...following.map(row => row.userId)])];
  const memberGroups = await db.select({ groupId: groupMembersTable.groupId })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.userId, viewerId), inArray(groupMembersTable.status, ["active", "muted"])));
  const memberGroupIds = memberGroups.map(r => r.groupId);
  const [mutedIds, blockedSet] = await Promise.all([
    PostService.getMutedUserIds(viewerId),
    import("../safety/blocks.service").then(({ getMutualBlockSet }) => getMutualBlockSet(viewerId)),
  ]);
  const hiddenAuthorIds = [...new Set([...mutedIds, ...blockedSet])].filter(id => id !== viewerId);
  const allRows = await db
    .select({
      id: postsTable.id,
      authorId: usersTable.id,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
      authorAvatarUrl: usersTable.avatarUrl,
      authorIsAi: usersTable.isAi,
      content: postsTable.content,
      sparkBackground: postsTable.sparkBackground,
      imageUrl: postsTable.imageUrl,
      attachments: postsTable.attachments,
      createdAt: postsTable.createdAt,
      expiresAt: postsTable.expiresAt,
      groupId: postsTable.groupId,
      viewedBy: postsTable.viewedBy,
    })
    .from(postsTable)
    .innerJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .where(and(
      eq(postsTable.type, "spark"),
      eq(postsTable.isPublished, true),
      eq(postsTable.isArchived, false),
      eq(postsTable.isDeleted, false),
      eq(postsTable.distributionLimited, false),
      or(inArray(postsTable.authorId, authorIds), eq(usersTable.isAi, true),
        ...(memberGroupIds.length > 0 ? [inArray(postsTable.groupId, memberGroupIds)] : []))!,
      ...(hiddenAuthorIds.length > 0 ? [notInArray(postsTable.authorId, hiddenAuthorIds)] : []),
      eq(usersTable.isBanned, false),
      eq(usersTable.isDeleted, false),
      activeSparkCondition(now),
      postVisibilityCondition(viewerId),
    ))
    .orderBy(desc(postsTable.createdAt))
    // Lighter: the rail shows at most ~25 AI authors plus followed
    // authors; 1000 full rows per load was pure burn.
    .limit(300);
  const mine = new Set(authorIds);
  const aiShown = new Set<number>();
  const rows = allRows.filter(row => {
    if (row.groupId != null && memberGroupIds.includes(row.groupId)) return true;
    if (mine.has(row.authorId)) return true;
    if (!row.authorIsAi) return false;
    if (!aiShown.has(row.authorId)) { if (aiShown.size >= 25) return false; aiShown.add(row.authorId); }
    return true;
  });
  const sparkIds = rows.map(row => row.id);
  const [likeCounts, viewerLikes] = sparkIds.length > 0
    ? await Promise.all([
        db.select({ postId: likesTable.postId, reactionType: likesTable.reactionType, count: sql<number>`count(*)::int` })
          .from(likesTable).where(inArray(likesTable.postId, sparkIds))
          .groupBy(likesTable.postId, likesTable.reactionType),
        db.select({ postId: likesTable.postId, reactionType: likesTable.reactionType })
          .from(likesTable).where(and(inArray(likesTable.postId, sparkIds), eq(likesTable.userId, viewerId))),
      ])
    : [[], []];
  const reactionRowsBySpark = new Map<number, Array<{ reactionType: string; count: number }>>();
  for (const row of likeCounts) {
    const list = reactionRowsBySpark.get(row.postId) ?? [];
    list.push({ reactionType: row.reactionType, count: Number(row.count) });
    reactionRowsBySpark.set(row.postId, list);
  }
  const viewerReactionBySpark = new Map(viewerLikes.map(row => [
    row.postId,
    isReactionType(row.reactionType) ? row.reactionType : "like" as const,
  ]));

  const stories = new Map<number, {
    authorId: number;
    authorUsername: string;
    authorDisplayName: string;
    authorAvatarUrl: string | null;
    authorIsAi: boolean;
    isAi: boolean;
    sparks: Array<{ id: number; content: string; sparkBackground: string | null; mediaUrl: string | null; attachments: SparkAttachment[]; createdAt: Date; expiresAt: Date | null; viewed: boolean; viewCount?: number; likesCount: number; isLiked: boolean; viewerReaction: string | null; reactionCounts: ReturnType<typeof summarizeReactionCounts>; groupId: number | null }>;
    hasUnviewed: boolean;
  }>();

  for (const row of rows) {
    const viewedBy = Array.isArray(row.viewedBy) ? row.viewedBy : [];
    const viewed = viewedBy.includes(viewerId);
    const viewCount = new Set(viewedBy.filter((id): id is number => Number.isInteger(id) && id !== row.authorId)).size;
    const story = stories.get(row.authorId) ?? {
      authorId: row.authorId,
      authorUsername: row.authorUsername,
      authorDisplayName: row.authorDisplayName,
      authorAvatarUrl: row.authorAvatarUrl,
      authorIsAi: row.authorIsAi === true,
      isAi: row.authorIsAi === true,
      sparks: [],
      hasUnviewed: false,
    };
    const attachments = parsePostAttachments(row.attachments);
    story.sparks.push({
      id: row.id,
      content: row.content,
      sparkBackground: row.sparkBackground ?? null,
      // SparksNew stores media in attachments, not imageUrl: derive the
      // display media end-to-end and ship the full attachment list.
      mediaUrl: sparkMediaUrl(row.imageUrl, attachments),
      attachments,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      viewed,
      viewCount: row.authorId === viewerId ? viewCount : undefined,
      likesCount: Object.values(summarizeReactionCounts(reactionRowsBySpark.get(row.id) ?? []))
        .reduce((sum, n) => sum + n, 0),
      isLiked: viewerReactionBySpark.has(row.id),
      viewerReaction: viewerReactionBySpark.get(row.id) ?? null,
      reactionCounts: summarizeReactionCounts(reactionRowsBySpark.get(row.id) ?? []),
      groupId: row.groupId ?? null,
    });
    story.hasUnviewed ||= !viewed;
    stories.set(row.authorId, story);
  }

  // Sparks line order: users with unviewed Sparks first, most recent Spark
  // first within each group; fully watched users go to the back. Viewed
  // state is persisted in posts.viewed_by (see viewSpark), so this order
  // survives reloads. The viewer's own Sparks count as unviewed (authors
  // are never added to viewed_by), so they sit in the front group ordered
  // by recency like everyone else.
  const latestSparkAt = (story: { sparks: Array<{ createdAt: Date }> }) =>
    story.sparks.reduce((latest, spark) => Math.max(latest, spark.createdAt.getTime()), 0);
  const orderedStories = [...stories.values()].sort((a, b) => {
    const watchedDelta = Number(!a.hasUnviewed) - Number(!b.hasUnviewed);
    if (watchedDelta !== 0) return watchedDelta;
    return latestSparkAt(b) - latestSparkAt(a);
  });

  return res.json({
    stories: orderedStories.map(story => ({
      ...story,
      sparks: [...story.sparks].reverse(),
    })),
  });
};

export const viewSpark = async (req: Request, res: Response) => {
  if (!(await isFeatureEnabled("quick_posts_enabled"))) {
    return res.status(403).json({ error: "feature_disabled", feature: "quick_posts_enabled" });
  }
  const viewerId = (req as any).currentUser.id as number;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid spark id" });

  const [spark] = await db.select({
    id: postsTable.id,
    authorId: postsTable.authorId,
    visibility: postsTable.visibility,
    createdAt: postsTable.createdAt,
    expiresAt: postsTable.expiresAt,
  }).from(postsTable).where(and(
    eq(postsTable.id, id),
    eq(postsTable.type, "spark"),
    eq(postsTable.isPublished, true),
    eq(postsTable.isArchived, false),
    eq(postsTable.isDeleted, false),
    postVisibilityCondition(viewerId),
  ));
  if (!spark) return res.status(404).json({ error: "Spark not found" });
  const now = new Date();
  const sparkIsActive = spark.expiresAt
    ? spark.expiresAt > now
    : spark.createdAt > new Date(now.getTime() - SPARK_LIFETIME_MS);
  if (!sparkIsActive) return res.status(404).json({ error: "Spark has expired" });

  if (spark.authorId !== viewerId) {
    await db.update(postsTable)
      .set({ viewedBy: sql`coalesce(${postsTable.viewedBy}, '[]'::jsonb) || jsonb_build_array(${viewerId})` })
      .where(and(
        eq(postsTable.id, id),
        sql`not (coalesce(${postsTable.viewedBy}, '[]'::jsonb) @> jsonb_build_array(${viewerId}))`,
      ));
  }
  const [viewState] = await db.select({ viewedBy: postsTable.viewedBy }).from(postsTable).where(eq(postsTable.id, id));
  const viewerIds = Array.isArray(viewState?.viewedBy) ? viewState.viewedBy : [];
  const viewCount = new Set(viewerIds.filter((userId): userId is number => Number.isInteger(userId) && userId !== spark.authorId)).size;
  return res.json({ success: true, ...(spark.authorId === viewerId ? { viewCount } : {}) });
};

export const createPost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const { title, titleA, titleB, content, excerpt, type, visibility, sparkBackground, imageUrl, externalUrl, attachments, tags, isPublished, groupId, seriesId, quotedPostId, scheduledAt } = req.body;
  if (!content || !type) return res.status(400).json({ error: "Content and type are required" });
  if (groupId !== undefined && groupId !== null) {
    return res.status(400).json({ error: "Create community content inside its Group. Workspace opportunities can only be reshared into Groups." });
  }
  if (visibility !== undefined && type !== "spark") return res.status(400).json({ error: "Visibility settings are only available for Sparks" });
  if (sparkBackground !== undefined && sparkBackground !== null && type !== "spark") return res.status(400).json({ error: "Spark backgrounds are only available for Sparks" });
  if (!(await isFeatureEnabled("post_creation_enabled"))) {
    return res.status(403).json({ error: "post_creation_disabled", message: "Post creation is temporarily disabled." });
  }
  if (type === "spark" && !(await isFeatureEnabled("quick_posts_enabled"))) {
    return res.status(403).json({ error: "quick_posts_disabled", message: "Quick posts are temporarily disabled." });
  }
  if (type === "poll" && !(await isFeatureEnabled("polls_enabled"))) {
    return res.status(403).json({ error: "polls_disabled", message: "Polls are temporarily disabled." });
  }
  if (seriesId !== undefined && seriesId !== null && !(await isFeatureEnabled("series_enabled"))) {
    return res.status(403).json({ error: "series_disabled", message: "Series are temporarily disabled." });
  }
  if (seriesId !== undefined && seriesId !== null) {
    if (type === "spark") return res.status(400).json({ error: "Sparks cannot be added to a series." });
    // Only the series owner may add posts to it (previously any member
    // could attach a post to someone else's series by id).
    const [series] = await db.select({ userId: seriesTable.userId }).from(seriesTable).where(eq(seriesTable.id, seriesId));
    if (!series || series.userId !== viewerId) return res.status(404).json({ error: "Series not found" });
  }
  const parsedAttachments = parsePostAttachments(attachments);
  if (type === "spark") {
    const sparkCheck = validateSparkAttachments(parsedAttachments);
    if (!sparkCheck.ok) return res.status(sparkCheck.status).json({ error: sparkCheck.error });
  } else if (parsedAttachments.some((a) => a.mimeType.startsWith("video/"))) {
    // Public video is Motion Studio content: motion_enabled + admin,
    // matching the Studio UI and the upload gate. Spark video (above)
    // is separate and never requires the Motion flag.
    if (!(await isFeatureEnabled("motion_enabled"))) {
      return res.status(403).json({ error: "feature_disabled", feature: "motion_enabled" });
    }
    const [actor] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId));
    if (!actor || !["admin", "super_admin"].includes(actor.role)) {
      return res.status(403).json({ error: "Motion Studio is admin-only while it is in testing." });
    }
  }

  const ownership = await assertOwnedMediaUrls(viewerId, [
    imageUrl,
    ...(Array.isArray(attachments) ? attachments.map((a: any) => a?.url) : []),
  ]);
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });

  try {
    const post = await PostService.createPost(viewerId, { title, titleA, titleB, content, excerpt, type, visibility, sparkBackground, imageUrl, externalUrl, attachments, tags, isPublished, groupId, seriesId, quotedPostId, scheduledAt });
    refreshTrustForUsers(viewerId);
    void deleteCachePattern(`feed:*`);
    void deleteCachePattern(`trending:*`); memDeletePattern("trending:");
    return res.status(201).json(post);
  } catch (e) {
    const err = e as { code?: string; status?: number; message?: string; similarPostIds?: number[]; topSimilarity?: number };
    if (err?.code === "QUOTED_POST_NOT_FOUND") {
      return res.status(404).json({ error: "Quoted post not found" });
    }
    if (err?.code === "DUPLICATE_CONTENT") {
      return res.status(err.status ?? 409).json({
        error: "DUPLICATE_CONTENT",
        message: err.message ?? "This post is very similar to existing content.",
        similarPostIds: err.similarPostIds ?? [],
        topSimilarity: err.topSimilarity ?? 0,
      });
    }
    throw e;
  }
};

// A/B title click tracking. Increments titleAClicks or titleBClicks; never errors hard.
export const trackAbClick = async (req: Request, res: Response) => {
  const id = parseInt(req.params.id);
  const variant = String(req.params.variant);
  if (!Number.isInteger(id) || (variant !== "a" && variant !== "b")) {
    return res.status(400).json({ error: "Invalid id or variant" });
  }
  const col = variant === "a" ? postsTable.titleAClicks : postsTable.titleBClicks;
  await db
    .update(postsTable)
    .set({ [variant === "a" ? "titleAClicks" : "titleBClicks"]: sql`${col} + 1` })
    .where(and(eq(postsTable.id, id), publicPostCondition()));
  return res.json({ ok: true });
};

export const getPost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const id = parseInt(req.params.id);
  const post = await PostService.getPostById(id, viewerId);
  if (!post) return res.status(404).json({ error: "Post not found" });
  await recordPostView(id, viewerId, req);
  return res.json(post);
};

export const updatePost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const ownership = await assertOwnedMediaUrls(viewerId, [
    req.body?.imageUrl,
    ...(Array.isArray(req.body?.attachments) ? req.body.attachments.map((a: any) => a?.url) : []),
  ]);
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });
  if (Array.isArray(req.body?.attachments)) {
    const [existing] = await db.select({ type: postsTable.type, authorId: postsTable.authorId })
      .from(postsTable).where(eq(postsTable.id, id));
    if (existing && existing.authorId === viewerId) {
      const parsed = parsePostAttachments(req.body.attachments);
      if (existing.type === "spark") {
        const sparkCheck = validateSparkAttachments(parsed);
        if (!sparkCheck.ok) return res.status(sparkCheck.status).json({ error: sparkCheck.error });
      } else if (parsed.some((a) => a.mimeType.startsWith("video/"))) {
        if (!(await isFeatureEnabled("motion_enabled"))) {
          return res.status(403).json({ error: "feature_disabled", feature: "motion_enabled" });
        }
        const [actor] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId));
        if (!actor || !["admin", "super_admin"].includes(actor.role)) {
          return res.status(403).json({ error: "Motion Studio is admin-only while it is in testing." });
        }
      }
    }
  }
  try {
    const post = await PostService.updatePost(id, viewerId, req.body);
    if (!post) return res.status(404).json({ error: "Post not found" });
    void deleteCachePattern("feed:*");
    return res.json(post);
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    throw e;
  }
};

export const deletePost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const currentUser = (req as Request & { currentUser?: { role: string } }).currentUser;
  try {
    const ok = await PostService.deletePost(id, viewerId, currentUser ? hasPermission(currentUser, "delete_post") : false);
    if (!ok) return res.status(404).json({ error: "Post not found" });
    void deleteCachePattern("feed:*");
    void deleteCachePattern("trending:*");
    memDeletePattern("trending:");
    return res.json({ success: true });
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    throw e;
  }
};

export const getComments = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const id = parseInt(req.params.id);
  const comments = await PostService.getComments(id, viewerId);
  return res.json(comments);
};

export const createComment = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const content = typeof req.body?.content === "string" ? sanitizePlain(req.body.content) : "";
  if (!content) return res.status(400).json({ error: "Content is required" });
  const [post] = await db.select({ authorId: postsTable.authorId, commentsEnabled: postsTable.commentsEnabled })
    .from(postsTable).where(and(eq(postsTable.id, id), interactablePostCondition(viewerId)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (!post.commentsEnabled) return res.status(403).json({ error: "Comments are turned off for this post" });
  const [groupPost] = await db.select({ commentsEnabled: groupPostDetailsTable.commentsEnabled })
    .from(groupPostDetailsTable).where(eq(groupPostDetailsTable.postId, id));
  if (groupPost && !groupPost.commentsEnabled) return res.status(403).json({ error: "Comments are turned off for this group post" });
  const groupCommentError = await checkGroupCommentPermission(id, viewerId);
  if (groupCommentError) return res.status(groupCommentError.includes("not found") ? 404 : 403).json({ error: groupCommentError });
  const comment = await PostService.createComment(id, viewerId, content);
  refreshTrustForUsers(viewerId, post?.authorId);
  void addReputationEvent(viewerId, "comment_added", "You added a comment", undefined, `comment:${comment.id}:author`);
  if (post?.authorId && post.authorId !== viewerId) {
    void addReputationEvent(post.authorId, "comment_added", "Someone commented on your post", undefined, `comment:${comment.id}:recipient`);
  }
  return res.status(201).json(comment);
};

export const likePost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const [post] = await db.select({ authorId: postsTable.authorId, likesEnabled: postsTable.likesEnabled })
    .from(postsTable).where(and(eq(postsTable.id, id), interactablePostCondition(viewerId)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (!post.likesEnabled) return res.status(403).json({ error: "Likes are turned off for this post" });
  const parsed = parseReactionType(req.body);
  if (!parsed.ok) return res.status(400).json({ error: "Invalid reaction type" });
  const result = await PostService.toggleLike(id, viewerId, parsed.reactionType);
  refreshTrustForUsers(viewerId, post?.authorId);
  void deleteCachePattern(`feed:${viewerId}:*`);
  void deleteCachePattern(`trending:*`); memDeletePattern("trending:");
  // Reputation/curation only on a brand-new like, switching reaction type
  // must not re-award (and reactions count exactly like likes for trust).
  if (result.created && post?.authorId && post.authorId !== viewerId) {
    void addReputationEvent(post.authorId, "post_like", "Someone liked your post", undefined, `like:${viewerId}:${id}`);
    // Weighted curation karma: trusted/established curators signal higher-quality content
    db.select({ tier: userTrustScoresTable.tier, creatorLevel: userTrustScoresTable.creatorLevel })
      .from(userTrustScoresTable)
      .where(eq(userTrustScoresTable.userId, viewerId))
      .limit(1)
      .then(([curatorScore]) => {
        if (!curatorScore) return;
        const isHighSignal =
          curatorScore.tier === "trusted" ||
          ["established", "featured", "luminary"].includes(curatorScore.creatorLevel ?? "");
        if (isHighSignal) {
          void addReputationEvent(post.authorId!, "post_saved", "Your post was curated by a verified expert", undefined, `curation:${viewerId}:${id}`);
        }
      })
      .catch(() => {});
  }
  return res.json(result);
};

export const getCurators = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const id = parseInt(req.params.id);
  const [accessible] = await db.select({ id: postsTable.id }).from(postsTable)
    .where(and(eq(postsTable.id, id), accessiblePostCondition(viewerId), eq(postsTable.isPublished, true)));
  if (!accessible) return res.status(404).json({ error: "Post not found" });
  const rows = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi,
      tier: userTrustScoresTable.tier,
      creatorLevel: userTrustScoresTable.creatorLevel,
      uti: userTrustScoresTable.uti,
    })
    .from(likesTable)
    .innerJoin(usersTable, eq(likesTable.userId, usersTable.id))
    .leftJoin(userTrustScoresTable, eq(usersTable.id, userTrustScoresTable.userId))
    .where(eq(likesTable.postId, id))
    .orderBy(desc(userTrustScoresTable.uti))
    .limit(30);

  const notable = rows.filter(c =>
    c.tier === "trusted" ||
    ["established", "featured", "luminary"].includes(c.creatorLevel ?? "")
  );
  // A curator whose trust is not disclosable to this viewer is omitted
  // entirely (their presence here would itself reveal a high level);
  // level-only owners appear without a numeric score.
  const badges = await resolveTrustBadges(viewerId, notable.map(c => c.id));
  const curators = notable
    .filter(c => badges.get(c.id))
    .slice(0, 12)
    .map(c => {
      const badge = badges.get(c.id)!;
      return { ...c, tier: badge.tier, creatorLevel: badge.creatorLevel, uti: badge.uti, trustBadge: badge };
    });
  return res.json({ curators, total: rows.length });
};

export const getFeed = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const type = (req.query.type as string) || "algorithmic";
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20));
  const since = typeof req.query.since === "string" ? new Date(req.query.since) : null;
  const hasSince = since && !Number.isNaN(since.getTime());
  const [mutedIds, blockedSet] = await Promise.all([
    PostService.getMutedUserIds(viewerId),
    viewerId ? import("../safety/blocks.service").then(({ getMutualBlockSet }) => getMutualBlockSet(viewerId)) : Promise.resolve(new Set<number>()),
  ]);
  const blockedIds = [...blockedSet];
  const cacheKey = buildFeedCacheKey({
    viewerId,
    type,
    page,
    limit,
    mutedIds,
    blockedIds,
    since: hasSince ? since.toISOString() : null,
  });
  // Authenticated feed responses contain viewer-specific visibility and reaction fields.
  const cacheable = viewerId === null;
  const cached = cacheable ? await getCache<object>(cacheKey) : null;
  if (cached) return res.json(cached);

  const candidateWindow = getFeedCandidateWindow(type, page, limit);
  const feedConds = [
    ne(postsTable.type, "spark"),
    eq(postsTable.isPublished, true),
    eq(postsTable.isArchived, false),
    eq(postsTable.isDeleted, false),
    eq(postsTable.distributionLimited, false),
    visiblePostExpiryCondition(),
    postVisibilityCondition(viewerId),
    notArchivedGroupCondition(),
    authorStandingCondition(viewerId),
    ...([...new Set([...mutedIds, ...blockedIds])].length > 0
      ? [notInArray(postsTable.authorId, [...new Set([...mutedIds, ...blockedIds])])]
      : []),
  ];
  // Count-only mode for the client's "new posts" poll: it only needs
  // the number, so answer with a single COUNT instead of downloading
  // up to 100 full post payloads every poll cycle.
  if (req.query.count === "1" && hasSince) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(postsTable)
      .where(and(...feedConds, gt(postsTable.createdAt, since)));
    return res.json({ count: Math.min(Number(row?.count ?? 0), 100) });
  }
  let posts = await db
    .select(PostService.stablePostSelection)
    .from(postsTable)
    .where(and(
      ...feedConds,
      ...(hasSince ? [gt(postsTable.createdAt, since)] : []),
    ))
    .orderBy(desc(postsTable.createdAt))
    .limit(candidateWindow.limit)
    .offset(candidateWindow.offset);

  // Paid boosts must reach ranking even when the post is older than the
  // newest-first candidate window; otherwise the multiplier is never
  // applied. Chronological and new-post polling keep their semantics.
  if (type !== "chronological" && !hasSince) {
    const boostedIds = await optionalRankingQuery(fetchBoostedPostIds(50), [] as number[], "boosted candidates");
    const missingIds = boostedIds.filter(id => !posts.some(post => post.id === id));
    if (missingIds.length > 0) {
      const boostedPosts = await optionalRankingQuery(
        db.select(PostService.stablePostSelection).from(postsTable)
          .where(and(...feedConds, inArray(postsTable.id, missingIds))),
        [] as typeof posts,
        "boosted candidate posts",
      );
      posts = mergeBoostedCandidates(posts, boostedPosts);
    }
  }

  if (type === "chronological") {
    const enriched = await enrichPosts(posts.slice(0, limit), viewerId);
    const result = { posts: enriched, total: enriched.length, page, limit, type };
    if (cacheable) await setCache(cacheKey, result, 30);
    return res.json(result);
  }

  const [followedTopicRows, followingRows, creatorProfileRows, memberGroupRows] = await Promise.all([
    viewerId
      ? optionalRankingQuery(
          db.select({ topicId: topicFollowsTable.topicId }).from(topicFollowsTable).where(eq(topicFollowsTable.userId, viewerId)),
          [] as Array<{ topicId: number }>,
          "followed topics",
        )
      : Promise.resolve([] as Array<{ topicId: number }>),
    viewerId
      ? optionalRankingQuery(
          db.select({ userId: followsTable.followingId }).from(followsTable).where(eq(followsTable.followerId, viewerId)),
          [] as Array<{ userId: number }>,
          "following authors",
        )
      : Promise.resolve([] as Array<{ userId: number }>),
    viewerId
      ? optionalRankingQuery(
          db.select({ skills: creatorProfilesTable.skills }).from(creatorProfilesTable).where(eq(creatorProfilesTable.userId, viewerId)),
          [] as Array<{ skills: string }>,
          "creator skills",
        )
      : Promise.resolve([] as Array<{ skills: string }>),
    viewerId
      ? optionalRankingQuery(
          db.select({ groupId: groupMembersTable.groupId }).from(groupMembersTable)
            .where(and(eq(groupMembersTable.userId, viewerId), inArray(groupMembersTable.status, ["active", "muted"]))),
          [] as Array<{ groupId: number }>,
          "member groups",
        )
      : Promise.resolve([] as Array<{ groupId: number }>),
  ]);
  const memberGroupIdSet = new Set(memberGroupRows.map((row) => row.groupId));
  const followedTopicIds = followedTopicRows.map(row => row.topicId);
  const followingIdSet = new Set(followingRows.map(row => row.userId));
  let viewerSkills = new Set<string>();
  try {
    const skills = JSON.parse(creatorProfileRows[0]?.skills ?? "[]");
    if (Array.isArray(skills)) {
      viewerSkills = new Set(skills.filter((skill): skill is string => typeof skill === "string")
        .map(skill => skill.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"))
        .filter(Boolean));
    }
  } catch {
    viewerSkills = new Set();
  }

  const postIds = posts.map(p => p.id);

  const likeCounts = postIds.length > 0
    ? await optionalRankingQuery(
        db.select({ postId: likesTable.postId, count: sql<number>`count(*)::int` })
          .from(likesTable).where(inArray(likesTable.postId, postIds)).groupBy(likesTable.postId),
        [] as Array<{ postId: number; count: number }>,
        "likes",
      )
    : [];

  const shareCounts = postIds.length > 0
    ? await optionalRankingQuery(
        db.select({ postId: postSharesTable.postId, count: sql<number>`count(DISTINCT ${postSharesTable.userId})::int` })
          .from(postSharesTable).where(inArray(postSharesTable.postId, postIds)).groupBy(postSharesTable.postId),
        [] as Array<{ postId: number; count: number }>,
        "shares",
      )
    : [];

  const repostCounts = postIds.length > 0
    ? await optionalRankingQuery(
        db.select({ postId: repostsTable.postId, count: sql<number>`count(*)::int` })
          .from(repostsTable).where(inArray(repostsTable.postId, postIds)).groupBy(repostsTable.postId),
        [] as Array<{ postId: number; count: number }>,
        "reposts",
      )
    : [];

  const saveCounts = postIds.length > 0
    ? await optionalRankingQuery(
        db.select({ postId: savedPostsTable.postId, count: sql<number>`count(*)::int` })
          .from(savedPostsTable).where(inArray(savedPostsTable.postId, postIds)).groupBy(savedPostsTable.postId),
        [] as Array<{ postId: number; count: number }>,
        "saves",
      )
    : [];

  const commentQualityCounts = postIds.length > 0
    ? await optionalRankingQuery(
        db.select({
          postId: commentsTable.postId,
          distinctAuthors: sql<number>`count(DISTINCT ${commentsTable.authorId})::int`,
          substantiveAuthors: sql<number>`count(DISTINCT ${commentsTable.authorId}) FILTER (WHERE length(trim(${commentsTable.content})) >= 80)::int`,
        })
          .from(commentsTable).where(inArray(commentsTable.postId, postIds)).groupBy(commentsTable.postId),
        [] as Array<{ postId: number; distinctAuthors: number; substantiveAuthors: number }>,
        "comment quality",
      )
    : [];

  const followedTopicSet = new Set(followedTopicIds);
  const topicMatches = postIds.length > 0 && (followedTopicSet.size > 0 || viewerSkills.size > 0)
    ? await optionalRankingQuery(
        db.select({
          postId: postTopicsTable.postId,
          topicId: postTopicsTable.topicId,
          slug: topicsTable.slug,
          name: topicsTable.name,
        })
          .from(postTopicsTable)
          .innerJoin(topicsTable, eq(topicsTable.id, postTopicsTable.topicId))
          .where(inArray(postTopicsTable.postId, postIds)),
        [] as Array<{ postId: number; topicId: number; slug: string; name: string }>,
        "topic matches",
      )
    : [];
  const followedTopicMatches = new Set<number>();
  const expertiseMatches = new Set<number>();
  for (const match of topicMatches) {
    if (followedTopicSet.has(match.topicId)) followedTopicMatches.add(match.postId);
    const topicSlug = match.slug.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const topicName = match.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (viewerSkills.has(topicSlug) || viewerSkills.has(topicName)) expertiseMatches.add(match.postId);
  }

  const likeMap = new Map<number, number>(likeCounts.map(l => [l.postId, Number(l.count)]));
  const shareMap = new Map<number, number>(shareCounts.map(s => [s.postId, Number(s.count)]));
  const repostMap = new Map<number, number>(repostCounts.map(r => [r.postId, Number(r.count)]));
  const saveMap = new Map<number, number>(saveCounts.map(s => [s.postId, Number(s.count)]));
  const commentQualityMap = new Map(commentQualityCounts.map(row => [row.postId, {
    distinctAuthors: Number(row.distinctAuthors),
    substantiveAuthors: Number(row.substantiveAuthors),
  }]));
  const now = Date.now();

  const authorIds = [...new Set(posts.map(p => p.authorId))];
  const trustScores = authorIds.length > 0
    ? await optionalRankingQuery(
        db.select({ userId: userTrustScoresTable.userId, uti: userTrustScoresTable.uti, tier: userTrustScoresTable.tier, creatorLevel: userTrustScoresTable.creatorLevel, vm: userTrustScoresTable.visibilityMultiplier })
          .from(userTrustScoresTable)
          .where(inArray(userTrustScoresTable.userId, authorIds)),
        [] as Array<{ userId: number; uti: number | null; tier: string | null; creatorLevel: string | null; vm: number | null }>,
        "author trust",
      )
    : [];
  const trustMap = new Map<number, { uti: number | null; tier: string; creatorLevel: string; vm: number }>(
    trustScores.map(t => [t.userId, {
      uti: t.uti === null ? null : Number(t.uti),
      tier: t.tier ?? "normal",
      creatorLevel: t.creatorLevel ?? "new_voice",
      vm: Number(t.vm ?? 1),
    }])
  );

  const authorProfiles = authorIds.length > 0
    ? await optionalRankingQuery(
        db.select({
          id: usersTable.id,
          reachMultiplier: usersTable.reachMultiplier,
          isOfficialAccount: usersTable.isOfficialAccount,
          role: usersTable.role,
        }).from(usersTable).where(inArray(usersTable.id, authorIds)),
        [] as Array<{ id: number; reachMultiplier: number | null; isOfficialAccount: boolean | null; role: string | null }>,
        "author ranking profile",
      )
    : [];
  const authorProfileMap = new Map(authorProfiles.map(author => [author.id, author]));

  const boostMap = postIds.length > 0
    ? await optionalRankingQuery(fetchActiveBoostMap(postIds), new Map(), "boost ranking")
    : new Map();

  const scored = posts.map(post => {
    const likes = Number(likeMap.get(post.id) ?? 0);
    const shares = Number(shareMap.get(post.id) ?? 0);
    const reposts = Number(repostMap.get(post.id) ?? 0);
    const commentQuality = commentQualityMap.get(post.id) ?? { distinctAuthors: 0, substantiveAuthors: 0 };
    const ageHours = (now - new Date(post.createdAt).getTime()) / (1000 * 60 * 60);

    const trust = trustMap.get(post.authorId);
    const tier = trust?.tier ?? "normal";
    const vm = trust?.vm ?? 1.0;
    const author = authorProfileMap.get(post.authorId);
    const activeBoost = boostMap.get(post.id);
    const engagementScore = calculateMeaningfulEngagementScore({
      likes,
      distinctCommentAuthors: commentQuality.distinctAuthors,
      substantiveCommentAuthors: commentQuality.substantiveAuthors,
      shares,
      reposts,
      saves: Number(saveMap.get(post.id) ?? 0),
    });
    // Creator skills are self-reported, so their relevance weight stays modest.
    const topicRelevance = 1
      + (followedTopicMatches.has(post.id) ? 0.25 : 0)
      + (expertiseMatches.has(post.id) ? 0.15 : 0);
    const followingRelevance = followingIdSet.has(post.authorId) ? 1.2 : 1;
    const memberGroupRelevance = post.groupId != null && memberGroupIdSet.has(post.groupId) ? 1.25 : 1;
    const score = calculateRankingScore({
      ageHours,
      engagementScore,
      relevanceScore: topicRelevance * followingRelevance * memberGroupRelevance,
      authorTrustScore: trust?.uti ?? undefined,
      visibilityMultiplier: vm,
      authorReachMultiplier: Number(author?.reachMultiplier ?? 1),
      author: {
      isOfficialAccount: author?.isOfficialAccount,
      role: author?.role,
      tier,
      creatorLevel: trust?.creatorLevel,
      },
      post,
      isOfficialPost: (post as { isOfficialPost?: boolean | null }).isOfficialPost,
      activeBoost,
    });
    return { post, score, tier };
  });

  scored.sort((a, b) => b.score - a.score);
  const rankedPosts = scored.map(s => s.post);
  const boostedIdSet = new Set(postIds.filter(id => boostMap.has(id)));
  const topPosts = page === 1
    ? applyFeedDiversity(rankedPosts, limit, boostedIdSet, { groupCap: 2 })
    : selectRankedPage(scored, page, limit).map(s => s.post);
  const enrichedRaw = await enrichPosts(topPosts, viewerId);
  const enriched = enrichedRaw.map((post: any) => (
    post.groupId != null && memberGroupIdSet.has(post.groupId)
      ? { ...post, reason: "from_your_group", reasonLabel: "From your group", reasonDetails: "From your group" }
      : post
  ));
  const feedResult = { posts: enriched, total: enriched.length, page, limit, type };
  if (cacheable) await setCache(cacheKey, feedResult, 30);
  return res.json(feedResult);
};

export const sharePost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const [post] = await db.select().from(postsTable).where(and(
    eq(postsTable.id, id),
    interactablePostCondition(viewerId),
  ));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (!post.sharingEnabled) return res.status(403).json({ error: "Sharing is turned off for this post" });
  const existing = await db.select().from(postSharesTable).where(and(eq(postSharesTable.postId, id), eq(postSharesTable.userId, viewerId)));
  if (existing.length === 0) {
    await db.insert(postSharesTable).values({ postId: id, userId: viewerId });
  }
  refreshTrustForUsers(viewerId, post.authorId);
  const [sharesResult] = await db.select({ count: sql<number>`count(*)::int` }).from(postSharesTable).where(eq(postSharesTable.postId, id));
  return res.json({ shared: true, sharesCount: sharesResult?.count ?? 0 });
};

// Public, anonymous share-click tracking (fire-and-forget from frontend ShareSheet)
export const trackShareClick = async (req: Request, res: Response) => {
  const id = parseInt(req.params.id);
  if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const sourceRaw = String(req.body?.source ?? "direct").slice(0, 40);
  const source = sourceRaw.replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "direct";
  try {
    const updated = await db
      .update(postsTable)
      .set({ shareClickCount: sql`${postsTable.shareClickCount} + 1` })
      .where(and(eq(postsTable.id, id), publicPostCondition()))
      .returning({ id: postsTable.id });
    if (updated.length > 0) {
      await db.insert(postSharesTable).values({ postId: id, userId: null, source, clickCount: 1 });
    }
  } catch (err) {
    // Fire-and-forget for the client, but not silent server-side.
    logger.warn({ err, postId: id }, "share_click_tracking_failed");
  }
  return res.json({ ok: true });
};

export const repostPost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const [post] = await db.select().from(postsTable).where(and(
    eq(postsTable.id, id),
    interactablePostCondition(viewerId),
  ));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (!post.repostsEnabled) return res.status(403).json({ error: "Reposts are turned off for this post" });

  const [existing] = await db
    .select()
    .from(repostsTable)
    .where(and(eq(repostsTable.postId, id), eq(repostsTable.userId, viewerId)));

  let isReposted: boolean;
  if (existing) {
    await db.delete(repostsTable).where(and(eq(repostsTable.postId, id), eq(repostsTable.userId, viewerId)));
    isReposted = false;
  } else {
    const [inserted] = await db.insert(repostsTable)
      .values({ postId: id, userId: viewerId })
      .onConflictDoNothing({ target: [repostsTable.postId, repostsTable.userId] })
      .returning({ id: repostsTable.id });
    isReposted = true;
    if (inserted && post.authorId !== viewerId) {
      const { notify } = await import("../notifications/notification.service");
      await notify({
        userId: post.authorId,
        actorId: viewerId,
        type: "share",
        message: "shared your post",
        postId: id,
        url: `/post/${id}`,
      });
    }
  }
  refreshTrustForUsers(viewerId, post.authorId);

  const [repostsResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(repostsTable)
    .where(eq(repostsTable.postId, id));

  return res.json({ isReposted, repostsCount: repostsResult?.count ?? 0 });
};

export const getReposts = async (req: Request, res: Response) => {
  const id = parseInt(req.params.id);
  const viewerId = getViewerId(req);
  const [post] = await db.select({ id: postsTable.id }).from(postsTable).where(and(
    eq(postsTable.id, id),
    accessiblePostCondition(viewerId),
    eq(postsTable.isPublished, true),
  ));
  if (!post) return res.status(404).json({ error: "Post not found" });
  const reposts = await db
    .select({ userId: repostsTable.userId, createdAt: repostsTable.createdAt })
    .from(repostsTable)
    .where(eq(repostsTable.postId, id))
    .orderBy(desc(repostsTable.createdAt))
    .limit(50);
  return res.json(reposts);
};

export const savePost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  const [post] = await db.select().from(postsTable).where(and(
    eq(postsTable.id, id),
    interactablePostCondition(viewerId),
  ));
  if (!post) return res.status(404).json({ error: "Post not found" });

  // Conflict-safe + idempotent: a double-tap or retry is a success,
  // never a 409/500 from the unique (user, post) index.
  const [inserted] = await db.insert(savedPostsTable)
    .values({ postId: id, userId: viewerId })
    .onConflictDoNothing({ target: [savedPostsTable.userId, savedPostsTable.postId] })
    .returning({ id: savedPostsTable.id });
  if (inserted) refreshTrustForUsers(viewerId, post.authorId);
  return res.json({ saved: true, alreadySaved: !inserted });
};

export const unsavePost = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);

  await db.delete(savedPostsTable).where(
    and(eq(savedPostsTable.postId, id), eq(savedPostsTable.userId, viewerId))
  );
  return res.json({ saved: false });
};

export const getMySavedPosts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  return res.json(await listSavedPosts(viewerId, {
    page: parseInt(req.query.page as string) || 1,
    limit: parseInt(req.query.limit as string) || 20,
    q: typeof req.query.q === "string" ? req.query.q : undefined,
    type: typeof req.query.type === "string" ? req.query.type : undefined,
    sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
  }));
};

export const replyToComment = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const commentId = parseInt(req.params.id);
  if (isNaN(commentId)) return res.status(400).json({ error: "Invalid comment id" });

  const parent = await getAccessibleComment(commentId, viewerId);
  if (!parent) return res.status(404).json({ error: "Comment not found" });
  const groupCommentError = await checkGroupCommentPermission(parent.postId, viewerId);
  if (groupCommentError) return res.status(groupCommentError.includes("not found") ? 404 : 403).json({ error: groupCommentError });
  const [groupPost] = await db.select({ commentsEnabled: groupPostDetailsTable.commentsEnabled })
    .from(groupPostDetailsTable).where(eq(groupPostDetailsTable.postId, parent.postId));
  if (groupPost && !groupPost.commentsEnabled) return res.status(403).json({ error: "Comments are turned off for this group post" });
  const [post] = await db.select({
    commentsEnabled: postsTable.commentsEnabled,
    authorId: postsTable.authorId,
    title: postsTable.title,
  }).from(postsTable).where(eq(postsTable.id, parent.postId));
  if (!post?.commentsEnabled) return res.status(403).json({ error: "Comments are turned off for this post" });

  const newDepth = (parent.depth ?? 0) + 1;
  if (newDepth > 3) return res.status(400).json({ error: "Max thread depth (3) reached" });

  const content = typeof req.body?.content === "string" ? sanitizePlain(req.body.content) : "";
  if (!content) return res.status(400).json({ error: "Content is required" });

  const [reply] = await db.insert(commentsTable).values({
    postId: parent.postId,
    authorId: viewerId,
    content,
    parentCommentId: commentId,
    depth: newDepth,
  }).returning();

  await db.update(commentsTable)
    .set({ replyCount: sql`${commentsTable.replyCount} + 1` })
    .where(eq(commentsTable.id, commentId));

  refreshTrustForUsers(viewerId, parent.authorId);
  // A reply is a comment too: tell the post author, unless they replied
  // on their own post.
  if (post && post.authorId !== viewerId) {
    void dispatchWebhook({
      userId: post.authorId,
      event: "comment.created",
      data: {
        commentId: reply.id,
        parentCommentId: commentId,
        postId: parent.postId,
        postTitle: post.title,
        commenterId: viewerId,
        url: `/post/${parent.postId}#comment-${reply.id}`,
      },
    });
  }
  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: parent.authorId,
    actorId: viewerId,
    type: "reply",
    message: "replied to your comment",
    postId: parent.postId,
    url: `/post/${parent.postId}#comment-${reply.id}`,
    digestGroup: `reply:${commentId}`,
  });
  // @mentions in replies (excluding the parent comment author, who was
  // already notified about the reply itself).
  import("../mentions/mentions.routes")
    .then((m) => m.processMentions(parent.postId, content, viewerId, [parent.authorId]))
    .catch(() => {});
  return res.status(201).json({
    ...reply,
    author: await getUserWithCounts(viewerId, viewerId),
    isLiked: false,
  });
};

export const getCommentReplies = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const commentId = parseInt(req.params.id);
  if (isNaN(commentId)) return res.status(400).json({ error: "Invalid comment id" });
  const [publicParent] = await db.select({ id: commentsTable.id }).from(commentsTable)
    .innerJoin(postsTable, eq(postsTable.id, commentsTable.postId))
    .where(and(
      eq(commentsTable.id, commentId),
      accessiblePostCondition(viewerId),
      eq(postsTable.isPublished, true),
    ));
  if (!publicParent) return res.status(404).json({ error: "Comment not found" });

  const replies = await db
    .select()
    .from(commentsTable)
    .where(and(eq(commentsTable.parentCommentId, commentId), eq(commentsTable.isDeleted, false)))
    .orderBy(desc(commentsTable.createdAt))
    .limit(50);

  const replyIds = replies.map(reply => reply.id);
  const [reactionRows, viewerRows] = replyIds.length > 0
    ? await Promise.all([
        db.select({
          commentId: commentLikesTable.commentId,
          reactionType: commentLikesTable.reactionType,
          count: sql<number>`count(*)::int`,
        }).from(commentLikesTable)
          .where(inArray(commentLikesTable.commentId, replyIds))
          .groupBy(commentLikesTable.commentId, commentLikesTable.reactionType),
        viewerId !== null
          ? db.select({ commentId: commentLikesTable.commentId, reactionType: commentLikesTable.reactionType })
              .from(commentLikesTable)
              .where(and(
                eq(commentLikesTable.userId, viewerId),
                inArray(commentLikesTable.commentId, replyIds),
              ))
          : Promise.resolve([] as Array<{ commentId: number; reactionType: string }>),
      ])
    : [[], []];
  const reactionRowsByComment = new Map<number, Array<{ reactionType: string; count: number }>>();
  for (const row of reactionRows) {
    const list = reactionRowsByComment.get(row.commentId) ?? [];
    list.push({ reactionType: row.reactionType, count: Number(row.count) });
    reactionRowsByComment.set(row.commentId, list);
  }
  const viewerReactionByComment = new Map(viewerRows.map(row => [
    row.commentId,
    isReactionType(row.reactionType) ? row.reactionType : "like" as const,
  ]));
  const replyAuthors = await getUsersWithCounts(replies.map(reply => reply.authorId), viewerId);
  const replyAuthorById = new Map(replyAuthors.map((author: any) => [author.id, author]));
  const enriched = replies.map(reply => ({
    ...reply,
    author: replyAuthorById.get(reply.authorId) ?? null,
    isLiked: viewerReactionByComment.has(reply.id),
    viewerReaction: viewerReactionByComment.get(reply.id) ?? null,
    reactionCounts: summarizeReactionCounts(reactionRowsByComment.get(reply.id) ?? []),
  }));
  return res.json(enriched);
};

export const likeComment = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const commentId = parseInt(req.params.id);
  if (isNaN(commentId)) return res.status(400).json({ error: "Invalid comment id" });

  const targetComment = await getAccessibleComment(commentId, viewerId);
  if (!targetComment) return res.status(404).json({ error: "Comment not found" });
  const groupCommentError = await checkGroupCommentPermission(targetComment.postId, viewerId);
  if (groupCommentError) return res.status(groupCommentError.includes("not found") ? 404 : 403).json({ error: groupCommentError });
  const [post] = await db.select({ likesEnabled: postsTable.likesEnabled })
    .from(postsTable).where(eq(postsTable.id, targetComment.postId));
  if (!post?.likesEnabled) return res.status(403).json({ error: "Likes are turned off for this post" });

  // Same typed reactions as posts: no type = quick-tap toggle, a type
  // creates, switches in place, or untoggles when picked again. Every
  // type counts exactly like a plain like in like_count.
  const parsed = parseReactionType(req.body);
  if (!parsed.ok) return res.status(400).json({ error: "Invalid reaction type" });

  const [existing] = await db
    .select()
    .from(commentLikesTable)
    .where(and(eq(commentLikesTable.commentId, commentId), eq(commentLikesTable.userId, viewerId)));
  const existingType = existing
    ? (isReactionType(existing.reactionType) ? existing.reactionType : "like" as const)
    : null;
  const { action, reactionType } = nextReactionAction(existingType, parsed.reactionType);

  let created = false;
  if (action === "remove") {
    await db.delete(commentLikesTable)
      .where(and(eq(commentLikesTable.commentId, commentId), eq(commentLikesTable.userId, viewerId)));
    await db.update(commentsTable)
      .set({ likeCount: sql`GREATEST(0, ${commentsTable.likeCount} - 1)` })
      .where(eq(commentsTable.id, commentId));
  } else if (action === "switch") {
    await db.update(commentLikesTable)
      .set({ reactionType: reactionType! })
      .where(and(eq(commentLikesTable.commentId, commentId), eq(commentLikesTable.userId, viewerId)));
  } else {
    const [inserted] = await db.insert(commentLikesTable)
      .values({ commentId, userId: viewerId, reactionType: reactionType! })
      .onConflictDoNothing()
      .returning({ id: commentLikesTable.id });
    created = Boolean(inserted);
    if (created) {
      await db.update(commentsTable)
        .set({ likeCount: sql`${commentsTable.likeCount} + 1` })
        .where(eq(commentsTable.id, commentId));
    }
  }

  const [comment] = await db.select({
    authorId: commentsTable.authorId, likeCount: commentsTable.likeCount, postId: commentsTable.postId,
  }).from(commentsTable).where(eq(commentsTable.id, commentId));
  const reactionRows = await db
    .select({ reactionType: commentLikesTable.reactionType, count: sql<number>`count(*)::int` })
    .from(commentLikesTable)
    .where(eq(commentLikesTable.commentId, commentId))
    .groupBy(commentLikesTable.reactionType);
  const reactionCounts = summarizeReactionCounts(reactionRows);
  refreshTrustForUsers(viewerId, comment?.authorId);
  // Notify only on a brand-new reaction; switching type never re-notifies.
  if (created && comment?.authorId && comment.authorId !== viewerId) {
    const { notify } = await import("../notifications/notification.service");
    await notify({
      userId: comment.authorId,
      actorId: viewerId,
      type: "comment_like",
      message: reactionType && reactionType !== "like" ? "reacted to your comment" : "liked your comment",
      postId: comment.postId,
      url: `/post/${comment.postId}#comment-${commentId}`,
      digestGroup: `clike:${commentId}`,
    });
  }
  return res.json({
    liked: action !== "remove",
    likeCount: comment?.likeCount ?? 0,
    reactionType,
    reactionCounts,
  });
};

export const getTopLevelComments = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const postId = parseInt(req.params.id);
  if (isNaN(postId)) return res.status(400).json({ error: "Invalid post id" });
  const [post] = await db.select({ id: postsTable.id }).from(postsTable).where(and(
    eq(postsTable.id, postId),
    accessiblePostCondition(viewerId),
    eq(postsTable.isPublished, true),
  ));
  if (!post) return res.status(404).json({ error: "Post not found" });

  const page = Math.min(100, Math.max(1, parseInt(req.query.page as string) || 1));
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 50));
  const topLevel = (await PostService.getComments(postId, viewerId))
    .filter(comment => !comment.parentCommentId);
  // Array shape kept for existing callers; pagination rides in headers.
  res.setHeader("X-Total-Count", String(topLevel.length));
  res.setHeader("X-Has-More", String(page * limit < topLevel.length));
  return res.json(topLevel.slice((page - 1) * limit, page * limit));
};

export const getTrending = async (req: Request, res: Response) => {
  // Anonymous trending is cached under a shared key. A signed-in
  // viewer's trending excludes blocked/muted authors and carries their
  // viewer state, so it is never read from or written to that cache.
  const viewerId = getViewerId(req);
  const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
  const page = Math.min(20, Math.max(1, parseInt(req.query.page as string) || 1));

  const cacheKey = `trending:posts:${limit}:${page}`;
  if (viewerId === null) {
    const memHit = memGet<object>(cacheKey);
    if (memHit) return res.json(memHit);
    const cached = await getCache<object>(cacheKey);
    if (cached) {
      memSet(cacheKey, cached, 60);
      return res.json(cached);
    }
  }
  const [mutedIds, blockedSet] = viewerId !== null
    ? await Promise.all([
        PostService.getMutedUserIds(viewerId),
        import("../safety/blocks.service").then(({ getMutualBlockSet }) => getMutualBlockSet(viewerId)),
      ])
    : [[], new Set<number>()];
  const hiddenAuthorIds = [...new Set([...mutedIds, ...blockedSet])];

  const trendingConds = [
    publicPostCondition(),
    ne(postsTable.type, "spark"),
    ...(hiddenAuthorIds.length > 0 ? [notInArray(postsTable.authorId, hiddenAuthorIds)] : []),
  ];
  let posts = await db
    .select()
    .from(postsTable)
    .where(and(...trendingConds))
    .orderBy(desc(postsTable.createdAt))
    .limit(200);

  const boostedIds = await optionalRankingQuery(fetchBoostedPostIds(50), [] as number[], "trending boosted candidates");
  const missingIds = boostedIds.filter(id => !posts.some(post => post.id === id));
  if (missingIds.length > 0) {
    const boostedPosts = await optionalRankingQuery(
      db.select().from(postsTable).where(and(...trendingConds, inArray(postsTable.id, missingIds))),
      [] as typeof posts,
      "trending boosted posts",
    );
    posts = mergeBoostedCandidates(posts, boostedPosts);
  }

  if (posts.length === 0) return res.json({ posts: [], total: 0, page, limit, hasMore: false });

  const postIds = posts.map(p => p.id);
  const rankingContext = await getRankingContext(postIds, [...new Set(posts.map(p => p.authorId))]);

  const [likeCounts, commentCounts, repostCounts] = await Promise.all([
    db.select({ postId: likesTable.postId, count: sql<number>`count(*)::int` })
      .from(likesTable).where(inArray(likesTable.postId, postIds)).groupBy(likesTable.postId),
    db.select({ postId: commentsTable.postId, count: sql<number>`count(*)::int` })
      .from(commentsTable).where(inArray(commentsTable.postId, postIds)).groupBy(commentsTable.postId),
    db.select({ postId: repostsTable.postId, count: sql<number>`count(*)::int` })
      .from(repostsTable).where(inArray(repostsTable.postId, postIds)).groupBy(repostsTable.postId),
  ]);

  const likeMap = new Map<number, number>(likeCounts.map(l => [l.postId, Number(l.count)]));
  const commentMap = new Map<number, number>(commentCounts.map(c => [c.postId, Number(c.count)]));
  const repostMap = new Map<number, number>(repostCounts.map(r => [r.postId, Number(r.count)]));
  const now = Date.now();

  const scored = posts.map(post => {
    const likes = Number(likeMap.get(post.id) ?? 0);
    const comments = Number(commentMap.get(post.id) ?? 0);
    const reposts = Number(repostMap.get(post.id) ?? 0);
    const rawScore = likes * 2 + comments * 3 + reposts * 5;
    const ageHours = (now - new Date(post.createdAt).getTime()) / (1000 * 60 * 60);
    const author = rankingContext.authors.get(post.authorId);
    const trust = rankingContext.trust.get(post.authorId);
    const score = calculateRankingScore({
      ageHours,
      engagementScore: rawScore,
      authorTrustScore: trust?.uti,
      visibilityMultiplier: trust?.visibilityMultiplier,
      authorReachMultiplier: author?.reachMultiplier,
      author: { isOfficialAccount: author?.isOfficialAccount, role: author?.role, tier: trust?.tier, creatorLevel: trust?.creatorLevel },
      post,
      isOfficialPost: post.isOfficialPost,
      activeBoost: rankingContext.boosts.get(post.id),
    });
    return { post, score };
  });

  scored.sort((a, b) => b.score - a.score);
  // Rank/diversify enough candidates for every page up to the requested
  // one, then slice this page out (candidate pool is already capped).
  const ranked = applyFeedDiversity(
    scored.map(s => s.post),
    limit * page,
    new Set(postIds.filter(id => rankingContext.boosts.has(id))),
  );
  const top = ranked.slice((page - 1) * limit, page * limit);
  const enriched = await enrichPosts(top, viewerId);
  const trendingResult = {
    posts: enriched,
    total: ranked.length,
    page,
    limit,
    hasMore: ranked.length > page * limit,
  };
  if (viewerId === null) {
    memSet(cacheKey, trendingResult, 60);
    await setCache(cacheKey, trendingResult, 120);
  }
  return res.json(trendingResult);
};

// Motion - creator-first video feed. Filters posts where type='video'
// or attachments contain a video MIME type / video file extension.
export const getMotion = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
  const feed = req.query.feed as string | undefined;

  let followingIds: number[] = [];
  if (viewerId) {
    const f = await db.select({ userId: followsTable.followingId })
      .from(followsTable).where(eq(followsTable.followerId, viewerId));
    followingIds = f.map(x => x.userId);
  }

  const [mutedIds, blockedSet] = viewerId !== null
    ? await Promise.all([
        PostService.getMutedUserIds(viewerId),
        import("../safety/blocks.service").then(({ getMutualBlockSet }) => getMutualBlockSet(viewerId)),
      ])
    : [[], new Set<number>()];
  const hiddenAuthorIds = [...new Set([...mutedIds, ...blockedSet])];
  const baseConds = [
    eq(postsTable.isPublished, true),
    eq(postsTable.isArchived, false),
    eq(postsTable.isDeleted, false),
    eq(postsTable.distributionLimited, false),
    // Sparks are ephemeral and governed by quick_posts, not Motion:
    // a Spark video must never surface in the Motion Studio feed.
    ne(postsTable.type, "spark"),
    visiblePostExpiryCondition(),
    postVisibilityCondition(viewerId),
    authorStandingCondition(viewerId),
    ...(hiddenAuthorIds.length > 0 ? [notInArray(postsTable.authorId, hiddenAuthorIds)] : []),
    sql`(${postsTable.type} = 'video' OR ${postsTable.attachments} ILIKE '%"mimeType":"video/%' OR ${postsTable.attachments} ~* '\\.(mp4|mov|webm|m4v|ogv)"')`,
  ];

  if (feed === "following") {
    if (!viewerId || followingIds.length === 0) {
      return res.json({ posts: [], total: 0, page, limit });
    }
    baseConds.push(inArray(postsTable.authorId, followingIds));
  }

  let candidates = await db.select(PostService.stablePostSelection).from(postsTable)
    .where(and(...baseConds))
    .orderBy(desc(postsTable.createdAt))
    .limit(limit * 3)
    .offset((page - 1) * limit);

  if (page === 1 && feed !== "following") {
    const boostedIds = await optionalRankingQuery(fetchBoostedPostIds(50), [] as number[], "motion boosted candidates");
    const missingIds = boostedIds.filter(id => !candidates.some(post => post.id === id));
    if (missingIds.length > 0) {
      const boostedPosts = await optionalRankingQuery(
        db.select(PostService.stablePostSelection).from(postsTable)
          .where(and(...baseConds, inArray(postsTable.id, missingIds))),
        [] as typeof candidates,
        "motion boosted posts",
      );
      candidates = mergeBoostedCandidates(candidates, boostedPosts);
    }
  }

  if (candidates.length === 0) return res.json({ posts: [], total: 0, page, limit });

  const postIds = candidates.map(p => p.id);
  const rankingContext = await getRankingContext(postIds, [...new Set(candidates.map(p => p.authorId))]);
  const [likeCounts, commentCounts] = await Promise.all([
    db.select({ postId: likesTable.postId, count: sql<number>`count(*)::int` })
      .from(likesTable).where(inArray(likesTable.postId, postIds)).groupBy(likesTable.postId),
    db.select({ postId: commentsTable.postId, count: sql<number>`count(*)::int` })
      .from(commentsTable).where(inArray(commentsTable.postId, postIds)).groupBy(commentsTable.postId),
  ]);
  const likeMap = new Map<number, number>(likeCounts.map(l => [l.postId, Number(l.count)]));
  const commentMap = new Map<number, number>(commentCounts.map(c => [c.postId, Number(c.count)]));
  const now = Date.now();

  const scored = candidates.map(post => {
    const likes = Number(likeMap.get(post.id) ?? 0);
    const comments = Number(commentMap.get(post.id) ?? 0);
    const ageHours = (now - new Date(post.createdAt).getTime()) / 3_600_000;
    const author = rankingContext.authors.get(post.authorId);
    const trust = rankingContext.trust.get(post.authorId);
    const score = calculateRankingScore({
      ageHours,
      engagementScore: likes * 2 + comments * 3,
      relevanceScore: feed === "trending" ? 1.1 : 1,
      authorTrustScore: trust?.uti,
      visibilityMultiplier: trust?.visibilityMultiplier,
      authorReachMultiplier: author?.reachMultiplier,
      author: { isOfficialAccount: author?.isOfficialAccount, role: author?.role, tier: trust?.tier, creatorLevel: trust?.creatorLevel },
      post,
      isOfficialPost: post.isOfficialPost,
      activeBoost: rankingContext.boosts.get(post.id),
    });
    return { post, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const top = feed === "following"
    ? scored.slice(0, limit).map(s => s.post)
    : applyFeedDiversity(
        scored.map(s => s.post),
        limit,
        new Set(postIds.filter(id => rankingContext.boosts.has(id))),
      );
  const enriched = await enrichPosts(top, viewerId);
  return res.json({ posts: enriched, total: enriched.length, page, limit });
};
