import { db } from "@workspace/db";
import { notificationsTable, usersTable } from "@workspace/db/schema";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { emitToUser } from "../../lib/socket";
import { logger } from "../../lib/logger";
import { sendPushToUser, type PushPayload } from "./push.service";
import { resolveNotificationPrefs, type NotificationChannelPrefs } from "./notificationPrefs";
import { getBlockedByUser, getMutedByUser } from "../safety/blocks.service";
import { getPublicAppUrl, sendEmail } from "../email/email.service";

export type NotificationType =
  | "like"
  | "comment"
  | "comment_like"
  | "reply"
  | "follow"
  | "mention"
  | "quote"
  | "poll_vote"
  | "appreciation"
  | "share"
  | "highlight"
  | "system"
  | "birthday"
  | "admin_action"
  | "admin_alert"
  | "official_notice"
  | "official_announcement"
  | "challenge_started"
  | "creator_spotlight"
  | "feature_release"
  | "group_invite"
  | "group_announcement"
  | "milestone"
  | "trending"
  | "trending_notif"
  | "view_milestone"
  | "level_up"
  | "topic_post"
  | "referral_reward"
  | "achievement"
  | "streak_milestone"
  | "opportunity_nudge"
  | "library_save"
  | "library_feature"
  | "library_entry"
  | "commission_request"
  | "commission_response"
  | "skill_endorsement"
  | "collaboration_request"
  | "collaboration_accepted"
  | "collaboration_declined"
  | "post_approved"
  | "post_rejected"
  | "digest"
  | "draft_reminder";

interface NotifyOpts {
  userId: number;
  /**
   * Who triggered the notification. Omit (or pass 0) for system-generated
   * notifications; those are stored with a null actor. Passing the
   * recipient's own id is treated the same way for system-style types.
   */
  actorId?: number | null;
  type: NotificationType;
  message: string;
  title?: string;
  url?: string;
  postId?: number | null;
  groupId?: number | null;
  digestGroup?: string | null;
}

export interface NotificationActor {
  id: number;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
}

type NotificationRow = typeof notificationsTable.$inferSelect;

const NOTIFICATION_CATEGORY_MAP: Record<NotificationType, string> = {
  mention: "mention",
  quote: "social",
  reply: "social",
  comment: "social",
  comment_like: "social",
  like: "social",
  follow: "social",
  poll_vote: "social",
  appreciation: "social",
  share: "social",
  highlight: "social",
  admin_action: "admin",
  admin_alert: "admin",
  official_notice: "admin",
  official_announcement: "admin",
  challenge_started: "growth",
  creator_spotlight: "growth",
  feature_release: "system",
  system: "system",
  birthday: "system",
  group_invite: "social",
  group_announcement: "social",
  milestone: "growth",
  trending: "growth",
  trending_notif: "growth",
  view_milestone: "growth",
  level_up: "growth",
  topic_post: "social",
  referral_reward: "growth",
  achievement: "growth",
  streak_milestone: "growth",
  opportunity_nudge: "growth",
  library_save: "social",
  library_feature: "achievement",
  library_entry: "social",
  commission_request: "opportunity",
  commission_response: "opportunity",
  skill_endorsement: "social",
  collaboration_request: "opportunity",
  collaboration_accepted: "opportunity",
  collaboration_declined: "opportunity",
  post_approved: "system",
  post_rejected: "system",
  digest: "system",
  draft_reminder: "growth",
};

const NOTIFICATION_TITLE_MAP: Partial<Record<NotificationType, string>> = {
  milestone: "A QuillHive milestone",
  trending: "Your voice is gaining momentum",
  trending_notif: "Your voice is gaining momentum",
  view_milestone: "Your post is being read",
  level_up: "You levelled up",
  referral_reward: "A new friend joined the hive",
  achievement: "Achievement unlocked",
  streak_milestone: "Your sharing streak",
  opportunity_nudge: "A new opportunity",
  collaboration_request: "A collaboration request",
  digest: "Your QuillHive recap",
  group_announcement: "A new group announcement",
  system: "A QuillHive update",
  birthday: "A QuillHive birthday",
  official_notice: "A message from the QuillHive team",
  admin_alert: "Needs your review",
  draft_reminder: "A draft is waiting for you",
};

/**
 * Types that are about the recipient themselves (boost live, milestone,
 * achievement, ...). Callers historically passed actorId === userId for
 * these; they are stored with no actor so the UI renders them as system
 * notifications instead of "you notified yourself".
 */
const SELF_SYSTEM_TYPES = new Set<NotificationType>([
  "system",
  "birthday",
  "milestone",
  "trending",
  "trending_notif",
  "view_milestone",
  "level_up",
  "achievement",
  "streak_milestone",
  "opportunity_nudge",
  "referral_reward",
  "draft_reminder",
  "digest",
]);

/** Types where a real actor may legitimately be the recipient (admin acting on own account, official notice to self). */
const ALLOW_SELF_ACTOR_TYPES = new Set<NotificationType>([
  "admin_action",
  "admin_alert",
  "official_notice",
]);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface RecipientInfo {
  id: number;
  email: string;
  notificationPrefs: unknown;
  isDeleted: boolean;
}

async function loadRecipient(userId: number): Promise<RecipientInfo | null> {
  const [recipient] = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      notificationPrefs: usersTable.notificationPrefs,
      isDeleted: usersTable.isDeleted,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  return recipient ?? null;
}

async function loadActor(actorId: number): Promise<NotificationActor | null> {
  const [actor] = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
    })
    .from(usersTable)
    .where(eq(usersTable.id, actorId))
    .limit(1);
  return actor ?? null;
}

function notificationUrl(opts: { url?: string | null; postId?: number | null }): string {
  if (opts.url?.startsWith("/") && !opts.url.startsWith("//")) return opts.url;
  if (opts.postId) return `/post/${opts.postId}`;
  return "/notifications";
}

async function deliverChannels(args: {
  userId: number;
  type: string;
  prefs: NotificationChannelPrefs;
  recipientEmail: string | null;
  notif: NotificationRow | null;
  actor: NotificationActor | null;
  title?: string | null;
  message: string;
  url?: string | null;
  postId?: number | null;
}): Promise<void> {
  const { prefs, notif, actor } = args;
  const actorName = actor?.displayName || actor?.username;
  const heading = notif?.title ?? args.title ?? NOTIFICATION_TITLE_MAP[args.type as NotificationType] ?? "QuillHive";
  const body = notif?.title && notif.title !== args.message
    ? args.message
    : actorName && !args.message.startsWith(actorName)
      ? `${actorName}: ${args.message}`
      : args.message;
  const url = notificationUrl(args);

  if (prefs.inApp && notif) {
    emitToUser(args.userId, "notification:new", { ...notif, actor });
  }

  if (prefs.push) {
    void sendPushToUser(args.userId, {
      title: heading,
      body,
      type: args.type,
      url,
    }).catch((err) => logger.error({ err, userId: args.userId, type: args.type }, "notification_push_failed"));
  }

  if (prefs.email && args.recipientEmail) {
    const appUrl = getPublicAppUrl();
    const link = `${appUrl}${url}`;
    void sendEmail({
      to: args.recipientEmail,
      subject: heading,
      text: `${body}\n\nOpen QuillHive: ${link}\n\nManage notification emails: ${appUrl}/settings`,
      html: `<p>${escapeHtml(body)}</p><p><a href="${escapeHtml(link)}">Open QuillHive</a></p><p style="color:#666;font-size:12px">Manage notification emails in <a href="${escapeHtml(appUrl)}/settings">Settings</a>.</p>`,
    }).then((result) => {
      if (!result.ok) {
        logger.warn({ userId: args.userId, type: args.type, provider: result.provider, error: result.error }, "notification_email_failed");
      }
    }).catch((err) => logger.error({ err, userId: args.userId, type: args.type }, "notification_email_failed"));
  }
}

/**
 * Create a notification and deliver it on every channel the recipient has
 * enabled for its type. Self-notifications are skipped, as are
 * notifications from actors the recipient has blocked or muted.
 * Preference filtering happens before the row is created, so a type with
 * in-app delivery off never appears in the list or the unread badge.
 * Errors are logged, never thrown into the parent action (unless the
 * caller uses notifyStrict).
 */
async function createNotification(
  opts: NotifyOpts,
  options: { forceInApp?: boolean; throwOnError?: boolean } = {},
): Promise<void> {
  try {
    let actorId = opts.actorId && opts.actorId > 0 ? opts.actorId : null;
    if (actorId === opts.userId) {
      if (SELF_SYSTEM_TYPES.has(opts.type)) {
        actorId = null;
      } else if (!ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
        return; // self-notification
      }
    }

    const recipient = await loadRecipient(opts.userId);
    if (!recipient || recipient.isDeleted) return;

    const prefs = resolveNotificationPrefs(recipient.notificationPrefs, opts.type);
    const inAppEnabled = options.forceInApp || prefs.inApp;
    if (!inAppEnabled && !prefs.push && !prefs.email) return;

    // Never notify someone about an actor they blocked or muted.
    // Admin/official types are exempt: staff actions must still land.
    if (actorId !== null && actorId !== opts.userId && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
      const [blocked, muted] = await Promise.all([
        getBlockedByUser(opts.userId),
        getMutedByUser(opts.userId),
      ]);
      if (blocked.includes(actorId) || muted.includes(actorId)) return;
    }

    // Collapse follow/unfollow/refollow spam: one follow notification per
    // actor -> recipient per hour, checked against persisted rows so it
    // survives restarts.
    if (opts.type === "follow" && actorId !== null) {
      const [recent] = await db
        .select({ id: notificationsTable.id })
        .from(notificationsTable)
        .where(and(
          eq(notificationsTable.userId, opts.userId),
          eq(notificationsTable.actorId, actorId),
          eq(notificationsTable.type, "follow"),
          gte(notificationsTable.createdAt, new Date(Date.now() - 60 * 60_000)),
        ))
        .limit(1);
      if (recent) return;
    }

    const actor = actorId !== null ? await loadActor(actorId) : null;
    // A real actor who no longer exists cannot be referenced (FK); drop
    // the notification rather than failing the insert.
    if (actorId !== null && !actor) return;

    let notif: NotificationRow | undefined;
    let aggregatedLike = false;
    if (inAppEnabled) {
      // Aggregate unread likes on the same post into one row.
      if (opts.type === "like" && opts.postId) {
        const [existing] = await db
          .select()
          .from(notificationsTable)
          .where(and(
            eq(notificationsTable.userId, opts.userId),
            eq(notificationsTable.type, "like"),
            eq(notificationsTable.postId, opts.postId),
            eq(notificationsTable.isRead, false),
            gte(notificationsTable.createdAt, new Date(Date.now() - 24 * 60 * 60_000)),
          ))
          .orderBy(desc(notificationsTable.createdAt))
          .limit(1);

        if (existing) {
          const sameActor = existing.actorId === actorId;
          const groupCount = sameActor ? (existing.groupCount ?? 1) : (existing.groupCount ?? 1) + 1;
          const actorName = actor?.displayName || actor?.username || "Someone";
          const title = groupCount > 1
            ? `${actorName} and ${groupCount - 1} other${groupCount > 2 ? "s" : ""} liked your post`
            : null;
          [notif] = await db
            .update(notificationsTable)
            .set({
              actorId,
              title,
              message: opts.message,
              url: opts.url ?? existing.url,
              groupCount,
              createdAt: new Date(),
            })
            .where(eq(notificationsTable.id, existing.id))
            .returning();
          aggregatedLike = !!notif;
        }
      }

      if (!notif) {
        const values = {
          userId: opts.userId,
          actorId,
          type: opts.type,
          message: opts.message,
          title: opts.title ?? null,
          postId: opts.postId ?? null,
          groupId: opts.groupId ?? null,
          url: opts.url ?? null,
          category: NOTIFICATION_CATEGORY_MAP[opts.type] ?? "social",
          digestGroup: opts.digestGroup ?? null,
          isRead: false,
        };
        if (opts.type === "birthday") {
          [notif] = await db
            .insert(notificationsTable)
            .values(values)
            .onConflictDoNothing({
              target: [notificationsTable.userId, notificationsTable.digestGroup],
              where: eq(notificationsTable.type, "birthday"),
            })
            .returning();
          if (!notif) return; // already sent this year
        } else {
          [notif] = await db
            .insert(notificationsTable)
            .values(values)
            .returning();
        }
      }
    }

    await deliverChannels({
      userId: opts.userId,
      type: opts.type,
      // Aggregated likes update the existing in-app row only; pushing and
      // emailing for every like defeated the aggregation.
      prefs: aggregatedLike
        ? { ...prefs, inApp: inAppEnabled, push: false, email: false }
        : { ...prefs, inApp: inAppEnabled },
      recipientEmail: recipient.email,
      notif: notif ?? null,
      actor,
      title: opts.title ?? null,
      message: opts.message,
      url: opts.url ?? null,
      postId: opts.postId ?? null,
    });
  } catch (err) {
    logger.error({ err, opts }, "notify_failed");
    if (options.throwOnError) throw err;
  }
}

/**
 * Create a regular notification. Official notices must use notifyOfficialNotice
 * so they cannot be created by an arbitrary notification caller.
 */
export async function notify(opts: NotifyOpts): Promise<void> {
  if ((opts as { type: string }).type === "official_notice") {
    logger.error({ userId: opts.userId }, "blocked unofficial official_notice creation");
    return;
  }
  return createNotification(opts);
}

export async function notifyStrict(opts: NotifyOpts): Promise<void> {
  if ((opts as { type: string }).type === "official_notice") {
    throw new Error("Official notices must use notifyOfficialNotice");
  }
  return createNotification(opts, { throwOnError: true });
}

/**
 * The only notification creation capability for official notices. This helper
 * has one call site: the admin users/:id/notice endpoint.
 */
export async function notifyOfficialNotice(opts: Omit<NotifyOpts, "type">): Promise<void> {
  return createNotification({ ...opts, type: "official_notice" }, { forceInApp: true, throwOnError: true });
}

/**
 * Effective preferences for a batch of recipients, keyed by user id.
 * Used by bulk/transactional creators that insert rows themselves and
 * must filter out recipients with in-app delivery off before inserting.
 */
export async function getNotificationPrefsForUsers(
  userIds: number[],
  type: string,
): Promise<Map<number, NotificationChannelPrefs>> {
  const result = new Map<number, NotificationChannelPrefs>();
  const uniqueIds = [...new Set(userIds)];
  if (uniqueIds.length === 0) return result;
  const rows = await db
    .select({ id: usersTable.id, notificationPrefs: usersTable.notificationPrefs })
    .from(usersTable)
    .where(inArray(usersTable.id, uniqueIds));
  const byId = new Map(rows.map((row) => [row.id, row.notificationPrefs]));
  for (const userId of uniqueIds) {
    result.set(userId, resolveNotificationPrefs(byId.get(userId), type));
  }
  return result;
}

/**
 * Deliver an already-persisted notification row (socket emit + push +
 * email) respecting the recipient's preferences. For creators that must
 * insert inside their own transaction/batch; they are responsible for
 * not inserting rows for recipients with in-app delivery off (see
 * getNotificationPrefsForUsers).
 */
export async function deliverCreatedNotification(
  notif: NotificationRow,
  actor?: NotificationActor | null,
): Promise<void> {
  try {
    const recipient = await loadRecipient(notif.userId);
    if (!recipient || recipient.isDeleted) return;
    const prefs = resolveNotificationPrefs(recipient.notificationPrefs, notif.type);
    const resolvedActor = actor !== undefined
      ? actor
      : notif.actorId
        ? await loadActor(notif.actorId)
        : null;
    await deliverChannels({
      userId: notif.userId,
      type: notif.type,
      prefs,
      recipientEmail: recipient.email,
      notif,
      actor: resolvedActor,
      title: notif.title,
      message: notif.message,
      url: notif.url,
      postId: notif.postId,
    });
  } catch (err) {
    logger.error({ err, notificationId: notif.id }, "notification_delivery_failed");
  }
}

/**
 * Push-only delivery gated by the recipient's preferences, for events
 * that have no notification row (e.g. new direct messages).
 */
export async function sendPushIfEnabled(
  userId: number,
  type: string,
  payload: PushPayload,
): Promise<void> {
  try {
    const recipient = await loadRecipient(userId);
    if (!recipient || recipient.isDeleted) return;
    const prefs = resolveNotificationPrefs(recipient.notificationPrefs, type);
    if (!prefs.push) return;
    await sendPushToUser(userId, { ...payload, type });
  } catch (err) {
    logger.error({ err, userId, type }, "notification_push_failed");
  }
}
