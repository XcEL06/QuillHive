import { db } from "@workspace/db";
import {
  usersTable,
  followsTable,
  postsTable,
  likesTable,
  commentsTable,
  creatorProfilesTable,
  creatorAvailabilityTable,
  postSharesTable,
  repostsTable,
  savedPostsTable,
  pollsTable,
  postViewsTable,
  postTrustScoresTable,
  boostRequestsTable,
} from "@workspace/db/schema";
import { eq, and, inArray, lte, isNull, or, sql } from "drizzle-orm";
import { getCache, setCache, deleteCache } from "../../lib/cache";
import { visiblePostExpiryCondition } from "../posts/postExpiry";
import { accessiblePostCondition } from "../posts/postVisibility";
import { resolveTrustBadges, type TrustBadge } from "../trust/trustVisibility";
import { isReactionType, summarizeReactionCounts } from "../posts/reactions";
import { truncateCardContent } from "../posts/cardPayload";
import { attachGroupCards } from "../groups/groupCard";
export { CARD_CONTENT_LIMIT, truncateCardContent } from "../posts/cardPayload";

export async function getUserWithCounts(userId: number, viewerId: number | null) {
  const cacheKey = `user:${userId}:viewer:${viewerId ?? "anon"}`;
  const cached = await getCache<object>(cacheKey);
  if (cached) return cached as Awaited<ReturnType<typeof _getUserWithCounts>>;
  const result = await _getUserWithCounts(userId, viewerId);
  if (result) await setCache(cacheKey, result, 60);
  return result;
}

export async function invalidateUserCache(userId: number) {
  // Both backends: without Redis the user payload lives in the
  // in-process cache, and returning early left Settings saves (privacy,
  // profile, toggles) showing pre-save values for up to the 60s TTL.
  const { memDeletePattern } = await import("../../lib/memCache");
  memDeletePattern(`user:${userId}:`);
  const redis = (await import("../../lib/redis")).getRedis();
  if (!redis) return;
  try {
    const keys = await redis.keys(`user:${userId}:*`);
    if (keys.length > 0) await redis.del(...keys);
  } catch {
    /* ignore */
  }
}

function toPublicPostAuthor(user: any) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    createdAt: user.createdAt,
    isOfficialAccount: user.isOfficialAccount,
    isAi: user.isAi === true,
    isFollowing: user.isFollowing === true,
    role: user.role,
    hireMeEnabled: user.hireMeEnabled,
  };
}

/**
 * Strip account-internal fields before a user record leaves the API.
 * Everyone: credential material, reset tokens, signup/last-known IP
 * hashes. Other viewers additionally never see authVersion, ban state
 * or reason, role, notification/email prefs, location risk scores,
 * visibility/reach multipliers, 2FA state, or referral internals.
 * Email is shown to others only when the owner enabled showEmail;
 * website/location honour their show* toggles. The owner keeps
 * everything else (Settings depends on it).
 */
export function sanitizeUserForViewer<T extends Record<string, unknown>>(
  user: T,
  viewerId: number | null,
): T {
  // Runtime deletes below remove fields the static type still lists;
  // callers must not rely on stripped fields being present.
  const isOwner = viewerId !== null && viewerId === user.id;
  const safe: Record<string, unknown> = { ...user };
  for (const field of [
    "passwordHash",
    "twoFactorSecret",
    "twoFactorRecoveryCodeHashes",
    "passwordResetTokenHash",
    "passwordResetExpires",
    "pendingEmailTokenHash",
    "pendingEmailExpiresAt",
    "signupIpHash",
    "signupUserAgent",
    "lastKnownIPHash",
    "lastKnownCountry",
    "lastKnownTimezone",
  ]) {
    delete safe[field];
  }
  if (!isOwner) {
    for (const field of [
      "authVersion",
      "isBanned",
      "bannedAt",
      "bannedUntil",
      "banReason",
      "role",
      "notificationPrefs",
      "emailDigestEnabled",
      "sparksRailHidden",
      "textSize",
      "topicNotificationEnabled",
      "locationIntegrityStatus",
      "locationRiskScore",
      "visibilityPenalty",
      "reachMultiplier",
      "twoFactorEnabled",
      "emailVerified",
      "onboardingGoals",
      "referralSource",
      "referredBy",
      "lastUsernameChangeAt",
      "lastWeeklyDigestAt",
      "day3NurtureSentAt",
      "day7NurtureSentAt",
      "dateOfBirth",
      "trustScoreVisibility",
      "trustScoreDisplay",
      "hasPassword",
      "pendingEmail",
      "quietHoursEnabled",
      "quietHoursStart",
      "quietHoursEnd",
      "quietHoursTimezone",
      "deactivatedAt",
      "deletionScheduledAt",
    ]) {
      delete safe[field];
    }
    if (user.showEmail !== true) delete safe.email;
    if (user.showWebsite !== true) safe.website = null;
    if (user.showLocation !== true) {
      safe.location = null;
      safe.country = null;
    }
  }
  return safe as T;
}

async function _getUserWithCounts(userId: number, viewerId: number | null) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user || user.isDeleted) return null;
  const [batched] = await getUsersWithCounts([userId], viewerId);
  return batched ?? null;
}

/**
 * Batch user payloads with honest counts: followers/following count
 * only live accounts (a banned/deleted counterpart is not a follower),
 * postsCount matches the profile post list (published, not deleted or
 * archived, not expired). One grouped query per count for the whole
 * page instead of four queries per user.
 */
export async function getUsersWithCounts(userIds: number[], viewerId: number | null) {
  const ids = [...new Set(userIds.filter((id) => Number.isInteger(id)))];
  if (ids.length === 0) return [];
  const liveCounterpart = and(eq(usersTable.isDeleted, false), eq(usersTable.isBanned, false));
  const [users, followerCounts, followingCounts, postCounts, viewerFollows] = await Promise.all([
    db.select().from(usersTable).where(inArray(usersTable.id, ids)),
    db.select({ userId: followsTable.followingId, count: sql<number>`count(*)::int` })
      .from(followsTable)
      .innerJoin(usersTable, and(eq(usersTable.id, followsTable.followerId), liveCounterpart))
      .where(inArray(followsTable.followingId, ids))
      .groupBy(followsTable.followingId),
    db.select({ userId: followsTable.followerId, count: sql<number>`count(*)::int` })
      .from(followsTable)
      .innerJoin(usersTable, and(eq(usersTable.id, followsTable.followingId), liveCounterpart))
      .where(inArray(followsTable.followerId, ids))
      .groupBy(followsTable.followerId),
    db.select({ userId: postsTable.authorId, count: sql<number>`count(*)::int` })
      .from(postsTable)
      .where(and(
        inArray(postsTable.authorId, ids),
        eq(postsTable.isPublished, true),
        eq(postsTable.isDeleted, false),
        eq(postsTable.isArchived, false),
        visiblePostExpiryCondition(),
      ))
      .groupBy(postsTable.authorId),
    viewerId !== null
      ? db.select({ followingId: followsTable.followingId })
          .from(followsTable)
          .where(and(eq(followsTable.followerId, viewerId), inArray(followsTable.followingId, ids)))
      : Promise.resolve([] as Array<{ followingId: number }>),
  ]);
  const followersById = new Map(followerCounts.map((row) => [row.userId, Number(row.count)]));
  const followingById = new Map(followingCounts.map((row) => [row.userId, Number(row.count)]));
  const postsById = new Map(postCounts.map((row) => [row.userId, Number(row.count)]));
  const viewerFollowing = new Set(viewerFollows.map((row) => row.followingId));
  const byId = new Map(users.filter((user) => !user.isDeleted).map((user) => [user.id, {
    ...sanitizeUserForViewer(user, viewerId),
    isAi: user.isAi === true,
    followersCount: followersById.get(user.id) ?? 0,
    followingCount: followingById.get(user.id) ?? 0,
    postsCount: postsById.get(user.id) ?? 0,
    isFollowing: viewerId !== null && viewerId !== user.id && viewerFollowing.has(user.id),
  }]));
  return ids.flatMap((id) => {
    const user = byId.get(id);
    return user ? [user] : [];
  });
}

type BoostInfo = {
  isBoosted: boolean;
  boostPlan: string | null;
  boostEndsAt: Date | null;
  boostReachMultiplier: number;
  boostPlacementPriority: number;
};
const NO_BOOST: BoostInfo = {
  isBoosted: false, boostPlan: null, boostEndsAt: null,
  boostReachMultiplier: 1, boostPlacementPriority: 0,
};

/**
 * Enrich a page of posts with grouped queries only: ~12 queries for
 * the whole page regardless of size (previously ~15 per post). Every
 * payload carries the feed flags the card renders — sponsored fields,
 * viewsCount, author.isFollowing, and AI disclosure at top level
 * (isAi/authorIsAi) as well as on the author object, independent of
 * trust-badge visibility.
 */
export async function enrichPosts(posts: any[], viewerId: number | null) {
  if (posts.length === 0) return [];
  const postIds = [...new Set(posts.map((post) => post.id))];
  const authorIds = [...new Set(posts.map((post) => post.authorId))];
  const quotedIds = [...new Set(posts.map((post) => post.quotedPostId).filter(Boolean))] as number[];
  const now = new Date();
  const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const optional = async <T,>(query: PromiseLike<T>, fallback: T): Promise<T> => {
    try { return await query; } catch { return fallback; }
  };

  const [
    pollRows, reactionRows, commentCounts, shareCounts, repostCounts,
    viewerLikes, viewerReposts, viewerSaves, authors, quotedRows,
    trustRows, boostRows, viewRows, badges,
  ] = await Promise.all([
    db.select({ postId: pollsTable.postId }).from(pollsTable).where(inArray(pollsTable.postId, postIds)),
    db.select({ postId: likesTable.postId, reactionType: likesTable.reactionType, count: sql<number>`count(*)::int` })
      .from(likesTable).where(inArray(likesTable.postId, postIds))
      .groupBy(likesTable.postId, likesTable.reactionType),
    db.select({ postId: commentsTable.postId, count: sql<number>`count(*)::int` })
      .from(commentsTable).where(inArray(commentsTable.postId, postIds)).groupBy(commentsTable.postId),
    db.select({ postId: postSharesTable.postId, count: sql<number>`count(*)::int` })
      .from(postSharesTable).where(inArray(postSharesTable.postId, postIds)).groupBy(postSharesTable.postId),
    db.select({ postId: repostsTable.postId, count: sql<number>`count(*)::int` })
      .from(repostsTable).where(inArray(repostsTable.postId, postIds)).groupBy(repostsTable.postId),
    viewerId !== null
      ? db.select({ postId: likesTable.postId, reactionType: likesTable.reactionType })
          .from(likesTable).where(and(inArray(likesTable.postId, postIds), eq(likesTable.userId, viewerId)))
      : Promise.resolve([] as Array<{ postId: number; reactionType: string }>),
    viewerId !== null
      ? db.select({ postId: repostsTable.postId }).from(repostsTable)
          .where(and(inArray(repostsTable.postId, postIds), eq(repostsTable.userId, viewerId)))
      : Promise.resolve([] as Array<{ postId: number }>),
    viewerId !== null
      ? db.select({ postId: savedPostsTable.postId }).from(savedPostsTable)
          .where(and(inArray(savedPostsTable.postId, postIds), eq(savedPostsTable.userId, viewerId)))
      : Promise.resolve([] as Array<{ postId: number }>),
    getUsersWithCounts(authorIds, viewerId),
    quotedIds.length > 0
      ? db.select({
          id: postsTable.id, authorId: postsTable.authorId, content: postsTable.content,
          excerpt: postsTable.excerpt, title: postsTable.title, imageUrl: postsTable.imageUrl,
        }).from(postsTable).where(and(
          inArray(postsTable.id, quotedIds),
          eq(postsTable.isPublished, true),
          accessiblePostCondition(viewerId),
        ))
      : Promise.resolve([] as Array<any>),
    optional(
      db.select({
        postId: postTrustScoresTable.postId,
        cis: postTrustScoresTable.cisScore,
        retention: postTrustScoresTable.retentionScore,
      }).from(postTrustScoresTable).where(inArray(postTrustScoresTable.postId, postIds)),
      [] as Array<{ postId: number; cis: number; retention: number }>,
    ),
    optional(
      db.select({
        postId: boostRequestsTable.postId, plan: boostRequestsTable.plan,
        boostEndsAt: boostRequestsTable.boostEndsAt,
        reachMultiplier: boostRequestsTable.reachMultiplier,
        placementPriority: boostRequestsTable.placementPriority,
      }).from(boostRequestsTable).where(and(
        inArray(boostRequestsTable.postId, postIds),
        eq(boostRequestsTable.status, "approved"),
        or(isNull(boostRequestsTable.boostStartsAt), lte(boostRequestsTable.boostStartsAt, now)),
        sql`${boostRequestsTable.boostEndsAt} > ${now}`,
      )).orderBy(sql`${boostRequestsTable.placementPriority} DESC, ${boostRequestsTable.reachMultiplier} DESC`),
      [] as Array<any>,
    ),
    optional(
      db.select({
        postId: postViewsTable.postId,
        total: sql<number>`count(*)::int`,
        recent: sql<number>`count(*) FILTER (WHERE ${postViewsTable.createdAt} > ${since24h} AND ${postViewsTable.viewerId} IS DISTINCT FROM ${postsTable.authorId})::int`,
      }).from(postViewsTable)
        .innerJoin(postsTable, eq(postsTable.id, postViewsTable.postId))
        .where(inArray(postViewsTable.postId, postIds))
        .groupBy(postViewsTable.postId),
      [] as Array<{ postId: number; total: number; recent: number }>,
    ),
    resolveTrustBadges(viewerId, authorIds).catch(() => new Map<number, TrustBadge | null>()),
  ]);

  const quotedAuthorIds = [...new Set(quotedRows.map((row: any) => row.authorId))];
  const quotedAuthors = quotedAuthorIds.length > 0
    ? await getUsersWithCounts(quotedAuthorIds, viewerId)
    : [];
  const quotedAuthorById = new Map(quotedAuthors.map((user: any) => [user.id, toPublicPostAuthor(user)]));
  const quotedById = new Map(quotedRows.map((row: any) => [row.id, {
    ...truncateCardContent(row),
    author: quotedAuthorById.get(row.authorId) ?? null,
  }]));

  const pollPostIds = new Set(pollRows.map((row) => row.postId));
  const reactionsByPost = new Map<number, Array<{ reactionType: string; count: number }>>();
  for (const row of reactionRows) {
    const list = reactionsByPost.get(row.postId) ?? [];
    list.push({ reactionType: row.reactionType, count: Number(row.count) });
    reactionsByPost.set(row.postId, list);
  }
  const countMap = (rows: Array<{ postId: number; count: number }>) =>
    new Map(rows.map((row) => [row.postId, Number(row.count)]));
  const commentsByPost = countMap(commentCounts);
  const sharesByPost = countMap(shareCounts);
  const repostsByPost = countMap(repostCounts);
  const viewerLikeByPost = new Map(viewerLikes.map((row) => [row.postId, row.reactionType]));
  const viewerReposted = new Set(viewerReposts.map((row) => row.postId));
  const viewerSaved = new Set(viewerSaves.map((row) => row.postId));
  const authorById = new Map(authors.map((user: any) => [user.id, user]));
  const trustByPost = new Map(trustRows.map((row) => [row.postId, row]));
  const boostByPost = new Map<number, BoostInfo>();
  for (const row of boostRows) {
    if (!boostByPost.has(row.postId)) {
      boostByPost.set(row.postId, {
        isBoosted: true,
        boostPlan: row.plan ?? null,
        boostEndsAt: row.boostEndsAt ?? null,
        boostReachMultiplier: Number(row.reachMultiplier ?? 1),
        boostPlacementPriority: Number(row.placementPriority ?? 0),
      });
    }
  }
  const viewsByPost = new Map(viewRows.map((row) => [row.postId, {
    total: Number(row.total), recent: Number(row.recent),
  }]));

  const enriched = posts.map((rawPost) => {
    const post = truncateCardContent(rawPost);
    const authorWithCounts = authorById.get(post.authorId) ?? null;
    const author = toPublicPostAuthor(authorWithCounts);
    const authorTrustBadge = badges.get(post.authorId) ?? null;
    const authorIsAi = (authorWithCounts as any)?.isAi === true;
    const reactionCounts = summarizeReactionCounts(reactionsByPost.get(post.id) ?? []);
    const likesCount = Object.values(reactionCounts).reduce((sum, n) => sum + n, 0);
    const viewerReactionRaw = viewerLikeByPost.get(post.id);
    const trustRow = trustByPost.get(post.id);
    const cis = Number(trustRow?.cis ?? 0);
    const boostInfo = boostByPost.get(post.id) ?? NO_BOOST;
    const views = viewsByPost.get(post.id) ?? { total: 0, recent: 0 };

    let ctaButtons: Array<{ label: string; url: string; style: string }> | null = null;
    try {
      const raw = (post as { ctaButtons?: unknown }).ctaButtons;
      if (Array.isArray(raw)) ctaButtons = raw as unknown as typeof ctaButtons;
      else if (typeof raw === "string" && raw.length > 0) ctaButtons = JSON.parse(raw);
    } catch { /* non-fatal */ }

    return {
      ...post,
      tags: JSON.parse(post.tags || "[]"),
      author,
      quotedPost: post.quotedPostId ? quotedById.get(post.quotedPostId) ?? null : null,
      isAi: authorIsAi,
      authorIsAi,
      authorIsOfficial: (authorWithCounts as any)?.isOfficialAccount ?? false,
      authorIsSuperUser: (authorWithCounts as any)?.role === "super_admin",
      authorCreatorLevel: authorTrustBadge?.creatorLevel ?? null,
      authorTrustScore: authorTrustBadge?.uti ?? null,
      authorTrustTier: authorTrustBadge?.tier ?? null,
      authorTrustBadge,
      authorHireEnabled: (authorWithCounts as any)?.hireMeEnabled ?? false,
      likesCount,
      reactionCounts,
      viewerReaction: viewerReactionRaw
        ? (isReactionType(viewerReactionRaw) ? viewerReactionRaw : "like")
        : null,
      commentsCount: commentsByPost.get(post.id) ?? 0,
      sharesCount: sharesByPost.get(post.id) ?? 0,
      repostsCount: repostsByPost.get(post.id) ?? 0,
      viewsCount: views.total,
      hasPoll: pollPostIds.has(post.id),
      isLiked: viewerLikeByPost.has(post.id),
      isReposted: viewerReposted.has(post.id),
      isSaved: viewerSaved.has(post.id),
      isFollowing: (authorWithCounts as any)?.isFollowing === true,
      isSponsored: post.isSponsored === true,
      sponsorName: post.sponsorName ?? null,
      sponsorLogoUrl: post.sponsorLogoUrl ?? null,
      sponsorUrl: post.sponsorUrl ?? null,
      isEdited:
        post.updatedAt instanceof Date && post.createdAt instanceof Date
          ? post.updatedAt.getTime() - post.createdAt.getTime() > 60_000
          : false,
      editedCount: post.editedCount,
      trustScore: trustRow
        ? { cis, retention: Number(trustRow.retention ?? 0), tier: cis >= 0.7 ? "high" as const : cis >= 0.4 ? "medium" as const : "low" as const }
        : null,
      ...boostInfo,
      isTrending: views.recent >= 50,
      isOfficialPost: (post as { isOfficialPost?: boolean | null }).isOfficialPost ?? false,
      postCategory: (post as { postCategory?: string | null }).postCategory ?? null,
      officialPostPriority: (post as { officialPostPriority?: number | null }).officialPostPriority ?? 0,
      ctaButtons,
      challengeHashtag: (post as { challengeHashtag?: string | null }).challengeHashtag ?? null,
      challengeEndsAt: (post as { challengeEndsAt?: Date | null }).challengeEndsAt ?? null,
      challengeRewardText: (post as { challengeRewardText?: string | null }).challengeRewardText ?? null,
      featuredCreatorId: (post as { featuredCreatorId?: number | null }).featuredCreatorId ?? null,
    };
  });
  // Batched group/groupPost card (constant queries per page, privacy
  // re-checked) so feed/search/explore/trending/profile cards can show
  // the group and vote inline without N+1 lookups.
  return attachGroupCards(enriched, viewerId);
}

export async function enrichPost(
  post: any,
  viewerId: number | null,
  preResolvedBadge?: TrustBadge | null,
) {
  const [enriched] = await enrichPosts([post], viewerId);
  // Detail reads keep the full body; only card lists truncate.
  const full = {
    ...enriched,
    content: post.content,
    contentTruncated: false,
    ...(preResolvedBadge !== undefined
      ? {
          authorTrustBadge: preResolvedBadge,
          authorCreatorLevel: preResolvedBadge?.creatorLevel ?? null,
          authorTrustScore: preResolvedBadge?.uti ?? null,
          authorTrustTier: preResolvedBadge?.tier ?? null,
        }
      : {}),
  };
  return full;
}


export async function getCreatorProfile(userId: number) {
  const [profile] = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId));

  const [availability] = await db
    .select({ status: creatorAvailabilityTable.status })
    .from(creatorAvailabilityTable)
    .where(eq(creatorAvailabilityTable.userId, userId));
  if (!profile && !availability) return null;

  return {
    ...(profile ?? { userId, verified: false, skills: "[]", links: "[]", availableFor: "[]" }),
    isAvailableForHire: availability?.status === "available" || availability?.status === "open_to_opportunities",
    skills: JSON.parse(profile?.skills || "[]") as string[],
    links: JSON.parse(profile?.links || "[]") as { label: string; url: string }[],
    availableFor: JSON.parse(profile?.availableFor || "[]") as string[],
  };
}

export async function upsertCreatorProfile(
  userId: number,
  data: { skills?: string[]; links?: { label: string; url: string }[]; isAvailableForHire?: boolean; availableFor?: string[] }
) {
  const existing = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId));

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (data.skills !== undefined) updates.skills = JSON.stringify(data.skills);
  if (data.links !== undefined) updates.links = JSON.stringify(data.links);
  if (data.isAvailableForHire !== undefined) updates.isAvailableForHire = data.isAvailableForHire;
  if (data.availableFor !== undefined) updates.availableFor = JSON.stringify(data.availableFor);

  const parseProfile = (row: any) => ({
    ...row,
    skills: JSON.parse(row.skills || "[]"),
    links: JSON.parse(row.links || "[]"),
    availableFor: JSON.parse(row.availableFor || "[]"),
  });

  if (existing.length > 0) {
    const [updated] = await db
      .update(creatorProfilesTable)
      .set(updates)
      .where(eq(creatorProfilesTable.userId, userId))
      .returning();
    return parseProfile(updated);
  } else {
    const [created] = await db
      .insert(creatorProfilesTable)
      .values({
        userId,
        skills: JSON.stringify(data.skills || []),
        links: JSON.stringify(data.links || []),
        isAvailableForHire: data.isAvailableForHire ?? false,
        availableFor: JSON.stringify(data.availableFor || []),
      })
      .returning();
    return parseProfile(created);
  }
}

export async function syncCreatorAvailability(userId: number, isOpenToOpportunities: boolean) {
  const status = isOpenToOpportunities ? "open_to_opportunities" : "unavailable";
  await db.insert(creatorAvailabilityTable).values({ userId, status }).onConflictDoUpdate({
    target: creatorAvailabilityTable.userId,
    set: { status, updatedAt: new Date() },
  });
}
