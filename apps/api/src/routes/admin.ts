import { Router } from "express";
import { db } from "@workspace/db";
import {
  usersTable, postsTable, likesTable, commentsTable, commentLikesTable, postSharesTable, repostsTable,
  reportsTable, moderationStrikesTable, adminLogsTable, systemSettingsTable, followsTable,
  userTrustScoresTable, topicsTable, moderationRulesTable, adminNotesTable,
  behaviorEventsTable, reputationEventsTable, blockedEmailAttemptsTable, translationCacheTable,
  boostRequestsTable,
  inviteCodesTable, referralAttributionsTable, workHistoryTable, educationHistoryTable, messagesTable, groupMembersTable, groupsTable,
} from "@workspace/db/schema";
import { eq, desc, asc, and, count, ne, lt, sql, inArray, or, gt, gte, isNotNull, ilike } from "drizzle-orm";
import { requireAdmin, requireModeratorOrAdmin, requireSuperAdmin, requirePermission, hasPermission } from "../middleware/admin";
import { getAllFeatureFlags, reloadFeatureFlags, isFeatureEnabled, parseFeatureFlagUpdates } from "../lib/featureFlags";
import { maskEmail, canModerateTarget, canStaffReadPost, clusterAccounts, bucketReports, parsePageParams } from "../features/admin/admin.logic";
import { sendEmail } from "../features/email/email.service";
import { notify, notifyOfficialNotice } from "../features/notifications/notification.service";
import { BOOST_PLANS, type PlanKey } from "../features/boost/boost.routes";
import { boostIneligibilityReason, computeBoostWindow } from "../features/boost/boost.logic";
import { deleteCachePattern } from "../lib/cache";
import { memDeletePattern } from "../lib/memCache";
import * as MessagingService from "../features/messaging/messaging.service";
import * as PostService from "../features/posts/post.service";
import { permanentlyDeleteAccountData } from "../features/profiles/accountDeletion.service";
import { getOfficialSystemAccountId } from "../lib/officialSystemAccount";
import { addJob, getQueue } from "../lib/queue/queue";
import { getUserTrustScore } from "../features/trust/trust.service";
import { invalidateUserCache } from "../features/profiles/profile.service";
import { calculateCoinBalance } from "../features/rewards/rewards.service";
import { applyAdsEnabledToggle } from "../features/ads/ad.lifecycle";
import { collectCommentThreadIds } from "../features/posts/commentModeration.service";
import { sanitizedPostFields } from "../lib/sanitize";

const router = Router();
router.use(requireModeratorOrAdmin);

const DEFAULT_SETTINGS: Record<string, string> = {
  post_creation_enabled: "true",
};

async function auditLog(adminId: number, action: string, targetType: string, targetId?: number, details?: string) {
  await db.insert(adminLogsTable).values({ adminId, action, targetType, targetId: targetId ?? null, details: details ?? null });
}

const rateLimits = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(adminId: number, action: string, max = 20): boolean {
  const key = `${adminId}:${action}`;
  const now = Date.now();
  const entry = rateLimits.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimits.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count++;
  return true;
}

async function getRewardActivityCounts(userIds: number[]): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  if (userIds.length === 0) return result;
  const [posts, comments] = await Promise.all([
    db.select({ userId: postsTable.authorId, total: count() })
      .from(postsTable)
      .where(and(inArray(postsTable.authorId, userIds), eq(postsTable.isDeleted, false)))
      .groupBy(postsTable.authorId),
    db.select({ userId: commentsTable.authorId, total: count() })
      .from(commentsTable)
      .where(inArray(commentsTable.authorId, userIds))
      .groupBy(commentsTable.authorId),
  ]);
  for (const item of [...posts, ...comments]) {
    result.set(item.userId, (result.get(item.userId) ?? 0) + Number(item.total));
  }
  return result;
}

router.get("/stats", requirePermission("view_analytics"), async (req, res) => {
  const trustLevel = sql<string>`CASE WHEN ${usersTable.role} = 'super_admin' OR ${usersTable.isOfficialAccount} THEN 'luminary' ELSE COALESCE(${userTrustScoresTable.creatorLevel}, 'new_voice') END`;
  const now = new Date();
  // Every count matches its dashboard label exactly: published posts
  // only (not drafts/scheduled), bans still in force (not expired
  // temporary restrictions), boost requests awaiting a decision
  // (not unpaid checkouts), and AI/official accounts broken out of
  // the user total instead of inflating "users".
  const [
    [userCount], [aiUserCount], [postCount], [reportCount], [bannedCount],
    [pendingBoostCount], [pendingPaymentBoostCount], [activeBoostCount],
    [officialAccountCount], [boostRevenue], trustDistribution,
  ] = await Promise.all([
    db.select({ count: count() }).from(usersTable).where(eq(usersTable.isDeleted, false)),
    db.select({ count: count() }).from(usersTable).where(and(eq(usersTable.isDeleted, false), eq(usersTable.isAi, true))),
    db.select({ count: count() }).from(postsTable).where(and(eq(postsTable.isDeleted, false), eq(postsTable.isPublished, true))),
    db.select({ count: count() }).from(reportsTable).where(eq(reportsTable.status, "pending")),
    db.select({ count: count() }).from(usersTable).where(and(
      eq(usersTable.isBanned, true),
      eq(usersTable.isDeleted, false),
      sql`(${usersTable.bannedUntil} IS NULL OR ${usersTable.bannedUntil} > ${now})`,
    )),
    db.select({ count: count() }).from(boostRequestsTable).where(eq(boostRequestsTable.status, "pending")),
    db.select({ count: count() }).from(boostRequestsTable).where(eq(boostRequestsTable.status, "pending_payment")),
    db.select({ count: count() }).from(boostRequestsTable).where(and(
      eq(boostRequestsTable.status, "approved"),
      gt(boostRequestsTable.boostEndsAt, now),
      sql`(${boostRequestsTable.boostStartsAt} IS NULL OR ${boostRequestsTable.boostStartsAt} <= now())`,
    )),
    db.select({ count: count() }).from(usersTable).where(eq(usersTable.isOfficialAccount, true)),
    // Revenue is every paid boost (active or expired), net of refund
    // credits. Counting only currently-approved rows made revenue
    // drop to zero as boosts expired.
    db.select({ total: sql<number>`COALESCE(SUM(paid_amount_cents - refund_credit_cents), 0)` })
      .from(boostRequestsTable)
      .where(sql`paid_amount_cents IS NOT NULL`),
    db.select({ level: trustLevel, count: count() })
      .from(usersTable)
      .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, usersTable.id))
      .where(eq(usersTable.isDeleted, false))
      .groupBy(trustLevel),
  ]);
  return res.json({
    totalUsers: userCount?.count ?? 0,
    aiUsers: aiUserCount?.count ?? 0,
    totalPosts: postCount?.count ?? 0,
    pendingReports: reportCount?.count ?? 0,
    bannedUsers: bannedCount?.count ?? 0,
    pendingBoosts: pendingBoostCount?.count ?? 0,
    pendingPaymentBoosts: pendingPaymentBoostCount?.count ?? 0,
    activeBoosts: activeBoostCount?.count ?? 0,
    officialAccounts: officialAccountCount?.count ?? 0,
    totalBoostRevenueCents: boostRevenue?.total ?? 0,
    trustDistribution,
  });
});

router.get("/pulse", requirePermission("view_analytics"), async (_req, res) => {
  const activity = await db.execute(sql`
    WITH days AS (
      SELECT (current_date - offsets.day_offset)::date AS day
      FROM generate_series(0, 6) AS offsets(day_offset)
    )
    SELECT
      to_char(days.day, 'YYYY-MM-DD') AS day,
      (SELECT COUNT(*)::int FROM users u WHERE u.is_deleted = false AND u.created_at >= days.day AND u.created_at < days.day + INTERVAL '1 day') AS signups,
      (SELECT COUNT(*)::int FROM posts p WHERE p.is_deleted = false AND p.is_published = true AND p.created_at >= days.day AND p.created_at < days.day + INTERVAL '1 day') AS posts,
      (SELECT COUNT(*)::int FROM reports r WHERE r.created_at >= days.day AND r.created_at < days.day + INTERVAL '1 day') AS reports,
      (SELECT COUNT(*)::int FROM boost_requests b WHERE b.created_at >= days.day AND b.created_at < days.day + INTERVAL '1 day') AS boosts
    FROM days
    ORDER BY days.day
  `);
  return res.json({ days: activity.rows });
});

router.get("/users", requirePermission("view_users"), async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const deletedOnly = req.query.deleted === "true";
  if (deletedOnly && (req as any).currentUser.role !== "super_admin") {
    return res.status(403).json({ error: "Only the QuillHive team can view deleted accounts" });
  }
  const escapedQuery = query.replace(/[\\%_]/g, "\\$&");
  const userFilter = and(
    eq(usersTable.isDeleted, deletedOnly),
    ...(query.length >= 2 ? [or(
      ilike(usersTable.username, `%${escapedQuery}%`),
      ilike(usersTable.email, `%${escapedQuery}%`),
      ilike(usersTable.displayName, `%${escapedQuery}%`),
    )!] : []),
  );
  const users = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      email: usersTable.email,
      displayName: usersTable.displayName,
      role: usersTable.role,
      isOfficialAccount: usersTable.isOfficialAccount,
      isBanned: usersTable.isBanned,
      bannedAt: usersTable.bannedAt,
      bannedUntil: usersTable.bannedUntil,
      banReason: usersTable.banReason,
      isDeleted: usersTable.isDeleted,
      deletedAt: usersTable.deletedAt,
      avatarUrl: usersTable.avatarUrl,
      createdAt: usersTable.createdAt,
      uti: userTrustScoresTable.uti,
      creatorLevel: userTrustScoresTable.creatorLevel,
      tier: userTrustScoresTable.tier,
    })
    .from(usersTable)
    .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, usersTable.id))
    .where(userFilter)
    .orderBy(desc(usersTable.createdAt))
    .limit(limit).offset((page - 1) * limit);
  const [total] = await db.select({ count: count() }).from(usersTable).where(userFilter);
  const canSeeRawEmail = (req as any).currentUser.role !== "moderator";
  return res.json({
    users: users.map((user) => {
      const platformTrusted = user.role === "super_admin" || user.isOfficialAccount;
      return {
        ...user,
        // Moderators moderate accounts; they do not need raw emails.
        email: canSeeRawEmail ? user.email : maskEmail(user.email),
        uti: platformTrusted ? 100 : user.uti ?? 0,
        creatorLevel: platformTrusted ? "luminary" : user.creatorLevel ?? "new_voice",
        tier: platformTrusted ? "trusted" : user.tier ?? "restricted",
      };
    }),
    total: total?.count ?? 0,
    page,
    limit,
  });
});

router.get("/referrals", requirePermission("view_analytics"), async (_req, res) => {
  const [programEnabled, rewardsEnabled] = await Promise.all([
    isFeatureEnabled("referral_program_enabled"),
    isFeatureEnabled("referral_rewards_enabled"),
  ]);
  const referrers = await db.execute(sql`
    SELECT u.id, u.username, u.display_name AS "displayName",
           COUNT(DISTINCT r.id)::int AS "referredUserCount",
           COUNT(DISTINCT i.id)::int AS "inviteCodeCount",
           COUNT(DISTINCT a.id) FILTER (WHERE a.status = 'credited')::int AS "creditedCount",
           COUNT(DISTINCT a.id) FILTER (WHERE a.status IN ('flagged_self', 'flagged_same_network'))::int AS "flaggedCount"
    FROM users u
    LEFT JOIN users r ON r.referred_by = u.id AND r.is_deleted = false
    LEFT JOIN invite_codes i ON i.created_by = u.id
    LEFT JOIN referral_attributions a ON a.inviter_id = u.id
    WHERE u.is_deleted = false
    GROUP BY u.id, u.username, u.display_name
    HAVING COUNT(DISTINCT r.id) > 0 OR COUNT(DISTINCT a.id) > 0
    ORDER BY COUNT(DISTINCT r.id) DESC, u.created_at ASC
    LIMIT 100
  `);
  const statusTotals = await db
    .select({ status: referralAttributionsTable.status, total: count() })
    .from(referralAttributionsTable)
    .groupBy(referralAttributionsTable.status);
  const recentAttributions = await db.execute(sql`
    SELECT a.id, a.status, a.reward_bonus AS "rewardBonus", a.created_at AS "createdAt",
           inv.id AS "inviterId", inv.username AS "inviterUsername", inv.display_name AS "inviterDisplayName",
           ref.id AS "referredId", ref.username AS "referredUsername", ref.display_name AS "referredDisplayName"
    FROM referral_attributions a
    JOIN users inv ON inv.id = a.inviter_id
    JOIN users ref ON ref.id = a.referred_user_id
    ORDER BY a.created_at DESC
    LIMIT 100
  `);
  const inviteCodes = await db
    .select({ createdBy: inviteCodesTable.createdBy, code: inviteCodesTable.code, usedBy: inviteCodesTable.usedBy, createdAt: inviteCodesTable.createdAt })
    .from(inviteCodesTable)
    .orderBy(desc(inviteCodesTable.createdAt))
    .limit(200);
  const sources = await db.execute(sql`
    SELECT COALESCE(NULLIF(TRIM(referral_source), ''), 'unknown') AS source,
           COUNT(*)::int AS count
    FROM users
    WHERE is_deleted = false AND referral_source IS NOT NULL
    GROUP BY COALESCE(NULLIF(TRIM(referral_source), ''), 'unknown')
    ORDER BY COUNT(*) DESC
  `);
  return res.json({
    programEnabled,
    rewardsEnabled,
    referrers: referrers.rows,
    inviteCodes,
    referralSources: sources.rows,
    statusTotals: statusTotals.map((row) => ({ status: row.status, total: Number(row.total) })),
    recentAttributions: recentAttributions.rows,
  });
});

router.get("/suspicious-clusters", requireAdmin, async (_req, res) => {
  const candidates = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      createdAt: usersTable.createdAt,
      referredBy: usersTable.referredBy,
      isBanned: usersTable.isBanned,
      signupIpHash: usersTable.signupIpHash,
    })
    .from(usersTable)
    .where(and(eq(usersTable.isDeleted, false), isNotNull(usersTable.signupIpHash)))
    .orderBy(asc(usersTable.signupIpHash), asc(usersTable.createdAt));

  const byHash = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    if (!candidate.signupIpHash) continue;
    const group = byHash.get(candidate.signupIpHash) ?? [];
    group.push(candidate);
    byHash.set(candidate.signupIpHash, group);
  }

  const clusters: Array<{
    id: string;
    accountCount: number;
    firstCreatedAt: Date;
    accounts: Array<{
      id: number;
      username: string;
      displayName: string;
      createdAt: Date;
      usedReferralCode: boolean;
      isBanned: boolean;
    }>;
  }> = [];
  let clusterIndex = 0;

  for (const accounts of byHash.values()) {
    for (const matching of clusterAccounts(accounts)) {
      clusters.push({
        id: `cluster-${clusterIndex++}`,
        accountCount: matching.length,
        firstCreatedAt: matching[0].createdAt,
        accounts: matching.map(({ id, username, displayName, createdAt, referredBy, isBanned }) => ({
          id,
          username,
          displayName,
          createdAt,
          usedReferralCode: referredBy !== null,
          isBanned,
        })),
      });
    }
  }

  return res.json({ clusters });
});

router.post("/users/:id/notice", requireSuperAdmin, async (req: any, res) => {
  const id = parseInt(req.params.id);
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message) return res.status(400).json({ error: "message is required" });
  if (message.length > 5000) return res.status(400).json({ error: "message must be 5000 characters or fewer" });
  if (!checkRateLimit(req.currentUser.id, "official_notice")) {
    return res.status(429).json({ error: "Too many notices. Try again in a minute." });
  }

  const [target] = await db
    .select({ id: usersTable.id, email: usersTable.email })
    .from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });

  const result = await notifyOfficialNotice({
    userId: id,
    actorId: await getOfficialSystemAccountId(),
    title: "A message from the QuillHive team",
    message,
    url: "/notifications",
    sendEmail: true,
  });
  await auditLog(req.currentUser.id, "official_notice_sent", "user", id, message);

  return res.status(201).json({ success: true, emailQueued: result.emailSent });
});

router.get("/support/status", requireSuperAdmin, async (_req, res) => {
  const superAdmins = await db
    .select({ id: usersTable.id, email: usersTable.email, displayName: usersTable.displayName })
    .from(usersTable)
    .where(and(eq(usersTable.role, "super_admin"), eq(usersTable.isDeleted, false)));
  return res.json({
    superAdminCount: superAdmins.length,
    superAdmins,
    ownerEmailConfigured: Boolean(process.env.OWNER_EMAIL),
  });
});

router.post("/communications/direct", requireSuperAdmin, async (req: any, res) => {
  const targetUserId = Number(req.body?.userId);
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) return res.status(400).json({ error: "userId must be a positive integer" });
  if (!content || content.length > 5_000) return res.status(400).json({ error: "content is required and must be 5000 characters or fewer" });
  if (!checkRateLimit(req.currentUser.id, "admin_direct_message")) return res.status(429).json({ error: "Too many messages. Try again in a minute." });

  try {
    const result = await MessagingService.sendAdminMessage(targetUserId, content);
    await auditLog(req.currentUser.id, "admin_direct_message_sent", "user", targetUserId, "Direct message sent");
    return res.status(201).json({ success: true, ...result });
  } catch (error: any) {
    if (error?.message === "User not found") return res.status(404).json({ error: error.message });
    if (error?.message === "Cannot message the official system account") return res.status(400).json({ error: error.message });
    throw error;
  }
});

async function enqueueOfficialBroadcast(adminId: number, title: string, message: string, postId?: number) {
  if (!/^rediss?:\/\//.test(process.env.BULLMQ_REDIS_URL ?? "")) {
    const error = new Error("Broadcast queue is unavailable. Configure the background worker and try again.");
    Object.assign(error, { status: 503 });
    throw error;
  }
  if (!checkRateLimit(adminId, "admin_broadcast", 5)) {
    const error = new Error("Too many broadcasts. Try again later.");
    Object.assign(error, { status: 429 });
    throw error;
  }
  const actorId = await getOfficialSystemAccountId();
  const jobId = await addJob("admin_notification_broadcast", { actorId, title, message, postId });
  if (!jobId) {
    const error = new Error("Broadcast queue is unavailable. Configure the background worker and try again.");
    Object.assign(error, { status: 503 });
    throw error;
  }
  await auditLog(
    adminId,
    postId == null ? "admin_notification_broadcast_queued" : "admin_feed_announcement_broadcast_queued",
    "users",
    undefined,
    JSON.stringify({ title, message, postId: postId ?? null }),
  );
  return jobId;
}

router.get("/communications/announcements", requireSuperAdmin, async (req, res) => {
  const requestedLimit = Number(req.query.limit);
  const requestedOffset = Number(req.query.offset);
  const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 50) : 20;
  const offset = Number.isInteger(requestedOffset) ? Math.max(requestedOffset, 0) : 0;
  const historyLimit = limit + offset + 1;
  const [posts, broadcasts] = await Promise.all([
    db.select({
    id: postsTable.id,
    title: postsTable.title,
    content: postsTable.content,
    createdAt: postsTable.createdAt,
    isPublished: postsTable.isPublished,
    boostEndsAt: boostRequestsTable.boostEndsAt,
  })
    .from(postsTable)
    .leftJoin(boostRequestsTable, and(
      eq(boostRequestsTable.postId, postsTable.id),
      eq(boostRequestsTable.status, "approved"),
      gt(boostRequestsTable.boostEndsAt, new Date()),
      sql`(${boostRequestsTable.boostStartsAt} IS NULL OR ${boostRequestsTable.boostStartsAt} <= now())`,
    ))
    .where(and(
      eq(postsTable.isOfficialPost, true),
      eq(postsTable.postCategory, "announcement"),
      eq(postsTable.isPublished, true),
      eq(postsTable.isDeleted, false),
    ))
    .orderBy(desc(postsTable.createdAt))
    .limit(historyLimit),
    db.select({
      id: adminLogsTable.id,
      details: adminLogsTable.details,
      createdAt: adminLogsTable.createdAt,
    })
      .from(adminLogsTable)
      .where(eq(adminLogsTable.action, "admin_notification_broadcast_queued"))
      .orderBy(desc(adminLogsTable.createdAt))
      .limit(historyLimit),
  ]);

  const feedAnnouncements = posts.map(post => ({
    ...post,
    historyId: `post-${post.id}`,
    postId: post.id,
    kind: "announcement" as const,
  }));
  const notificationBroadcasts = broadcasts.flatMap(broadcast => {
    let title = "A message from the QuillHive team";
    let content = broadcast.details ?? "";
    let isFeedAnnouncement = false;
    try {
      const parsed = JSON.parse(content) as { title?: unknown; message?: unknown; postId?: unknown };
      if (typeof parsed.title === "string") title = parsed.title;
      if (typeof parsed.message === "string") content = parsed.message;
      isFeedAnnouncement = parsed.postId != null;
    } catch {
      const separator = content.indexOf(": ");
      if (separator >= 0) {
        title = content.slice(0, separator);
        content = content.slice(separator + 2);
      }
      isFeedAnnouncement = posts.some(post => broadcast.details === `${post.title}: ${post.content}`);
    }
    if (isFeedAnnouncement) return [];
    return {
      id: broadcast.id,
      historyId: `broadcast-${broadcast.id}`,
      title,
      content,
      createdAt: broadcast.createdAt,
      postId: null,
      boostEndsAt: null,
      kind: "broadcast" as const,
    };
  });
  const history = [...feedAnnouncements, ...notificationBroadcasts]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const pageHistory = history.slice(offset, offset + limit);
  const hasMore = history.length > offset + limit;
  const postIds = pageHistory.flatMap(item => item.postId === null ? [] : [item.postId]);

  const [likes, comments] = postIds.length > 0 ? await Promise.all([
    db.select({ postId: likesTable.postId, total: count() })
      .from(likesTable)
      .where(inArray(likesTable.postId, postIds))
      .groupBy(likesTable.postId),
    db.select({ postId: commentsTable.postId, total: count() })
      .from(commentsTable)
      .where(inArray(commentsTable.postId, postIds))
      .groupBy(commentsTable.postId),
  ]) : [[], []];

  const likesByPost = new Map(likes.map(row => [row.postId, row.total]));
  const commentsByPost = new Map(comments.map(row => [row.postId, row.total]));
  return res.json({
    announcements: pageHistory.map(item => ({
      id: item.id,
      historyId: item.historyId,
      title: item.title,
      content: item.content,
      createdAt: item.createdAt,
      postId: item.postId,
      kind: item.kind,
      likesCount: item.postId === null ? null : likesByPost.get(item.postId) ?? 0,
      commentsCount: item.postId === null ? null : commentsByPost.get(item.postId) ?? 0,
      isBoosted: item.boostEndsAt !== null && item.boostEndsAt > new Date(),
    })),
    nextOffset: hasMore ? offset + limit : null,
  });
});

router.post("/communications", requireSuperAdmin, async (req: any, res) => {
  const mode = req.body?.mode;
  const userId = Number(req.body?.userId);
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!["message", "notification", "broadcast", "announcement"].includes(mode)) {
    return res.status(400).json({ error: "mode must be message, notification, broadcast, or announcement" });
  }
  if (!content || content.length > 5_000) {
    return res.status(400).json({ error: "content is required and must be 5000 characters or fewer" });
  }

  if (mode === "message") {
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "userId must be a positive integer" });
    }
    if (!checkRateLimit(req.currentUser.id, "admin_direct_message")) {
      return res.status(429).json({ error: "Too many messages. Try again in a minute." });
    }
    try {
      const result = await MessagingService.sendAdminMessage(userId, content);
      await auditLog(req.currentUser.id, "admin_direct_message_sent", "user", userId, "Direct message sent");
      return res.status(201).json({ success: true, ...result });
    } catch (error: any) {
      if (error?.message === "User not found") return res.status(404).json({ error: error.message });
      if (error?.message === "Cannot message the official system account") return res.status(400).json({ error: error.message });
      throw error;
    }
  }

  if (mode === "notification") {
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "userId must be a positive integer" });
    }
    if (!checkRateLimit(req.currentUser.id, "official_notice")) {
      return res.status(429).json({ error: "Too many notices. Try again in a minute." });
    }
    const [target] = await db.select({ id: usersTable.id })
      .from(usersTable)
      .where(and(eq(usersTable.id, userId), eq(usersTable.isDeleted, false)))
      .limit(1);
    if (!target) return res.status(404).json({ error: "User not found" });
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (title.length > 180) return res.status(400).json({ error: "title must be 180 characters or fewer" });
    const actorId = await getOfficialSystemAccountId();
    await notifyOfficialNotice({
      userId,
      actorId,
      title: title || "A message from the QuillHive team",
      message: content,
      url: "/notifications",
    });
    await auditLog(req.currentUser.id, "admin_official_notification_sent", "user", userId, content);
    return res.status(201).json({ success: true, userId });
  }

  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  if (title.length > 180) return res.status(400).json({ error: "title must be 180 characters or fewer" });
  if (mode === "announcement") {
    const interactionSettings = {
      commentsEnabled: req.body?.commentsEnabled,
      likesEnabled: req.body?.likesEnabled,
      repostsEnabled: req.body?.repostsEnabled,
      sharingEnabled: req.body?.sharingEnabled,
    };
    if (Object.values(interactionSettings).some(value => typeof value !== "boolean")) {
      return res.status(400).json({ error: "Announcement interaction settings must be boolean values" });
    }
    if (!title) return res.status(400).json({ error: "title is required for an announcement" });
    if (!/^rediss?:\/\//.test(process.env.BULLMQ_REDIS_URL ?? "")) {
      return res.status(503).json({ error: "Broadcast queue is unavailable. Configure the background worker and try again." });
    }
    const authorId = await getOfficialSystemAccountId();
    const now = new Date();
    const spotlightPlan = BOOST_PLANS.spotlight;
    const cleanAnnouncement = sanitizedPostFields({ type: "post", title, content, excerpt: content });
    const [post] = await db.transaction(async tx => {
      const [createdPost] = await tx.insert(postsTable).values({
        authorId,
        title: cleanAnnouncement.title,
        content: cleanAnnouncement.content,
        excerpt: cleanAnnouncement.excerpt,
        type: "post",
        isPublished: true,
        isOfficialPost: true,
        postCategory: "announcement",
        officialTargetAudience: "all",
        officialPostPriority: 10,
        aiTextScore: 0,
        ...interactionSettings,
      }).returning({ id: postsTable.id });

      await tx.insert(boostRequestsTable).values({
        userId: authorId,
        postId: createdPost.id,
        plan: "spotlight",
        durationHours: spotlightPlan.durationHours,
        reachMultiplier: spotlightPlan.reachMultiplier,
        placementPriority: spotlightPlan.placementPriority,
        status: "approved",
        paidAmountCents: 0,
        grantedByAdminId: req.currentUser.id,
        reviewedBy: req.currentUser.id,
        reviewedAt: now,
        boostStartsAt: now,
        boostEndsAt: new Date(now.getTime() + spotlightPlan.durationHours * 3_600_000),
        adminNote: "Default Spotlight boost for platform announcement",
      });
      return [createdPost] as const;
    });

    let jobId: string;
    try {
      jobId = await enqueueOfficialBroadcast(req.currentUser.id, title, content, post.id);
    } catch (error) {
      await db.update(postsTable).set({ isPublished: false, updatedAt: new Date() })
        .where(eq(postsTable.id, post.id));
      await db.update(boostRequestsTable).set({ status: "rejected" })
        .where(and(eq(boostRequestsTable.postId, post.id), eq(boostRequestsTable.status, "approved")));
      throw error;
    }
    await Promise.all([
      deleteCachePattern("feed:*"),
      deleteCachePattern("trending:*"),
    ]);
    memDeletePattern("trending:");
    await auditLog(req.currentUser.id, "admin_feed_announcement_published", "post", post.id, title);
    return res.status(202).json({ success: true, postId: post.id, jobId, status: "queued" });
  }
  try {
    const jobId = await enqueueOfficialBroadcast(
      req.currentUser.id,
      title || "A message from the QuillHive team",
      content,
    );
    return res.status(202).json({ success: true, jobId, status: "queued" });
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

router.post("/communications/broadcast", requireSuperAdmin, async (req: any, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message || message.length > 5_000) return res.status(400).json({ error: "message is required and must be 5000 characters or fewer" });
  if (title.length > 180) return res.status(400).json({ error: "title must be 180 characters or fewer" });
  try {
    const jobId = await enqueueOfficialBroadcast(
      req.currentUser.id,
      title || "A message from the QuillHive team",
      message,
    );
    return res.status(202).json({ success: true, jobId, status: "queued" });
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

router.get("/communications/broadcast/:jobId", requireSuperAdmin, async (req, res) => {
  if (!/^rediss?:\/\//.test(process.env.BULLMQ_REDIS_URL ?? "")) {
    return res.status(503).json({ error: "Broadcast queue is unavailable" });
  }
  const queue = getQueue();
  if (!queue) return res.status(503).json({ error: "Broadcast queue is unavailable" });
  const job = await queue.getJob(String(req.params.jobId));
  if (!job) return res.status(404).json({ error: "Broadcast job not found" });
  return res.json({
    jobId: job.id,
    status: await job.getState(),
    progress: job.progress,
    error: job.failedReason || undefined,
  });
});

router.patch("/users/:id/role", requireSuperAdmin, async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user id" });
  const { role } = req.body;
  const validRoles = ["user", "moderator", "admin"];
  if (!validRoles.includes(role)) {
    return res.status(400).json({ error: "Invalid role. That role cannot be assigned via API." });
  }
  if (req.currentUser.id === id) return res.status(400).json({ error: "Cannot change your own role" });
  if (!checkRateLimit(req.currentUser.id, "role_change")) return res.status(429).json({ error: "Too many role changes. Try again in a minute." });

  const [target] = await db.select({ id: usersTable.id, role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount }).from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  // Demoting a super admin through the API would bypass the rule that
  // super_admin cannot be assigned here; do it in the database instead.
  if (target.role === "super_admin") return res.status(403).json({ error: "That role cannot be changed via API" });
  const [updated] = await db.update(usersTable).set({ role, updatedAt: new Date(), authVersion: sql`${usersTable.authVersion} + 1` }).where(eq(usersTable.id, id)).returning({ id: usersTable.id, username: usersTable.username, role: usersTable.role });
  if (!updated) return res.status(404).json({ error: "User not found" });
  await auditLog(req.currentUser.id, "role_changed", "user", id, `${target.role} -> ${role}`);
  return res.json(updated);
});

router.post("/users/:id/ban", requirePermission("ban_user"), async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user id" });
  // Explicit action, never a toggle: a stale UI must not unban someone
  // the admin meant to ban (or the reverse). Banning requires a reason
  // the user can be shown and the audit log can carry.
  const action = req.body?.action;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (action !== "ban" && action !== "unban") {
    return res.status(400).json({ error: 'Provide action: "ban" or "unban"' });
  }
  if (action === "ban" && (reason.length < 10 || reason.length > 1000)) {
    return res.status(400).json({ error: "Provide a ban reason between 10 and 1000 characters" });
  }
  if (req.currentUser.id === id) return res.status(400).json({ error: "Cannot ban yourself" });
  if (!checkRateLimit(req.currentUser.id, "ban")) return res.status(429).json({ error: "Too many ban actions. Try again in a minute." });

  const [target] = await db.select().from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) {
    return res.status(403).json({ error: "You cannot change this account's ban status" });
  }
  const currentlyBanned = target.isBanned
    && (!target.bannedUntil || target.bannedUntil > new Date());
  if (action === "ban" && currentlyBanned && !target.bannedUntil) {
    return res.status(409).json({ error: "Account is already banned indefinitely" });
  }
  if (action === "unban" && !currentlyBanned) {
    return res.status(409).json({ error: "Account is not currently banned" });
  }

  const newBanned = action === "ban";
  const now = new Date();
  const [updated] = await db.update(usersTable).set({
    isBanned: newBanned,
    bannedAt: newBanned ? now : null,
    bannedUntil: null,
    banReason: newBanned ? reason : null,
    ...(newBanned ? { authVersion: sql`${usersTable.authVersion} + 1` } : {}),
    updatedAt: now,
  }).where(eq(usersTable.id, id)).returning({
    id: usersTable.id, username: usersTable.username,
    isBanned: usersTable.isBanned, banReason: usersTable.banReason,
  });
  await auditLog(req.currentUser.id, newBanned ? "user_banned" : "user_unbanned", "user", id,
    newBanned ? reason : undefined);
  return res.json({ ...updated, action: newBanned ? "banned" : "unbanned" });
});

router.post("/users/:id/temporary-restriction", requirePermission("ban_user"), async (req: any, res) => {
  const id = Number(req.params.id);
  const durationDays = Number(req.body?.durationDays);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user id" });
  if (![1, 7, 30].includes(durationDays)) return res.status(400).json({ error: "Restriction duration must be 1, 7, or 30 days" });
  if (reason.length < 10 || reason.length > 1000) return res.status(400).json({ error: "Provide a reason between 10 and 1000 characters" });
  if (req.currentUser.id === id) return res.status(400).json({ error: "Cannot restrict your own account" });
  if (!checkRateLimit(req.currentUser.id, "ban")) return res.status(429).json({ error: "Too many restriction actions. Try again in a minute." });

  const [target] = await db.select().from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  if (target.isBanned) return res.status(409).json({ error: "Restore the existing ban before applying a temporary restriction" });
  if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) {
    return res.status(403).json({ error: "You cannot restrict this account" });
  }

  const now = new Date();
  const bannedUntil = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
  const [updated] = await db.update(usersTable).set({
    isBanned: true,
    bannedAt: now,
    bannedUntil,
    banReason: reason,
    authVersion: sql`${usersTable.authVersion} + 1`,
    updatedAt: now,
  }).where(eq(usersTable.id, id)).returning({
    id: usersTable.id,
    username: usersTable.username,
    isBanned: usersTable.isBanned,
    bannedAt: usersTable.bannedAt,
    bannedUntil: usersTable.bannedUntil,
    banReason: usersTable.banReason,
  });
  await auditLog(req.currentUser.id, "user_temporarily_restricted", "user", id, `until ${bannedUntil.toISOString()}: ${reason}`);
  return res.json({ ...updated, action: "temporarily_restricted" });
});

router.delete("/users/:id", requirePermission("delete_user"), async (req: any, res) => {
  const id = parseInt(req.params.id);
  if (req.currentUser.id === id) return res.status(400).json({ error: "Cannot delete yourself" });
  const [target] = await db.select().from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) {
    return res.status(403).json({ error: "You cannot delete this account" });
  }

  await permanentlyDeleteAccountData(id);
  await auditLog(req.currentUser.id, "user_deleted", "user", id, target.username);
  return res.json({ success: true });
});

router.post("/users/:id/revive", requireSuperAdmin, async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user id" });

  const [target] = await db.select({ id: usersTable.id, username: usersTable.username })
    .from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, true)));
  if (!target) return res.status(404).json({ error: "Deleted account not found" });

  await db.transaction(async (tx) => {
    await tx.update(usersTable).set({
      isDeleted: false,
      deletedAt: null,
      authVersion: sql`${usersTable.authVersion} + 1`,
      passwordResetTokenHash: null,
      passwordResetExpires: null,
      updatedAt: new Date(),
    }).where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, true)));
    await tx.insert(userTrustScoresTable).values({
      userId: id,
      cvs: 0,
      bcs: 0,
      cts: 0,
      avgCis: 0,
      uti: 0,
      visibilityMultiplier: 0.3,
      tier: "restricted",
      creatorLevel: "new_voice",
      levelUpdatedAt: new Date(),
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: userTrustScoresTable.userId,
      set: {
        cvs: 0,
        bcs: 0,
        cts: 0,
        avgCis: 0,
        uti: 0,
        visibilityMultiplier: 0.3,
        tier: "restricted",
        creatorLevel: "new_voice",
        levelUpdatedAt: new Date(),
        updatedAt: new Date(),
      },
    });
  });
  await invalidateUserCache(id);
  await auditLog(req.currentUser.id, "user_revived", "user", id, target.username);
  return res.json({ success: true, id, username: target.username });
});

router.get("/posts", requirePermission("view_posts"), async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit as string) || 50));
  const includeDeleted = req.query.includeDeleted === "true";
  if (includeDeleted && (req as any).currentUser.role === "moderator") {
    return res.status(403).json({ error: "Only admins can view deleted posts" });
  }
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const isModerator = (req as any).currentUser.role === "moderator";
  const conditions = [includeDeleted ? sql`true` : eq(postsTable.isDeleted, false)];
  if (isModerator) {
    // Moderators never browse/search drafts or private content (see
    // canStaffReadPost): published, non-private, not in a
    // private/secret group. Search must not become an oracle for
    // draft/private titles or bodies either, hence filtering in SQL.
    conditions.push(
      eq(postsTable.isPublished, true),
      ne(postsTable.visibility, "private"),
      sql`NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = ${postsTable.groupId} AND (g.privacy = 'private' OR g.type = 'secret'))`,
    );
  }
  if (query) {
    const escapedQuery = query.replace(/[\\%_]/g, "\\$&");
    const parsedId = /^\d+$/.test(query) ? Number(query) : Number.NaN;
    const numericId = Number.isSafeInteger(parsedId) && parsedId > 0 && parsedId <= 2_147_483_647 ? parsedId : null;
    conditions.push(or(
      ilike(postsTable.title, `%${escapedQuery}%`),
      ilike(postsTable.content, `%${escapedQuery}%`),
      ilike(postsTable.type, `%${escapedQuery}%`),
      ilike(usersTable.username, `%${escapedQuery}%`),
      ilike(usersTable.displayName, `%${escapedQuery}%`),
      ...(numericId !== null ? [eq(postsTable.id, numericId)] : []),
    )!);
  }
  const posts = await db
    .select({ id: postsTable.id, title: postsTable.title, type: postsTable.type, visibility: postsTable.visibility, isPublished: postsTable.isPublished, isDeleted: postsTable.isDeleted, deletedAt: postsTable.deletedAt, moderationHiddenAt: postsTable.moderationHiddenAt, distributionLimited: postsTable.distributionLimited, isArchived: postsTable.isArchived, archiveType: postsTable.archiveType, authorId: postsTable.authorId, createdAt: postsTable.createdAt, authorUsername: usersTable.username, authorDisplayName: usersTable.displayName })
    .from(postsTable)
    .leftJoin(usersTable, eq(postsTable.authorId, usersTable.id))
    .where(and(...conditions))
    .orderBy(desc(postsTable.createdAt))
    .limit(limit).offset((page - 1) * limit);
  const [total] = await db.select({ count: count() }).from(postsTable).leftJoin(usersTable, eq(postsTable.authorId, usersTable.id)).where(and(...conditions));
  return res.json({ posts, total: total?.count ?? 0, page, limit });
});

router.get("/posts/:id", requirePermission("view_posts"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  const [post] = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      content: postsTable.content,
      excerpt: postsTable.excerpt,
      type: postsTable.type,
      imageUrl: postsTable.imageUrl,
      attachments: postsTable.attachments,
      isPublished: postsTable.isPublished,
      isDeleted: postsTable.isDeleted,
      deletedAt: postsTable.deletedAt,
      moderationHiddenAt: postsTable.moderationHiddenAt,
      moderationPreviousIsPublished: postsTable.moderationPreviousIsPublished,
      distributionLimited: postsTable.distributionLimited,
      isArchived: postsTable.isArchived,
      archiveType: postsTable.archiveType,
      visibility: postsTable.visibility,
      groupPrivacy: groupsTable.privacy,
      groupType: groupsTable.type,
      createdAt: postsTable.createdAt,
      authorId: usersTable.id,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
    })
    .from(postsTable)
    .leftJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .leftJoin(groupsTable, eq(groupsTable.id, postsTable.groupId))
    .where(eq(postsTable.id, id));
  if (!post) return res.status(404).json({ error: "Post not found" });
  // Moderators: no drafts/private/deleted (404, not 403, so existence
  // of private content is not confirmed). Admins keep full access.
  if (!canStaffReadPost((req as any).currentUser.role, post)) {
    return res.status(404).json({ error: "Post not found" });
  }
  return res.json(post);
});

router.get("/posts/:id/engagement", requireSuperAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  const [post] = await db.select({ id: postsTable.id })
    .from(postsTable)
    .where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Post not found" });

  const [likes, comments, shares, reposts, likeTotal, commentTotal, shareTotal, repostTotal] = await Promise.all([
    db.select({
      userId: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      createdAt: likesTable.createdAt,
    }).from(likesTable)
      .innerJoin(usersTable, eq(usersTable.id, likesTable.userId))
      .where(eq(likesTable.postId, id))
      .orderBy(desc(likesTable.createdAt))
      .limit(100),
    db.select({
      id: commentsTable.id,
      content: commentsTable.content,
      parentCommentId: commentsTable.parentCommentId,
      likeCount: commentsTable.likeCount,
      createdAt: commentsTable.createdAt,
      userId: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
    }).from(commentsTable)
      .innerJoin(usersTable, eq(usersTable.id, commentsTable.authorId))
      .where(eq(commentsTable.postId, id))
      .orderBy(desc(commentsTable.createdAt))
      .limit(100),
    db.select({
      userId: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      source: postSharesTable.source,
      clickCount: postSharesTable.clickCount,
      createdAt: postSharesTable.createdAt,
    }).from(postSharesTable)
      .leftJoin(usersTable, eq(usersTable.id, postSharesTable.userId))
      .where(eq(postSharesTable.postId, id))
      .orderBy(desc(postSharesTable.createdAt))
      .limit(100),
    db.select({
      userId: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      createdAt: repostsTable.createdAt,
    }).from(repostsTable)
      .innerJoin(usersTable, eq(usersTable.id, repostsTable.userId))
      .where(eq(repostsTable.postId, id))
      .orderBy(desc(repostsTable.createdAt))
      .limit(100),
    db.select({ total: count() }).from(likesTable).where(eq(likesTable.postId, id)),
    db.select({ total: count() }).from(commentsTable).where(eq(commentsTable.postId, id)),
    db.select({ total: count() }).from(postSharesTable).where(eq(postSharesTable.postId, id)),
    db.select({ total: count() }).from(repostsTable).where(eq(repostsTable.postId, id)),
  ]);

  return res.json({
    likes: { total: likeTotal[0]?.total ?? 0, users: likes },
    comments: { total: commentTotal[0]?.total ?? 0, items: comments },
    shares: { total: shareTotal[0]?.total ?? 0, items: shares },
    reposts: { total: repostTotal[0]?.total ?? 0, users: reposts },
  });
});

router.post("/posts/:id/grant-boost", requirePermission("manage_boosts"), async (req: any, res) => {
  if (!(await isFeatureEnabled("boost_enabled"))) {
    return res.status(403).json({ error: "feature_disabled", feature: "boost_enabled", message: "Boost is currently disabled." });
  }
  const postId = parseInt(req.params.id, 10);
  const plan = req.body?.plan as PlanKey | undefined;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!Number.isInteger(postId) || postId <= 0) return res.status(400).json({ error: "Invalid post id" });
  if (!plan || !(plan in BOOST_PLANS)) return res.status(400).json({ error: "plan must be starter, growth, or spotlight" });
  if (reason.length > 1_000) return res.status(400).json({ error: "reason must be 1000 characters or fewer" });

  const [post] = await db
    .select({
      id: postsTable.id, title: postsTable.title, authorId: postsTable.authorId,
      authorDisplayName: usersTable.displayName, type: postsTable.type,
      isPublished: postsTable.isPublished, isDeleted: postsTable.isDeleted,
      isArchived: postsTable.isArchived, distributionLimited: postsTable.distributionLimited,
      moderationHiddenAt: postsTable.moderationHiddenAt, scheduledAt: postsTable.scheduledAt,
      expiresAt: postsTable.expiresAt, groupId: postsTable.groupId, visibility: postsTable.visibility,
      authorProfileVisibility: usersTable.profileVisibility,
      authorShowPostsToEveryone: usersTable.showPostsToEveryone,
      authorIsBanned: usersTable.isBanned, authorIsDeleted: usersTable.isDeleted,
    })
    .from(postsTable)
    .leftJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .where(eq(postsTable.id, postId));
  if (!post || post.isDeleted) return res.status(404).json({ error: "Post not found" });
  const ineligible = boostIneligibilityReason(post, {
    profileVisibility: post.authorProfileVisibility,
    showPostsToEveryone: post.authorShowPostsToEveryone,
    isBanned: post.authorIsBanned,
    isDeleted: post.authorIsDeleted,
  });
  if (ineligible) return res.status(409).json({ error: ineligible });

  const planInfo = BOOST_PLANS[plan];
  const now = new Date();
  // A granted boost stacks after any paid window instead of overlapping
  // (and thereby wasting) time the author already paid for.
  const existingBoosts = await db.select().from(boostRequestsTable).where(and(
    eq(boostRequestsTable.postId, post.id),
    inArray(boostRequestsTable.status, ["approved", "paused"]),
  ));
  const { boostStartsAt, boostEndsAt } = computeBoostWindow({
    others: existingBoosts, durationHours: planInfo.durationHours, now,
  });
  const [boost] = await db.transaction(async (tx) => {
    const [createdBoost] = await tx.insert(boostRequestsTable).values({
      userId: post.authorId,
      postId: post.id,
      plan,
      durationHours: planInfo.durationHours,
      reachMultiplier: planInfo.reachMultiplier,
      placementPriority: planInfo.placementPriority,
      status: "approved",
      paidAmountCents: 0,
      flwTxRef: null,
      grantedByAdminId: req.currentUser.id,
      reviewedBy: req.currentUser.id,
      reviewedAt: now,
      boostStartsAt,
      boostEndsAt,
      adminNote: reason || "Editorial boost",
    }).returning();

    await tx.insert(adminLogsTable).values({
      adminId: req.currentUser.id,
      action: "post_boost_granted",
      targetType: "post",
      targetId: post.id,
      details: `${plan}: ${reason || "Editorial boost"}`,
    });
    return [createdBoost] as const;
  });

  await Promise.all([
    deleteCachePattern("feed:*") ,
    deleteCachePattern("trending:*") ,
  ]);
  memDeletePattern("trending:");
  void notify({
    userId: post.authorId,
    actorId: req.currentUser.id,
    type: "milestone",
    title: "QuillHive boosted your post 🚀",
    message: `Your post '${post.title ?? "Untitled"}' was selected for a free boost by the QuillHive team. Enjoy the extra reach!`,
    url: "/promotions",
    postId: post.id,
  }).catch(() => {});
  return res.status(201).json({ ok: true, boost, boostEndsAt });
});

router.patch("/posts/:id/moderation", requirePermission("manage_content"), async (req: any, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  const { hidden, distributionLimited, reason } = req.body ?? {};
  if (typeof hidden !== "boolean" && typeof distributionLimited !== "boolean") {
    return res.status(400).json({ error: "Provide hidden and/or distributionLimited as a boolean" });
  }
  if (reason !== undefined && (typeof reason !== "string" || reason.trim().length > 500)) {
    return res.status(400).json({ error: "reason must be 500 characters or fewer" });
  }

  const result = await db.transaction(async (tx) => {
    const [post] = await tx.select({
      id: postsTable.id,
      type: postsTable.type,
      isPublished: postsTable.isPublished,
      moderationHiddenAt: postsTable.moderationHiddenAt,
      moderationPreviousIsPublished: postsTable.moderationPreviousIsPublished,
      distributionLimited: postsTable.distributionLimited,
    }).from(postsTable)
      .where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false)))
      .for("update");
    if (!post) return { kind: "missing" as const };

    const updates: Partial<typeof postsTable.$inferInsert> = { updatedAt: new Date() };
    const auditEntries: Array<{ action: string; details: string }> = [];
    if (typeof hidden === "boolean" && Boolean(post.moderationHiddenAt) !== hidden) {
      if (hidden && !post.isPublished) return { kind: "not_published" as const };
      if (hidden) {
        const hiddenAt = new Date();
        updates.isPublished = false;
        updates.moderationHiddenAt = hiddenAt;
        updates.moderationPreviousIsPublished = post.isPublished;
        auditEntries.push({
          action: "post_taken_down",
          details: JSON.stringify({ type: post.type, wasPublished: post.isPublished, reason: reason?.trim() || null }),
        });
      } else {
        updates.isPublished = post.moderationPreviousIsPublished ?? false;
        updates.moderationHiddenAt = null;
        updates.moderationPreviousIsPublished = null;
        auditEntries.push({
          action: "post_restored",
          details: JSON.stringify({ type: post.type, restoredPublished: post.moderationPreviousIsPublished ?? false, reason: reason?.trim() || null }),
        });
      }
    }

    if (typeof distributionLimited === "boolean" && post.distributionLimited !== distributionLimited) {
      updates.distributionLimited = distributionLimited;
      auditEntries.push({
        action: distributionLimited ? "post_distribution_limited" : "post_distribution_restored",
        details: JSON.stringify({ type: post.type, limited: distributionLimited, reason: reason?.trim() || null }),
      });
    }

    if (auditEntries.length === 0) return { kind: "unchanged" as const, post };
    const [updated] = await tx.update(postsTable)
      .set(updates)
      .where(eq(postsTable.id, id))
      .returning({
        id: postsTable.id,
        type: postsTable.type,
        isPublished: postsTable.isPublished,
        moderationHiddenAt: postsTable.moderationHiddenAt,
        moderationPreviousIsPublished: postsTable.moderationPreviousIsPublished,
        distributionLimited: postsTable.distributionLimited,
      });
    for (const entry of auditEntries) {
      await tx.insert(adminLogsTable).values({
        adminId: req.currentUser.id,
        action: entry.action,
        targetType: "post",
        targetId: id,
        details: entry.details,
      });
    }
    return { kind: "updated" as const, post: updated };
  });

  if (result.kind === "missing") return res.status(404).json({ error: "Post not found" });
  if (result.kind === "not_published") return res.status(409).json({ error: "Only published posts can be taken down" });
  if (result.kind === "updated") {
    await Promise.all([deleteCachePattern("feed:*"), deleteCachePattern("trending:*")]);
    memDeletePattern("feed:");
    memDeletePattern("trending:");
  }
  return res.json(result.post);
});

router.delete("/posts/:id", requirePermission("delete_post"), async (req: any, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  if (!checkRateLimit(req.currentUser.id, "delete_post")) return res.status(429).json({ error: "Too many delete actions. Try again in a minute." });
  const post = await db.transaction(async (tx) => {
    const [target] = await tx.select({ id: postsTable.id, title: postsTable.title, type: postsTable.type })
      .from(postsTable)
      .where(eq(postsTable.id, id))
      .for("update");
    if (!target) return null;
    await PostService.deletePostsPermanently([id], tx);
    await tx.insert(adminLogsTable).values({
      adminId: req.currentUser.id,
      action: "post_deleted_permanently",
      targetType: "post",
      targetId: id,
      details: JSON.stringify({ title: target.title, type: target.type }),
    });
    return target;
  });
  if (!post) return res.status(404).json({ error: "Post not found" });
  await Promise.all([deleteCachePattern("feed:*"), deleteCachePattern("trending:*")]);
  memDeletePattern("feed:");
  memDeletePattern("trending:");
  return res.json({ success: true });
});

router.get("/posts/:id/comments", requirePermission("manage_content"), async (req, res) => {
  const postIdParam = req.params.id;
  const postId = typeof postIdParam === "string" ? Number.parseInt(postIdParam, 10) : Number.NaN;
  if (!Number.isSafeInteger(postId) || postId <= 0) return res.status(400).json({ error: "Invalid post id" });
  const page = Math.max(1, Number.parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit as string) || 100));
  const [total] = await db.select({ count: count() }).from(commentsTable).where(eq(commentsTable.postId, postId));
  const comments = await db.select({
    id: commentsTable.id,
    postId: commentsTable.postId,
    authorId: commentsTable.authorId,
    authorUsername: usersTable.username,
    authorDisplayName: usersTable.displayName,
    content: commentsTable.content,
    parentCommentId: commentsTable.parentCommentId,
    depth: commentsTable.depth,
    createdAt: commentsTable.createdAt,
  }).from(commentsTable)
    .innerJoin(usersTable, eq(usersTable.id, commentsTable.authorId))
    .where(eq(commentsTable.postId, postId))
    .orderBy(desc(commentsTable.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);
  return res.json({ comments, total: total?.count ?? 0, page, limit });
});

router.delete("/comments/:id", requirePermission("manage_content"), async (req: any, res) => {
  const commentId = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(commentId) || commentId <= 0) return res.status(400).json({ error: "Invalid comment id" });
  if (!checkRateLimit(req.currentUser.id, "delete_comment")) return res.status(429).json({ error: "Too many delete actions. Try again in a minute." });

  const result = await db.transaction(async (tx) => {
    const [target] = await tx.select({
      id: commentsTable.id,
      postId: commentsTable.postId,
      authorId: commentsTable.authorId,
      parentCommentId: commentsTable.parentCommentId,
    }).from(commentsTable)
      .where(eq(commentsTable.id, commentId))
      .for("update");
    if (!target) return null;

    const comments = await tx.select({
      id: commentsTable.id,
      parentCommentId: commentsTable.parentCommentId,
    }).from(commentsTable)
      .where(eq(commentsTable.postId, target.postId));
    const deletedIds = collectCommentThreadIds(comments, commentId);
    if (deletedIds.length === 0) return null;

    await tx.delete(commentLikesTable).where(inArray(commentLikesTable.commentId, deletedIds));
    await tx.delete(commentsTable).where(inArray(commentsTable.id, deletedIds));
    if (target.parentCommentId !== null && !deletedIds.includes(target.parentCommentId)) {
      await tx.update(commentsTable)
        .set({ replyCount: sql`greatest(0, ${commentsTable.replyCount} - 1)` })
        .where(eq(commentsTable.id, target.parentCommentId));
    }
    await tx.insert(adminLogsTable).values({
      adminId: req.currentUser.id,
      action: "comment_deleted_permanently",
      targetType: "comment",
      targetId: commentId,
      details: JSON.stringify({ postId: target.postId, authorId: target.authorId, deletedCount: deletedIds.length }),
    });
    return deletedIds;
  });

  if (!result) return res.status(404).json({ error: "Comment not found" });
  await deleteCachePattern("feed:*");
  memDeletePattern("feed:");
  return res.json({ success: true, deletedIds: result });
});

router.patch("/posts/:id/unpublish", requirePermission("unpublish_post"), async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  const [updated] = await db.update(postsTable).set({ isPublished: false, updatedAt: new Date() }).where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false))).returning({ id: postsTable.id, isPublished: postsTable.isPublished });
  if (!updated) return res.status(404).json({ error: "Post not found" });
  await deleteCachePattern("feed:*");
  await auditLog(req.currentUser.id, "post_unpublished", "post", id);
  return res.json(updated);
});

router.get("/reports", requirePermission("view_reports"), async (req, res) => {
  const { page, limit, offset } = parsePageParams(req.query as Record<string, unknown>);
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  if (status && !["pending", "resolved", "dismissed"].includes(status)) {
    return res.status(400).json({ error: "status must be pending, resolved, or dismissed" });
  }
  let query = db.select().from(reportsTable).$dynamic();
  if (status) query = query.where(eq(reportsTable.status, status));

  // Sort by priority (urgent → low) then by recency
  const priorityOrder = sql`CASE ${reportsTable.priority}
    WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 WHEN 'low' THEN 4 ELSE 5 END`;
  const reports = await query
    .orderBy(priorityOrder, desc(reportsTable.createdAt))
    .limit(limit)
    .offset(offset);

  // Enrich with reporter + target preview (best-effort)
  const reporterIds = [...new Set(reports.map((r) => r.reporterId))];
  const reporters = reporterIds.length
    ? await db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName, avatarUrl: usersTable.avatarUrl })
        .from(usersTable).where(inArray(usersTable.id, reporterIds))
    : [];
  const reporterMap = new Map(reporters.map((u) => [u.id, u]));

  const postIds = reports.filter((r) => r.targetType === "post").map((r) => r.targetId);
  const postPreviews = postIds.length
    ? await db.select({
        id: postsTable.id, title: postsTable.title, excerpt: postsTable.excerpt,
        authorId: postsTable.authorId, isPublished: postsTable.isPublished,
        isDeleted: postsTable.isDeleted, visibility: postsTable.visibility,
        groupPrivacy: groupsTable.privacy, groupType: groupsTable.type,
      })
        .from(postsTable)
        .leftJoin(groupsTable, eq(groupsTable.id, postsTable.groupId))
        .where(inArray(postsTable.id, postIds))
    : [];
  const viewerRole = (req as any).currentUser.role as string;
  const postMap = new Map(postPreviews.map((p) => {
    // A report must not become a side door into draft/private content
    // for moderators: keep the metadata needed to escalate, redact
    // title/excerpt. Admins see the full preview.
    if (canStaffReadPost(viewerRole, p)) return [p.id, p] as const;
    const { title: _title, excerpt: _excerpt, ...rest } = p;
    return [p.id, { ...rest, title: null, excerpt: null, contentRedacted: true }] as const;
  }));

  const commentIds = reports.filter((r) => r.targetType === "comment").map((r) => r.targetId);
  const commentPreviews = commentIds.length
    ? await db.select({
        id: commentsTable.id, postId: commentsTable.postId,
        authorId: commentsTable.authorId, content: commentsTable.content,
        createdAt: commentsTable.createdAt,
      }).from(commentsTable).where(inArray(commentsTable.id, commentIds))
    : [];
  const commentMap = new Map(commentPreviews.map((c) => [c.id, { ...c, content: c.content.slice(0, 500) }]));

  const userIds = reports.filter((r) => r.targetType === "user").map((r) => r.targetId);
  const userPreviews = userIds.length
    ? await db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName, isBanned: usersTable.isBanned })
        .from(usersTable).where(inArray(usersTable.id, userIds))
    : [];
  const userMap = new Map(userPreviews.map((u) => [u.id, u]));

  // Message reports: private-message content is never shown in Admin.
  // Only sender metadata is returned so staff can warn/strike the sender;
  // the message body is not selected at all. Audit-logged below.
  const messageIds = reports.filter((r) => r.targetType === "message").map((r) => r.targetId);
  const messagePreviews = messageIds.length
    ? await db.select({
        id: messagesTable.id,
        senderId: messagesTable.senderId,
        createdAt: messagesTable.createdAt,
      }).from(messagesTable).where(inArray(messagesTable.id, messageIds))
    : [];
  const senderIds = [...new Set(messagePreviews.map((m) => m.senderId))];
  const senders = senderIds.length
    ? await db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName, isAi: usersTable.isAi })
        .from(usersTable).where(inArray(usersTable.id, senderIds))
    : [];
  const senderMap = new Map(senders.map((u) => [u.id, u]));
  const messageMap = new Map(messagePreviews.map((m) => [m.id, {
    id: m.id,
    senderId: m.senderId,
    sender: senderMap.get(m.senderId) ?? null,
    createdAt: m.createdAt,
  }]));
  if (messageIds.length) {
    await auditLog((req as any).currentUser.id, "message_reports_viewed", "report",
      undefined, `message report targets: ${messageIds.join(",")}`);
  }

  const enriched = reports.map((r) => ({
    ...r,
    reporter: reporterMap.get(r.reporterId) ?? null,
    target: r.targetType === "post" ? postMap.get(r.targetId) ?? null
          : r.targetType === "user" ? userMap.get(r.targetId) ?? null
          : r.targetType === "message" ? messageMap.get(r.targetId) ?? null
          : r.targetType === "comment" ? commentMap.get(r.targetId) ?? null
          : null,
  }));

  const [total] = await db.select({ count: count() }).from(reportsTable)
    .where(status ? eq(reportsTable.status, status) : undefined);
  return res.json({ reports: enriched, total: total?.count ?? 0, page, limit });
});

router.post("/reports", requirePermission("view_reports"), async (req: any, res) => {
  const { targetType, targetId, reason } = req.body ?? {};
  if (!["post", "comment", "user", "message", "job", "upload", "other"].includes(targetType)
    || !Number.isInteger(targetId) || targetId <= 0
    || typeof reason !== "string" || reason.trim().length < 3 || reason.length > 1000) {
    return res.status(400).json({ error: "targetType, a positive integer targetId, and a reason (3-1000 chars) are required" });
  }
  const [report] = await db.insert(reportsTable).values({ reporterId: req.currentUser.id, targetType, targetId, reason: reason.trim(), status: "pending" }).returning();
  await auditLog(req.currentUser.id, "report_created_by_staff", targetType, targetId, `report #${report.id}`);
  return res.status(201).json(report);
});

router.patch("/reports/:id/resolve", requirePermission("resolve_reports"), async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid report id" });
  const { strikeUserId, strikeReason, severity } = req.body ?? {};
  const wantsStrike = strikeUserId !== undefined || strikeReason !== undefined;
  if (wantsStrike && (!Number.isInteger(strikeUserId) || strikeUserId <= 0
    || typeof strikeReason !== "string" || !strikeReason.trim())) {
    return res.status(400).json({ error: "strikeUserId and strikeReason are both required to issue a strike" });
  }
  const result = await db.transaction(async (tx) => {
    if (wantsStrike) {
      const [target] = await tx.select({ id: usersTable.id, role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount }).from(usersTable)
        .where(and(eq(usersTable.id, strikeUserId), eq(usersTable.isDeleted, false)));
      if (!target) return { kind: "target_missing" as const };
      if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) return { kind: "target_protected" as const };
    }
    const [updated] = await tx.update(reportsTable)
      .set({ status: "resolved", resolvedBy: req.currentUser.id, resolvedAt: new Date() })
      .where(and(eq(reportsTable.id, id), eq(reportsTable.status, "pending"))).returning();
    if (!updated) return { kind: "not_pending" as const };
    let strike: typeof moderationStrikesTable.$inferSelect | null = null;
    if (wantsStrike) {
      [strike] = await tx.insert(moderationStrikesTable).values({
        userId: strikeUserId,
        reportId: id,
        reason: strikeReason.trim().slice(0, 1000),
        severity: Math.max(1, Math.min(10, Number(severity) || 1)),
        issuedBy: req.currentUser.id,
      }).returning();
      await tx.insert(adminLogsTable).values({
        adminId: req.currentUser.id, action: "moderation_strike_created",
        targetType: "user", targetId: strikeUserId, details: strikeReason.trim().slice(0, 1000),
      });
    }
    await tx.insert(adminLogsTable).values({
      adminId: req.currentUser.id, action: "report_resolved", targetType: "report", targetId: id, details: null,
    });
    return { kind: "ok" as const, report: updated, strike };
  });
  if (result.kind === "not_pending") {
    const [existing] = await db.select({ id: reportsTable.id }).from(reportsTable).where(eq(reportsTable.id, id));
    return existing
      ? res.status(409).json({ error: "Report has already been reviewed" })
      : res.status(404).json({ error: "Report not found" });
  }
  if (result.kind === "ok" && result.report.reporterId !== req.currentUser.id) {
    void notify({
      userId: result.report.reporterId, actorId: 0, type: "system",
      title: "Your report was reviewed",
      message: "Thanks for reporting. Our team reviewed it and took action where it was needed.",
      url: "/support",
    }).catch(() => {});
  }
  if (result.kind === "target_missing") return res.status(404).json({ error: "Strike target user not found" });
  if (result.kind === "target_protected") return res.status(403).json({ error: "Moderation actions cannot be applied to this account" });
  return res.json({ report: result.report, strike: result.strike });
});

router.patch("/reports/:id/dismiss", requirePermission("dismiss_reports"), async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid report id" });
  const [updated] = await db.update(reportsTable)
    .set({ status: "dismissed", resolvedBy: req.currentUser.id, resolvedAt: new Date() })
    .where(and(eq(reportsTable.id, id), eq(reportsTable.status, "pending"))).returning();
  if (!updated) {
    const [existing] = await db.select({ id: reportsTable.id }).from(reportsTable).where(eq(reportsTable.id, id));
    return existing
      ? res.status(409).json({ error: "Report has already been reviewed" })
      : res.status(404).json({ error: "Report not found" });
  }
  await auditLog(req.currentUser.id, "report_dismissed", "report", id);
  if (updated.reporterId !== req.currentUser.id) {
    void notify({
      userId: updated.reporterId, actorId: 0, type: "system",
      title: "Your report was reviewed",
      message: "Thanks for reporting. Our team reviewed it and did not find a rule break this time.",
      url: "/support",
    }).catch(() => {});
  }
  return res.json(updated);
});

router.post("/users/:id/strikes", requirePermission("warn_user"), async (req: any, res) => {
  const id = parseInt(req.params.id);
  const { reason, severity, expiresAt } = req.body ?? {};
  if (!reason) return res.status(400).json({ error: "reason is required" });
  const [target] = await db.select({ id: usersTable.id, role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount }).from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) return res.status(403).json({ error: "Moderation actions cannot be applied to this account" });
  if (expiresAt !== undefined && expiresAt !== null && Number.isNaN(new Date(expiresAt).getTime())) {
    return res.status(400).json({ error: "expiresAt must be a valid date" });
  }
  const [strike] = await db.insert(moderationStrikesTable).values({
    userId: id,
    reason: String(reason).slice(0, 1000),
    severity: Math.max(1, Math.min(10, Number(severity) || 1)),
    issuedBy: req.currentUser.id,
    expiresAt: expiresAt ? new Date(expiresAt) : null,
  }).returning();
  await auditLog(req.currentUser.id, "moderation_strike_created", "user", id, reason);
  return res.status(201).json(strike);
});

router.get("/users/:id/strikes", requirePermission("view_users"), async (req, res) => {
  const id = parseInt(req.params.id);
  const strikes = await db.select().from(moderationStrikesTable).where(eq(moderationStrikesTable.userId, id)).orderBy(desc(moderationStrikesTable.createdAt));
  return res.json({ strikes });
});

router.get("/logs", requirePermission("view_logs"), async (req, res) => {
  const { page, limit, offset } = parsePageParams(req.query as Record<string, unknown>);
  const action = typeof req.query.action === "string" ? req.query.action.trim().slice(0, 100) : "";
  const targetType = typeof req.query.targetType === "string" ? req.query.targetType.trim().slice(0, 50) : "";
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const conditions = [
    ...(action ? [eq(adminLogsTable.action, action)] : []),
    ...(targetType ? [eq(adminLogsTable.targetType, targetType)] : []),
    ...(q ? [or(
      ilike(adminLogsTable.action, `%${q.replace(/[\\%_]/g, "\\$&")}%`),
      ilike(adminLogsTable.details, `%${q.replace(/[\\%_]/g, "\\$&")}%`),
    )!] : []),
  ];
  const logFilter = conditions.length ? and(...conditions) : undefined;
  const logs = await db
    .select({
      id: adminLogsTable.id,
      action: adminLogsTable.action,
      targetType: adminLogsTable.targetType,
      targetId: adminLogsTable.targetId,
      details: sql<string | null>`CASE WHEN ${adminLogsTable.action} = 'admin_direct_message_sent' THEN NULL ELSE ${adminLogsTable.details} END`,
      createdAt: adminLogsTable.createdAt,
      adminId: adminLogsTable.adminId,
      adminDisplayName: usersTable.displayName,
      adminUsername: usersTable.username,
    })
    .from(adminLogsTable)
    .leftJoin(usersTable, eq(adminLogsTable.adminId, usersTable.id))
    .where(logFilter)
    .orderBy(desc(adminLogsTable.createdAt))
    .limit(limit).offset(offset);
  const [total] = await db.select({ count: count() }).from(adminLogsTable).where(logFilter);
  return res.json({ logs, total: total?.count ?? 0, page, limit });
});

router.get("/insights", requirePermission("view_reports"), async (req, res) => {
  const [{ suspiciousCount }] = await db
    .select({ suspiciousCount: count() })
    .from(userTrustScoresTable)
    .innerJoin(usersTable, eq(usersTable.id, userTrustScoresTable.userId))
    .where(and(
      lt(userTrustScoresTable.uti, 30),
      ne(usersTable.role, "super_admin"),
      eq(usersTable.isOfficialAccount, false),
      eq(usersTable.isDeleted, false),
    ));

  const suspiciousUsers = await db
    .select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName, avatarUrl: usersTable.avatarUrl, uti: userTrustScoresTable.uti, tier: userTrustScoresTable.tier })
    .from(userTrustScoresTable)
    .innerJoin(usersTable, eq(userTrustScoresTable.userId, usersTable.id))
    .where(and(
      lt(userTrustScoresTable.uti, 30),
      ne(usersTable.role, "super_admin"),
      eq(usersTable.isOfficialAccount, false),
      eq(usersTable.isDeleted, false),
    ))
    .orderBy(userTrustScoresTable.uti)
    .limit(10);

  const mostReportedPosts = await db
    .select({ postId: reportsTable.targetId, reportCount: count() })
    .from(reportsTable)
    .where(and(eq(reportsTable.targetType, "post"), eq(reportsTable.status, "pending")))
    .groupBy(reportsTable.targetId)
    .orderBy(desc(count()))
    .limit(5);

  const trendingTopics = await db
    .select({ name: topicsTable.name, slug: topicsTable.slug, postCount: topicsTable.postCount })
    .from(topicsTable)
    .orderBy(desc(topicsTable.postCount))
    .limit(10);

  const [{ trustAnomalies }] = await db
    .select({ trustAnomalies: count() })
    .from(userTrustScoresTable)
    .innerJoin(usersTable, eq(usersTable.id, userTrustScoresTable.userId))
    .where(and(
      lt(userTrustScoresTable.uti, 20),
      ne(usersTable.role, "super_admin"),
      eq(usersTable.isOfficialAccount, false),
      eq(usersTable.isDeleted, false),
    ));

  return res.json({
    suspiciousUsers,
    suspiciousCount: suspiciousCount ?? 0,
    mostReportedPosts,
    trendingTopics,
    trustAnomalies: trustAnomalies ?? 0,
  });
});

router.patch("/users/:id/reach", requirePermission("shadowban_user"), async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user id" });
  const { reachMultiplier, visibilityPenalty } = req.body ?? {};
  if (reachMultiplier === undefined && visibilityPenalty === undefined) {
    return res.status(400).json({ error: "Provide reachMultiplier and/or visibilityPenalty" });
  }
  for (const [key, value] of [["reachMultiplier", reachMultiplier], ["visibilityPenalty", visibilityPenalty]] as const) {
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)) {
      return res.status(400).json({ error: `${key} must be a number between 0 and 1` });
    }
  }
  const [target] = await db.select({ id: usersTable.id, role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount }).from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) {
    return res.status(403).json({ error: "Moderation actions cannot be applied to this account" });
  }
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (reachMultiplier !== undefined) updates.reachMultiplier = reachMultiplier;
  if (visibilityPenalty !== undefined) updates.visibilityPenalty = visibilityPenalty;
  const [updated] = await db.update(usersTable).set(updates).where(eq(usersTable.id, id)).returning({ id: usersTable.id, username: usersTable.username, reachMultiplier: usersTable.reachMultiplier, visibilityPenalty: usersTable.visibilityPenalty });
  if (!updated) return res.status(404).json({ error: "User not found" });
  await auditLog(req.currentUser.id, "reach_restricted", "user", id, JSON.stringify({ reachMultiplier, visibilityPenalty }));
  return res.json(updated);
});

router.get("/settings", requirePermission("manage_settings"), async (req, res) => {
  const rows = await db.select().from(systemSettingsTable);
  const settings: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (Object.hasOwn(DEFAULT_SETTINGS, row.key)) settings[row.key] = row.value;
  }
  return res.json(settings);
});

router.patch("/settings", requireSuperAdmin, async (req: any, res) => {
  const allowed = Object.keys(DEFAULT_SETTINGS);
  const updates = req.body;
  if (!updates || typeof updates !== "object" || Array.isArray(updates) || Object.keys(updates).length === 0) {
    return res.status(400).json({ error: "Provide at least one supported setting." });
  }
  const entries = Object.entries(updates) as Array<[string, unknown]>;
  for (const [key, value] of entries) {
    if (!allowed.includes(key)) {
      return res.status(400).json({ error: `Unsupported setting: ${key}` });
    }
    if (typeof value !== "string" || !["true", "false"].includes(value)) {
      return res.status(400).json({ error: `${key} must be "true" or "false"` });
    }
  }
  await db.transaction(async (tx) => {
    for (const [key, value] of entries as Array<[string, string]>) {
      await tx.insert(systemSettingsTable).values({ key, value }).onConflictDoUpdate({ target: systemSettingsTable.key, set: { value, updatedAt: new Date() } });
      await tx.insert(adminLogsTable).values({ adminId: req.currentUser.id, action: "setting_changed", targetType: "setting", targetId: null, details: `${key}=${value}` });
    }
  });
  await reloadFeatureFlags();
  const rows = await db.select().from(systemSettingsTable);
  const settings: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (Object.hasOwn(DEFAULT_SETTINGS, row.key)) settings[row.key] = row.value;
  }
  return res.json(settings);
});

// ============================================================================
// EXTENDED ADMIN ROUTES - moderation queue, warnings, user details, post flag
// ============================================================================

router.get("/reports/grouped", requirePermission("view_reports"), async (_req, res) => {
  const pending = await db
    .select({
      id: reportsTable.id,
      reason: reportsTable.reason,
      status: reportsTable.status,
      targetType: reportsTable.targetType,
      targetId: reportsTable.targetId,
      category: reportsTable.category,
      priority: reportsTable.priority,
      createdAt: reportsTable.createdAt,
      reporterId: reportsTable.reporterId,
      reporterUsername: usersTable.username,
      reporterDisplayName: usersTable.displayName,
    })
    .from(reportsTable)
    .leftJoin(usersTable, eq(reportsTable.reporterId, usersTable.id))
    .where(eq(reportsTable.status, "pending"))
    .orderBy(desc(reportsTable.createdAt))
    .limit(150);

  return res.json(bucketReports(pending));
});

router.post("/users/:id/warn", requirePermission("warn_user"), async (req: any, res) => {
  const id = parseInt(req.params.id);
  const { reason, reportId } = req.body ?? {};
  if (!reason || typeof reason !== "string") return res.status(400).json({ error: "reason is required" });
  const [target] = await db.select({ id: usersTable.id, role: usersTable.role, isOfficialAccount: usersTable.isOfficialAccount }).from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.isDeleted, false)));
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canModerateTarget(req.currentUser.role, target.role, target.isOfficialAccount)) {
    return res.status(403).json({ error: "Moderation actions cannot be applied to this account" });
  }
  let validReportId: number | null = null;
  if (reportId !== undefined && reportId !== null) {
    if (!Number.isInteger(reportId) || reportId <= 0) return res.status(400).json({ error: "reportId must be a positive integer" });
    const [report] = await db.select({ id: reportsTable.id }).from(reportsTable).where(eq(reportsTable.id, reportId));
    if (!report) return res.status(404).json({ error: "Report not found" });
    validReportId = reportId;
  }
  const [strike] = await db.insert(moderationStrikesTable).values({
    userId: id,
    reportId: validReportId,
    reason: reason.slice(0, 1000),
    severity: 1,
    issuedBy: req.currentUser.id,
  }).returning();
  await auditLog(req.currentUser.id, "user_warned", "user", id, reason);
  try {
    const { notify } = await import("../features/notifications/notification.service");
    await notify({
      userId: id,
      actorId: req.currentUser.id,
      type: "admin_action",
      message: `You received a warning: ${reason.slice(0, 160)}`,
      digestGroup: `strike:${strike.id}`,
    });
  } catch { /* notification failures must not block warn */ }
  try {
    const { dispatchWebhook } = await import("../features/distribution/webhooks.service");
    void dispatchWebhook({
      userId: id,
      event: "warning.issued",
      data: { strikeId: strike.id, severity: 1, reason: reason.slice(0, 200), reportId: validReportId },
    });
  } catch { /* best-effort */ }
  return res.status(201).json({ success: true, strike });
});

router.get("/users/:id/detail", requirePermission("view_users"), async (req, res) => {
  const id = parseInt(req.params.id);
  const [user] = await db.select({
    id: usersTable.id,
    username: usersTable.username,
    email: usersTable.email,
    displayName: usersTable.displayName,
    bio: usersTable.bio,
    headline: usersTable.headline,
    avatarUrl: usersTable.avatarUrl,
    coverUrl: usersTable.coverUrl,
    website: usersTable.website,
    location: usersTable.location,
    country: usersTable.country,
    profileVisibility: usersTable.profileVisibility,
    role: usersTable.role,
    emailVerified: usersTable.emailVerified,
    isBanned: usersTable.isBanned,
    bannedAt: usersTable.bannedAt,
    bannedUntil: usersTable.bannedUntil,
    banReason: usersTable.banReason,
    isDeleted: usersTable.isDeleted,
    deletedAt: usersTable.deletedAt,
    isPremium: usersTable.isPremium,
    isOfficialAccount: usersTable.isOfficialAccount,
    createdAt: usersTable.createdAt,
  }).from(usersTable).where(eq(usersTable.id, id));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.isDeleted && (req as any).currentUser.role !== "super_admin") {
    return res.status(404).json({ error: "User not found" });
  }

  const [
    trustScore,
    reports,
    strikes,
    recentPosts,
    workHistory,
    educationHistory,
    [followers],
    [following],
  ] = await Promise.all([
    getUserTrustScore(id),
    db.select().from(reportsTable)
      .where(or(eq(reportsTable.reporterId, id), and(eq(reportsTable.targetType, "user"), eq(reportsTable.targetId, id))))
      .orderBy(desc(reportsTable.createdAt))
      .limit(50),
    db.select().from(moderationStrikesTable)
      .where(eq(moderationStrikesTable.userId, id))
      .orderBy(desc(moderationStrikesTable.createdAt)),
    db.select({ id: postsTable.id, title: postsTable.title, type: postsTable.type, visibility: postsTable.visibility, isPublished: postsTable.isPublished, createdAt: postsTable.createdAt })
      .from(postsTable)
      .where(and(
        eq(postsTable.authorId, id),
        eq(postsTable.isDeleted, false),
        // Moderators do not see draft/private titles (canStaffReadPost).
        ...((req as any).currentUser.role === "moderator"
          ? [
              eq(postsTable.isPublished, true),
              ne(postsTable.visibility, "private"),
              sql`NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = ${postsTable.groupId} AND (g.privacy = 'private' OR g.type = 'secret'))`,
            ]
          : []),
      ))
      .orderBy(desc(postsTable.createdAt))
      .limit(10),
    db.select().from(workHistoryTable).where(eq(workHistoryTable.userId, id)).orderBy(desc(workHistoryTable.startYear)),
    db.select().from(educationHistoryTable).where(eq(educationHistoryTable.userId, id)).orderBy(desc(educationHistoryTable.startYear)),
    db.select({ count: count() }).from(followsTable).where(eq(followsTable.followingId, id)),
    db.select({ count: count() }).from(followsTable).where(eq(followsTable.followerId, id)),
  ]);

  await auditLog((req as any).currentUser.id, "user_inspected", "user", id, `@${user.username} (detail)`);
  return res.json({
    user: {
      ...user,
      email: (req as any).currentUser.role === "moderator" ? maskEmail(user.email) : user.email,
      followersCount: followers?.count ?? 0,
      followingCount: following?.count ?? 0,
    },
    trustScore: trustScore ?? {
      userId: id, uti: 0, cvs: 0, bcs: 0, cts: 0, avgCis: 0,
      tier: "restricted", creatorLevel: "new_voice", visibilityMultiplier: 0.3,
    },
    reports,
    strikes,
    recentPosts,
    workHistory,
    educationHistory,
    loginActivity: [],
  });
});


// ============================================================================
// INLINE INSPECTION (drawer inside Admin, staff never leave the console)
// Permission-gated with the existing matrix (view_users / view_posts, which
// moderators hold), every read audit-logged, explicit field allow-lists.
// Private messages are never read here: no message/conversation table is
// touched, and message-target reports are excluded so DM content cannot
// leak through a report reason either.
// ============================================================================

router.get("/users/:id/inspect", requirePermission("view_users"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user id" });
  const viewer = (req as any).currentUser;
  const [user] = await db.select({
    id: usersTable.id,
    username: usersTable.username,
    email: usersTable.email,
    displayName: usersTable.displayName,
    bio: usersTable.bio,
    headline: usersTable.headline,
    avatarUrl: usersTable.avatarUrl,
    coverUrl: usersTable.coverUrl,
    website: usersTable.website,
    location: usersTable.location,
    country: usersTable.country,
    profileVisibility: usersTable.profileVisibility,
    role: usersTable.role,
    lang: usersTable.lang,
    emailVerified: usersTable.emailVerified,
    isBanned: usersTable.isBanned,
    bannedAt: usersTable.bannedAt,
    bannedUntil: usersTable.bannedUntil,
    banReason: usersTable.banReason,
    isDeleted: usersTable.isDeleted,
    deletedAt: usersTable.deletedAt,
    deactivatedAt: usersTable.deactivatedAt,
    isPremium: usersTable.isPremium,
    isOfficialAccount: usersTable.isOfficialAccount,
    isAi: usersTable.isAi,
    isFeatured: usersTable.isFeatured,
    reachMultiplier: usersTable.reachMultiplier,
    visibilityPenalty: usersTable.visibilityPenalty,
    createdAt: usersTable.createdAt,
    updatedAt: usersTable.updatedAt,
  }).from(usersTable).where(eq(usersTable.id, id));
  if (!user) return res.status(404).json({ error: "User not found" });
  // Deleted-account tombstones stay super-admin only, as in /detail.
  if (user.isDeleted && viewer.role !== "super_admin") {
    return res.status(404).json({ error: "User not found" });
  }

  const countWhere = async (table: any, where: any) => {
    const [row] = await db.select({ count: count() }).from(table).where(where);
    return Number(row?.count ?? 0);
  };
  const [
    trustScore, posts, reportsAgainst, reportsFiled, strikes,
    followers, following, groupsJoined,
    publishedPosts, draftPosts, deletedPosts, commentsMade,
    likesGiven, likesReceived, lastPost, lastComment,
  ] = await Promise.all([
    getUserTrustScore(id),
    db.select({
      id: postsTable.id, title: postsTable.title, excerpt: postsTable.excerpt,
      type: postsTable.type, visibility: postsTable.visibility, isPublished: postsTable.isPublished,
      isDeleted: postsTable.isDeleted, isArchived: postsTable.isArchived,
      moderationHiddenAt: postsTable.moderationHiddenAt,
      distributionLimited: postsTable.distributionLimited,
      scheduledAt: postsTable.scheduledAt, createdAt: postsTable.createdAt,
    }).from(postsTable)
      .where(and(
        eq(postsTable.authorId, id),
        eq(postsTable.isDeleted, false),
        // Moderators do not see draft/private titles/excerpts.
        ...(viewer.role === "moderator"
          ? [
              eq(postsTable.isPublished, true),
              ne(postsTable.visibility, "private"),
              sql`NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = ${postsTable.groupId} AND (g.privacy = 'private' OR g.type = 'secret'))`,
            ]
          : []),
      ))
      .orderBy(desc(postsTable.createdAt)).limit(20),
    db.select({
      id: reportsTable.id, targetType: reportsTable.targetType, targetId: reportsTable.targetId,
      reason: reportsTable.reason, category: reportsTable.category,
      priority: reportsTable.priority, status: reportsTable.status, createdAt: reportsTable.createdAt,
    }).from(reportsTable)
      .where(and(
        or(
          and(eq(reportsTable.targetType, "user"), eq(reportsTable.targetId, id)),
          sql`${reportsTable.targetType} = 'post' AND ${reportsTable.targetId} IN (SELECT id FROM posts WHERE author_id = ${id})`,
        ),
        ne(reportsTable.targetType, "message"),
      ))
      .orderBy(desc(reportsTable.createdAt)).limit(20),
    countWhere(reportsTable, eq(reportsTable.reporterId, id)),
    db.select({
      id: moderationStrikesTable.id, reason: moderationStrikesTable.reason,
      severity: moderationStrikesTable.severity, appealStatus: moderationStrikesTable.appealStatus,
      createdAt: moderationStrikesTable.createdAt, expiresAt: moderationStrikesTable.expiresAt,
    }).from(moderationStrikesTable)
      .where(eq(moderationStrikesTable.userId, id))
      .orderBy(desc(moderationStrikesTable.createdAt)).limit(20),
    countWhere(followsTable, eq(followsTable.followingId, id)),
    countWhere(followsTable, eq(followsTable.followerId, id)),
    countWhere(groupMembersTable, and(eq(groupMembersTable.userId, id), eq(groupMembersTable.status, "active"))),
    countWhere(postsTable, and(eq(postsTable.authorId, id), eq(postsTable.isDeleted, false), eq(postsTable.isPublished, true))),
    countWhere(postsTable, and(eq(postsTable.authorId, id), eq(postsTable.isDeleted, false), eq(postsTable.isPublished, false))),
    countWhere(postsTable, and(eq(postsTable.authorId, id), eq(postsTable.isDeleted, true))),
    countWhere(commentsTable, and(eq(commentsTable.authorId, id), eq(commentsTable.isDeleted, false))),
    countWhere(likesTable, eq(likesTable.userId, id)),
    db.select({ count: count() }).from(likesTable)
      .innerJoin(postsTable, eq(postsTable.id, likesTable.postId))
      .where(eq(postsTable.authorId, id)).then(([row]) => Number(row?.count ?? 0)),
    db.select({ createdAt: postsTable.createdAt }).from(postsTable)
      .where(and(eq(postsTable.authorId, id), eq(postsTable.isDeleted, false)))
      .orderBy(desc(postsTable.createdAt)).limit(1).then(([row]) => row?.createdAt ?? null),
    db.select({ createdAt: commentsTable.createdAt }).from(commentsTable)
      .where(eq(commentsTable.authorId, id))
      .orderBy(desc(commentsTable.createdAt)).limit(1).then(([row]) => row?.createdAt ?? null),
  ]);

  await auditLog(viewer.id, "user_inspected", "user", id, `@${user.username}`);
  return res.json({
    user: {
      ...user,
      // Moderators moderate accounts; they do not need raw emails.
      email: viewer.role === "moderator" ? maskEmail(user.email) : user.email,
      followersCount: followers,
      followingCount: following,
    },
    trustScore: trustScore ?? {
      userId: id, uti: 0, tier: "restricted", creatorLevel: "new_voice", visibilityMultiplier: 0.3,
    },
    activity: {
      publishedPosts, draftPosts, deletedPosts, commentsMade,
      likesGiven, likesReceived, followers, following, groupsJoined,
      reportsFiled, reportsAgainst: reportsAgainst.length,
      strikes: strikes.length, lastPostAt: lastPost, lastCommentAt: lastComment,
    },
    posts,
    reportsAgainst,
    strikes,
  });
});

router.get("/posts/:id/inspect", requirePermission("view_posts"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  const viewer = (req as any).currentUser;
  const [post] = await db.select({
    id: postsTable.id, title: postsTable.title, content: postsTable.content,
    excerpt: postsTable.excerpt, type: postsTable.type, imageUrl: postsTable.imageUrl,
    externalUrl: postsTable.externalUrl, attachments: postsTable.attachments,
    tags: postsTable.tags, visibility: postsTable.visibility,
    isPublished: postsTable.isPublished, isDeleted: postsTable.isDeleted,
    deletedAt: postsTable.deletedAt, moderationHiddenAt: postsTable.moderationHiddenAt,
    distributionLimited: postsTable.distributionLimited, isArchived: postsTable.isArchived,
    archiveType: postsTable.archiveType, contentWarning: postsTable.contentWarning,
    scheduledAt: postsTable.scheduledAt, groupId: postsTable.groupId,
    shareClickCount: postsTable.shareClickCount, editedCount: postsTable.editedCount,
    createdAt: postsTable.createdAt, updatedAt: postsTable.updatedAt,
    authorId: usersTable.id, authorUsername: usersTable.username,
    authorDisplayName: usersTable.displayName, authorAvatarUrl: usersTable.avatarUrl,
    authorRole: usersTable.role, authorIsBanned: usersTable.isBanned,
    authorBannedUntil: usersTable.bannedUntil, authorCreatedAt: usersTable.createdAt,
    authorIsOfficialAccount: usersTable.isOfficialAccount, authorIsAi: usersTable.isAi,
    groupName: groupsTable.name, groupSlug: groupsTable.slug,
    groupPrivacy: groupsTable.privacy, groupType: groupsTable.type,
  }).from(postsTable)
    .leftJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .leftJoin(groupsTable, eq(groupsTable.id, postsTable.groupId))
    .where(eq(postsTable.id, id));
  if (!post) return res.status(404).json({ error: "Post not found" });
  // Moderators: no drafts/private/deleted content, even via inspect.
  if (!canStaffReadPost(viewer.role, post)) {
    return res.status(404).json({ error: "Post not found" });
  }

  const canSeeComments = hasPermission(viewer, "manage_content");
  const [likes, commentsTotal, shares, reposts, reports, comments] = await Promise.all([
    db.select({ count: count() }).from(likesTable).where(eq(likesTable.postId, id)).then(([r]) => Number(r?.count ?? 0)),
    db.select({ count: count() }).from(commentsTable).where(and(eq(commentsTable.postId, id), eq(commentsTable.isDeleted, false))).then(([r]) => Number(r?.count ?? 0)),
    db.select({ count: count() }).from(postSharesTable).where(eq(postSharesTable.postId, id)).then(([r]) => Number(r?.count ?? 0)),
    db.select({ count: count() }).from(repostsTable).where(eq(repostsTable.postId, id)).then(([r]) => Number(r?.count ?? 0)),
    db.select({
      id: reportsTable.id, reason: reportsTable.reason, category: reportsTable.category,
      priority: reportsTable.priority, status: reportsTable.status, createdAt: reportsTable.createdAt,
    }).from(reportsTable)
      .where(and(eq(reportsTable.targetType, "post"), eq(reportsTable.targetId, id)))
      .orderBy(desc(reportsTable.createdAt)).limit(20),
    canSeeComments
      ? db.select({
          id: commentsTable.id, content: commentsTable.content,
          parentCommentId: commentsTable.parentCommentId, likeCount: commentsTable.likeCount,
          createdAt: commentsTable.createdAt, authorId: usersTable.id,
          authorUsername: usersTable.username, authorDisplayName: usersTable.displayName,
        }).from(commentsTable)
          .innerJoin(usersTable, eq(usersTable.id, commentsTable.authorId))
          .where(and(eq(commentsTable.postId, id), eq(commentsTable.isDeleted, false)))
          .orderBy(desc(commentsTable.createdAt)).limit(50)
      : Promise.resolve([]),
  ]);

  const authorTrust = post.authorId ? await getUserTrustScore(post.authorId) : null;
  await auditLog(viewer.id, "post_inspected", "post", id, post.title?.slice(0, 120) ?? undefined);
  return res.json({
    post,
    authorTrust: authorTrust ? {
      uti: authorTrust.uti, tier: authorTrust.tier, creatorLevel: authorTrust.creatorLevel,
    } : null,
    engagement: { likes, comments: commentsTotal, shares, reposts },
    reports,
    comments,
    commentsVisible: canSeeComments,
  });
});

router.post("/posts/:id/flag", requirePermission("delete_post"), async (req: any, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid post id" });
  const [updated] = await db.update(postsTable)
    .set({ contentWarning: "flagged_for_review", updatedAt: new Date() })
    .where(and(eq(postsTable.id, id), eq(postsTable.isDeleted, false)))
    .returning({ id: postsTable.id, contentWarning: postsTable.contentWarning });
  if (!updated) return res.status(404).json({ error: "Post not found" });
  await auditLog(req.currentUser.id, "post_flagged", "post", id);
  return res.json({ success: true });
});

// ============================================================================
// FEATURE FLAGS
// ============================================================================

router.get("/settings/features", requirePermission("manage_settings"), async (_req, res) => {
  const flags = await getAllFeatureFlags();
  return res.json(flags);
});

router.patch("/settings/features", requirePermission("manage_settings"), async (req: any, res) => {
  const parsed = parseFeatureFlagUpdates(req.body, req.currentUser?.role ?? "");
  if (!parsed.ok) {
    const status = parsed.error.startsWith("Only the QuillHive team") ? 403 : 400;
    return res.status(status).json({ error: parsed.error });
  }
  await db.transaction(async (tx) => {
    for (const [key, value] of parsed.updates) {
      const strVal = value ? "true" : "false";
      await tx.insert(systemSettingsTable).values({ key, value: strVal })
        .onConflictDoUpdate({ target: systemSettingsTable.key, set: { value: strVal, updatedAt: new Date() } });
      await tx.insert(adminLogsTable).values({
        adminId: req.currentUser.id, action: "feature_flag_changed",
        targetType: "setting", targetId: null, details: `${key}=${strVal}`,
      });
    }
  });
  await reloadFeatureFlags();
  // Turning ads off suspends paid campaigns (paid clock stopped, no
  // delivery); turning ads back on resumes them with the suspended time
  // added back. Re-asserting the same value also heals any drift.
  // creator_income_enabled has no such effect: ads are platform revenue.
  const adsUpdate = parsed.updates.find(([key]) => key === "ads_enabled");
  if (adsUpdate) {
    await applyAdsEnabledToggle(Boolean(adsUpdate[1]));
  }
  const flags = await getAllFeatureFlags();
  return res.json(flags);
});

router.get("/rewards", requireSuperAdmin, async (_req, res) => {
  const coinsEnabled = await isFeatureEnabled("quillhive_coins_enabled");
  const users = await db.select({
    id: usersTable.id,
    username: usersTable.username,
    displayName: usersTable.displayName,
    trustScore: userTrustScoresTable.uti,
  })
    .from(usersTable)
    .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, usersTable.id))
    .where(eq(usersTable.isDeleted, false))
    .orderBy(asc(usersTable.username));

  const [referralCounts, activityCounts] = await Promise.all([
    db.select({ userId: usersTable.referredBy, total: count() })
      .from(usersTable)
      .where(and(isNotNull(usersTable.referredBy), eq(usersTable.isDeleted, false)))
      .groupBy(usersTable.referredBy),
    getRewardActivityCounts(users.map((user) => user.id)),
  ]);
  const referralCountByUser = new Map(referralCounts.map((row) => [row.userId!, Number(row.total)]));

  return res.json({
    coinsEnabled,
    users: users.map((user) => ({
      ...user,
      trustScore: user.trustScore === null ? null : Number(user.trustScore),
      referredCount: referralCountByUser.get(user.id) ?? 0,
      activityCount: activityCounts.get(user.id) ?? 0,
      ...(coinsEnabled
        ? calculateCoinBalance({
          trustScore: user.trustScore === null ? null : Number(user.trustScore),
          referralCount: referralCountByUser.get(user.id) ?? 0,
          activityCount: activityCounts.get(user.id) ?? 0,
        })
        : { trustCoins: 0, referralCoins: 0, activityCoins: 0, totalCoins: 0 }),
    })),
  });
});

// ============================================================================
// MODERATION RULES
// ============================================================================

router.get("/rules", requirePermission("manage_rules"), async (_req, res) => {
  const rules = await db.select().from(moderationRulesTable).orderBy(desc(moderationRulesTable.createdAt));
  return res.json({ rules });
});

router.post("/rules", requireSuperAdmin, async (req: any, res) => {
  const { name, triggerType, thresholdValue, windowMinutes, action } = req.body ?? {};
  if (!name || !triggerType || thresholdValue === undefined || !action) {
    return res.status(400).json({ error: "name, triggerType, thresholdValue, and action are required" });
  }
  const validTriggers = ["post_rate", "trust_threshold", "report_count"];
  const validActions = ["flag_for_review", "reduce_reach", "notify_admin"];
  if (!validTriggers.includes(triggerType)) return res.status(400).json({ error: "Invalid triggerType" });
  if (!validActions.includes(action)) return res.status(400).json({ error: "Invalid action" });
  if (!Number.isFinite(Number(thresholdValue)) || Number(thresholdValue) < 0) return res.status(400).json({ error: "thresholdValue must be a non-negative number" });
  if (windowMinutes !== undefined && (!Number.isInteger(Number(windowMinutes)) || Number(windowMinutes) < 1 || Number(windowMinutes) > 10080)) {
    return res.status(400).json({ error: "windowMinutes must be an integer between 1 and 10080" });
  }
  const [rule] = await db.insert(moderationRulesTable).values({
    name: String(name).slice(0, 200),
    triggerType,
    thresholdValue: Number(thresholdValue),
    windowMinutes: Number(windowMinutes) || 60,
    action,
    isActive: true,
    createdBy: req.currentUser.id,
  }).returning();
  await auditLog(req.currentUser.id, "rule_created", "rule", rule.id, name);
  return res.status(201).json(rule);
});

router.patch("/rules/:id", requireSuperAdmin, async (req: any, res) => {
  const id = parseInt(req.params.id);
  const { name, thresholdValue, windowMinutes, action, isActive } = req.body ?? {};
  const validActions = ["flag_for_review", "reduce_reach", "notify_admin"];
  if (action !== undefined && !validActions.includes(action)) return res.status(400).json({ error: "Invalid action" });
  if (thresholdValue !== undefined && (!Number.isFinite(Number(thresholdValue)) || Number(thresholdValue) < 0)) {
    return res.status(400).json({ error: "thresholdValue must be a non-negative number" });
  }
  if (windowMinutes !== undefined && (!Number.isInteger(Number(windowMinutes)) || Number(windowMinutes) < 1 || Number(windowMinutes) > 10080)) {
    return res.status(400).json({ error: "windowMinutes must be an integer between 1 and 10080" });
  }
  if (isActive !== undefined && typeof isActive !== "boolean") return res.status(400).json({ error: "isActive must be a boolean" });
  if (name !== undefined && (typeof name !== "string" || !name.trim())) return res.status(400).json({ error: "name must be a non-empty string" });
  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name.trim().slice(0, 200);
  if (thresholdValue !== undefined) updates.thresholdValue = Number(thresholdValue);
  if (windowMinutes !== undefined) updates.windowMinutes = Number(windowMinutes);
  if (action !== undefined) updates.action = action;
  if (isActive !== undefined) updates.isActive = isActive;
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: "Provide at least one field to update" });
  const [rule] = await db.update(moderationRulesTable).set(updates).where(eq(moderationRulesTable.id, id)).returning();
  if (!rule) return res.status(404).json({ error: "Rule not found" });
  await auditLog(req.currentUser.id, "rule_updated", "rule", id);
  return res.json(rule);
});

router.delete("/rules/:id", requireSuperAdmin, async (req: any, res) => {
  const id = parseInt(req.params.id);
  const [rule] = await db.delete(moderationRulesTable).where(eq(moderationRulesTable.id, id)).returning();
  if (!rule) return res.status(404).json({ error: "Rule not found" });
  await auditLog(req.currentUser.id, "rule_deleted", "rule", id);
  return res.json({ success: true });
});

// ============================================================================
// ADMIN INTERNAL NOTES
// ============================================================================

router.get("/notes/:targetType/:targetId", requirePermission("view_users"), async (req, res) => {
  const targetType = String(req.params.targetType);
  const targetId = parseInt(req.params.targetId);
  if (Number.isNaN(targetId)) return res.status(400).json({ error: "Invalid targetId" });
  const notes = await db
    .select({
      id: adminNotesTable.id,
      adminId: adminNotesTable.adminId,
      targetType: adminNotesTable.targetType,
      targetId: adminNotesTable.targetId,
      note: adminNotesTable.note,
      createdAt: adminNotesTable.createdAt,
      adminUsername: usersTable.username,
      adminDisplayName: usersTable.displayName,
    })
    .from(adminNotesTable)
    .leftJoin(usersTable, eq(adminNotesTable.adminId, usersTable.id))
    .where(and(eq(adminNotesTable.targetType, targetType), eq(adminNotesTable.targetId, targetId)))
    .orderBy(desc(adminNotesTable.createdAt))
    .limit(100);
  return res.json({ notes });
});

router.post("/notes", requirePermission("view_users"), async (req: any, res) => {
  const { targetType, targetId, note } = req.body ?? {};
  if (!["user", "post", "comment", "group", "report"].includes(targetType)
    || !Number.isInteger(targetId) || targetId <= 0
    || typeof note !== "string" || !note.trim()) {
    return res.status(400).json({ error: "A valid targetType, positive integer targetId, and note are required" });
  }
  const [created] = await db.insert(adminNotesTable).values({
    adminId: req.currentUser.id,
    targetType: String(targetType),
    targetId: Number(targetId),
    note: String(note).slice(0, 4000),
  }).returning();
  await auditLog(req.currentUser.id, "note_added", String(targetType), Number(targetId), `note #${created.id}`);
  return res.status(201).json(created);
});

router.delete("/notes/:id", requirePermission("view_users"), async (req: any, res) => {
  const id = parseInt(req.params.id);
  const [note] = await db.select().from(adminNotesTable).where(eq(adminNotesTable.id, id));
  if (!note) return res.status(404).json({ error: "Note not found" });
  if (note.adminId !== req.currentUser.id && !["admin", "super_admin"].includes(req.currentUser.role)) {
    return res.status(403).json({ error: "Forbidden" });
  }
  await db.delete(adminNotesTable).where(eq(adminNotesTable.id, id));
  await auditLog(req.currentUser.id, "note_deleted", note.targetType, note.targetId);
  return res.json({ success: true });
});

// ============================================================================
// SYSTEM HEALTH
// ============================================================================

router.get("/health", requirePermission("view_analytics"), async (_req, res) => {
  let database: "ok" | "error" = "ok";
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    database = "error";
  }
  let redis: "ok" | "error" | "not_configured" = "not_configured";
  try {
    const { getRedis } = await import("../lib/redis");
    const client = getRedis();
    if (client) {
      await (client as any).ping();
      redis = "ok";
    }
  } catch {
    redis = "error";
  }
  let queue: { active: number; waiting: number; failed: number } | null = null;
  try {
    const { getQueue } = await import("../lib/queue/queue");
    const q = getQueue();
    if (q) {
      const counts = await q.getJobCounts("active", "waiting", "failed");
      queue = { active: counts.active ?? 0, waiting: counts.waiting ?? 0, failed: counts.failed ?? 0 };
    }
  } catch {
    queue = null;
  }
  return res.json({
    database,
    redis,
    queue,
    uptime: Math.round(process.uptime()),
    memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
  });
});

// ── Read-only insight panels ──────────────────────────────────────────────
// All four endpoints support pagination via ?limit=&offset= (limit clamped 1-100).

function parsePaging(req: { query: Record<string, unknown> }) {
  const rawLimit = Number(req.query.limit);
  const rawOffset = Number(req.query.offset);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  return { limit, offset };
}

router.get("/behavior-events", requirePermission("view_reports"), async (req, res) => {
  const { limit, offset } = parsePaging(req);
  const [{ count: total } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(behaviorEventsTable);
  const rows = await db
    .select({
      id: behaviorEventsTable.id,
      userId: behaviorEventsTable.userId,
      eventType: behaviorEventsTable.eventType,
      severity: behaviorEventsTable.severity,
      details: behaviorEventsTable.details,
      createdAt: behaviorEventsTable.createdAt,
      username: usersTable.username,
      displayName: usersTable.displayName,
    })
    .from(behaviorEventsTable)
    .leftJoin(usersTable, eq(usersTable.id, behaviorEventsTable.userId))
    .orderBy(desc(behaviorEventsTable.createdAt))
    .limit(limit)
    .offset(offset);
  return res.json({ rows, total, limit, offset });
});

router.get("/reputation-events", requirePermission("view_reports"), async (req, res) => {
  const { limit, offset } = parsePaging(req);
  const [{ count: total } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(reputationEventsTable);
  const rows = await db
    .select({
      id: reputationEventsTable.id,
      userId: reputationEventsTable.userId,
      type: reputationEventsTable.type,
      scoreChange: reputationEventsTable.scoreChange,
      reason: reputationEventsTable.reason,
      createdAt: reputationEventsTable.createdAt,
      username: usersTable.username,
      displayName: usersTable.displayName,
    })
    .from(reputationEventsTable)
    .leftJoin(usersTable, eq(usersTable.id, reputationEventsTable.userId))
    .orderBy(desc(reputationEventsTable.createdAt))
    .limit(limit)
    .offset(offset);
  return res.json({ rows, total, limit, offset });
});

router.get("/blocked-emails", requirePermission("manage_blocked_emails"), async (req, res) => {
  const { limit, offset } = parsePaging(req);
  const [{ count: total } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(blockedEmailAttemptsTable);
  const rows = await db
    .select({
      id: blockedEmailAttemptsTable.id,
      email: blockedEmailAttemptsTable.email,
      domain: blockedEmailAttemptsTable.domain,
      reason: blockedEmailAttemptsTable.reason,
      reputationScore: blockedEmailAttemptsTable.reputationScore,
      createdAt: blockedEmailAttemptsTable.createdAt,
    })
    .from(blockedEmailAttemptsTable)
    .orderBy(desc(blockedEmailAttemptsTable.createdAt))
    .limit(limit)
    .offset(offset);
  return res.json({ rows, total, limit, offset });
});

router.get("/country-stats", requireSuperAdmin, async (_req, res) => {
  const rows = await db
    .select({
      country: sql<string>`coalesce(nullif(trim(${usersTable.lastKnownCountry}), ''), 'Unknown')`,
      count: sql<number>`count(*)::int`,
    })
    .from(usersTable)
    .where(eq(usersTable.isDeleted, false))
    .groupBy(sql`coalesce(nullif(trim(${usersTable.lastKnownCountry}), ''), 'Unknown')`)
    .orderBy(desc(sql`count(*)`))
    .limit(100);

  const total = rows.reduce((s, r) => s + r.count, 0);
  const stats = rows.map(r => ({
    country: r.country,
    count: r.count,
    pct: total > 0 ? Number(((r.count / total) * 100).toFixed(1)) : 0,
  }));
  return res.json({ stats, total });
});

router.get("/translation-cache", requirePermission("manage_settings"), async (req, res) => {
  const { limit, offset } = parsePaging(req);
  const [{ count: total } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(translationCacheTable);
  const rows = await db
    .select({
      id: translationCacheTable.id,
      originalHash: translationCacheTable.originalHash,
      sourceLang: translationCacheTable.sourceLang,
      targetLang: translationCacheTable.targetLang,
      hitCount: translationCacheTable.hitCount,
      createdAt: translationCacheTable.createdAt,
      updatedAt: translationCacheTable.updatedAt,
      preview: sql<string>`substring(${translationCacheTable.translatedText} from 1 for 120)`,
    })
    .from(translationCacheTable)
    .orderBy(desc(translationCacheTable.hitCount))
    .limit(limit)
    .offset(offset);
  return res.json({ rows, total, limit, offset });
});

router.delete("/translation-cache", requireSuperAdmin, async (req: any, res) => {
  if (req.query.id !== undefined) {
    const id = Number(req.query.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "id must be a positive integer" });
    const deleted = await db.delete(translationCacheTable).where(eq(translationCacheTable.id, id))
      .returning({ id: translationCacheTable.id });
    if (deleted.length === 0) return res.status(404).json({ error: "Translation cache entry not found" });
    await auditLog(req.currentUser.id, "translation_cache_invalidate", "translation_cache", id);
    return res.json({ ok: true, deleted: deleted.length });
  }
  // Full flush
  const before = await db.select({ count: sql<number>`count(*)::int` }).from(translationCacheTable);
  await db.delete(translationCacheTable);
  await auditLog(req.currentUser.id, "translation_cache_flush_all", "translation_cache");
  return res.json({ ok: true, deleted: before[0]?.count ?? 0 });
});

router.post("/users/:id/official", requireSuperAdmin, async (req: any, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: "Invalid user id" });
  const { isOfficialAccount } = req.body;
  if (typeof isOfficialAccount !== "boolean") return res.status(400).json({ error: "isOfficialAccount must be boolean" });
  const [updated] = await db.update(usersTable).set({ isOfficialAccount, updatedAt: new Date() })
    .where(and(eq(usersTable.id, userId), eq(usersTable.isDeleted, false)))
    .returning({ id: usersTable.id, isOfficialAccount: usersTable.isOfficialAccount });
  if (!updated) return res.status(404).json({ error: "User not found" });
  await auditLog(req.currentUser.id, isOfficialAccount ? "grant_official" : "revoke_official", "user", userId);
  return res.json({ ok: true, ...updated });
});

// ============================================================================
// SCHEDULED POSTS
// ============================================================================

router.get("/scheduled-posts", requireAdmin, async (_req, res) => {
  try {
    const { postsTable, usersTable: ut } = await import("@workspace/db/schema");
    const { and, eq, isNotNull, asc } = await import("drizzle-orm");
    const { db } = await import("@workspace/db");

    const scheduled = await db
      .select({
        id: postsTable.id,
        title: postsTable.title,
        type: postsTable.type,
        scheduledAt: postsTable.scheduledAt,
        createdAt: postsTable.createdAt,
        authorDisplayName: ut.displayName,
        authorUsername: ut.username,
      })
      .from(postsTable)
      .leftJoin(ut, eq(postsTable.authorId, ut.id))
      .where(and(
        eq(postsTable.isPublished, false),
        eq(postsTable.isDeleted, false),
        isNotNull(postsTable.scheduledAt)
      ))
      .orderBy(asc(postsTable.scheduledAt))
      .limit(50);

    return res.json({ scheduled });
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch scheduled posts" });
  }
});

router.patch("/scheduled-posts/:id/publish", requireSuperAdmin, async (req: any, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
    const { postsTable } = await import("@workspace/db/schema");
    const { eq, and, isNotNull } = await import("drizzle-orm");
    const { db } = await import("@workspace/db");

    const [stored] = await db.select({
      authorId: postsTable.authorId,
      type: postsTable.type, title: postsTable.title,
      content: postsTable.content, excerpt: postsTable.excerpt,
    }).from(postsTable).where(and(
      eq(postsTable.id, id),
      eq(postsTable.isPublished, false),
      eq(postsTable.isDeleted, false),
      isNotNull(postsTable.scheduledAt),
    ));
    const [updated] = stored ? await db.update(postsTable)
      // Re-sanitise stored markup in the publish flip itself.
      .set({ ...sanitizedPostFields(stored), isPublished: true, scheduledAt: null, updatedAt: new Date() })
      .where(and(
        eq(postsTable.id, id),
        eq(postsTable.isPublished, false),
        eq(postsTable.isDeleted, false),
        isNotNull(postsTable.scheduledAt),
      ))
      .returning({ id: postsTable.id }) : [];
    if (!updated) {
      const [existing] = await db.select({ id: postsTable.id }).from(postsTable).where(eq(postsTable.id, id));
      return existing
        ? res.status(409).json({ error: "Post is not a scheduled draft" })
        : res.status(404).json({ error: "Post not found" });
    }
    if (stored) {
      void import("../features/distribution/webhooks.service")
        .then(({ dispatchWebhook }) => dispatchWebhook({
          userId: stored.authorId,
          event: "post.published",
          data: { postId: id, authorId: stored.authorId, title: stored.title, type: stored.type, url: `/post/${id}` },
        }))
        .catch(() => {});
    }
    await auditLog(req.currentUser.id, "scheduled_post_published", "post", id);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: "Failed to publish post" });
  }
});

export default router;
