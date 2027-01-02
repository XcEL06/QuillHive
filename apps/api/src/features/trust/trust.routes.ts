import { Router } from "express";
import { db } from "@workspace/db";
import {
  adminLogsTable,
  behaviorEventsTable,
  commentsTable,
  messagesTable,
  moderationStrikesTable,
  postsTable,
  reportsTable,
  reputationEventsTable,
  spamReviewFlagsTable,
  userTrustScoresTable,
  usersTable,
  groupsTable,
} from "@workspace/db/schema";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { getSessionUserId } from "../../lib/auth";
import { requireModeratorOrAdmin, requirePermission } from "../../middleware/admin";
import { updateUserTrustScore, getUserTrustScore, getLevelProgress, calculateUTI } from "./trust.service";
import { gateStatus, nextActionsFor } from "./trustRedesign";
import { resolveTrustBadge } from "./trustVisibility";
import { STAFF_ROLES } from "./trustVisibilityPolicy";
import { getUserReputationTimeline } from "./reputation.service";
import { canStaffReadPost } from "../admin/admin.logic";

export const trustRouter = Router();
export const adminTrustRouter = Router();
adminTrustRouter.use(requireModeratorOrAdmin);

function getViewerId(req: any): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

trustRouter.get("/me", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  let score = await getUserTrustScore(userId);
  if (!score) {
    score = await updateUserTrustScore(userId);
  }
  const [settings] = await db
    .select({
      trustScoreVisibility: usersTable.trustScoreVisibility,
      trustScoreDisplay: usersTable.trustScoreDisplay,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  // The owner always sees their full score, component breakdown, gates,
  // next actions, and their own visibility/display choices. Breakdown
  // is computed read-only; the stored (capped) score stays canonical.
  const calc = await calculateUTI(userId);
  return res.json({
    ...score,
    uti: Math.round(score.uti),
    isAi: calc.isAi,
    components: calc.result?.components ?? null,
    gates: calc.inputs ? gateStatus(score.uti, calc.inputs, calc.identityScore) : [],
    nextActions: calc.inputs
      ? nextActionsFor(score.uti, calc.inputs, calc.identityScore, calc.result?.strikePenalty ?? 0)
      : [],
    progress: getLevelProgress(score.uti, score.creatorLevel),
    trustScoreVisibility: settings?.trustScoreVisibility ?? "public",
    trustScoreDisplay: settings?.trustScoreDisplay ?? "score_level",
    indicators: TRUST_INDICATOR_DEFINITIONS,
  });
});

const TRUST_INDICATOR_DEFINITIONS = [
  { key: "verifiedOutcomes", label: "Verified outcomes", source: "Completed Workspace jobs and delivered commissions with real people", criteria: "35 points. Creators can earn up to 28 of these from quality interactions instead of jobs." },
  { key: "consistency", label: "Consistency", source: "Active weeks and days over the last 90 days", criteria: "20 points for showing up week after week; spam/duplicate posting subtracts." },
  { key: "contentQuality", label: "Content quality", source: "Saves, deep comments and discussion from real (non-AI) people", criteria: "20 points, evidence-shrunk: small samples count for little. Self and AI engagement count zero." },
  { key: "communityTrust", label: "Community trust", source: "Appreciations, distinct peers, skill endorsements, group roles, clean record", criteria: "15 points. Endorsements from Established+ members weigh extra." },
  { key: "identityScore", label: "Identity", source: "Verified email, complete profile, account age, two-factor", criteria: "10 points of identity basics." },
  { key: "uti", label: "Trust score", source: "Outcomes 35 + Consistency 20 + Content 20 + Community 15 + Identity 10", criteria: "Levels also need active-week and proof gates. Rises at most +2/day and +5/week; strikes and 30+ idle days pull it down." },
];

trustRouter.get("/definitions", (_req, res) => res.json(TRUST_INDICATOR_DEFINITIONS));

trustRouter.post("/me/dispute", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (reason.length < 10 || reason.length > 2000) return res.status(400).json({ error: "Provide a correction request between 10 and 2000 characters." });
  const [updated] = await db.update(userTrustScoresTable)
    .set({ isDisputed: true, disputeReason: reason, disputedAt: new Date() })
    .where(eq(userTrustScoresTable.userId, userId))
    .returning({ userId: userTrustScoresTable.userId, isDisputed: userTrustScoresTable.isDisputed, disputedAt: userTrustScoresTable.disputedAt });
  if (!updated) return res.status(404).json({ error: "Trust record not found" });
  return res.json(updated);
});

trustRouter.get("/timeline", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const timeline = await getUserReputationTimeline(userId);
  return res.json(timeline);
});

trustRouter.get("/timeline/:userId", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const targetId = parseInt(req.params.userId);
  if (isNaN(targetId)) return res.status(400).json({ error: "Invalid user id" });
  // Reputation history is private: only the owner or staff may read it.
  if (viewerId !== targetId) {
    const [viewer] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId));
    if (!viewer || !["moderator", "admin", "super_admin"].includes(viewer.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
  }
  const timeline = await getUserReputationTimeline(targetId);
  return res.json(timeline);
});

trustRouter.get("/:userId", async (req, res) => {
  const targetId = parseInt(req.params.userId);
  if (isNaN(targetId)) return res.status(400).json({ error: "Invalid user id" });

  const viewerId = getViewerId(req);
  const isOwner = viewerId === targetId;
  let isStaff = false;
  if (viewerId !== null && !isOwner) {
    const [viewer] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId));
    isStaff = Boolean(viewer && (STAFF_ROLES as readonly string[]).includes(viewer.role));
  }

  if (isOwner || isStaff) {
    // Owner and platform staff (moderation) always see the full record.
    const score = await getUserTrustScore(targetId);
    if (!score) {
      return res.json({
        tier: "restricted", userId: targetId, uti: 0, cvs: 0, bcs: 0, cts: 0,
        avgCis: 0, creatorLevel: "new_voice", visibilityMultiplier: 0.3,
        progress: getLevelProgress(0),
      });
    }
    return res.json({
      tier: score.tier, userId: targetId, uti: Math.round(score.uti),
      cvs: score.cvs, bcs: score.bcs, cts: score.cts, avgCis: score.avgCis,
      creatorLevel: score.creatorLevel ?? "new_voice",
      visibilityMultiplier: score.visibilityMultiplier,
      progress: getLevelProgress(score.uti, score.creatorLevel),
    });
  }

  // Everyone else gets exactly what the owner's visibility/display
  // settings allow, a hidden score is null here, never UI-hidden data.
  const badge = await resolveTrustBadge(viewerId, targetId);
  if (!badge) {
    return res.json({ userId: targetId, uti: null, creatorLevel: null, tier: null, hidden: true });
  }
  return res.json({
    userId: targetId,
    uti: badge.uti,
    creatorLevel: badge.creatorLevel,
    tier: badge.tier,
    hidden: false,
  });
});

trustRouter.post("/recalculate", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const score = await updateUserTrustScore(userId);
  return res.json({ ...score, uti: Math.round(score.uti), progress: getLevelProgress(score.uti, score.creatorLevel), indicators: TRUST_INDICATOR_DEFINITIONS });
});

adminTrustRouter.get("/users", requirePermission("view_users"), async (req, res) => {
  const scores = await db
    .select({
      id: userTrustScoresTable.id,
      userId: userTrustScoresTable.userId,
      cvs: userTrustScoresTable.cvs,
      bcs: userTrustScoresTable.bcs,
      cts: userTrustScoresTable.cts,
      avgCis: userTrustScoresTable.avgCis,
      uti: userTrustScoresTable.uti,
      visibilityMultiplier: userTrustScoresTable.visibilityMultiplier,
      tier: userTrustScoresTable.tier,
      creatorLevel: userTrustScoresTable.creatorLevel,
      levelUpdatedAt: userTrustScoresTable.levelUpdatedAt,
      updatedAt: userTrustScoresTable.updatedAt,
      role: usersTable.role,
      isOfficialAccount: usersTable.isOfficialAccount,
      isDisputed: userTrustScoresTable.isDisputed,
      disputeReason: userTrustScoresTable.disputeReason,
      disputeReviewNote: userTrustScoresTable.disputeReviewNote,
    })
    .from(userTrustScoresTable)
    .leftJoin(usersTable, eq(usersTable.id, userTrustScoresTable.userId))
    .orderBy(sql`CASE WHEN ${usersTable.role} = 'super_admin' OR ${usersTable.isOfficialAccount} THEN 100 ELSE ${userTrustScoresTable.uti} END DESC`)
    .limit(100);

  return res.json(scores.map((score) => {
    const platformTrusted = score.role === "super_admin" || score.isOfficialAccount;
    return platformTrusted
      ? { ...score, uti: 100, tier: "trusted", creatorLevel: "luminary", visibilityMultiplier: 1.2 }
      : score;
  }));
});

adminTrustRouter.patch("/users/:userId/dispute", requirePermission("manage_moderation"), async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: "Invalid user id" });
  if (typeof req.body?.isDisputed !== "boolean") return res.status(400).json({ error: "isDisputed must be a boolean" });
  const disputeReason = typeof req.body.disputeReason === "string" ? req.body.disputeReason.trim().slice(0, 2000) : null;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(userTrustScoresTable)
      .set({
        isDisputed: req.body.isDisputed,
        disputeReason: req.body.isDisputed ? disputeReason : null,
        disputeReviewNote: req.body.isDisputed ? null : disputeReason,
        disputedAt: req.body.isDisputed ? new Date() : null,
      })
      .where(eq(userTrustScoresTable.userId, userId))
      .returning({ userId: userTrustScoresTable.userId, isDisputed: userTrustScoresTable.isDisputed });
    if (!row) return null;
    await tx.insert(adminLogsTable).values({
      adminId: (req as any).currentUser.id,
      action: req.body.isDisputed ? "trust_dispute_opened_by_admin" : "trust_dispute_resolved",
      targetType: "user", targetId: userId, details: disputeReason,
    });
    return row;
  });
  return updated ? res.json(updated) : res.status(404).json({ error: "Trust score not found" });
});

adminTrustRouter.patch("/strikes/:strikeId/appeal", requirePermission("manage_moderation"), async (req, res) => {
  const strikeId = Number(req.params.strikeId);
  if (!Number.isInteger(strikeId) || strikeId <= 0) return res.status(400).json({ error: "Invalid strike id" });
  const status = req.body?.status;
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
  if (!["upheld", "overturned"].includes(status) || note.length < 5 || note.length > 2000) {
    return res.status(400).json({ error: "A decision and review note between 5 and 2000 characters are required." });
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(moderationStrikesTable).set({
      appealStatus: status,
      appealReviewedBy: getViewerId(req),
      appealReviewedAt: new Date(),
      appealReviewNote: note,
    }).where(and(eq(moderationStrikesTable.id, strikeId), eq(moderationStrikesTable.appealStatus, "pending")))
      .returning({ id: moderationStrikesTable.id, userId: moderationStrikesTable.userId, appealStatus: moderationStrikesTable.appealStatus, appealReviewNote: moderationStrikesTable.appealReviewNote });
    if (!row) return null;
    await tx.insert(adminLogsTable).values({
      adminId: (req as any).currentUser.id, action: `strike_appeal_${status}`,
      targetType: "user", targetId: row.userId, details: `strike #${strikeId}: ${note}`,
    });
    return row;
  });
  if (updated) void updateUserTrustScore(updated.userId).catch(() => {});
  return updated ? res.json(updated) : res.status(404).json({ error: "Pending appeal not found" });
});

adminTrustRouter.get("/accounts", requirePermission("view_users"), async (req, res) => {
  const rawPage = Number(req.query.page);
  const rawLimit = Number(req.query.limit);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isInteger(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 100;
  const [rows, [total]] = await Promise.all([
    db.select({
      id: userTrustScoresTable.id,
      userId: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      role: usersTable.role,
      isOfficialAccount: usersTable.isOfficialAccount,
      isDisputed: userTrustScoresTable.isDisputed,
      disputeReason: userTrustScoresTable.disputeReason,
      disputeReviewNote: userTrustScoresTable.disputeReviewNote,
      cvs: userTrustScoresTable.cvs,
      bcs: userTrustScoresTable.bcs,
      cts: userTrustScoresTable.cts,
      avgCis: userTrustScoresTable.avgCis,
      uti: userTrustScoresTable.uti,
      tier: userTrustScoresTable.tier,
      creatorLevel: userTrustScoresTable.creatorLevel,
      visibilityMultiplier: userTrustScoresTable.visibilityMultiplier,
    }).from(usersTable)
      .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, usersTable.id))
      .where(eq(usersTable.isDeleted, false))
      .orderBy(sql`CASE WHEN ${usersTable.role} = 'super_admin' OR ${usersTable.isOfficialAccount} THEN 100 ELSE COALESCE(${userTrustScoresTable.uti}, 0) END DESC`, desc(usersTable.createdAt))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ count: count() }).from(usersTable).where(eq(usersTable.isDeleted, false)),
  ]);

  return res.json({
    rows: rows.map((row) => {
      const platformTrusted = row.role === "super_admin" || row.isOfficialAccount;
      return {
        ...row,
        cvs: row.cvs ?? 0,
        bcs: row.bcs ?? 0,
        cts: row.cts ?? 0,
        avgCis: row.avgCis ?? 0,
        uti: platformTrusted ? 100 : row.uti ?? 0,
        tier: platformTrusted ? "trusted" : row.tier ?? "restricted",
        creatorLevel: platformTrusted ? "luminary" : row.creatorLevel ?? "new_voice",
        visibilityMultiplier: platformTrusted ? 1.2 : row.visibilityMultiplier ?? 0.3,
      };
    }),
    total: total?.count ?? 0,
    page,
    limit,
  });
});

adminTrustRouter.get("/moderation", requirePermission("view_reports"), async (req, res) => {
  const [reports, strikes, bannedUsers, spamFlags, behaviorSignals, reputationSignals] = await Promise.all([
    db.select({
      id: reportsTable.id,
      targetType: reportsTable.targetType,
      targetId: reportsTable.targetId,
      reason: reportsTable.reason,
      category: reportsTable.category,
      priority: reportsTable.priority,
      createdAt: reportsTable.createdAt,
      reporterId: reportsTable.reporterId,
    }).from(reportsTable).where(eq(reportsTable.status, "pending"))
      .orderBy(desc(reportsTable.createdAt)).limit(50),
    db.select({
      id: moderationStrikesTable.id,
      userId: moderationStrikesTable.userId,
      reason: moderationStrikesTable.reason,
      severity: moderationStrikesTable.severity,
      appealText: moderationStrikesTable.appealText,
      appealStatus: moderationStrikesTable.appealStatus,
      appealedAt: moderationStrikesTable.appealedAt,
      expiresAt: moderationStrikesTable.expiresAt,
      createdAt: moderationStrikesTable.createdAt,
    }).from(moderationStrikesTable).orderBy(desc(moderationStrikesTable.createdAt)).limit(50),
    db.select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      bannedAt: usersTable.bannedAt,
    }).from(usersTable).where(and(eq(usersTable.isBanned, true), eq(usersTable.isDeleted, false), sql`(${usersTable.bannedUntil} IS NULL OR ${usersTable.bannedUntil} > now())`))
      .orderBy(desc(usersTable.bannedAt)).limit(50),
    db.select({
      id: spamReviewFlagsTable.id,
      userId: spamReviewFlagsTable.userId,
      ruleKey: spamReviewFlagsTable.ruleKey,
      reason: spamReviewFlagsTable.reason,
      status: spamReviewFlagsTable.status,
      createdAt: spamReviewFlagsTable.createdAt,
    }).from(spamReviewFlagsTable).where(eq(spamReviewFlagsTable.status, "pending"))
      .orderBy(desc(spamReviewFlagsTable.createdAt)).limit(50),
    db.select({
      id: behaviorEventsTable.id,
      userId: behaviorEventsTable.userId,
      eventType: behaviorEventsTable.eventType,
      severity: behaviorEventsTable.severity,
      createdAt: behaviorEventsTable.createdAt,
    }).from(behaviorEventsTable).orderBy(desc(behaviorEventsTable.createdAt)).limit(50),
    db.select({
      id: reputationEventsTable.id,
      userId: reputationEventsTable.userId,
      type: reputationEventsTable.type,
      scoreChange: reputationEventsTable.scoreChange,
      reason: reputationEventsTable.reason,
      createdAt: reputationEventsTable.createdAt,
    }).from(reputationEventsTable).orderBy(desc(reputationEventsTable.createdAt)).limit(50),
  ]);
  const userIds = [...new Set([
    ...reports.map((row) => row.reporterId),
    ...reports.filter((row) => row.targetType === "user").map((row) => row.targetId),
    ...strikes.map((row) => row.userId),
    ...spamFlags.map((row) => row.userId),
    ...behaviorSignals.map((row) => row.userId),
    ...reputationSignals.map((row) => row.userId),
  ])];
  const postIds = [...new Set(reports.filter((row) => row.targetType === "post").map((row) => row.targetId))];
  const commentIds = [...new Set(reports.filter((row) => row.targetType === "comment").map((row) => row.targetId))];
  const messageIds = [...new Set(reports.filter((row) => row.targetType === "message").map((row) => row.targetId))];
  const [users, posts, comments, messages] = await Promise.all([
    userIds.length ? db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName }).from(usersTable).where(inArray(usersTable.id, userIds)) : [],
    postIds.length ? db.select({
      id: postsTable.id, title: postsTable.title, excerpt: postsTable.excerpt,
      authorId: postsTable.authorId, isPublished: postsTable.isPublished,
      isDeleted: postsTable.isDeleted, visibility: postsTable.visibility,
      groupPrivacy: groupsTable.privacy, groupType: groupsTable.type,
    }).from(postsTable)
      .leftJoin(groupsTable, eq(groupsTable.id, postsTable.groupId))
      .where(inArray(postsTable.id, postIds)) : [],
    commentIds.length ? db.select({ id: commentsTable.id, postId: commentsTable.postId, authorId: commentsTable.authorId, content: commentsTable.content }).from(commentsTable).where(inArray(commentsTable.id, commentIds)) : [],
    // Message content itself is only served by the audit-logged
    // /admin/reports preview; here moderators see who sent it.
    messageIds.length ? db.select({ id: messagesTable.id, senderId: messagesTable.senderId, conversationId: messagesTable.conversationId }).from(messagesTable).where(inArray(messagesTable.id, messageIds)) : [],
  ]);
  const extraUserIds = [...new Set([
    ...posts.map((post) => post.authorId),
    ...comments.map((comment) => comment.authorId),
    ...messages.map((message) => message.senderId),
  ])].filter((id) => !(users as Array<{ id: number }>).some((user) => user.id === id));
  const extraUsers = extraUserIds.length
    ? await db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName }).from(usersTable).where(inArray(usersTable.id, extraUserIds))
    : [];
  const userById = new Map([...users, ...extraUsers].map((user) => [user.id, user] as const));
  const viewerRole = (req as any).currentUser?.role as string;
  const postById = new Map(posts.map((post) => {
    // Same rule as /admin/reports: a report preview must not expose
    // draft/private titles/excerpts to moderators.
    const visible = canStaffReadPost(viewerRole, post)
      ? post
      : { ...post, title: null, excerpt: null, contentRedacted: true };
    return [post.id, { ...visible, author: userById.get(post.authorId) ?? null }] as const;
  }));
  const commentById = new Map(comments.map((comment) => [comment.id, { ...comment, content: comment.content.slice(0, 500), author: userById.get(comment.authorId) ?? null }] as const));
  const messageById = new Map(messages.map((message) => [message.id, { ...message, sender: userById.get(message.senderId) ?? null }] as const));
  return res.json({
    reports: reports.map((report) => ({
      ...report,
      reporter: userById.get(report.reporterId) ?? null,
      target: report.targetType === "post"
        ? postById.get(report.targetId) ?? null
        : report.targetType === "user"
          ? userById.get(report.targetId) ?? null
          : report.targetType === "comment"
            ? commentById.get(report.targetId) ?? null
            : report.targetType === "message"
              ? messageById.get(report.targetId) ?? null
              : null,
    })),
    strikes: strikes.map((strike) => ({ ...strike, user: userById.get(strike.userId) ?? null })),
    bannedUsers,
    spamFlags: spamFlags.map((flag) => ({ ...flag, user: userById.get(flag.userId) ?? null })),
    trustSignals: [
      ...behaviorSignals.map((signal) => ({
        id: `behavior-${signal.id}`,
        userId: signal.userId,
        user: userById.get(signal.userId) ?? null,
        label: signal.eventType.replace(/[_-]/g, " "),
        detail: `Behavior signal · severity ${signal.severity} of 10`,
        createdAt: signal.createdAt,
      })),
      ...reputationSignals.map((signal) => ({
        id: `reputation-${signal.id}`,
        userId: signal.userId,
        user: userById.get(signal.userId) ?? null,
        label: signal.type.replace(/[_-]/g, " "),
        detail: `${signal.scoreChange > 0 ? "+" : ""}${signal.scoreChange} trust points · ${signal.reason}`,
        createdAt: signal.createdAt,
      })),
    ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime()).slice(0, 50),
  });
});
