import { db } from "@workspace/db";
import {
  postsTable,
  likesTable,
  commentsTable,
  commentLikesTable,
  followsTable,
  groupMembersTable,
  notificationsTable,
  topicsTable,
  postTopicsTable,
  postSharesTable,
  repostsTable,
  savedPostsTable,
  postViewsTable,
  creatorTipsTable,
  paidPostAccessTable,
  writingActivityTable,
  mutedUsersTable,
  usersTable,
  userTrustScoresTable,
  postTrustScoresTable,
  topicFollowsTable,
} from "@workspace/db/schema";
import { eq, and, desc, inArray, sql, notInArray, gt, gte, lte, isNull, or, ne } from "drizzle-orm";
import { getUserWithCounts, getUsersWithCounts, enrichPost, enrichPosts } from "../profiles/profile.service";
import { resolveTrustBadges } from "../trust/trustVisibility";
import { sanitizeRichText, sanitizePlain, sanitizedPostFields } from "../../lib/sanitize";
import { notify } from "../notifications/notification.service";
import { calculateRankingScore } from "./ranking.service";
import { fetchActiveBoostMap, fetchBoostedPostIds } from "../boost/activeBoosts";
import { mergeBoostedCandidates } from "../boost/boost.logic";
import { logger } from "../../lib/logger";
import { SPARK_LIFETIME_MS, visiblePostExpiryCondition } from "./postExpiry";
import { accessiblePostCondition, authorStandingCondition, notArchivedGroupCondition, postVisibilityCondition, type SparkVisibility } from "./postVisibility";
import { applyFeedDiversity } from "./feedDiversity";
import { recomputeSeriesPostCounts } from "../series/seriesCount";
import { dispatchWebhook } from "../distribution/webhooks.service";
import {
  isReactionType,
  nextReactionAction,
  summarizeReactionCounts,
  type ReactionType,
} from "./reactions";

async function getBlockedUserIds(viewerId: number | null): Promise<number[]> {
  if (!viewerId) return [];
  // Both directions: an author who blocked the viewer is as hidden as
  // one the viewer blocked.
  const { getMutualBlockSet } = await import("../safety/blocks.service");
  return [...await getMutualBlockSet(viewerId)];
}

export async function getMutedUserIds(viewerId: number | null): Promise<number[]> {
  if (!viewerId) return [];
  const rows = await db
    .select({ mutedId: mutedUsersTable.mutedId })
    .from(mutedUsersTable)
    .where(eq(mutedUsersTable.muterId, viewerId));
  return rows.map((row) => row.mutedId);
}

export { enrichPost, enrichPosts };

// Keep feed reads compatible with deployments that have the baseline posts
// schema while optional post metadata migrations are rolled out separately.
export const stablePostSelection = {
  id: postsTable.id,
  authorId: postsTable.authorId,
  title: postsTable.title,
  titleA: postsTable.titleA,
  titleB: postsTable.titleB,
  titleAClicks: postsTable.titleAClicks,
  titleBClicks: postsTable.titleBClicks,
  abSelectedTitle: postsTable.abSelectedTitle,
  abLockedAt: postsTable.abLockedAt,
  content: postsTable.content,
  excerpt: postsTable.excerpt,
  type: postsTable.type,
  visibility: postsTable.visibility,
  sparkBackground: postsTable.sparkBackground,
  imageUrl: postsTable.imageUrl,
  attachments: postsTable.attachments,
  tags: postsTable.tags,
  isPublished: postsTable.isPublished,
  commentsEnabled: postsTable.commentsEnabled,
  likesEnabled: postsTable.likesEnabled,
  repostsEnabled: postsTable.repostsEnabled,
  sharingEnabled: postsTable.sharingEnabled,
  isSponsored: postsTable.isSponsored,
  sponsorName: postsTable.sponsorName,
  sponsorLogoUrl: postsTable.sponsorLogoUrl,
  sponsorUrl: postsTable.sponsorUrl,
  isOfficialPost: postsTable.isOfficialPost,
  scheduledAt: postsTable.scheduledAt,
  expiresAt: postsTable.expiresAt,
  isHighlight: postsTable.isHighlight,
  contentWarning: postsTable.contentWarning,
  contentTags: postsTable.contentTags,
  aiTextScore: postsTable.aiTextScore,
  fingerprint: postsTable.fingerprint,
  seriesId: postsTable.seriesId,
  seriesOrder: postsTable.seriesOrder,
  groupId: postsTable.groupId,
  editedCount: postsTable.editedCount,
  isDeleted: postsTable.isDeleted,
  deletedAt: postsTable.deletedAt,
  isArchived: postsTable.isArchived,
  archiveType: postsTable.archiveType,
  createdAt: postsTable.createdAt,
  updatedAt: postsTable.updatedAt,
};

async function optionalQuery<T>(query: PromiseLike<T>, fallback: T): Promise<T> {
  try {
    return await query;
  } catch (err) {
    logger.warn({ err }, "Optional feed ranking query unavailable");
    return fallback;
  }
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#/, "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
}

export function extractHashtags(content: string): string[] {
  const matches = content.match(/(^|\s)#([a-zA-Z0-9_-]{1,40})/g) ?? [];
  return [...new Set(matches.map(match => normalizeTag(match.replace(/^\s*#?/, ""))).filter(Boolean))];
}

function mergeTags(explicitTags: string[] | undefined, content: string): string[] {
  const explicit = (explicitTags ?? []).map(normalizeTag).filter(Boolean);
  return [...new Set([...explicit, ...extractHashtags(content)])].slice(0, 12);
}

/** Exact topic postCount from post_topics links, never increment/decrement drift. */
export async function recomputeTopicCounts(slugs: string[]) {
  await Promise.all([...new Set(slugs.map(normalizeTag).filter(Boolean))].map(async (slug) => {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(postTopicsTable)
      .where(sql`${postTopicsTable.topicId} = (SELECT id FROM ${topicsTable} WHERE slug = ${slug})`);
    await db.update(topicsTable).set({ postCount: count ?? 0 }).where(eq(topicsTable.slug, slug));
  }));
}

export async function linkPostTopics(postId: number, tags: string[]) {
  for (const tag of tags) {
    const slug = normalizeTag(tag);
    if (!slug) continue;
    const name = slug.split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
    await db.insert(topicsTable).values({ name, slug, description: `Posts tagged #${slug}`, iconName: "hash" }).onConflictDoNothing();
    const [topic] = await db.select().from(topicsTable).where(eq(topicsTable.slug, slug)).limit(1);
    if (!topic) continue;
    await db.insert(postTopicsTable).values({ postId, topicId: topic.id }).onConflictDoNothing();
  }

  await recomputeTopicCounts(tags);
}

function engagementOf(post: typeof postsTable.$inferSelect): number {
  const p = post as unknown as Record<string, unknown>;
  const n = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : 0);
  return n("likeCount") + n("commentCount") * 2 + n("shareCount") * 3 + Math.floor(n("viewCount") / 20);
}

function getFeedReason(post: typeof postsTable.$inferSelect, followingIds: number[]): string {
  if (followingIds.includes(post.authorId)) return "following_creator";
  const ageMs = Date.now() - new Date(post.createdAt).getTime();
  const ageHours = ageMs / (1000 * 60 * 60);
  // Trending is part of the feed algorithm: a post earns the trending
  // reason from real engagement velocity, never from age alone.
  const engagement = engagementOf(post);
  const velocity = engagement / Math.max(ageHours, 1);
  let topic: string | undefined;
  try {
    const tags = JSON.parse(post.tags || "[]") as string[];
    if (tags.length > 0) topic = tags[0];
  } catch {}
  if (ageHours < 48 && engagement >= 10 && velocity >= 1) {
    return topic ? `trending_in_topic_${topic}` : "trending_now";
  }
  if (ageHours < 24 && engagement >= 5) return "rising_fast";
  if (topic && engagement >= 5) return `popular_in_topic_${topic}`;
  if (ageHours < 72 && engagement >= 5) return "popular_this_week";
  return "similar_interests";
}

function getFeedReasonDetails(post: typeof postsTable.$inferSelect, followingIds: number[]): string | undefined {
  const raw = getFeedReason(post, followingIds);
  if (raw === "trending_now") return "Trending now, lots of people are engaging with this post.";
  if (raw.startsWith("trending_in_topic_")) {
    const topic = raw.replace("trending_in_topic_", "");
    return `Trending in #${topic}, lots of people are engaging with this post.`;
  }
  if (raw.startsWith("popular_in_topic_")) {
    const topic = raw.replace("popular_in_topic_", "");
    return `Popular among readers interested in #${topic}`;
  }
  if (raw === "rising_fast") return "Rising fast, engagement is picking up quickly.";
  return undefined;
}

function normalizeFeedReason(raw: string): string {
  if (raw.startsWith("trending_in_topic_")) return `trending_in_topic`;
  if (raw.startsWith("popular_in_topic_")) return `popular_in_topic`;
  return raw;
}

export async function listPosts(
  viewerId: number | null,
  options: { type?: string; feed?: string; page: number; limit: number }
) {
  const { type, feed } = options;
  // Defensive pagination bounds: negative/huge values previously reached
  // LIMIT/OFFSET and 500'd or dumped unbounded candidate sets.
  const page = Number.isFinite(options.page) ? Math.min(10_000, Math.max(1, Math.floor(options.page))) : 1;
  const limit = Number.isFinite(options.limit) ? Math.min(50, Math.max(1, Math.floor(options.limit))) : 20;

  let followingIds: number[] = [];
  let memberGroupIds: number[] = [];
  if (viewerId) {
    const [following, memberships] = await Promise.all([
      db.select({ userId: followsTable.followingId })
        .from(followsTable)
        .where(eq(followsTable.followerId, viewerId)),
      db.select({ groupId: groupMembersTable.groupId })
        .from(groupMembersTable)
        .where(and(
          eq(groupMembersTable.userId, viewerId),
          inArray(groupMembersTable.status, ["active", "muted"]),
        )),
    ]);
    followingIds = following.map(f => f.userId);
    memberGroupIds = memberships.map(membership => membership.groupId);
  }

  const blockedIds = await getBlockedUserIds(viewerId);
  const mutedIds = await getMutedUserIds(viewerId);
  const hiddenAuthorIds = [...new Set([...blockedIds, ...mutedIds])];

  const conds = [
    eq(postsTable.isPublished, true),
    eq(postsTable.isArchived, false),
    visiblePostExpiryCondition(),
    postVisibilityCondition(viewerId),
    notArchivedGroupCondition(),
    authorStandingCondition(viewerId),
    eq(postsTable.distributionLimited, false),
  ];
  if (feed === "following" && viewerId) {
    const followingFiltered = followingIds.filter(id => !hiddenAuthorIds.includes(id));
    const followingFeedConditions = [
      ...(followingFiltered.length > 0 ? [
        inArray(postsTable.authorId, followingFiltered),
        inArray(postsTable.id, db.select({ postId: repostsTable.postId })
          .from(repostsTable)
          .where(inArray(repostsTable.userId, followingFiltered))),
      ] : []),
      ...(memberGroupIds.length > 0 ? [inArray(postsTable.groupId, memberGroupIds)] : []),
    ];
    if (followingFeedConditions.length === 0) return { posts: [], total: 0, page, limit };
    conds.push(or(...followingFeedConditions)!);
  }
  if (type) conds.push(eq(postsTable.type, type));
  else conds.push(ne(postsTable.type, "spark"));
  if (hiddenAuthorIds.length > 0) conds.push(notInArray(postsTable.authorId, hiddenAuthorIds));

  // Pull a wider candidate set for multi-signal re-ranking.
  let candidates = await db.select(stablePostSelection).from(postsTable).where(and(
    ...conds,
    eq(postsTable.isDeleted, false),
  ))
    .orderBy(desc(postsTable.createdAt)).limit(limit * 6).offset((page - 1) * limit);

  // A paid boost on an older post must still reach ranking on page 1
  // (the following feed keeps its following-only semantics).
  if (page === 1 && feed !== "following") {
    const boostedIds = await optionalQuery(fetchBoostedPostIds(50), [] as number[]);
    const missingIds = boostedIds.filter(id => !candidates.some(post => post.id === id));
    if (missingIds.length > 0) {
      const boostedPosts = await optionalQuery(
        db.select(stablePostSelection).from(postsTable).where(and(
          ...conds,
          eq(postsTable.isDeleted, false),
          inArray(postsTable.id, missingIds),
        )),
        [] as typeof candidates,
      );
      candidates = mergeBoostedCandidates(candidates, boostedPosts);
    }
  }

  let ranked = candidates;
  if (candidates.length > 0) {
    const candidateIds = candidates.map((p) => p.id);
    const authorIds = [...new Set(candidates.map((p) => p.authorId))];
    const now = new Date();

    type FeedAuthorRow = {
      id: number;
      reachMultiplier: number | null;
      visibilityPenalty: number | null;
      isOfficialAccount: boolean | null;
      role: string | null;
    };
    type FeedAuthorTrustRow = {
      userId: number;
      uti: number | null;
      visibilityMultiplier: number | null;
      tier: string | null;
      creatorLevel: string | null;
    };
    type FeedPostTrustRow = {
      postId: number;
      retentionScore: number | null;
      saveRate: number | null;
      deepEngagementRate: number | null;
      cisScore: number | null;
    };
    type FeedTopicRow = { topicId: number };

    const [authorRows, authorTrustRows, postTrustRows, activeBoosts, viewerTopics] = await Promise.all([
      optionalQuery(
        db.select({ id: usersTable.id, reachMultiplier: usersTable.reachMultiplier, visibilityPenalty: usersTable.visibilityPenalty, isOfficialAccount: usersTable.isOfficialAccount, role: usersTable.role })
          .from(usersTable).where(inArray(usersTable.id, authorIds)),
        [] as FeedAuthorRow[],
      ),
      optionalQuery(
        db.select({ userId: userTrustScoresTable.userId, uti: userTrustScoresTable.uti, visibilityMultiplier: userTrustScoresTable.visibilityMultiplier, tier: userTrustScoresTable.tier, creatorLevel: userTrustScoresTable.creatorLevel })
          .from(userTrustScoresTable).where(inArray(userTrustScoresTable.userId, authorIds)),
        [] as FeedAuthorTrustRow[],
      ),
      optionalQuery(
        db.select({ postId: postTrustScoresTable.postId, retentionScore: postTrustScoresTable.retentionScore, saveRate: postTrustScoresTable.saveRate, deepEngagementRate: postTrustScoresTable.deepEngagementRate, cisScore: postTrustScoresTable.cisScore })
          .from(postTrustScoresTable).where(inArray(postTrustScoresTable.postId, candidateIds)),
        [] as FeedPostTrustRow[],
      ),
      optionalQuery(fetchActiveBoostMap(candidateIds, now), new Map()),
      viewerId
        ? optionalQuery(
            db.select({ topicId: topicFollowsTable.topicId }).from(topicFollowsTable).where(eq(topicFollowsTable.userId, viewerId)),
            [] as FeedTopicRow[],
          )
        : Promise.resolve([] as FeedTopicRow[]),
    ]);

    let postTopicLinks: Array<{ postId: number; topicId: number }> = [];
    try {
      postTopicLinks = candidateIds.length > 0
        ? await db.select({ postId: postTopicsTable.postId, topicId: postTopicsTable.topicId })
            .from(postTopicsTable).where(inArray(postTopicsTable.postId, candidateIds))
        : [];
    } catch (err) {
      logger.warn({ err }, "Optional post topic signals unavailable; continuing without topic affinity");
    }

    const boostByPost = activeBoosts;
    const authorById = new Map(authorRows.map((a) => [a.id as number, a]));
    const reachByAuthor = new Map<number, number>(authorRows.map((a) => [a.id as number, Number(a.reachMultiplier ?? 1)]));
    const penaltyByAuthor = new Map<number, number>(authorRows.map((a) => [a.id as number, Number(a.visibilityPenalty ?? 0)]));
    const trustByAuthor = new Map<number, { uti: number; visibilityMultiplier: number; tier: string | null; creatorLevel: string | null }>(
      authorTrustRows.map((t) => [t.userId as number, { uti: Number(t.uti ?? 50), visibilityMultiplier: Number(t.visibilityMultiplier ?? 1), tier: t.tier, creatorLevel: t.creatorLevel }])
    );
    type PostTrustEntry = { postId: number; retentionScore: number | null; saveRate: number | null; deepEngagementRate: number | null; cisScore: number | null };
    const trustByPost = new Map<number, PostTrustEntry>(
      postTrustRows.map((t) => [t.postId as number, {
        postId: t.postId as number,
        retentionScore: t.retentionScore as number | null,
        saveRate: t.saveRate as number | null,
        deepEngagementRate: t.deepEngagementRate as number | null,
        cisScore: t.cisScore as number | null,
      }])
    );
    const viewerTopicSet = new Set(viewerTopics.map((t) => t.topicId));
    const topicsByPost = new Map<number, Set<number>>();
    for (const link of postTopicLinks) {
      const s = topicsByPost.get(link.postId) ?? new Set<number>();
      s.add(link.topicId);
      topicsByPost.set(link.postId, s);
    }

    const score = (p: typeof postsTable.$inferSelect): number => {
      const ageHours = (now.getTime() - new Date(p.createdAt).getTime()) / 3_600_000;
      const at = trustByAuthor.get(p.authorId);
      const author = authorById.get(p.authorId);
      const reachMult = Number(reachByAuthor.get(p.authorId) ?? 1);
      // Post quality signals from trust engine
      const pt = trustByPost.get(p.id);
      const retentionBoost = 1 + Math.min(Number(pt?.retentionScore ?? 0) / 100, 1) * 0.3;
      const saveBoost = 1 + Math.min(Number(pt?.saveRate ?? 0), 1) * 0.25;
      const deepEngagementBoost = 1 + Math.min(Number(pt?.deepEngagementRate ?? 0), 1) * 0.2;
      const cisBoost = 1 + Math.min(Number(pt?.cisScore ?? 0) / 100, 1) * 0.15;
      // Topic affinity: how many of viewer's followed topics match this post's topics
      const postTopics = topicsByPost.get(p.id) ?? new Set<number>();
      const topicOverlap = postTopics.size > 0
        ? [...postTopics].filter((tid) => viewerTopicSet.has(tid)).length / postTopics.size
        : 0;
      const topicAffinityBoost = 1 + topicOverlap * 0.5;
      // Following creator bonus
      const followingBonus = followingIds.includes(p.authorId) ? 1.3 : 1.0;
      const memberGroupBonus = p.groupId != null && memberGroupIds.includes(p.groupId) ? 1.25 : 1.0;
      // Diversity: penalise posts from same author to avoid flooding
      // Official post soft boost (20-30% range based on priority)
      const officialBoost = (p as { isOfficialPost?: boolean | null }).isOfficialPost
        ? 1.2 + Math.min(((p as { officialPostPriority?: number | null }).officialPostPriority ?? 0) / 10, 0.1)
        : 1.0;
      const activeBoost = boostByPost.get(p.id);
      return calculateRankingScore({
        ageHours,
        engagementScore: 0,
        relevanceScore: followingBonus * topicAffinityBoost * memberGroupBonus,
        authorTrustScore: at?.uti,
        visibilityMultiplier: at?.visibilityMultiplier,
        authorReachMultiplier: reachMult,
        author: {
          isOfficialAccount: author?.isOfficialAccount,
          role: author?.role,
          tier: at?.tier,
          creatorLevel: at?.creatorLevel,
        },
        post: p,
        isOfficialPost: (p as { isOfficialPost?: boolean | null }).isOfficialPost,
        postQualityMultiplier: retentionBoost * saveBoost * deepEngagementBoost * cisBoost * officialBoost,
        activeBoost,
      });
    };

    // Sort by composite score
    const scored = candidates.map((p) => ({ p, s: score(p as typeof postsTable.$inferSelect) }));
    scored.sort((a, b) => b.s - a.s);

    // Diversity with a HARD boost cap (see feedDiversity): boosted
    // overflow is dropped, never refilled into the page.
    ranked = applyFeedDiversity(
      scored.map(({ p }) => p),
      limit,
      new Set(candidateIds.filter((id) => boostByPost.has(id))),
      { groupCap: 2 },
    );
  }
  const sliced = ranked;

  const enrichedPosts = await enrichPosts(sliced, viewerId);
  const enriched = sliced.map((p, i) => {
    if (p.groupId != null && memberGroupIds.includes(p.groupId)) {
      return {
        ...enrichedPosts[i],
        reason: "from_your_group",
        reasonLabel: "From your group",
        reasonDetails: "From your group",
      };
    }
    const rawReason = getFeedReason(p as typeof postsTable.$inferSelect, followingIds);
    const reasonDetails = getFeedReasonDetails(p as typeof postsTable.$inferSelect, followingIds);
    return {
      ...enrichedPosts[i],
      reason: normalizeFeedReason(rawReason),
      ...(reasonDetails ? { reasonDetails } : {}),
    };
  });
  if (feed === "following" && viewerId && enriched.length > 0) {
    const followingIdsVisible = followingIds.filter(id => !hiddenAuthorIds.includes(id));
    const repostRows = await db.select({
      postId: repostsTable.postId,
      createdAt: repostsTable.createdAt,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi,
      userId: usersTable.id,
    }).from(repostsTable)
      .innerJoin(usersTable, eq(usersTable.id, repostsTable.userId))
      .where(and(
        inArray(repostsTable.postId, enriched.map(post => post.id)),
        inArray(repostsTable.userId, followingIdsVisible),
      ))
      .orderBy(desc(repostsTable.createdAt));
    const repostedByPost = new Map<number, (typeof repostRows)[number]>();
    for (const row of repostRows) {
      if (!repostedByPost.has(row.postId)) repostedByPost.set(row.postId, row);
    }
    for (const post of enriched) {
      const reposter = repostedByPost.get(post.id);
      if (reposter) {
        Object.assign(post, {
          repostedBy: {
            id: reposter.userId,
            username: reposter.username,
            displayName: reposter.displayName,
            avatarUrl: reposter.avatarUrl,
            isAi: reposter.isAi === true,
          },
        });
      }
    }
  }
  return { posts: enriched, total: enriched.length, page, limit };
}

export interface PostAttachment {
  url: string;
  mimeType: string;
  filename?: string;
  sizeBytes?: number;
}

function sanitizeAttachments(input: unknown): PostAttachment[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .map((a) => ({
      url: typeof a.url === "string" ? a.url.slice(0, 500) : "",
      mimeType: typeof a.mimeType === "string" ? a.mimeType.slice(0, 180) : "application/octet-stream",
      filename: typeof a.filename === "string" ? a.filename.slice(0, 200) : undefined,
      sizeBytes: typeof a.sizeBytes === "number" ? a.sizeBytes : undefined,
    }))
    .filter((a) => a.url.length > 0)
    .slice(0, 20);
}

export async function createPost(
  authorId: number,
  data: {
    title?: string;
    titleA?: string;
    titleB?: string;
    content: string;
    excerpt?: string;
    type: string;
    visibility?: SparkVisibility;
    sparkBackground?: string | null;
    imageUrl?: string;
    externalUrl?: string | null;
    attachments?: PostAttachment[];
    tags?: string[];
    isPublished?: boolean;
    groupId?: number;
    seriesId?: number;
    quotedPostId?: number;
    scheduledAt?: string;
    contentWarning?: string | null;
    contentTags?: string[];
    isOfficialPost?: boolean;
  }
) {
  const isSpark = data.type === "spark";
  const isPublished = data.isPublished ?? true;
  const rawContent = isSpark
    ? sanitizePlain(data.content).slice(0, 280)
    : data.content;
  const cleanContent = isSpark ? rawContent : sanitizeRichText(rawContent);
  const tags = mergeTags(data.tags, cleanContent);
  const cwTags = Array.isArray(data.contentTags)
    ? data.contentTags.filter((t) => typeof t === "string").slice(0, 12)
    : [];
  const { aiTextScore } = await import("../safety/aiText.service");
  const score = data.isOfficialPost ? 0 : aiTextScore(cleanContent);

  let quotedPost: { id: number; authorId: number } | undefined;
  if (data.quotedPostId) {
    // A quote embeds the quoted post's content for the quoter's whole
    // audience, so the quoted post must be published and visible to the
    // quoter. Drafts, private/followers Sparks, private-group and
    // private-profile posts cannot be quoted into public view.
    const [quotedPostRow] = await db
      .select({ id: postsTable.id, authorId: postsTable.authorId })
      .from(postsTable)
      .where(and(
        eq(postsTable.id, data.quotedPostId),
        eq(postsTable.isPublished, true),
        accessiblePostCondition(authorId),
      ))
      .limit(1);
    quotedPost = quotedPostRow;
    if (!quotedPost) {
      const error = new Error("Quoted post not found") as Error & { code?: string; status?: number };
      error.code = "QUOTED_POST_NOT_FOUND";
      error.status = 404;
      throw error;
    }
  }

  const [post] = await db
    .insert(postsTable)
    .values({
      authorId,
      title: data.title ? sanitizePlain(data.title).slice(0, 180) : null,
      titleA: data.titleA ? sanitizePlain(data.titleA).slice(0, 180) : null,
      titleB: data.titleB ? sanitizePlain(data.titleB).slice(0, 180) : null,
      content: cleanContent,
      excerpt: data.excerpt ? sanitizePlain(data.excerpt).slice(0, 500) : null,
      type: data.type,
      visibility: isSpark ? data.visibility ?? "public" : "public",
      sparkBackground: isSpark ? data.sparkBackground ?? null : null,
      imageUrl: data.imageUrl || null,
      externalUrl: data.externalUrl || null,
      attachments: JSON.stringify(sanitizeAttachments(data.attachments)),
      tags: JSON.stringify(tags),
      isPublished,
      groupId: data.groupId || null,
      seriesId: data.seriesId || null,
      quotedPostId: quotedPost?.id ?? null,
      scheduledAt: data.scheduledAt ? new Date(data.scheduledAt) : null,
      // Sparks expire after one day; legacy Sparks are bounded by createdAt in feed filters.
      isHighlight: isSpark,
      expiresAt: isSpark && isPublished ? new Date(Date.now() + SPARK_LIFETIME_MS) : null,
      contentWarning: data.contentWarning ? sanitizePlain(data.contentWarning).slice(0, 80) : null,
      contentTags: JSON.stringify(cwTags),
      aiTextScore: score,
    })
    .returning();
  // Keep series.post_count derived from actual assignments (creating a
  // post directly into a series previously never incremented it).
  if (post.seriesId) {
    await recomputeSeriesPostCounts([post.seriesId]);
    if (post.isPublished && !post.scheduledAt) {
      const { notifySeriesFollowers } = await import("../series/seriesNotify");
      void notifySeriesFollowers(post.seriesId, post.id);
    }
  }
  await linkPostTopics(post.id, tags);
  // Creator webhook: only once the post is actually live, so a future
  // scheduled post fires from the scheduled publish path instead.
  if (post.isPublished && (!post.scheduledAt || post.scheduledAt <= new Date())) {
    void dispatchWebhook({
      userId: authorId,
      event: "post.published",
      data: { postId: post.id, authorId, title: post.title, type: post.type, url: `/post/${post.id}` },
    });
  }
  // Index fingerprint best-effort
  if (post.isPublished) {
    const { indexPostFingerprint } = await import("../safety/originality.service");
    indexPostFingerprint(post.id, cleanContent).catch(() => {});
    const { checkPostMilestones } = await import("../achievements/achievement.service");
    void checkPostMilestones(authorId);
    const { recordWrite } = await import("../discovery/writingStreaks.service");
    void recordWrite(authorId, post.id);
  }
  // Non-blocking rule engine evaluation
  import("../safety/ruleEngine.service")
    .then((m) => m.evaluateRules(authorId, "post_rate"))
    .catch(() => {});
  // Process @mentions: insert into mentions table + notify
  import("../mentions/mentions.routes")
    .then((m) => m.processMentions(post.id, cleanContent, authorId))
    .catch(() => {});

  if (quotedPost && quotedPost.authorId !== authorId) {
    const actor = await getUserWithCounts(authorId, null);
    void notify({
      userId: quotedPost.authorId,
      actorId: authorId,
      type: "quote",
      title: `${actor?.displayName || actor?.username || "Someone"} quoted your post`,
      message: `${actor?.displayName || actor?.username || "Someone"} quoted your post`,
      postId: post.id,
      url: `/post/${post.id}`,
    });
  }

  // Fire-and-forget: extract hashtags from title + content and upsert into topicsTable
  (async () => {
    try {
      const titleText = data.title ?? "";
      const combined = `${titleText} ${cleanContent}`;
      const hashtagRegex = /#([a-zA-Z0-9_]{2,50})/g;
      const found = new Set<string>();
      for (const m of combined.matchAll(hashtagRegex)) {
        found.add(m[1].toLowerCase());
      }
      // Link + exact recompute (the old +1 increment double-counted
      // hashtags already linked from merged tags and drifted on edit/delete).
      await linkPostTopics(post.id, [...found].filter((tag) => tag.length >= 2));
    } catch { /* never block post creation */ }
  })();

  return enrichPost(post, authorId);
}

export async function getPostById(id: number, viewerId: number | null) {
  const [post] = await db.select(stablePostSelection).from(postsTable).where(and(
    eq(postsTable.id, id),
    eq(postsTable.isDeleted, false),
    eq(postsTable.isArchived, false),
    or(
      eq(postsTable.isPublished, true),
      viewerId != null
        ? eq(postsTable.authorId, viewerId)
        : sql`false`,
    ),
    visiblePostExpiryCondition(),
    postVisibilityCondition(viewerId),
    authorStandingCondition(viewerId),
  ));
  if (!post) return null;
  return enrichPost(post as typeof postsTable.$inferSelect, viewerId);
}

export async function updatePost(id: number, authorId: number, data: Record<string, unknown>) {
  const [post] = await db.select().from(postsTable).where(and(
    eq(postsTable.id, id),
    eq(postsTable.isDeleted, false),
  ));
  if (!post) return null;
  if (post.authorId !== authorId) throw new Error("Forbidden");
  if (data.visibility !== undefined && post.type !== "spark") throw new Error("Visibility can only be changed for Sparks");

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (data.title !== undefined) updates.title = data.title ? sanitizePlain(String(data.title)).slice(0, 180) : null;
  if (data.titleA !== undefined) updates.titleA = data.titleA ? sanitizePlain(String(data.titleA)).slice(0, 180) : null;
  if (data.titleB !== undefined) updates.titleB = data.titleB ? sanitizePlain(String(data.titleB)).slice(0, 180) : null;
  if (data.content !== undefined) {
    updates.content = post.type === "spark"
      ? sanitizePlain(String(data.content)).slice(0, 280)
      : sanitizeRichText(String(data.content));
  }
  if (data.excerpt !== undefined) updates.excerpt = data.excerpt ? sanitizePlain(String(data.excerpt)).slice(0, 500) : null;
  if (data.imageUrl !== undefined) updates.imageUrl = data.imageUrl;
  if (data.externalUrl !== undefined) updates.externalUrl = data.externalUrl;
  if (data.attachments !== undefined) updates.attachments = JSON.stringify(sanitizeAttachments(data.attachments));
  if (data.tags !== undefined || data.content !== undefined) {
    const nextContent = typeof data.content === "string" ? data.content : post.content;
    const nextTags = mergeTags(Array.isArray(data.tags) ? data.tags as string[] : JSON.parse(post.tags || "[]"), nextContent);
    updates.tags = JSON.stringify(nextTags);
  }
  if (data.contentWarning !== undefined) {
    updates.contentWarning = data.contentWarning ? sanitizePlain(String(data.contentWarning)).slice(0, 80) : null;
  }
  if (data.contentTags !== undefined && Array.isArray(data.contentTags)) {
    updates.contentTags = JSON.stringify((data.contentTags as unknown[]).filter((t) => typeof t === "string").slice(0, 12));
  }
  if (data.content !== undefined) {
    const { aiTextScore } = await import("../safety/aiText.service");
    updates.aiTextScore = aiTextScore(String(updates.content ?? post.content));
  }
  if (data.isPublished !== undefined) updates.isPublished = data.isPublished;
  if (post.moderationHiddenAt) updates.isPublished = false;
  if (updates.isPublished === true && !post.isPublished) {
    // Publishing a draft/scheduled row: re-sanitise the stored fields in
    // the same update, so markup saved before the sanitiser (or through
    // a bypass) cannot go live untouched.
    const clean = sanitizedPostFields({
      type: post.type,
      title: (updates.title as string | null | undefined) ?? post.title,
      content: (updates.content as string | undefined) ?? post.content,
      excerpt: (updates.excerpt as string | null | undefined) ?? post.excerpt,
    });
    updates.title = clean.title;
    updates.content = clean.content;
    updates.excerpt = clean.excerpt;
  }
  if (data.visibility !== undefined) updates.visibility = data.visibility;
  if (data.sparkBackground !== undefined && post.type === "spark") updates.sparkBackground = data.sparkBackground;

  const contentFields = [
    "title", "content", "excerpt", "imageUrl", "externalUrl", "attachments",
    "tags", "contentWarning", "contentTags",
  ] as const;
  const hasContentChange = contentFields.some((field) =>
    Object.hasOwn(updates, field) && !Object.is(updates[field], post[field]),
  );
  if (hasContentChange) {
    updates.editedCount = sql`${postsTable.editedCount} + 1`;
    // Keep the version snapshot tied to an actual content change.
    try {
      const { postVersionsTable } = await import("@workspace/db/schema");
      await db.insert(postVersionsTable).values({
        postId: post.id,
        editorId: authorId,
        title: post.title,
        content: post.content,
        excerpt: post.excerpt,
        changeReason: typeof data.changeReason === "string" ? data.changeReason : null,
      });
    } catch {
      /* non-fatal: versioning shouldn't block edits */
    }
  }

  const [updated] = await db.update(postsTable).set(updates).where(eq(postsTable.id, id)).returning();
  if (updates.tags) {
    const previousTags = JSON.parse(post.tags || "[]") as string[];
    await db.delete(postTopicsTable).where(eq(postTopicsTable.postId, id));
    await linkPostTopics(id, JSON.parse(String(updates.tags)));
    await recomputeTopicCounts(previousTags);
  }
  // Creator webhook: publishing a draft is post.published, editing an
  // already live post is post.updated. Draft edits stay private.
  if (updated.isPublished && (!updated.scheduledAt || updated.scheduledAt <= new Date())) {
    void dispatchWebhook({
      userId: authorId,
      event: post.isPublished ? "post.updated" : "post.published",
      data: { postId: updated.id, authorId, title: updated.title, type: updated.type, url: `/post/${updated.id}` },
    });
  }
  return enrichPost(updated, authorId);
}

type PostDeleteExecutor = Pick<typeof db, "select" | "update" | "delete">;

async function removePostRows(executor: PostDeleteExecutor, postIds: number[]) {
  if (postIds.length === 0) return;

  const doomed = await executor.select({ id: postsTable.id, seriesId: postsTable.seriesId })
    .from(postsTable)
    .where(inArray(postsTable.id, postIds))
    .for("update");
  const affectedSeriesIds = doomed.map((row) => row.seriesId);

  await executor.update(postsTable).set({ quotedPostId: null })
    .where(inArray(postsTable.quotedPostId, postIds));

  const comments = await executor.select({ id: commentsTable.id })
    .from(commentsTable)
    .where(inArray(commentsTable.postId, postIds));
  const commentIds = comments.map(({ id }) => id);
  if (commentIds.length > 0) {
    await executor.delete(commentLikesTable).where(inArray(commentLikesTable.commentId, commentIds));
    await executor.delete(commentsTable).where(inArray(commentsTable.id, commentIds));
  }

  await executor.delete(likesTable).where(inArray(likesTable.postId, postIds));
  await executor.delete(postSharesTable).where(inArray(postSharesTable.postId, postIds));
  await executor.delete(repostsTable).where(inArray(repostsTable.postId, postIds));
  await executor.delete(savedPostsTable).where(inArray(savedPostsTable.postId, postIds));
  const topicLinks = await executor.select({ topicId: postTopicsTable.topicId })
    .from(postTopicsTable).where(inArray(postTopicsTable.postId, postIds));
  await executor.delete(postTopicsTable).where(inArray(postTopicsTable.postId, postIds));
  if (topicLinks.length > 0) {
    const topicIds = [...new Set(topicLinks.map((row) => row.topicId))];
    for (const topicId of topicIds) {
      const [{ count }] = await executor
        .select({ count: sql<number>`count(*)::int` })
        .from(postTopicsTable)
        .where(eq(postTopicsTable.topicId, topicId));
      await executor.update(topicsTable).set({ postCount: count ?? 0 }).where(eq(topicsTable.id, topicId));
    }
  }
  await executor.delete(postViewsTable).where(inArray(postViewsTable.postId, postIds));
  await executor.delete(postTrustScoresTable).where(inArray(postTrustScoresTable.postId, postIds));
  await executor.delete(paidPostAccessTable).where(inArray(paidPostAccessTable.postId, postIds));
  await executor.delete(writingActivityTable).where(inArray(writingActivityTable.postId, postIds));
  await executor.update(creatorTipsTable).set({ postId: null })
    .where(inArray(creatorTipsTable.postId, postIds));
  await executor.delete(notificationsTable).where(inArray(notificationsTable.postId, postIds));
  await executor.delete(postsTable).where(inArray(postsTable.id, postIds));
  // Deleting a series part must not leave post_count counting it.
  await recomputeSeriesPostCounts(affectedSeriesIds, executor as never);
}

export async function deletePostsPermanently(postIds: number[], executor?: PostDeleteExecutor) {
  if (executor) return removePostRows(executor, postIds);
  return db.transaction((tx) => removePostRows(tx, postIds));
}

export async function deletePost(id: number, requesterId: number, canDeleteAny = false) {
  return db.transaction(async (tx) => {
    const [post] = await tx.select({ authorId: postsTable.authorId })
      .from(postsTable)
      .where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false)));
    if (!post) return false;
    if (post.authorId !== requesterId && !canDeleteAny) throw new Error("Forbidden");
    await removePostRows(tx, [id]);
    return true;
  });
}

export async function toggleLike(postId: number, userId: number, requestedReaction?: ReactionType) {
  const [existing] = await db
    .select()
    .from(likesTable)
    .where(and(eq(likesTable.postId, postId), eq(likesTable.userId, userId)));

  const existingType: ReactionType | null = existing
    ? (isReactionType(existing.reactionType) ? existing.reactionType : "like")
    : null;
  const { action, reactionType } = nextReactionAction(existingType, requestedReaction);

  let liked: boolean;
  // True only when a brand-new like row was created, the only case that
  // notifies / awards reputation. Switching reaction type never re-notifies.
  let created = false;
  if (action === "remove") {
    await db.delete(likesTable).where(and(eq(likesTable.postId, postId), eq(likesTable.userId, userId)));
    liked = false;
  } else if (action === "switch") {
    await db.update(likesTable)
      .set({ reactionType: reactionType! })
      .where(and(eq(likesTable.postId, postId), eq(likesTable.userId, userId)));
    liked = true;
  } else {
    const [newLike] = await db.insert(likesTable).values({ postId, userId, reactionType: reactionType! })
      .onConflictDoNothing()
      .returning({ id: likesTable.id });
    liked = true;
    created = Boolean(newLike);

    const [post] = await db.select().from(postsTable).where(eq(postsTable.id, postId));
    if (post && newLike) {
      const { checkLikeMilestones } = await import("../achievements/achievement.service");
      void checkLikeMilestones(postId, post.authorId);
    }
    if (post && newLike && post.authorId !== userId) {
      const liker = await getUserWithCounts(userId, null);
      // Through notify() so like aggregation, preferences, push/email and
      // block/mute suppression all apply (a direct insert bypassed them).
      await notify({
        userId: post.authorId,
        type: "like",
        actorId: userId,
        postId,
        url: `/post/${postId}`,
        message: `${liker?.displayName || liker?.username || "Someone"} ${reactionType && reactionType !== "like" ? "reacted to" : "liked"} your ${post.type === "spark" ? "spark" : "post"}`,
      });
    }

    // ── Trending notification ─────────────────────────────────────────────
    if (post && newLike && post.authorId !== userId) {
      const TRENDING_THRESHOLDS = [50, 100, 250, 500];
      const window24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const [recentLikesResult] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(likesTable)
        .where(and(eq(likesTable.postId, postId), gte(likesTable.createdAt, window24h)));

      const recentCount = recentLikesResult?.count ?? 0;
      const crossedThreshold = TRENDING_THRESHOLDS.find(t => recentCount === t);

      if (crossedThreshold) {
        // Only fire once per threshold - check for an existing trending
        // notification (incl. legacy "trending_notif" rows) in 24h
        const existingTrending = await db
          .select({ id: notificationsTable.id })
          .from(notificationsTable)
          .where(
            and(
              eq(notificationsTable.userId, post.authorId),
              sql`${notificationsTable.type} IN ('trending', 'trending_notif')`,
              eq(notificationsTable.postId, postId),
              gte(notificationsTable.createdAt, window24h),
              sql`${notificationsTable.message} like ${`%${crossedThreshold} likes%`}`
            )
          )
          .limit(1);

        if (existingTrending.length === 0) {
          await notify({
            userId: post.authorId,
            type: "trending",
            postId,
            url: `/post/${postId}`,
            message: `🔥 Your post is trending - ${crossedThreshold} likes in the last 24 hours!`,
          });
        }
      }
    }
    // ─────────────────────────────────────────────────────────────────────
  }

  const reactionRows = await db
    .select({ reactionType: likesTable.reactionType, count: sql<number>`count(*)::int` })
    .from(likesTable)
    .where(eq(likesTable.postId, postId))
    .groupBy(likesTable.reactionType);
  const reactionCounts = summarizeReactionCounts(reactionRows);
  const likesCount = Object.values(reactionCounts).reduce((sum, n) => sum + n, 0);

  return { liked, likesCount, reactionType, reactionCounts, created };
}

export async function getComments(postId: number, viewerId: number | null) {
  const comments = await db
    .select()
    .from(commentsTable)
    .where(and(eq(commentsTable.postId, postId), eq(commentsTable.isDeleted, false)))
    .orderBy(desc(commentsTable.createdAt))
    .limit(500);

  // Typed comment reactions: per-comment breakdown plus the viewer's own
  // type, so the picker can show the current choice after a reload.
  const commentIds = comments.map(comment => comment.id);
  const [reactionRows, viewerRows] = commentIds.length > 0
    ? await Promise.all([
        db.select({
          commentId: commentLikesTable.commentId,
          reactionType: commentLikesTable.reactionType,
          count: sql<number>`count(*)::int`,
        }).from(commentLikesTable)
          .where(inArray(commentLikesTable.commentId, commentIds))
          .groupBy(commentLikesTable.commentId, commentLikesTable.reactionType),
        viewerId !== null
          ? db.select({ commentId: commentLikesTable.commentId, reactionType: commentLikesTable.reactionType })
              .from(commentLikesTable)
              .where(and(
                eq(commentLikesTable.userId, viewerId),
                inArray(commentLikesTable.commentId, commentIds),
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

  const [commentAuthors, authorBadges] = await Promise.all([
    getUsersWithCounts(comments.map(c => c.authorId), viewerId),
    resolveTrustBadges(viewerId, comments.map(c => c.authorId)).catch(() => new Map()),
  ]);
  const authorById = new Map(commentAuthors.map((author: any) => [author.id, author]));
  const enriched = comments.map(c => {
    const author = authorById.get(c.authorId) ?? null;
    const trustBadge = authorBadges.get(c.authorId) ?? null;
    return {
      ...c,
      author: author ? { ...author, trustBadge, trustTier: trustBadge?.tier ?? null } : author,
      trustTier: trustBadge?.tier ?? null,
      isLiked: viewerReactionByComment.has(c.id),
      viewerReaction: viewerReactionByComment.get(c.id) ?? null,
      reactionCounts: summarizeReactionCounts(reactionRowsByComment.get(c.id) ?? []),
    };
  });

  // Sort by author trust score (trusted contributors first), then chronological
  return enriched.sort((a, b) => {
    if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
    const tierOrder: Record<string, number> = { trusted: 3, normal: 2, restricted: 1, unknown: 0 };
    const aTier = tierOrder[(a.author as any)?.trustTier ?? "normal"] ?? 2;
    const bTier = tierOrder[(b.author as any)?.trustTier ?? "normal"] ?? 2;
    if (bTier !== aTier) return bTier - aTier;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

export async function createComment(postId: number, authorId: number, rawContent: string) {
  const content = sanitizePlain(rawContent);
  const [comment] = await db
    .insert(commentsTable)
    .values({ postId, authorId, content })
    .returning();

  const author = await getUserWithCounts(authorId, null);

  const [post] = await db.select().from(postsTable).where(eq(postsTable.id, postId));
  if (post && post.authorId !== authorId) {
    void dispatchWebhook({
      userId: post.authorId,
      event: "comment.created",
      data: {
        commentId: comment.id,
        postId,
        postTitle: post.title,
        commenterId: authorId,
        commenterUsername: author?.username ?? null,
        url: `/post/${postId}#comment-${comment.id}`,
      },
    });
    await notify({
      userId: post.authorId,
      type: "comment",
      actorId: authorId,
      postId,
      url: `/post/${postId}#comment-${comment.id}`,
      message: `${author?.displayName || author?.username || "Someone"} commented on your ${post.type === "spark" ? "spark" : "post"}`,
    });
  }

  // @mentions inside comments notify the mentioned users too (excluding
  // the post author, who already got the comment notification above).
  import("../mentions/mentions.routes")
    .then((m) => m.processMentions(postId, content, authorId, post ? [post.authorId] : []))
    .catch(() => {});

  return { ...comment, author };
}
