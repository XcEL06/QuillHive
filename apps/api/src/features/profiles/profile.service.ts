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
} from "@workspace/db/schema";
import { eq, and, lte, isNull, or, sql } from "drizzle-orm";
import { getCache, setCache, deleteCache } from "../../lib/cache";
import { visiblePostExpiryCondition } from "../posts/postExpiry";
import { accessiblePostCondition } from "../posts/postVisibility";
import { resolveTrustBadge, resolveTrustBadges, type TrustBadge } from "../trust/trustVisibility";
import { isReactionType, summarizeReactionCounts } from "../posts/reactions";

export async function getUserWithCounts(userId: number, viewerId: number | null) {
  const cacheKey = `user:${userId}:viewer:${viewerId ?? "anon"}`;
  const cached = await getCache<object>(cacheKey);
  if (cached) return cached as Awaited<ReturnType<typeof _getUserWithCounts>>;
  const result = await _getUserWithCounts(userId, viewerId);
  if (result) await setCache(cacheKey, result, 60);
  return result;
}

export async function invalidateUserCache(userId: number) {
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
    "passwordResetTokenHash",
    "passwordResetExpires",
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

  const [followersResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(followsTable)
    .where(eq(followsTable.followingId, userId));
  const [followingResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(followsTable)
    .where(eq(followsTable.followerId, userId));
  const [postsResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(postsTable)
    .where(and(eq(postsTable.authorId, userId), eq(postsTable.isPublished, true), visiblePostExpiryCondition()));

  let isFollowing = false;
  if (viewerId && viewerId !== userId) {
    const follow = await db
      .select()
      .from(followsTable)
      .where(and(eq(followsTable.followerId, viewerId), eq(followsTable.followingId, userId)));
    isFollowing = follow.length > 0;
  }

  const safeUser = sanitizeUserForViewer(user, viewerId);
  return {
    ...safeUser,
    followersCount: followersResult?.count ?? 0,
    followingCount: followingResult?.count ?? 0,
    postsCount: postsResult?.count ?? 0,
    isFollowing,
  };
}

export async function enrichPost(
  post: any,
  viewerId: number | null,
  preResolvedBadge?: TrustBadge | null,
) {
  // Independent lookups run concurrently instead of ~15 sequential
  // round-trips per post (feed pages enrich 20 posts at a time).
  const countFor = (table: any) =>
    db.select({ count: sql<number>`count(*)::int` }).from(table).where(eq(table.postId, post.id));

  const [
    [poll],
    reactionRows,
    [commentsResult],
    [sharesResult],
    [repostsResult],
    viewerState,
    authorWithCounts,
    quotedPost,
    trustScore,
    boostInfo,
    isTrending,
    authorTrustBadge,
  ] = await Promise.all([
    db.select({ id: pollsTable.id }).from(pollsTable).where(eq(pollsTable.postId, post.id)).limit(1),
    db
      .select({ reactionType: likesTable.reactionType, count: sql<number>`count(*)::int` })
      .from(likesTable)
      .where(eq(likesTable.postId, post.id))
      .groupBy(likesTable.reactionType),
    countFor(commentsTable),
    countFor(postSharesTable),
    countFor(repostsTable),
    (async () => {
      if (!viewerId) return { isLiked: false, viewerReaction: null as string | null, isReposted: false, isSaved: false };
      const [[like], [repost], [saved]] = await Promise.all([
        db.select().from(likesTable).where(and(eq(likesTable.postId, post.id), eq(likesTable.userId, viewerId))),
        db.select().from(repostsTable).where(and(eq(repostsTable.postId, post.id), eq(repostsTable.userId, viewerId))),
        db.select().from(savedPostsTable).where(and(eq(savedPostsTable.postId, post.id), eq(savedPostsTable.userId, viewerId))),
      ]);
      return {
        isLiked: !!like,
        viewerReaction: like ? (isReactionType(like.reactionType) ? like.reactionType : "like") : null,
        isReposted: !!repost,
        isSaved: !!saved,
      };
    })(),
    getUserWithCounts(post.authorId, viewerId).then(toPublicPostAuthor),
    (async (): Promise<Record<string, unknown> | null> => {
      if (!post.quotedPostId) return null;
      const [quoted] = await db
        .select({
          id: postsTable.id,
          authorId: postsTable.authorId,
          content: postsTable.content,
          excerpt: postsTable.excerpt,
          title: postsTable.title,
          imageUrl: postsTable.imageUrl,
        })
        .from(postsTable)
        // Never embed a quoted post the viewer cannot see (it may have
        // been made private, unpublished, archived, or expired since).
        .where(and(
          eq(postsTable.id, post.quotedPostId),
          eq(postsTable.isPublished, true),
          accessiblePostCondition(viewerId),
        ))
        .limit(1);
      if (!quoted) return null;
      return {
        ...quoted,
        author: toPublicPostAuthor(await getUserWithCounts(quoted.authorId, viewerId)),
      };
    })(),
    (async () => {
      // Trust score (best-effort)
      type TrustTier = "high" | "medium" | "low";
      try {
        const { postTrustScoresTable } = await import("@workspace/db/schema");
        const [tRow] = await db
          .select({ cis: postTrustScoresTable.cisScore, retention: postTrustScoresTable.retentionScore })
          .from(postTrustScoresTable)
          .where(eq(postTrustScoresTable.postId, post.id));
        if (!tRow) return null;
        const cis = Number(tRow.cis ?? 0);
        const tier: TrustTier = cis >= 0.7 ? "high" : cis >= 0.4 ? "medium" : "low";
        return { cis, retention: Number(tRow.retention ?? 0), tier };
      } catch {
        return null; /* non-fatal */
      }
    })(),
    (async () => {
      // Boost status (best-effort)
      const fallback = { isBoosted: false, boostPlan: null as string | null, boostEndsAt: null as Date | null, boostReachMultiplier: 1, boostPlacementPriority: 0 };
      try {
        const { boostRequestsTable } = await import("@workspace/db/schema");
        const now = new Date();
        const [boost] = await db
          .select({
            id: boostRequestsTable.id,
            plan: boostRequestsTable.plan,
            boostEndsAt: boostRequestsTable.boostEndsAt,
            reachMultiplier: boostRequestsTable.reachMultiplier,
            placementPriority: boostRequestsTable.placementPriority,
          })
          .from(boostRequestsTable)
          .where(
            and(
              eq(boostRequestsTable.postId, post.id),
              eq(boostRequestsTable.status, "approved"),
              or(isNull(boostRequestsTable.boostStartsAt), lte(boostRequestsTable.boostStartsAt, now)),
              sql`${boostRequestsTable.boostEndsAt} > ${now}`,
            ),
          )
          .orderBy(sql`${boostRequestsTable.placementPriority} DESC, ${boostRequestsTable.reachMultiplier} DESC`)
          .limit(1);
        return {
          isBoosted: !!boost,
          boostPlan: boost?.plan ?? null,
          boostEndsAt: boost?.boostEndsAt ?? null,
          boostReachMultiplier: Number(boost?.reachMultiplier ?? 1),
          boostPlacementPriority: Number(boost?.placementPriority ?? 0),
        };
      } catch {
        return fallback; /* non-fatal */
      }
    })(),
    (async () => {
      // Trending status: 50+ views in last 24h (best-effort)
      try {
        const { postViewsTable } = await import("@workspace/db/schema");
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const [trendRow] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(postViewsTable)
          .where(
            and(
              eq(postViewsTable.postId, post.id),
              sql`${postViewsTable.createdAt} > ${since}`,
              sql`${postViewsTable.viewerId} IS DISTINCT FROM ${post.authorId}`,
            ),
          );
        return (trendRow?.count ?? 0) >= 50;
      } catch {
        return false; /* non-fatal */
      }
    })(),
    // Author trust badge, resolved through the owner's visibility/display
    // settings: null when this viewer may not see the score or level.
    preResolvedBadge !== undefined
      ? Promise.resolve(preResolvedBadge)
      : resolveTrustBadge(viewerId, post.authorId).catch(() => null),
  ]);

  const reactionCounts = summarizeReactionCounts(reactionRows);
  const likesCount = Object.values(reactionCounts).reduce((sum, n) => sum + n, 0);
  const { isLiked, viewerReaction, isReposted, isSaved } = viewerState;
  const { isBoosted, boostPlan, boostEndsAt, boostReachMultiplier, boostPlacementPriority } = boostInfo;

  // Parse CTA buttons (stored as JSONB)
  let ctaButtons: Array<{ label: string; url: string; style: string }> | null = null;
  try {
    const raw = (post as { ctaButtons?: unknown }).ctaButtons;
    if (Array.isArray(raw)) ctaButtons = raw as unknown as typeof ctaButtons;
    else if (typeof raw === "string" && raw.length > 0) ctaButtons = JSON.parse(raw);
  } catch { /* non-fatal */ }

  return {
    ...post,
    tags: JSON.parse(post.tags || "[]"),
    author: authorWithCounts,
    quotedPost,
    authorIsOfficial: (authorWithCounts as any)?.isOfficialAccount ?? false,
    authorIsSuperUser: (authorWithCounts as any)?.role === "super_admin",
    authorCreatorLevel: authorTrustBadge?.creatorLevel ?? null,
    authorTrustScore: authorTrustBadge?.uti ?? null,
    authorTrustTier: authorTrustBadge?.tier ?? null,
    authorTrustBadge,
    authorHireEnabled: (authorWithCounts as any)?.hireMeEnabled ?? false,
    likesCount,
    reactionCounts,
    viewerReaction,
    commentsCount: commentsResult?.count ?? 0,
    sharesCount: sharesResult?.count ?? 0,
    repostsCount: repostsResult?.count ?? 0,
    hasPoll: !!poll,
    isLiked,
    isReposted,
    isSaved,
    isEdited:
      post.updatedAt instanceof Date && post.createdAt instanceof Date
        ? post.updatedAt.getTime() - post.createdAt.getTime() > 60_000
        : false,
    editedCount: post.editedCount,
    trustScore,
    isBoosted,
    boostPlan,
    boostEndsAt,
    boostReachMultiplier,
    boostPlacementPriority,
    isTrending,
    isOfficialPost: (post as { isOfficialPost?: boolean | null }).isOfficialPost ?? false,
    postCategory: (post as { postCategory?: string | null }).postCategory ?? null,
    officialPostPriority: (post as { officialPostPriority?: number | null }).officialPostPriority ?? 0,
    ctaButtons,
    challengeHashtag: (post as { challengeHashtag?: string | null }).challengeHashtag ?? null,
    challengeEndsAt: (post as { challengeEndsAt?: Date | null }).challengeEndsAt ?? null,
    challengeRewardText: (post as { challengeRewardText?: string | null }).challengeRewardText ?? null,
    featuredCreatorId: (post as { featuredCreatorId?: number | null }).featuredCreatorId ?? null,
  };
}

/**
 * Enrich a page of posts, resolving every author's trust badge in one
 * batch query instead of one lookup per post.
 */
export async function enrichPosts(posts: any[], viewerId: number | null) {
  const badges = await resolveTrustBadges(viewerId, posts.map((p) => p.authorId))
    .catch(() => new Map<number, TrustBadge | null>());
  return Promise.all(
    posts.map((post) => enrichPost(post, viewerId, badges.get(post.authorId) ?? null)),
  );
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
