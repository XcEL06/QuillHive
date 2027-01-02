import { db } from "@workspace/db";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { postsTable, usersTable, boostRequestsTable, jobsTable, systemSettingsTable, adCampaignsTable, creatorPaymentTransactionsTable, commissionRequestsTable, opportunityApplicationsTable, sessionsTable, revokedTokensTable, emailVerificationTokensTable, magicLinkTokensTable, loginEmailChallengesTable } from "@workspace/db/schema";
import { and, asc, eq, lte, isNotNull, lt, isNull, or, inArray, sql } from "drizzle-orm";
import { logger } from "../../lib/logger";
import { runScheduledJob, SCHEDULING_BATCH_LIMITS } from "./scheduledJobRunner";

export { SCHEDULING_BATCH_LIMITS };
import { addJob } from "../../lib/queue/queue";
import { expireHighlights } from "../highlights/highlights.routes";
import { SPARK_LIFETIME_MS } from "../posts/postExpiry";
import { getWeeklyDigestIntervalMs } from "../email/emailSendGuard";
import { DEFAULT_OPPORTUNITY_LIFETIME_MS } from "../creator-economy/opportunityWorkflow";
import { completeExpiredAds } from "../ads/ad.lifecycle";
import { sanitizedPostFields } from "../../lib/sanitize";
import { dispatchWebhook } from "../distribution/webhooks.service";

/**
 * Persisted last-run claim for interval jobs. In-memory timestamps meant
 * every restart re-ran daily/weekly jobs (duplicate emails/notifications).
 * The claim is atomic: an advisory lock serializes claimants, and the
 * last-run time lives in system_settings so it survives restarts and is
 * shared across instances.
 */
export async function claimScheduledRun(
  jobName: string,
  intervalMs: number,
  now = new Date(),
): Promise<boolean> {
  const key = `cron:last:${jobName}`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [row] = await tx.select().from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, key));
    const lastRun = row ? new Date(row.value) : null;
    if (lastRun && !Number.isNaN(lastRun.getTime()) && now.getTime() - lastRun.getTime() < intervalMs) {
      return false;
    }
    await tx.insert(systemSettingsTable)
      .values({ key, value: now.toISOString(), updatedAt: now })
      .onConflictDoUpdate({
        target: systemSettingsTable.key,
        set: { value: now.toISOString(), updatedAt: now },
      });
    return true;
  });
}

async function runIfDue(jobName: string, intervalMs: number, job: () => Promise<unknown>): Promise<void> {
  try {
    if (await claimScheduledRun(jobName, intervalMs)) {
      await runScheduledJob(jobName, job);
    }
  } catch (err) {
    logger.warn({ err, jobName }, "interval job claim/run failed");
  }
}

/**
 * Cleanup: expired ad campaigns, stale pending payments, stale pending
 * applications/commissions. Paid-but-unfinished items are never deleted.
 */
export async function cleanupStaleMoneyAndWorkspace(now = new Date()): Promise<void> {
  const { notify } = await import("../notifications/notification.service");

  // Ads past their end date or at their impression cap complete (paused
  // and suspended ads keep their preserved paid window).
  const expiredAdCount = await completeExpiredAds(now);

  // Unpaid ad/boost checkouts older than 30 days expire.
  const staleCheckoutCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  await db.update(adCampaignsTable)
    .set({ status: "expired", updatedAt: now })
    .where(and(eq(adCampaignsTable.status, "pending_payment"), lt(adCampaignsTable.createdAt, staleCheckoutCutoff)));
  await db.update(boostRequestsTable)
    .set({ status: "expired" })
    .where(and(eq(boostRequestsTable.status, "pending_payment"), lt(boostRequestsTable.createdAt, staleCheckoutCutoff)));

  // Service payments pending for over 7 days fail; their commission can be
  // re-initiated from the listing.
  const stalePaymentCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const stalePayments = await db.update(creatorPaymentTransactionsTable)
    .set({ status: "failed" })
    .where(and(
      eq(creatorPaymentTransactionsTable.status, "pending"),
      lt(creatorPaymentTransactionsTable.createdAt, stalePaymentCutoff),
    ))
    .returning({ commissionRequestId: creatorPaymentTransactionsTable.commissionRequestId });
  for (const payment of stalePayments) {
    if (!payment.commissionRequestId) continue;
    // Only fail the commission if no other reference is still payable/paid.
    const siblings = await db.select({ status: creatorPaymentTransactionsTable.status })
      .from(creatorPaymentTransactionsTable)
      .where(eq(creatorPaymentTransactionsTable.commissionRequestId, payment.commissionRequestId));
    if (siblings.every((row) => row.status === "failed")) {
      await db.update(commissionRequestsTable)
        .set({ status: "payment_failed", updatedAt: now })
        .where(and(
          eq(commissionRequestsTable.id, payment.commissionRequestId),
          eq(commissionRequestsTable.status, "payment_pending"),
        ));
    }
  }

  // Commissions past their deadline expire.
  const expiredCommissions = await db.update(commissionRequestsTable)
    .set({ status: "expired", updatedAt: now })
    .where(and(
      inArray(commissionRequestsTable.status, ["pending", "counter_offered"]),
      lt(commissionRequestsTable.deadline, now),
    ))
    .returning({ id: commissionRequestsTable.id, fromUserId: commissionRequestsTable.fromUserId, toCreatorId: commissionRequestsTable.toCreatorId, title: commissionRequestsTable.title });
  for (const commission of expiredCommissions) {
    for (const userId of [commission.fromUserId, commission.toCreatorId]) {
      await notify({
        userId,
        type: "system",
        title: "Commission expired",
        message: `Commission "${commission.title.slice(0, 60)}" expired without a response.`,
        url: "/workspace?tab=collaborate",
      }).catch(() => {});
    }
  }

  // Applications pending for over 30 days are cancelled so applicants are
  // not left waiting forever (they may re-apply).
  const staleApplications = await db.update(opportunityApplicationsTable)
    .set({ status: "cancelled", updatedAt: now })
    .where(and(
      eq(opportunityApplicationsTable.status, "pending"),
      lt(opportunityApplicationsTable.createdAt, staleCheckoutCutoff),
    ))
    .returning({ id: opportunityApplicationsTable.id, applicantId: opportunityApplicationsTable.applicantId });
  for (const application of staleApplications) {
    await notify({
      userId: application.applicantId,
      type: "system",
      title: "Application closed",
      message: "An application you sent received no response for 30 days and was closed. You can apply again if the opportunity is still open.",
      url: "/workspace",
    }).catch(() => {});
  }

  if (expiredAdCount || stalePayments.length || expiredCommissions.length || staleApplications.length) {
    logger.info({
      expiredAds: expiredAdCount,
      stalePayments: stalePayments.length,
      expiredCommissions: expiredCommissions.length,
      staleApplications: staleApplications.length,
    }, "money/workspace cleanup complete");
  }
}

export async function publishDuePosts(): Promise<void> {
  try {
    const now = new Date();
    const duePosts = await db
      .select({ id: postsTable.id, authorId: postsTable.authorId, type: postsTable.type, title: postsTable.title, content: postsTable.content, excerpt: postsTable.excerpt })
      .from(postsTable)
      .where(and(eq(postsTable.isPublished, false), eq(postsTable.isDeleted, false), isNotNull(postsTable.scheduledAt), lte(postsTable.scheduledAt, now)))
      .orderBy(asc(postsTable.scheduledAt))
      .limit(SCHEDULING_BATCH_LIMITS.publishDuePosts);

    if (duePosts.length === 0) return;

    for (const post of duePosts) {
      const queued = await addJob("publish_scheduled_post", { postId: post.id });
      if (!queued) {
        const updates = {
          // Re-sanitise stored markup in the publish flip itself.
          ...sanitizedPostFields(post),
          isPublished: true,
          scheduledAt: null,
          updatedAt: new Date(),
          ...(post.type === "spark" ? { expiresAt: new Date(Date.now() + SPARK_LIFETIME_MS) } : {}),
        };
        const [published] = await db.update(postsTable).set(updates)
          .where(and(eq(postsTable.id, post.id), eq(postsTable.isPublished, false)))
          .returning({ id: postsTable.id, title: postsTable.title });
        if (published) {
          void dispatchWebhook({
            userId: post.authorId,
            event: "post.published",
            data: { postId: post.id, authorId: post.authorId, title: published.title, type: post.type, url: `/post/${post.id}` },
          });
        }
        logger.info({ postId: post.id }, "Scheduled post published directly (no queue)");
      }
    }
    if (duePosts.length > 0) logger.info({ count: duePosts.length }, "Triggered scheduled post publication");
  } catch (err) {
    logger.warn({ err }, "publishDuePosts attempt failed");
    throw err;
  }
}

export async function expireBoostCampaigns(): Promise<void> {
  try {
    const now = new Date();
    const expired = await db
      .select({
        id: boostRequestsTable.id,
        userId: boostRequestsTable.userId,
        postId: boostRequestsTable.postId,
        plan: boostRequestsTable.plan,
      })
      .from(boostRequestsTable)
      .where(and(
        eq(boostRequestsTable.status, "approved"),
        lt(boostRequestsTable.boostEndsAt, now),
      ))
      .limit(100);

    if (expired.length === 0) return;

    const { inArray } = await import("drizzle-orm");
    await db.update(boostRequestsTable)
      .set({ status: "expired" } as Record<string, unknown>)
      .where(inArray(boostRequestsTable.id, expired.map(r => r.id)));

    logger.info({ count: expired.length }, "Boost campaigns expired");
    const { deleteCachePattern } = await import("../../lib/cache");
    const { memDeletePattern } = await import("../../lib/memCache");
    await Promise.all([deleteCachePattern("feed:*"), deleteCachePattern("trending:*")]);
    memDeletePattern("trending:");

    // Notify each member and prompt them to boost again
    const { notify } = await import("../notifications/notification.service");
    for (const campaign of expired) {
      try {
        const [post] = await db
          .select({ title: postsTable.title })
          .from(postsTable)
          .where(eq(postsTable.id, campaign.postId ?? 0));

        await notify({
          userId: campaign.userId,
          type: "system",
          title: "Your boost campaign has ended",
          message: `Your campaign for "${post?.title ?? "your post"}" has expired. Boost again to keep the momentum going.`,
          url: `/promotions?highlight=${campaign.id}`,
          postId: campaign.postId ?? null,
        });
      } catch (notifyErr) {
        logger.error({ err: notifyErr, campaignId: campaign.id }, "Failed to send boost-expired notification");
      }
    }
  } catch (err) {
    logger.warn({ err }, "expireBoostCampaigns attempt failed");
    throw err;
  }
}

export async function expireOpportunities(): Promise<void> {
  try {
    const now = new Date();
    const legacyExpiryCutoff = new Date(now.getTime() - DEFAULT_OPPORTUNITY_LIFETIME_MS);
    const expired = await db.update(jobsTable)
      .set({ isActive: false })
      .where(and(
        eq(jobsTable.isActive, true),
        or(
          and(isNotNull(jobsTable.expiresAt), lte(jobsTable.expiresAt, now)),
          and(isNull(jobsTable.expiresAt), lte(jobsTable.createdAt, legacyExpiryCutoff)),
        ),
      ))
      .returning({ id: jobsTable.id });
    if (expired.length > 0) {
      logger.info({ count: expired.length }, "Expired opportunities closed");
    }
  } catch (err) {
    logger.warn({ err }, "expireOpportunities attempt failed");
    throw err;
  }
}

/**
 * Expired-Spark cleanup is PROPOSAL ONLY (see
 * docs/spark-expiry-cleanup-proposal.md): no deletion is enabled.
 * Expired Sparks are already invisible everywhere via
 * visiblePostExpiryCondition/activeSparkCondition, so retention is a
 * storage decision, not a correctness one. This job therefore only
 * counts how many expired Sparks exist (dry run) and logs the number;
 * it must not delete or soft-delete rows until Emmanuel signs off per
 * table on the proposal. Previously it soft-deleted hourly, which also
 * missed legacy Sparks with no expiresAt.
 */
export async function expireOldSparks(): Promise<void> {
  try {
    const now = new Date();
    const legacyCutoff = new Date(now.getTime() - SPARK_LIFETIME_MS);
    const [row] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(postsTable)
      .where(and(
        eq(postsTable.type, "spark"),
        eq(postsTable.isDeleted, false),
        or(
          and(isNotNull(postsTable.expiresAt), lt(postsTable.expiresAt, now)),
          and(isNull(postsTable.expiresAt), lt(postsTable.createdAt, legacyCutoff)),
        ),
      ));
    logger.info(
      { expiredSparks: Number(row?.total ?? 0), dryRun: true },
      "Expired sparks counted (cleanup proposal only, nothing deleted)",
    );
  } catch (err) {
    logger.warn({ err }, "expireOldSparks attempt failed");
    throw err;
  }
}

export async function sendBirthdayNotifications(now = new Date()): Promise<void> {
  try {
    const monthDays = [-1, 0, 1].map((offset) => {
      const date = new Date(now);
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(5, 10);
    });
    const celebrants = await db
      .select({
        id: usersTable.id,
        displayName: usersTable.displayName,
        username: usersTable.username,
        dateOfBirth: usersTable.dateOfBirth,
        timezone: usersTable.lastKnownTimezone,
      })
      .from(usersTable)
      .where(and(
        eq(usersTable.isDeleted, false),
        eq(usersTable.isBanned, false),
        isNotNull(usersTable.dateOfBirth),
        inArray(sql<string>`to_char(${usersTable.dateOfBirth}, 'MM-DD')`, monthDays),
      ))
      .orderBy(asc(usersTable.id))
      .limit(SCHEDULING_BATCH_LIMITS.sendBirthdayNotifications);

    const dateParts = (date: Date, timezone: string) => {
      const parts = new Intl.DateTimeFormat("en", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(date);
      return Object.fromEntries(parts.map((part) => [part.type, part.value]));
    };

    for (const candidate of celebrants) {
      const [celebrant] = await db
        .select({
          id: usersTable.id,
          displayName: usersTable.displayName,
          username: usersTable.username,
          dateOfBirth: usersTable.dateOfBirth,
          timezone: usersTable.lastKnownTimezone,
        })
        .from(usersTable)
        .where(and(
          eq(usersTable.id, candidate.id),
          eq(usersTable.isDeleted, false),
          eq(usersTable.isBanned, false),
          isNotNull(usersTable.dateOfBirth),
        ))
        .limit(1);
      if (!celebrant?.dateOfBirth) continue;
      let localDate: Record<string, string>;
      try {
        localDate = dateParts(now, celebrant.timezone || "UTC");
      } catch (err) {
        logger.warn({ err, userId: celebrant.id, timezone: celebrant.timezone }, "Invalid timezone for birthday notification; using UTC");
        localDate = dateParts(now, "UTC");
      }
      if (`${localDate.month}-${localDate.day}` !== celebrant.dateOfBirth.slice(5, 10)) continue;

      const name = celebrant.displayName || celebrant.username;
      const year = localDate.year;
      await notifyBirthday(celebrant.id, name, year);
    }
    logger.info({ count: celebrants.length }, "Birthday notifications processed");
  } catch (err) {
    logger.warn({ err }, "sendBirthdayNotifications attempt failed");
    throw err;
  }
}

async function notifyBirthday(userId: number, name: string, year: string): Promise<void> {
  const { notifyStrict } = await import("../notifications/notification.service");
  await notifyStrict({
    userId,
    actorId: 0,
    type: "birthday",
    title: `Happy birthday, ${name}!`,
    message: `Happy birthday, ${name}!`,
    url: "/notifications",
    digestGroup: `birthday:${year}`,
  });
}

export async function sendWeeklyDigests(): Promise<void> {
  try {
    const cooldownMs = (await import("../email/emailSendGuard")).getWeeklyDigestIntervalMs();
    const cutoff = new Date(Date.now() - cooldownMs);
    const users = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(and(
        eq(usersTable.emailDigestEnabled, true),
        eq(usersTable.isDeleted, false),
        eq(usersTable.isBanned, false),
        or(isNull(usersTable.lastWeeklyDigestAt), lt(usersTable.lastWeeklyDigestAt, cutoff)),
      ))
      .orderBy(asc(usersTable.id))
      .limit(SCHEDULING_BATCH_LIMITS.sendWeeklyDigests);

    for (const user of users) {
      await addJob("send_digest_email", { userId: user.id });
    }
    logger.info({ count: users.length }, "Weekly digest jobs queued");
  } catch (err) {
    logger.warn({ err }, "sendWeeklyDigests attempt failed");
    throw err;
  }
}

let schedulingTimer: ReturnType<typeof setInterval> | null = null;
let digestTimer: ReturnType<typeof setInterval> | null = null;
let highlightTimer: ReturnType<typeof setInterval> | null = null;
let draftReminderTimer: ReturnType<typeof setInterval> | null = null;

export async function sendDraftReminders(): Promise<void> {
  try {
    const { notificationsTable: notifs } = await import("@workspace/db/schema");
    const { and: _and, eq: _eq, lt: _lt, gt: _gt, isNull: _isNull } = await import("drizzle-orm");
    const cutoff48h = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const cutoff14d = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);

    const staleDrafts = await db
      .select({ id: postsTable.id, title: postsTable.title, authorId: postsTable.authorId, updatedAt: postsTable.updatedAt })
      .from(postsTable)
      .innerJoin(usersTable, eq(usersTable.id, postsTable.authorId))
      .where(_and(
        _eq(postsTable.isPublished, false),
        _eq(postsTable.isDeleted, false),
        _isNull(postsTable.scheduledAt),
        _lt(postsTable.updatedAt, cutoff48h),
        _gt(postsTable.updatedAt, cutoff14d),
        eq(usersTable.isDeleted, false),
        eq(usersTable.isBanned, false),
        eq(usersTable.isAi, false),
      ))
      .limit(100);

    const { getNotificationPrefsForUsers, deliverCreatedNotification } =
      await import("../notifications/notification.service");
    for (const draft of staleDrafts) {
      if (!draft.authorId) continue;
      const prefs = (await getNotificationPrefsForUsers([draft.authorId], "draft_reminder")).get(draft.authorId);
      if (!prefs?.inApp && !prefs?.push && !prefs?.email) continue;
      const created = await db.transaction(async (tx) => {
        const checkedAt = new Date();
        const freshCutoff48h = new Date(checkedAt.getTime() - 48 * 60 * 60 * 1000);
        const freshCutoff14d = new Date(checkedAt.getTime() - 14 * 24 * 60 * 60 * 1000);
        const [currentDraft] = await tx
          .select({ id: postsTable.id, title: postsTable.title, authorId: postsTable.authorId })
          .from(postsTable)
          .innerJoin(usersTable, eq(usersTable.id, postsTable.authorId))
          .where(_and(
            _eq(postsTable.id, draft.id),
            _eq(postsTable.authorId, draft.authorId),
            _eq(postsTable.isPublished, false),
            _eq(postsTable.isDeleted, false),
            _isNull(postsTable.scheduledAt),
            _lt(postsTable.updatedAt, freshCutoff48h),
            _gt(postsTable.updatedAt, freshCutoff14d),
            eq(usersTable.isDeleted, false),
            eq(usersTable.isBanned, false),
          ))
          .for("update")
          .limit(1);
        if (!currentDraft) return null;

        const existing = await tx
          .select({ id: notifs.id })
          .from(notifs)
          .where(_and(
            _eq(notifs.userId, currentDraft.authorId),
            _eq(notifs.type, "draft_reminder"),
            _eq(notifs.postId, currentDraft.id),
          ))
          .limit(1);
        if (existing.length > 0) return null;
        if (!prefs?.inApp) return null;

        const label = currentDraft.title ? `"${currentDraft.title.slice(0, 50)}"` : "A draft in progress";
        const [row] = await tx.insert(notifs).values({
          userId: currentDraft.authorId,
          actorId: null,
          type: "draft_reminder",
          postId: currentDraft.id,
          message: `✍️ ${label} is waiting for you. Pick up where you left off when you're ready to share it.`,
          category: "growth",
          url: `/write?draftId=${currentDraft.id}`,
        }).returning();
        return row ?? null;
      });
      // Previously inserted with no socket emit or push at all.
      if (created) await deliverCreatedNotification(created, null);
    }
    logger.info({ count: staleDrafts.length }, "Draft reminders processed");
  } catch (err) {
    logger.warn({ err }, "sendDraftReminders attempt failed");
    throw err;
  }
}

async function updateUserTopicAffinity(): Promise<void> {
  const { db: _db } = await import("@workspace/db");
  const { userTopicAffinityTable, readingProgressTable } = await import("@workspace/db/schema");
  const { gte, sql: _sql } = await import("drizzle-orm");

  const LOOKBACK_DAYS = 30;
  const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

  const activeUserRows = await _db
    .selectDistinct({ userId: readingProgressTable.userId })
    .from(readingProgressTable)
    .where(gte(readingProgressTable.lastReadAt, cutoff))
    .orderBy(asc(readingProgressTable.userId))
    .limit(SCHEDULING_BATCH_LIMITS.updateUserTopicAffinity);

  const activeUserIds = activeUserRows.map(r => r.userId).filter(Boolean) as number[];
  if (activeUserIds.length === 0) return;

  const BATCH_SIZE = 100;
  for (let i = 0; i < activeUserIds.length; i += BATCH_SIZE) {
    const batch = activeUserIds.slice(i, i + BATCH_SIZE);

    const affinityData = await _db.execute(_sql`
      WITH user_topic_reads AS (
        SELECT
          rp.user_id,
          pt.topic_id,
          COUNT(*) as view_count,
          SUM(rp.percent) / 100.0 as read_depth_total
        FROM reading_progress rp
        JOIN posts p ON p.id = rp.post_id
        JOIN post_topics pt ON pt.post_id = p.id
        WHERE rp.user_id = ANY(${batch})
          AND rp.last_read_at >= ${cutoff}
        GROUP BY rp.user_id, pt.topic_id
      ),
      user_topic_likes AS (
        SELECT
          a.user_id,
          pt.topic_id,
          COUNT(*) as like_count
        FROM appreciations a
        JOIN post_topics pt ON pt.post_id = a.post_id
        WHERE a.user_id = ANY(${batch})
          AND a.created_at >= ${cutoff}
        GROUP BY a.user_id, pt.topic_id
      ),
      user_topic_comments AS (
        SELECT
          c.author_id as user_id,
          pt.topic_id,
          COUNT(*) as comment_count
        FROM comments c
        JOIN post_topics pt ON pt.post_id = c.post_id
        WHERE c.author_id = ANY(${batch})
          AND c.created_at >= ${cutoff}
        GROUP BY c.author_id, pt.topic_id
      )
      SELECT
        COALESCE(r.user_id, l.user_id, cm.user_id) as user_id,
        COALESCE(r.topic_id, l.topic_id, cm.topic_id) as topic_id,
        COALESCE(r.view_count, 0) as view_count,
        COALESCE(r.read_depth_total, 0) as read_depth_total,
        COALESCE(l.like_count, 0) as like_count,
        COALESCE(cm.comment_count, 0) as comment_count,
        (
          COALESCE(r.read_depth_total, 0) / GREATEST(COALESCE(r.view_count, 1), 1) * 0.5 +
          COALESCE(l.like_count, 0) * 0.3 +
          COALESCE(cm.comment_count, 0) * 0.2
        ) as affinity_score
      FROM user_topic_reads r
      FULL OUTER JOIN user_topic_likes l
        ON r.user_id = l.user_id AND r.topic_id = l.topic_id
      FULL OUTER JOIN user_topic_comments cm
        ON COALESCE(r.user_id, l.user_id) = cm.user_id
        AND COALESCE(r.topic_id, l.topic_id) = cm.topic_id
      WHERE COALESCE(r.user_id, l.user_id, cm.user_id) IS NOT NULL
    `);

    interface AffinityRow {
      user_id: number;
      topic_id: number;
      view_count: number;
      read_depth_total: number;
      like_count: number;
      comment_count: number;
      affinity_score: number;
    }
    const rows = affinityData.rows as unknown as AffinityRow[];

    for (const row of rows) {
      if (!row.user_id || !row.topic_id) continue;
      await _db.insert(userTopicAffinityTable)
        .values({
          userId: Number(row.user_id),
          topicId: Number(row.topic_id),
          affinityScore: Number(row.affinity_score),
          viewCount: Number(row.view_count),
          readDepthTotal: Number(row.read_depth_total),
          likeCount: Number(row.like_count),
          commentCount: Number(row.comment_count),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [userTopicAffinityTable.userId, userTopicAffinityTable.topicId],
          set: {
            affinityScore: _sql`excluded.affinity_score`,
            viewCount: _sql`excluded.view_count`,
            readDepthTotal: _sql`excluded.read_depth_total`,
            likeCount: _sql`excluded.like_count`,
            commentCount: _sql`excluded.comment_count`,
            updatedAt: _sql`excluded.updated_at`,
          },
        });
    }
  }

  logger.info({ activeUsers: activeUserIds.length }, "userTopicAffinity backfill complete");
}

async function sendWeeklyCreatorDigests(): Promise<void> {
  const { db: _db } = await import("@workspace/db");
  const { usersTable } = await import("@workspace/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { getPublicAppUrl, getEmailUnsubscribeUrl, sendEmail } = await import("../email/email.service");
  const { weeklyCreatorDigestEmailHtml } = await import("../email/email.templates");
  const { getWeeklyDigestIntervalMs, sendEmailOncePerPeriod } = await import("../email/emailSendGuard");
  const { getWeeklyReport } = await import("../analytics/topicAnalytics.service");

  const creators = await _db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      displayName: usersTable.displayName,
      username: usersTable.username,
      emailDigestEnabled: usersTable.emailDigestEnabled,
    })
    .from(usersTable)
    .where(
      and(
        eq(usersTable.emailVerified, true),
        eq(usersTable.emailDigestEnabled, true),
        eq(usersTable.isDeleted, false),
      )
    )
    .limit(500);

  const appUrl = getPublicAppUrl();
  const cooldownMs = getWeeklyDigestIntervalMs();
  const cutoff = new Date(Date.now() - cooldownMs);
  let sent = 0;

  for (const creator of creators) {
    try {
      if (!creator.emailDigestEnabled) continue;
      const [eligible] = await _db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(and(
          eq(usersTable.id, creator.id),
          or(isNull(usersTable.lastWeeklyDigestAt), lt(usersTable.lastWeeklyDigestAt, cutoff)),
        ));
      if (!eligible) continue;

      const report = await getWeeklyReport(creator.id);
      if (report.totalViews === 0 && report.newFollowers === 0) continue;

      const unsubscribeUrl = getEmailUnsubscribeUrl(creator.id);
      const text = [
        `Hi ${creator.displayName},`,
        "",
        "Here is your QuillHive creator recap for the week:",
        "",
        "THIS WEEK'S HIGHLIGHTS",
        `Post views: ${report.totalViews.toLocaleString()}`,
        `New followers: ${report.newFollowers.toLocaleString()}`,
        `Posts published: ${report.postsPublished.toLocaleString()}`,
        ...(report.topPost ? [
          "",
          "YOUR STANDOUT POST",
          `"${report.topPost.title || "Untitled"}", ${report.topPost.views || 0} views`,
        ] : []),
        "",
        `View your creator dashboard: ${appUrl}/dashboard`,
        `Manage email settings: ${appUrl}/settings`,
        `Unsubscribe: ${unsubscribeUrl}`,
        "",
        "Keep sharing your voice; your hive is growing.",
        "The QuillHive team",
      ].join("\n");

      const didSend = await sendEmailOncePerPeriod(creator.id, "weeklyDigest", cooldownMs, async () => {
        const result = await sendEmail({
          to: creator.email,
          subject: "Your weekly QuillHive creator recap",
          text,
          html: weeklyCreatorDigestEmailHtml({
            displayName: creator.displayName,
            totalViews: report.totalViews,
            newFollowers: report.newFollowers,
            postsPublished: report.postsPublished,
            topPost: report.topPost,
            appUrl,
            unsubscribeUrl,
          }),
          headers: {
            "List-Unsubscribe": `<${unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        });
        if (!result.ok) throw new Error(result.error || "Weekly creator digest delivery failed.");
      });
      if (didSend) sent += 1;
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch (err) {
      logger.error({ err, userId: creator.id, name: "sendWeeklyCreatorDigests" }, "Weekly creator digest failed for user");
    }
  }

  logger.info({ selected: creators.length, sent }, "weekly creator digest complete");
}

async function sendNurtureEmails(): Promise<void> {
  const { db: _db } = await import("@workspace/db");
  const { usersTable, postsTable } = await import("@workspace/db/schema");
  const { sql: _sql, eq, and, count } = await import("drizzle-orm");
  const { sendEmail } = await import("../email/email.service");
  const { day3NurtureHtml, day7NurtureHtml } = await import("../email/email.templates");
  const { getEmailUnsubscribeUrl } = await import("../email/email.service");
  const { sendEmailOncePerPeriod } = await import("../email/emailSendGuard");

  const appUrl = getAppUrl();
  let sent = 0;

  // Day 3 nurture - created 3 days ago (±30 min window)
  const day3Users = await _db.execute(_sql`
    SELECT id, email, display_name as "displayName", username
    FROM users
    WHERE email_verified = true
      AND email_digest_enabled = true
      AND is_deleted = false
      AND day3_nurture_sent_at IS NULL
      AND created_at BETWEEN NOW() - INTERVAL '3 days 30 minutes' AND NOW() - INTERVAL '2 days 23 hours 30 minutes'
    LIMIT 200
  `);

  for (const u of day3Users.rows as Array<{ id: number; email: string; displayName: string; username: string }>) {
    try {
      const unsubscribeUrl = getEmailUnsubscribeUrl(u.id);
      const didSend = await sendEmailOncePerPeriod(u.id, "day3Nurture", null, async () => {
        const result = await sendEmail({
          to: u.email,
          subject: "Your first week on QuillHive: a day 3 check-in",
          html: day3NurtureHtml({ displayName: u.displayName, username: u.username, appUrl, unsubscribeUrl }),
          headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
          text: `Hi ${u.displayName},\n\nIt's been 3 days since you joined QuillHive. Sharing your first post is a great way to start building connections.\n\nWrite a post: ${appUrl}/write\nManage email settings: ${appUrl}/settings\nUnsubscribe: ${unsubscribeUrl}\n\nKeep sharing your voice,\nThe QuillHive team`,
        });
        if (!result.ok) throw new Error(result.error || "Day 3 nurture email delivery failed.");
      });
      if (didSend) sent += 1;
      await new Promise((r) => setTimeout(r, 80));
    } catch (err) {
      logger.error({ err, userId: u.id, name: "sendNurtureEmails" }, "Day 3 nurture email failed for user");
    }
  }

  // Day 7 nurture - created 7 days ago (±30 min window)
  const day7Users = await _db.execute(_sql`
    SELECT u.id, u.email, u.display_name as "displayName", u.username,
           (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id AND p.is_published = true) as post_count,
           (SELECT COUNT(*) FROM follows f WHERE f.following_id = u.id) as follower_count
    FROM users u
    WHERE u.email_verified = true
      AND u.email_digest_enabled = true
      AND u.is_deleted = false
      AND u.day7_nurture_sent_at IS NULL
      AND u.created_at BETWEEN NOW() - INTERVAL '7 days 30 minutes' AND NOW() - INTERVAL '6 days 23 hours 30 minutes'
    LIMIT 200
  `);

  for (const u of day7Users.rows as Array<{ id: number; email: string; displayName: string; username: string; post_count: string; follower_count: string }>) {
    try {
      const unsubscribeUrl = getEmailUnsubscribeUrl(u.id);
      const didSend = await sendEmailOncePerPeriod(u.id, "day7Nurture", null, async () => {
        const result = await sendEmail({
          to: u.email,
          subject: "Your first week on QuillHive: your progress",
          html: day7NurtureHtml({
            displayName: u.displayName,
            postCount: parseInt(u.post_count, 10) || 0,
            followerCount: parseInt(u.follower_count, 10) || 0,
            appUrl,
            unsubscribeUrl,
          }),
          headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
          text: `Your first week on QuillHive\n\nYou've published ${u.post_count} posts and earned ${u.follower_count} followers. Keep building your momentum: ${appUrl}/dashboard\n\nManage email settings: ${appUrl}/settings\nUnsubscribe: ${unsubscribeUrl}\n\nKeep sharing your voice,\nThe QuillHive team`,
        });
        if (!result.ok) throw new Error(result.error || "Day 7 nurture email delivery failed.");
      });
      if (didSend) sent += 1;
      await new Promise((r) => setTimeout(r, 80));
    } catch (err) {
      logger.error({ err, userId: u.id, name: "sendNurtureEmails" }, "Day 7 nurture email failed for user");
    }
  }

  logger.info({ day3: day3Users.rows.length, day7: day7Users.rows.length, sent }, "nurture email job complete");
}

/**
 * Retention nudges go through notifyMany (preferences, AI/banned/deleted
 * exclusion, dedupe) instead of raw INSERTs that bypassed all of it and
 * stored actor_id = recipient (rendered as notifying yourself).
 */
async function notifyDormantUsers(): Promise<void> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const candidates = await db.execute<{ id: number }>(sql`
    SELECT u.id
    FROM users u
    WHERE u.is_deleted = false
      AND u.is_banned = false
      AND u.is_ai = false
      AND u.email_verified = true
      AND EXISTS (
        SELECT 1 FROM posts p
        WHERE p.author_id = u.id
          AND p.is_published = true
          AND p.is_deleted = false
          AND p.created_at < ${sevenDaysAgo}
          AND p.created_at > ${thirtyDaysAgo}
      )
      AND NOT EXISTS (
        SELECT 1 FROM posts p2
        WHERE p2.author_id = u.id
          AND p2.is_published = true
          AND p2.is_deleted = false
          AND p2.created_at > ${sevenDaysAgo}
      )
    -- Rotate the cap daily so the same first 50 users are not always picked.
    ORDER BY md5(u.id::text || CURRENT_DATE::text)
    LIMIT 50
  `);
  if (candidates.rows.length === 0) return;
  const { notifyMany } = await import("../notifications/notification.service");
  const sent = await notifyMany({
    userIds: candidates.rows.map((r) => Number(r.id)),
    type: "dormant_nudge",
    title: "Your audience misses you",
    message: (recipient) =>
      `✍️ Your audience misses you, ${recipient.displayName || recipient.username}! Share what you've been creating lately.`,
    url: "/write",
    dedupeKey: "dormant_nudge",
    dedupeWindowMs: 14 * 24 * 60 * 60_000,
  });
  if (sent.created > 0) logger.info({ count: sent.created }, "dormant nudges sent");
}

async function sendOpportunityNotifications(): Promise<void> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const candidates = await db.execute<{ id: number; followers_gained: number; post_count: number }>(sql`
    SELECT
      u.id,
      (SELECT COUNT(*)::int FROM follows f WHERE f.following_id = u.id AND f.created_at > ${sevenDaysAgo}) AS followers_gained,
      (SELECT COUNT(*)::int FROM posts p
        WHERE p.author_id = u.id AND p.is_published = true AND p.is_deleted = false AND p.created_at > ${sevenDaysAgo}) AS post_count
    FROM users u
    WHERE u.is_deleted = false AND u.is_banned = false AND u.is_ai = false AND u.email_verified = true
    LIMIT 500
  `);
  const eligible = candidates.rows.filter(
    (r) => Number(r.followers_gained) >= 3 || Number(r.post_count) >= 2,
  ).slice(0, 30);
  if (eligible.length === 0) return;
  const byId = new Map(eligible.map((r) => [Number(r.id), r]));
  const { notifyMany } = await import("../notifications/notification.service");
  const sent = await notifyMany({
    userIds: eligible.map((r) => Number(r.id)),
    type: "opportunity_insight",
    message: (recipient) => {
      const row = byId.get(recipient.id);
      return row && Number(row.followers_gained) >= 3
        ? `⚡ You gained ${row.followers_gained} new followers this week - your growth is accelerating!`
        : "📈 Great posting streak! Your content consistency is building long-term audience trust.";
    },
    url: "/dashboard",
    dedupeKey: "opportunity_insight",
    dedupeWindowMs: 3 * 24 * 60 * 60_000,
  });
  if (sent.created > 0) logger.info({ count: sent.created }, "opportunity notifications sent");
}

const DAILY_SPARK_PROMPTS = [
  "What's one small thing that made today better?",
  "Share a sentence you wish someone had told you a year ago.",
  "What's a skill you're quietly getting better at?",
  "Describe your morning in exactly five words.",
  "What's the best advice you've ever ignored?",
  "Name a book, song, or film that changed how you think.",
  "What would you do with one completely free hour today?",
  "Share a tiny win from this week, however small.",
  "What's something you believed as a child that still feels true?",
  "If your week had a title, what would it be?",
  "What's one question you keep coming back to?",
  "Tell us about a place that feels like home.",
  "What's the kindest thing a stranger has done for you?",
  "Share an idea you haven't told anyone yet.",
] as const;

/** Deterministic prompt for a date, so every user sees the same daily Spark. */
export function dailySparkPrompt(date: Date = new Date()): string {
  const dayNumber = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
  return DAILY_SPARK_PROMPTS[((dayNumber % DAILY_SPARK_PROMPTS.length) + DAILY_SPARK_PROMPTS.length) % DAILY_SPARK_PROMPTS.length];
}

/**
 * Daily Spark prompt to recently-active and new users who have not posted
 * today. In-app only by default (daily_prompt prefs), deduped per day,
 * capped so a growing user base cannot turn this into a burn problem.
 */
async function sendDailySparkPrompt(): Promise<void> {
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);
  const startOfDay = new Date(`${dayKey}T00:00:00.000Z`);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  const candidates = await db.execute<{ id: number }>(sql`
    SELECT u.id
    FROM users u
    WHERE u.is_deleted = false
      AND u.is_banned = false
      AND u.is_ai = false
      AND u.email_verified = true
      AND (u.created_at > ${thirtyDaysAgo} OR EXISTS (
        SELECT 1 FROM posts p
        WHERE p.author_id = u.id AND p.is_published = true AND p.is_deleted = false
          AND p.created_at > ${thirtyDaysAgo}
      ))
      AND NOT EXISTS (
        SELECT 1 FROM posts p2
        WHERE p2.author_id = u.id AND p2.is_published = true AND p2.is_deleted = false
          AND p2.created_at >= ${startOfDay}
      )
    -- Rotate the cap daily so the same first 200 users are not always picked.
    ORDER BY md5(u.id::text || ${dayKey})
    LIMIT 200
  `);
  if (candidates.rows.length === 0) return;
  const prompt = dailySparkPrompt(now);
  const { notifyMany } = await import("../notifications/notification.service");
  const sent = await notifyMany({
    userIds: candidates.rows.map((r) => Number(r.id)),
    type: "daily_prompt",
    title: "Today's Spark prompt",
    message: prompt,
    url: `/sparks/new?prompt=${encodeURIComponent(prompt)}`,
    dedupeKey: `daily_prompt:${dayKey}`,
    dedupeWindowMs: 0,
  });
  if (sent.created > 0) logger.info({ count: sent.created, dayKey }, "daily spark prompts sent");
}

/**
 * Weekly group digest: one notification per member summarising their
 * busiest group's week, instead of a notification per group post.
 */
async function sendGroupDigests(): Promise<void> {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000);
  const rows = await db.execute<{
    user_id: number; group_id: number; group_name: string; post_count: number;
  }>(sql`
    SELECT DISTINCT ON (gm.user_id)
      gm.user_id, g.id AS group_id, g.name AS group_name,
      COUNT(p.id)::int AS post_count
    FROM group_members gm
    JOIN groups g ON g.id = gm.group_id
    JOIN group_post_details gpd ON gpd.group_id = g.id
    JOIN posts p ON p.id = gpd.post_id
    JOIN users u ON u.id = gm.user_id
    WHERE gm.status = 'active'
      AND g.is_deleted = false AND g.is_archived = false
      AND u.is_deleted = false AND u.is_banned = false AND u.is_ai = false
      AND p.is_published = true AND p.is_deleted = false
      AND gpd.approval_status = 'approved'
      AND p.created_at > ${weekAgo}
      AND p.author_id <> gm.user_id
    GROUP BY gm.user_id, g.id, g.name
    HAVING COUNT(p.id) >= 3
    ORDER BY gm.user_id, COUNT(p.id) DESC
    LIMIT 200
  `);
  if (rows.rows.length === 0) return;
  const now = new Date();
  const weekKey = `${now.getUTCFullYear()}-W${String(Math.ceil((((now.getTime() - Date.UTC(now.getUTCFullYear(), 0, 1)) / 86_400_000) + 1) / 7)).padStart(2, "0")}`;
  const { notifyMany } = await import("../notifications/notification.service");
  // One send per recipient because the deep link is their busiest group;
  // notifyMany still applies prefs/AI/banned/dedupe for each.
  let created = 0;
  for (const row of rows.rows) {
    const sent = await notifyMany({
      userIds: [Number(row.user_id)],
      type: "group_digest",
      title: "Your group this week",
      message: `${row.post_count} new posts in ${row.group_name} this week. Catch up with the conversation.`,
      groupId: Number(row.group_id),
      url: `/groups/${row.group_id}`,
      dedupeKey: `group_digest:${weekKey}`,
      dedupeWindowMs: 0,
    });
    created += sent.created;
  }
  if (created > 0) logger.info({ count: created, weekKey }, "group digests sent");
}

/**
 * Matching-opportunity notification (creators side): when a newly
 * approved opportunity's skills overlap a creator profile's skills,
 * notify that creator once per opportunity with a Workspace deep link.
 * Runs daily over the last day's opportunities; dedupe makes re-runs safe.
 */
async function sendMatchingOpportunityNotifications(): Promise<void> {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60_000);
  const jobs = await db
    .select({ id: jobsTable.id, authorId: jobsTable.authorId, title: jobsTable.title, skills: jobsTable.skills })
    .from(jobsTable)
    .where(and(
      eq(jobsTable.isActive, true),
      eq(jobsTable.isApproved, true),
      eq(jobsTable.moderationStatus, "published"),
      sql`${jobsTable.createdAt} > ${dayAgo}`,
    ))
    .limit(50);
  if (jobs.length === 0) return;
  const { creatorProfilesTable } = await import("@workspace/db/schema");
  const creators = await db
    .select({ userId: creatorProfilesTable.userId, skills: creatorProfilesTable.skills })
    .from(creatorProfilesTable)
    .limit(1000);
  const parseSkills = (value: string): string[] => {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((s): s is string => typeof s === "string").map((s) => s.toLowerCase().trim()).filter(Boolean)
        : [];
    } catch {
      return value.split(",").map((s) => s.toLowerCase().trim()).filter(Boolean);
    }
  };
  const { notifyMany } = await import("../notifications/notification.service");
  let created = 0;
  for (const job of jobs) {
    const jobSkills = parseSkills(job.skills);
    if (jobSkills.length === 0) continue;
    const matched = creators
      .filter((creator) => creator.userId !== job.authorId)
      .filter((creator) => {
        const creatorSkills = parseSkills(creator.skills);
        return jobSkills.some((skill) =>
          creatorSkills.some((cs) => cs.includes(skill) || skill.includes(cs)));
      })
      .map((creator) => creator.userId)
      .slice(0, 100);
    if (matched.length === 0) continue;
    const sent = await notifyMany({
      userIds: matched,
      actorId: job.authorId,
      type: "opportunity_nudge",
      title: "An opportunity matches your skills",
      message: `"${job.title.slice(0, 100)}" matches skills on your creator profile.`,
      url: `/workspace?tab=work&jobId=${job.id}`,
      dedupeKey: `matching_opportunity:${job.id}`,
      dedupeWindowMs: 0,
    });
    created += sent.created;
  }
  if (created > 0) logger.info({ count: created }, "matching opportunity notifications sent");
}

async function sendProfileViewNotifications(): Promise<void> {
  try {
    const { profileViewsTable, notificationsTable: notifs } = await import("@workspace/db/schema");
    const { and: _and, eq: _eq, gte: _gte, sql: _sql } = await import("drizzle-orm");
    const { notify } = await import("../notifications/notification.service");

    const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const viewsByUser = await db
      .select({
        profileUserId: profileViewsTable.profileUserId,
        thisWeek: _sql<number>`count(case when viewed_at >= ${weekAgo.toISOString()} then 1 end)::int`,
        lastWeek: _sql<number>`count(case when viewed_at >= ${twoWeeksAgo.toISOString()} and viewed_at < ${weekAgo.toISOString()} then 1 end)::int`,
      })
      .from(profileViewsTable)
      .where(_gte(profileViewsTable.viewedAt, twoWeeksAgo))
      .groupBy(profileViewsTable.profileUserId)
      .having(_sql`count(case when viewed_at >= ${weekAgo.toISOString()} then 1 end) > 0`)
      .orderBy(asc(profileViewsTable.profileUserId))
      .limit(SCHEDULING_BATCH_LIMITS.sendProfileViewNotifications);

    for (const row of viewsByUser) {
      const [recipient] = await db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(and(
          eq(usersTable.id, row.profileUserId),
          eq(usersTable.isDeleted, false),
          eq(usersTable.isBanned, false),
        ))
        .limit(1);
      if (!recipient) continue;
      const [freshCounts] = await db
        .select({
          thisWeek: _sql<number>`count(case when viewed_at >= ${weekAgo.toISOString()} then 1 end)::int`,
          lastWeek: _sql<number>`count(case when viewed_at >= ${twoWeeksAgo.toISOString()} and viewed_at < ${weekAgo.toISOString()} then 1 end)::int`,
        })
        .from(profileViewsTable)
        .where(_and(
          _eq(profileViewsTable.profileUserId, row.profileUserId),
          _gte(profileViewsTable.viewedAt, twoWeeksAgo),
        ));
      const thisWeek = Number(freshCounts?.thisWeek ?? 0);
      if (thisWeek === 0) continue;
      const lastWeek = Number(freshCounts?.lastWeek ?? 0);
      const [existingNotification] = await db
        .select({ id: notifs.id })
        .from(notifs)
        .where(_and(
          _eq(notifs.userId, row.profileUserId),
          _eq(notifs.type, "system"),
          _eq(notifs.url, "/profile"),
          _gte(notifs.createdAt, weekAgo),
        ))
        .limit(1);
      if (existingNotification) continue;
      const trend = lastWeek > 0
        ? thisWeek > lastWeek
          ? ` - up ${Math.round(((thisWeek - lastWeek) / lastWeek) * 100)}% from last week`
          : lastWeek > thisWeek
            ? ` - down ${Math.round(((lastWeek - thisWeek) / lastWeek) * 100)}% from last week`
            : " - same as last week"
        : "";
      await notify({
        userId: row.profileUserId,
        type: "system",
        title: `Your profile was viewed ${thisWeek} time${thisWeek === 1 ? "" : "s"} this week`,
        message: `${thisWeek} creator${thisWeek === 1 ? "" : "s"} checked out your profile this week${trend}. A complete profile gets 3× more interest.`,
        url: `/profile`,
      }).catch((err) => {
        logger.error({ err, userId: row.profileUserId, name: "sendProfileViewNotifications" }, "Profile view notification failed for user");
      });
    }
    logger.info({ count: viewsByUser.length }, "Profile view notifications sent");
  } catch (err) {
    logger.warn({ err }, "sendProfileViewNotifications attempt failed");
    throw err;
  }
}


export async function runScheduledModerationRules(): Promise<void> {
  try {
    const flaggedUsers = await db.execute<{ id: number; report_count: number }>(
      `SELECT u.id,
        (SELECT COUNT(*)::int FROM notifications n WHERE n.user_id = u.id AND n.type = 'content_report' AND n.created_at > NOW() - INTERVAL '30 days') AS report_count
       FROM users u
       WHERE u.is_deleted = false AND u.is_banned = false
         AND (SELECT COUNT(*) FROM notifications n WHERE n.user_id = u.id AND n.type = 'content_report' AND n.created_at > NOW() - INTERVAL '30 days') >= 3
       LIMIT 100`
    );
    for (const row of (flaggedUsers.rows as Array<{ id: number; report_count: number }>)) {
      const currentScore = row.report_count;
      if (currentScore >= 10) {
        await db
          .update(usersTable)
          .set({ visibilityPenalty: 0.8, updatedAt: new Date() })
          .where(and(eq(usersTable.id, row.id), eq(usersTable.isBanned, false)));
      } else if (currentScore >= 5) {
        await db
          .update(usersTable)
          .set({ visibilityPenalty: 0.5, updatedAt: new Date() })
          .where(and(eq(usersTable.id, row.id), eq(usersTable.isBanned, false)));
      } else if (currentScore >= 3) {
        await db
          .update(usersTable)
          .set({ visibilityPenalty: 0.25, updatedAt: new Date() })
          .where(and(eq(usersTable.id, row.id), eq(usersTable.isBanned, false)));
      }
    }
    if (flaggedUsers.rows.length > 0) {
      logger.info({ count: flaggedUsers.rows.length }, "moderation rules applied");
    }
  } catch (err) {
    logger.warn({ err }, "runScheduledModerationRules attempt failed");
    throw err;
  }
}

function scheduleJob(jobName: string, job: () => Promise<unknown>): void {
  void runScheduledJob(jobName, job).catch(() => {});
}


/**
 * Daily retention for dead auth artifacts. Expired sessions/tokens/
 * challenges can never be used again, but without cleanup their tables
 * grow forever (storage + index bloat on every auth lookup). Only rows
 * past expiry are removed; nothing user-visible changes.
 */
export async function cleanupExpiredAuthArtifacts(now = new Date()): Promise<void> {
  const results = await Promise.all([
    db.delete(sessionsTable).where(lt(sessionsTable.expiresAt, now)).returning({ id: sessionsTable.id }),
    db.delete(revokedTokensTable).where(lt(revokedTokensTable.expiresAt, now)).returning({ id: revokedTokensTable.id }),
    db.delete(emailVerificationTokensTable).where(lt(emailVerificationTokensTable.expiresAt, now)).returning({ id: emailVerificationTokensTable.id }),
    db.delete(magicLinkTokensTable).where(lt(magicLinkTokensTable.expiresAt, now)).returning({ id: magicLinkTokensTable.id }),
    db.delete(loginEmailChallengesTable).where(lt(loginEmailChallengesTable.expiresAt, now)).returning({ id: loginEmailChallengesTable.id }),
  ]);
  const removed = results.reduce((sum, rows) => sum + rows.length, 0);
  if (removed > 0) logger.info({ removed }, "expired auth artifacts cleaned up");
}

export function startScheduling(): void {
  if (schedulingTimer) return;
  const weeklyDigestIntervalMs = getWeeklyDigestIntervalMs();
  if (process.env.NODE_ENV === "production" && process.env.API_URL) {
    // 10 minutes is enough to stay ahead of free-host idle spin-down
    // (~15 min) at 60% fewer self-requests than the old 4-minute ping.
    setInterval(() => {
      fetch(`${process.env.API_URL}/api/healthz`, { signal: AbortSignal.timeout(5_000) }).catch(() => {});
    }, 10 * 60 * 1000);
  }
  const HOUR = 60 * 60_000;
  const DAY = 24 * HOUR;
  schedulingTimer = setInterval(() => {
    scheduleJob("publishDuePosts", publishDuePosts);
    scheduleJob("expireBoostCampaigns", expireBoostCampaigns);
    scheduleJob("expireOpportunities", expireOpportunities);
    // Expired-Spark cleanup is proposal-only: count, never delete.
    void runIfDue("expireOldSparks", HOUR, expireOldSparks);
    void runIfDue("cleanupStaleMoneyAndWorkspace", HOUR, () => cleanupStaleMoneyAndWorkspace());
    void runIfDue("sendDraftReminders", 12 * HOUR, sendDraftReminders);
    void runIfDue("updateUserTopicAffinity", DAY, updateUserTopicAffinity);
    void runIfDue("sendWeeklyCreatorDigests", weeklyDigestIntervalMs, sendWeeklyCreatorDigests);
    void runIfDue("notifyDormantUsers", DAY, notifyDormantUsers);
    void runIfDue("sendNurtureEmails", DAY, sendNurtureEmails);
    void runIfDue("sendOpportunityNotifications", DAY, sendOpportunityNotifications);
    void runIfDue("sendDailySparkPrompt", DAY, sendDailySparkPrompt);
    void runIfDue("sendMatchingOpportunityNotifications", DAY, sendMatchingOpportunityNotifications);
    void runIfDue("sendGroupDigests", 7 * DAY, sendGroupDigests);
    void runIfDue("runScheduledModerationRules", DAY, runScheduledModerationRules);
    void runIfDue("cleanupExpiredAuthArtifacts", DAY, () => cleanupExpiredAuthArtifacts());
    void runIfDue("purgeDueAccountDeletions", HOUR, async () => {
      const { purgeDueAccountDeletions } = await import("../profiles/accountDeletion.service");
      await purgeDueAccountDeletions();
    });
    void runIfDue("sendProfileViewNotifications", 7 * DAY, sendProfileViewNotifications);
    void runIfDue("sendBirthdayNotifications", HOUR, () => sendBirthdayNotifications());
  }, 60_000);
  scheduleJob("publishDuePosts", publishDuePosts);
  scheduleJob("expireOpportunities", expireOpportunities);
  void runIfDue("expireOldSparks", HOUR, expireOldSparks);
  void runIfDue("cleanupStaleMoneyAndWorkspace", HOUR, () => cleanupStaleMoneyAndWorkspace());

  // Weekly digest queueing shares the persisted claim so restarts and the
  // in-loop weekly job cannot double-send.
  digestTimer = setInterval(() => {
    void runIfDue("sendWeeklyDigests", weeklyDigestIntervalMs, sendWeeklyDigests);
  }, Math.min(weeklyDigestIntervalMs, DAY));

  highlightTimer = setInterval(() => { scheduleJob("expireHighlights", async () => { await expireHighlights(); }); }, 5 * 60_000);
  scheduleJob("expireHighlights", async () => { await expireHighlights(); });

  logger.info("Scheduling service started (60s poll, persisted daily/weekly claims, spark expiry, money cleanup)");
}

export function stopScheduling(): void {
  if (schedulingTimer) { clearInterval(schedulingTimer); schedulingTimer = null; }
  if (digestTimer) { clearInterval(digestTimer); digestTimer = null; }
  if (highlightTimer) { clearInterval(highlightTimer); highlightTimer = null; }
  if (draftReminderTimer) { clearInterval(draftReminderTimer); draftReminderTimer = null; }
}
