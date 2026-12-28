import { db } from "@workspace/db";
import {
  postsTable,
  userTrustScoresTable,
  trustScoreHistoryTable,
  behaviorEventsTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, and, gte, lte, desc, sql, count } from "drizzle-orm";
import {
  applyGainCaps,
  computeAvgCIS,
  computeBCS,
  computeCIS,
  computeCTS,
  computeCVS,
  computeUTI,
  type EngagementCounts,
} from "./trustAntiFarm";
import {
  computeTrust,
  gatedLevel,
  type TrustInputs,
  type TrustResult,
} from "./trustRedesign";
import { logger } from "../../lib/logger";

/**
 * Platform-owner trust pin (Emmanuel, 2026-12-28: "as an admin, my
 * trust score must never go down"). Super admins and official accounts
 * are pinned at 100 / Luminary permanently: no decay, no strikes, no
 * gain caps, no drops — including when score calculation itself errors.
 * Plain admins/moderators are NOT pinned; they earn trust normally
 * unless the account is also an official account.
 */
export function isTrustPinnedAccount(account: { role?: string | null; isOfficialAccount?: boolean | null } | null | undefined): boolean {
  return account?.role === "super_admin" || account?.isOfficialAccount === true;
}

/**
 * Trust Score (UTI) is earned evidence, not a measure of account age.
 * A user with no posts or activity has no track record, so every component
 * starts at zero. Creator Level is the human-facing interpretation of UTI.
 */
const DEFAULT_SCORES = {
  cvs: 0,
  bcs: 0,
  cts: 0,
  avgCis: 0,
  verifiedOutcomes: 0,
  consistency: 0,
  contentQuality: 0,
  communityTrust: 0,
  identityScore: 0,
  activeWeeks: 0,
  qualityInteractions: 0,
  verifiedOutcomeCount: 0,
  formulaVersion: 2,
  uti: 0,
  tier: "restricted",
  creatorLevel: "new_voice",
  visibilityMultiplier: 0.3,
};

function clamp(value: unknown, min = 0, max = 100, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num) || Number.isNaN(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function safeRatio(numerator: unknown, denominator: unknown, fallback = 0): number {
  const top = Math.max(0, Number(numerator) || 0);
  const bottom = Math.max(1, Number(denominator) || 0);
  const value = top / bottom;
  return Number.isFinite(value) && !Number.isNaN(value) ? value : fallback;
}

function safeCount(value: unknown): number {
  return Math.max(0, Number(value) || 0);
}

function legacyTierFromLevel(level: string): string {
  if (level === "luminary" || level === "featured") return "trusted";
  if (level === "established") return "normal";
  if (level === "rising") return "limited";
  return "restricted";
}

function visibilityForTier(uti: number, tier: string): number {
  if (tier === "trusted") return Math.min(1.2, Math.max(1.05, uti / 100 + 0.2));
  if (tier === "restricted") return 0.3;
  if (tier === "limited") return Math.max(0.55, uti / 100);
  return Math.max(0.85, Math.min(1, uti / 100));
}

/**
 * Eligible engagement only (anti-farm patch): actors other than the author
 * whose account is not an AI user, capped at 3 counted actions per actor
 * per type. Self/AI engagement contributes exactly zero.
 */
async function eligibleEngagement(userId: number): Promise<EngagementCounts & { uniqueTypes: number }> {
  const result: any = await db.execute(sql`
    WITH author_posts AS (
      SELECT id, type FROM posts
      WHERE author_id = ${userId} AND is_published = true AND is_deleted = false
    ),
    like_actors AS (
      SELECT l.user_id AS actor, COUNT(*) AS c FROM likes l
      JOIN author_posts p ON p.id = l.post_id
      JOIN users u ON u.id = l.user_id
      WHERE l.user_id <> ${userId} AND u.is_ai = false GROUP BY l.user_id
    ),
    comment_actors AS (
      SELECT c.author_id AS actor, COUNT(*) AS c,
             COUNT(*) FILTER (WHERE LENGTH(c.content) > 50) AS deep
      FROM comments c
      JOIN author_posts p ON p.id = c.post_id
      JOIN users u ON u.id = c.author_id
      WHERE c.author_id <> ${userId} AND u.is_ai = false GROUP BY c.author_id
    ),
    save_actors AS (
      SELECT s.user_id AS actor, COUNT(*) AS c FROM saved_posts s
      JOIN author_posts p ON p.id = s.post_id
      JOIN users u ON u.id = s.user_id
      WHERE s.user_id <> ${userId} AND u.is_ai = false GROUP BY s.user_id
    ),
    share_actors AS (
      SELECT s.user_id AS actor, COUNT(*) AS c FROM post_shares s
      JOIN author_posts p ON p.id = s.post_id
      JOIN users u ON u.id = s.user_id
      WHERE s.user_id <> ${userId} AND u.is_ai = false GROUP BY s.user_id
    ),
    appreciation_actors AS (
      SELECT a.user_id AS actor, COUNT(*) AS c FROM appreciations a
      JOIN author_posts p ON p.id = a.post_id
      JOIN users u ON u.id = a.user_id
      WHERE a.user_id <> ${userId} AND u.is_ai = false GROUP BY a.user_id
    )
    SELECT
      (SELECT COUNT(*) FROM author_posts) AS posts,
      (SELECT COUNT(DISTINCT type) FROM author_posts) AS unique_types,
      (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM like_actors) AS likes,
      (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM comment_actors) AS comments,
      (SELECT COALESCE(SUM(LEAST(deep, 3)), 0) FROM comment_actors) AS deep_comments,
      (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM save_actors) AS saves,
      (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM share_actors) AS shares,
      (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM appreciation_actors) AS appreciations,
      (SELECT COUNT(DISTINCT actor) FROM (
         SELECT actor FROM appreciation_actors
         UNION SELECT actor FROM comment_actors WHERE deep > 0
       ) peers) AS distinct_peers
  `);
  const row = (result?.rows ?? result)?.[0] ?? {};
  return {
    posts: safeCount(row.posts),
    uniqueTypes: safeCount(row.unique_types),
    likes: safeCount(row.likes),
    comments: safeCount(row.comments),
    deepComments: safeCount(row.deep_comments),
    saves: safeCount(row.saves),
    shares: safeCount(row.shares),
    appreciations: safeCount(row.appreciations),
    distinctPeers: safeCount(row.distinct_peers),
  };
}

export async function calculateCVS(userId: number): Promise<number> {
  try {
    return computeCVS(await eligibleEngagement(userId));
  } catch {
    return 0;
  }
}

/** Spam/duplicate penalty points (0-100 scale) feeding Consistency. */
export async function behaviorPenalty(userId: number): Promise<number> {
  try {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    const [recentPostsRow] = await db
      .select({ c: count() })
      .from(postsTable)
      .where(and(eq(postsTable.authorId, userId), gte(postsTable.createdAt, oneHourAgo)));
    const postsLastHour = safeCount(recentPostsRow?.c);
    const frequencyPenalty = postsLastHour > 5 ? Math.pow(postsLastHour - 5, 2) * 2 : 0;

    const dayPosts = await db
      .select({ title: postsTable.title, content: postsTable.content })
      .from(postsTable)
      .where(and(eq(postsTable.authorId, userId), gte(postsTable.createdAt, oneDayAgo)));

    void ninetyDaysAgo;

    const texts = dayPosts.map(p => (p.title || p.content || "").toLowerCase().replace(/\s+/g, " ").trim()).filter(Boolean);
    let duplicateCount = 0;
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const shorter = Math.min(texts[i].length, texts[j].length);
        const longer = Math.max(texts[i].length, texts[j].length);
        if (shorter === 0 || longer === 0) continue;
        const prefixMatch = texts[i].slice(0, shorter) === texts[j].slice(0, shorter);
        if (prefixMatch && shorter / Math.max(1, longer) > 0.8) duplicateCount++;
      }
    }
    const repeatPenalty = safeRatio(duplicateCount, Math.max(1, texts.length)) * 100;

    return Math.min(100, frequencyPenalty + repeatPenalty);
  } catch {
    return 0;
  }
}

export async function calculateBCS(userId: number): Promise<number> {
  try {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const [allPosts] = await db.select({ c: count() }).from(postsTable).where(eq(postsTable.authorId, userId));
    const totalPosts = safeCount(allPosts?.c);
    if (totalPosts === 0) return 0;
    const activeDaysResult: any = await db.execute(sql`
      SELECT COUNT(DISTINCT DATE_TRUNC('day', created_at)) AS days
      FROM posts WHERE author_id = ${userId} AND created_at >= ${ninetyDaysAgo}
    `);
    const activeDays = safeCount(((activeDaysResult?.rows ?? activeDaysResult)?.[0] ?? {}).days);
    return computeBCS({ posts: totalPosts, activeDays, frequencyPenalty: await behaviorPenalty(userId) });
  } catch {
    return 0;
  }
}

export async function calculateCTS(userId: number): Promise<number> {
  try {
    return computeCTS(await eligibleEngagement(userId));
  } catch {
    return 0;
  }
}

export async function calculateCIS(postId: number): Promise<number> {
  try {
    const [post] = await db.select().from(postsTable).where(eq(postsTable.id, postId));
    if (!post) return 0;
    const result: any = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM likes l JOIN users u ON u.id = l.user_id
          WHERE l.post_id = ${postId} AND l.user_id <> ${post.authorId} AND u.is_ai = false) AS likes,
        (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM (
           SELECT COUNT(*) AS c FROM comments cm JOIN users u ON u.id = cm.author_id
           WHERE cm.post_id = ${postId} AND cm.author_id <> ${post.authorId} AND u.is_ai = false
           GROUP BY cm.author_id) s) AS comments,
        (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM (
           SELECT COUNT(*) AS c FROM comments cm JOIN users u ON u.id = cm.author_id
           WHERE cm.post_id = ${postId} AND cm.author_id <> ${post.authorId} AND u.is_ai = false
             AND LENGTH(cm.content) > 50
           GROUP BY cm.author_id) s) AS deep_comments,
        (SELECT COUNT(*) FROM post_shares s JOIN users u ON u.id = s.user_id
          WHERE s.post_id = ${postId} AND s.user_id <> ${post.authorId} AND u.is_ai = false) AS shares
    `);
    const row = ((result?.rows ?? result)?.[0] ?? {}) as Record<string, unknown>;
    const ageHours = Math.max(0, (Date.now() - new Date(post.createdAt).getTime()) / (1000 * 60 * 60));
    return computeCIS({
      likes: safeCount(row.likes),
      comments: safeCount(row.comments),
      deepComments: safeCount(row.deep_comments),
      saves: 0,
      shares: safeCount(row.shares),
      ageHours,
    });
  } catch {
    return 0;
  }
}


/**
 * Redesign inputs in one aggregate query (no N+1, no polling).
 * Verified outcomes = completed commissions + completed Workspace
 * applications with real (non-AI, non-self) counterparties, capped at
 * 3 counted outcomes per counterparty. Earnings toggle state is
 * irrelevant: completed work counts whether or not money features are
 * on.
 *
 * Workspace reviews (0080) feed the same component without
 * double-counting: the job/commission already counts for the
 * worker/creator side above, so a visible >=4-star review adds an
 * outcome only for the side not already counted (employer, client, or
 * either side of a completed collaboration room), capped at 3 per
 * reviewer. Hidden reviews and AI reviewers never count. The pure
 * mirror of this rule is trustCountedReviewOutcomes in
 * features/reviews/review.logic.ts.
 */
async function trustInputs(
  userId: number,
  engagement: EngagementCounts & { uniqueTypes: number },
  cvs: number,
  avgCis: number,
): Promise<{ inputs: TrustInputs; isAi: boolean; isPlatformTrusted: boolean }> {
  const [account] = await db
    .select({
      role: usersTable.role,
      isOfficialAccount: usersTable.isOfficialAccount,
      isAi: usersTable.isAi,
      emailVerified: usersTable.emailVerified,
      avatarUrl: usersTable.avatarUrl,
      bio: usersTable.bio,
      headline: usersTable.headline,
      location: usersTable.location,
      website: usersTable.website,
      twoFactorEnabled: usersTable.twoFactorEnabled,
      onboardingComplete: usersTable.onboardingComplete,
      createdAt: usersTable.createdAt,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);

  const result: any = await db.execute(sql`
    WITH activity AS (
      SELECT created_at FROM posts WHERE author_id = ${userId}
      UNION ALL
      SELECT created_at FROM comments WHERE author_id = ${userId}
    ),
    commission_outcomes AS (
      SELECT cr.from_user_id AS cp, COUNT(*) AS c
      FROM commission_requests cr
      JOIN users u ON u.id = cr.from_user_id
      WHERE cr.to_creator_id = ${userId} AND cr.status = 'completed'
        AND cr.from_user_id <> ${userId} AND u.is_ai = false
      GROUP BY cr.from_user_id
    ),
    job_outcomes AS (
      SELECT j.author_id AS cp, COUNT(*) AS c
      FROM opportunity_applications oa
      JOIN jobs j ON j.id = oa.job_id
      JOIN users u ON u.id = j.author_id
      WHERE oa.applicant_id = ${userId} AND oa.status = 'completed'
        AND j.author_id <> ${userId} AND u.is_ai = false
      GROUP BY j.author_id
    ),
    review_outcomes AS (
      SELECT wr.reviewer_id AS cp, COUNT(*) AS c
      FROM workspace_reviews wr
      JOIN users u ON u.id = wr.reviewer_id
      WHERE wr.reviewee_id = ${userId} AND wr.status = 'visible'
        AND wr.stars >= 4 AND wr.reviewer_id <> ${userId} AND u.is_ai = false
        AND (
          wr.transaction_type = 'collaboration_room'
          OR (wr.transaction_type = 'application' AND EXISTS (
            SELECT 1 FROM opportunity_applications oa
            WHERE oa.id = wr.transaction_id AND oa.applicant_id = wr.reviewer_id))
          OR (wr.transaction_type = 'commission' AND EXISTS (
            SELECT 1 FROM commission_requests cr
            WHERE cr.id = wr.transaction_id AND cr.to_creator_id = wr.reviewer_id))
        )
      GROUP BY wr.reviewer_id
    )
    SELECT
      (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM commission_outcomes)
        + (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM job_outcomes)
        + (SELECT COALESCE(SUM(LEAST(c, 3)), 0) FROM review_outcomes) AS verified_outcomes,
      (SELECT COUNT(DISTINCT DATE_TRUNC('week', created_at)) FROM activity) AS active_weeks,
      (SELECT COUNT(DISTINCT DATE_TRUNC('week', created_at)) FROM activity
        WHERE created_at >= now() - interval '90 days') AS active_weeks_90,
      (SELECT COUNT(DISTINCT DATE_TRUNC('day', created_at)) FROM activity
        WHERE created_at >= now() - interval '90 days') AS active_days_90,
      (SELECT MAX(created_at) FROM activity) AS last_active_at,
      (SELECT COALESCE(string_agg(DISTINCT to_char(DATE_TRUNC('week', created_at), 'YYYY-MM-DD'), ','), '')
        FROM activity WHERE created_at >= now() - interval '26 weeks') AS week_starts,
      (SELECT COUNT(DISTINCT se.from_user_id) FROM skill_endorsements se
        JOIN users u ON u.id = se.from_user_id
        WHERE se.to_user_id = ${userId} AND se.from_user_id <> ${userId} AND u.is_ai = false) AS endorsers,
      (SELECT COUNT(DISTINCT se.from_user_id) FROM skill_endorsements se
        JOIN users u ON u.id = se.from_user_id
        JOIN user_trust_scores t ON t.user_id = se.from_user_id
        WHERE se.to_user_id = ${userId} AND se.from_user_id <> ${userId} AND u.is_ai = false
          AND t.creator_level IN ('established', 'featured', 'luminary')) AS established_endorsers,
      (SELECT COUNT(*) FROM group_members
        WHERE user_id = ${userId} AND status = 'active'
          AND role IN ('owner', 'admin', 'moderator')) AS group_roles,
      (SELECT COALESCE(SUM(severity), 0) FROM moderation_strikes
        WHERE user_id = ${userId}
          AND (expires_at IS NULL OR expires_at > now())
          AND appeal_status <> 'overturned') AS strike_severity
  `);
  const row = ((result?.rows ?? result)?.[0] ?? {}) as Record<string, unknown>;

  // Week streak: consecutive active weeks ending this or last week.
  const weekStarts = new Set(
    String(row.week_starts ?? "").split(",").filter(Boolean),
  );
  const mondayOf = (d: Date) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dow = (x.getUTCDay() + 6) % 7;
    x.setUTCDate(x.getUTCDate() - dow);
    return x;
  };
  let cursor = mondayOf(new Date());
  const key = (d: Date) => d.toISOString().slice(0, 10);
  if (!weekStarts.has(key(cursor))) cursor.setUTCDate(cursor.getUTCDate() - 7);
  let weekStreak = 0;
  while (weekStarts.has(key(cursor))) {
    weekStreak++;
    cursor.setUTCDate(cursor.getUTCDate() - 7);
  }

  const lastActive = row.last_active_at ? new Date(row.last_active_at as string) : null;
  const idleDays = lastActive
    ? Math.max(0, Math.floor((Date.now() - lastActive.getTime()) / 86400000))
    : null;
  const profileFields = [
    account?.avatarUrl, account?.bio, account?.headline,
    account?.location || account?.website,
  ].filter((v) => typeof v === "string" && v.trim().length > 0).length;

  return {
    isAi: account?.isAi === true,
    isPlatformTrusted:
      isTrustPinnedAccount(account),
    inputs: {
      verifiedOutcomes: safeCount(row.verified_outcomes),
      qualityInteractions:
        safeCount(engagement.deepComments) + safeCount(engagement.saves) +
        safeCount(engagement.appreciations),
      activeWeeks: safeCount(row.active_weeks),
      activeWeeks90: safeCount(row.active_weeks_90),
      weekStreak,
      activeDays90: safeCount(row.active_days_90),
      behaviorPenalty: await behaviorPenalty(userId),
      cvs,
      avgCis,
      appreciations: safeCount(engagement.appreciations),
      likes: safeCount(engagement.likes),
      distinctPeers: safeCount(engagement.distinctPeers),
      endorsers: safeCount(row.endorsers),
      establishedEndorsers: safeCount(row.established_endorsers),
      groupRoles: safeCount(row.group_roles),
      strikeSeverity: safeCount(row.strike_severity),
      emailVerified: account?.emailVerified === true,
      profileCompleteness: profileFields / 4,
      accountAgeDays: account?.createdAt
        ? Math.max(0, Math.floor((Date.now() - new Date(account.createdAt).getTime()) / 86400000))
        : 0,
      twoFactorEnabled: account?.twoFactorEnabled === true,
      onboardingComplete: account?.onboardingComplete === true,
      idleDays,
    },
  };
}

export interface CalculatedTrust {
  uti: number; cvs: number; bcs: number; cts: number; avgCis: number;
  verifiedOutcomes: number; consistency: number; contentQuality: number;
  communityTrust: number; identityScore: number;
  activeWeeks: number; qualityInteractions: number; verifiedOutcomeCount: number;
  formulaVersion: number;
  tier: string; creatorLevel: string; visibilityMultiplier: number;
  isAi: boolean;
  result: TrustResult | null;
  inputs: TrustInputs | null;
}

export async function calculateUTI(userId: number): Promise<CalculatedTrust> {
  try {
    const [engagement, bcs] = await Promise.all([
      eligibleEngagement(userId),
      calculateBCS(userId),
    ]);
    const cvs = computeCVS(engagement);
    const cts = computeCTS(engagement);

    const userPosts = await db
      .select({ id: postsTable.id })
      .from(postsTable)
      .where(and(eq(postsTable.authorId, userId), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false)))
      .limit(20);
    const avgCis = userPosts.length > 0
      ? computeAvgCIS(await Promise.all(userPosts.map(p => calculateCIS(p.id))))
      : 0;

    const { inputs, isAi, isPlatformTrusted } = await trustInputs(userId, engagement, cvs, avgCis);
    const result = computeTrust(inputs);
    const uti = isPlatformTrusted ? 100 : result.score;
    const creatorLevel = isPlatformTrusted ? "luminary" : result.level;
    const tier = legacyTierFromLevel(creatorLevel);
    const visibilityMultiplier = visibilityForTier(uti, tier);

    return {
      uti, cvs: clamp(cvs), bcs: clamp(bcs), cts: clamp(cts), avgCis,
      verifiedOutcomes: result.components.verifiedOutcomes,
      consistency: result.components.consistency,
      contentQuality: result.components.contentQuality,
      communityTrust: result.components.communityTrust,
      identityScore: result.components.identity,
      activeWeeks: inputs.activeWeeks,
      qualityInteractions: inputs.qualityInteractions,
      verifiedOutcomeCount: inputs.verifiedOutcomes,
      formulaVersion: 2,
      tier, creatorLevel, visibilityMultiplier,
      isAi, result, inputs,
    };
  } catch (err) {
    logger.warn({ err, userId }, "trust_calculate_failed");
    return { ...DEFAULT_SCORES, isAi: false, result: null, inputs: null };
  }
}

export async function updateUserTrustScore(userId: number) {
  const rawScores = await calculateUTI(userId);
  const existing = await db.select().from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, userId)).limit(1);

  // Anti-farm gain caps: upward +2/day, +5/week; drops uncapped.
  // Platform-trusted accounts (forced 100) are exempt. Components are
  // stored as computed; the stored UTI/level are the capped values.
  const [account] = await db
    .select({ role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount })
    .from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  const isPlatformTrusted = isTrustPinnedAccount(account);

  // Pinned owner/official: stored score is 100 unconditionally, even
  // if calculateUTI errored into DEFAULT_SCORES (uti 0) above.
  let cappedUti = isPlatformTrusted ? 100 : rawScores.uti;
  if (!isPlatformTrusted) {
    const baselineAt = async (windowMs: number): Promise<number | null> => {
      const [row] = await db
        .select({ uti: trustScoreHistoryTable.uti })
        .from(trustScoreHistoryTable)
        .where(and(
          eq(trustScoreHistoryTable.userId, userId),
          lte(trustScoreHistoryTable.recordedAt, new Date(Date.now() - windowMs)),
        ))
        .orderBy(desc(trustScoreHistoryTable.recordedAt))
        .limit(1);
      return row ? Number(row.uti) : null;
    };
    cappedUti = applyGainCaps({
      rawUti: rawScores.uti,
      currentUti: existing.length > 0 ? Number(existing[0].uti) : null,
      baseline24h: existing.length > 0 ? await baselineAt(24 * 60 * 60 * 1000) : null,
      baseline7d: existing.length > 0 ? await baselineAt(7 * 24 * 60 * 60 * 1000) : null,
    });
  }
  // Stored level respects gates at the capped score, not score alone.
  // Transition: pre-launch (AI users only) so no grace period is kept;
  // gain caps already stop the formula switch minting status, and
  // drops from the new formula are uncapped by design.
  const { result: _result, inputs: _inputs, isAi: _isAi, ...storable } = rawScores;
  const cappedLevel = isPlatformTrusted
    ? "luminary"
    : rawScores.inputs
      ? gatedLevel(cappedUti, rawScores.inputs, rawScores.identityScore)
      : getCreatorLevel(cappedUti);
  const scores = {
    ...storable,
    uti: cappedUti,
    creatorLevel: cappedLevel,
    tier: legacyTierFromLevel(cappedLevel),
    visibilityMultiplier: visibilityForTier(cappedUti, legacyTierFromLevel(cappedLevel)),
  };
  const newLevel = scores.creatorLevel;

  const recordHistory = async (uti: number) => {
    try {
      await db.insert(trustScoreHistoryTable).values({ userId, uti });
    } catch { /* history is best-effort; caps fall back to current score */ }
  };

  let prevLevel: string | null = null;
  if (existing.length > 0) {
    prevLevel = existing[0].creatorLevel ?? null;
    const levelChanged = prevLevel !== newLevel;
    const [updated] = await db
      .update(userTrustScoresTable)
      .set({
        ...scores,
        creatorLevel: newLevel,
        ...(levelChanged ? { levelUpdatedAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(userTrustScoresTable.userId, userId))
      .returning();

    if (levelChanged && prevLevel && prevLevel !== "new_voice") {
      (async () => {
        try {
          const [user] = await db.select({ username: usersTable.username }).from(usersTable).where(eq(usersTable.id, userId));
          const levelLabels: Record<string, string> = {
            rising: "Rising Voice",
            established: "Established Voice",
            featured: "Featured Voice",
            luminary: "Luminary",
          };
          const label = levelLabels[newLevel];
          if (label) {
            const { notify } = await import("../notifications/notification.service");
            await notify({
              userId,
              type: "level_up",
              message: `You've reached ${label}! Your voice is finding its place in the hive.`,
              url: "/dashboard",
            });
          }
        } catch (err) {
          logger.warn({ err, userId }, "level_up_notification_failed");
        }
      })();
    }

    if (Math.abs(scores.uti - Number(existing[0].uti)) >= 0.1) {
      await recordHistory(scores.uti);
    }

    // Proximity nudge - fire after level-up check so it doesn't fire on the same update
    void sendLevelProximityNudge(userId, newLevel, scores.uti);

    return updated;
  }

  const [created] = await db.insert(userTrustScoresTable).values({ userId, ...scores, creatorLevel: newLevel }).returning();
  await recordHistory(scores.uti);
  return created;
}

export async function updateUserTrustScoreSafe(userId: number | null | undefined) {
  if (!userId || userId <= 0) return null;
  try {
    return await updateUserTrustScore(userId);
  } catch {
    return null;
  }
}

export async function recordBehaviorEvent(userId: number, eventType: string, severity = 1, details?: string) {
  try {
    await db.insert(behaviorEventsTable).values({
      userId,
      eventType,
      severity: Math.max(1, Math.min(10, Math.round(severity))),
      details: details ? details.slice(0, 1000) : null,
    });
    return updateUserTrustScoreSafe(userId);
  } catch {
    return null;
  }
}

export async function getUserTrustScore(userId: number) {
  const [[score], [account]] = await Promise.all([
    db.select().from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, userId)),
    db.select({ role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1),
  ]);

  if (isTrustPinnedAccount(account)) {
    const platformTrust = {
      uti: 100,
      tier: "trusted",
      creatorLevel: "luminary",
      visibilityMultiplier: 1.2,
    };
    return score ? { ...score, ...platformTrust } : { userId, ...DEFAULT_SCORES, ...platformTrust };
  }

  return score ?? null;
}

// UTI is the Trust Score shown as /100. Creator Level is its canonical label.
const LEVEL_THRESHOLDS: Array<{ level: string; min: number }> = [
  { level: "luminary",    min: 85 },
  { level: "featured",    min: 70 },
  { level: "established", min: 55 },
  { level: "rising",      min: 30 },
  { level: "new_voice",   min: 0  },
];

const LEVEL_NAMES: Record<string, string> = {
  new_voice:   "New Voice",
  rising:      "Rising Creator",
  established: "Established Creator",
  featured:    "Featured Creator",
  luminary:    "Luminary",
};

function getNextLevelEntry(currentLevel: string): { level: string; min: number } | null {
  const sorted = [...LEVEL_THRESHOLDS].sort((a, b) => a.min - b.min);
  const idx = sorted.findIndex(t => t.level === currentLevel);
  if (idx === -1 || idx === sorted.length - 1) return null;
  return sorted[idx + 1] ?? null;
}

export function getCreatorLevel(uti: number): string {
  for (const { level, min } of LEVEL_THRESHOLDS) {
    if (uti >= min) return level;
  }
  return "new_voice";
}

export interface LevelProgress {
  level: string;
  levelName: string;
  /** Score at which the current level starts. */
  levelMin: number;
  nextLevel: string | null;
  nextLevelName: string | null;
  /** Score needed for the next level, or null at the top level. */
  nextLevelMin: number | null;
  /** Points still needed to reach the next level (0 at the top level). */
  pointsToNextLevel: number;
  /** 0-100 progress through the current level band. */
  progressPercent: number;
}

/** Owner-facing progress toward the next Creator Level. Display only. */
export function getLevelProgress(uti: number, gatedLevelOverride?: string | null): LevelProgress {
  const score = clamp(uti);
  const level = gatedLevelOverride && LEVEL_NAMES[gatedLevelOverride]
    ? gatedLevelOverride
    : getCreatorLevel(score);
  const levelMin = LEVEL_THRESHOLDS.find((t) => t.level === level)?.min ?? 0;
  const next = getNextLevelEntry(level);
  if (!next) {
    return {
      level,
      levelName: LEVEL_NAMES[level] ?? level,
      levelMin,
      nextLevel: null,
      nextLevelName: null,
      nextLevelMin: null,
      pointsToNextLevel: 0,
      progressPercent: 100,
    };
  }
  const band = next.min - levelMin;
  return {
    level,
    levelName: LEVEL_NAMES[level] ?? level,
    levelMin,
    nextLevel: next.level,
    nextLevelName: LEVEL_NAMES[next.level] ?? next.level,
    nextLevelMin: next.min,
    pointsToNextLevel: Math.max(0, Math.ceil(next.min - score)),
    progressPercent: band > 0
      ? Math.min(100, Math.max(0, Math.round(((score - levelMin) / band) * 100)))
      : 100,
  };
}

async function sendLevelProximityNudge(userId: number, currentLevel: string, currentUti: number): Promise<void> {
  try {
    const next = getNextLevelEntry(currentLevel);
    if (!next) return;

    const currentMin = LEVEL_THRESHOLDS.find(t => t.level === currentLevel)?.min ?? 0;
    const pointsNeeded = next.min - currentUti;
    const totalGap = next.min - currentMin;
    if (totalGap <= 0 || pointsNeeded <= 0) return;

    const percentLeft = (pointsNeeded / totalGap) * 100;
    if (percentLeft > 15) return;

    const { getRedis } = await import("../../lib/redis");
    const redis = getRedis();
    const throttleKey = `level-nudge:${userId}:${next.level}`;
    const alreadySent = redis ? await redis.get(throttleKey) : null;
    if (alreadySent) return;

    const { notify } = await import("../notifications/notification.service");
    await notify({
      userId,
      type: "milestone",
      title: `You're close to ${LEVEL_NAMES[next.level] ?? next.level}`,
      message: `Just ${Math.ceil(pointsNeeded)} more trust points to reach ${LEVEL_NAMES[next.level] ?? next.level}. Keep sharing and connecting to get there.`,
      url: `/dashboard`,
    });
    if (redis) await redis.set(throttleKey, "1", { ex: 48 * 3600 });
  } catch { /* non-fatal */ }
}
