import { db } from "@workspace/db";
import {
  notificationsTable,
  usersTable,
  mutedUsersTable,
  safetyPreferencesTable,
  creatorProfilesTable,
  userTrustScoresTable,
  postsTable,
  groupNotificationPrefsTable,
} from "@workspace/db/schema";
import { and, count, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { emitToUser } from "../../lib/socket";
import { logger } from "../../lib/logger";
import { sendPushToUser, type PushPayload } from "./push.service";
import {
  resolveNotificationPrefs,
  hasExplicitChannelPref,
  canonicalNotificationType,
  isInQuietHours,
  QUIET_HOURS_EXEMPT_TYPES,
  type NotificationChannelPrefs,
  type QuietHours,
} from "./notificationPrefs";
import { getBlockedByUser, getMutedByUser } from "../safety/blocks.service";
import { getPublicAppUrl, sendEmail } from "../email/email.service";
import { stripActorPrefix } from "./notificationText";
import { groupNotificationAllowed, resolveGroupNotificationPrefs } from "../groups/groupCard";

export { stripActorPrefix } from "./notificationText";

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
  | "message"
  | "withdrawal_update"
  | "workspace_update"
  | "application_update"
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
  | "workspace_review"
  | "post_approved"
  | "post_rejected"
  | "digest"
  | "draft_reminder"
  | "dormant_nudge"
  | "opportunity_insight"
  | "daily_prompt"
  | "group_digest"
  | "series_new_part";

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
  /**
   * When digestGroup is set, an existing notification for the same
   * recipient/type/digestGroup/actor inside this window suppresses a
   * duplicate. Defaults to 24h; pass 0 for "ever" (birthday/strike keys
   * are already unique per event).
   */
  dedupeWindowMs?: number;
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
  message: "social",
  withdrawal_update: "opportunity",
  workspace_update: "opportunity",
  application_update: "opportunity",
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
  workspace_review: "opportunity",
  post_approved: "system",
  post_rejected: "system",
  digest: "system",
  draft_reminder: "growth",
  dormant_nudge: "growth",
  opportunity_insight: "growth",
  daily_prompt: "growth",
  group_digest: "social",
  series_new_part: "social",
};

const NOTIFICATION_TITLE_MAP: Partial<Record<NotificationType, string>> = {
  milestone: "A QuillHive milestone",
  trending: "Your voice is gaining momentum",
  view_milestone: "Your post is being read",
  level_up: "You levelled up",
  referral_reward: "A new friend joined the hive",
  achievement: "Achievement unlocked",
  streak_milestone: "Your sharing streak",
  opportunity_nudge: "A new opportunity",
  collaboration_request: "A collaboration request",
  withdrawal_update: "Withdrawal update",
  workspace_update: "Workspace update",
  application_update: "Application update",
  digest: "Your QuillHive recap",
  group_announcement: "A new group announcement",
  system: "A QuillHive update",
  birthday: "A QuillHive birthday",
  official_notice: "A message from the QuillHive team",
  admin_alert: "Needs your review",
  draft_reminder: "A draft is waiting for you",
  daily_prompt: "Today's Spark prompt",
  group_digest: "Your group this week",
  series_new_part: "A new part is out",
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
  "view_milestone",
  "level_up",
  "achievement",
  "streak_milestone",
  "opportunity_nudge",
  "referral_reward",
  "withdrawal_update",
  "draft_reminder",
  "digest",
  "dormant_nudge",
  "opportunity_insight",
  "daily_prompt",
  "group_digest",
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
  quietHours?: QuietHours;
  isDeleted: boolean;
  isBanned?: boolean;
  isAi?: boolean;
  createdAt?: Date;
}

async function loadRecipient(userId: number): Promise<RecipientInfo | null> {
  const [recipient] = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      notificationPrefs: usersTable.notificationPrefs,
      isDeleted: usersTable.isDeleted,
      isBanned: usersTable.isBanned,
      isAi: usersTable.isAi,
      createdAt: usersTable.createdAt,
      quietHoursEnabled: usersTable.quietHoursEnabled,
      quietHoursStart: usersTable.quietHoursStart,
      quietHoursEnd: usersTable.quietHoursEnd,
      quietHoursTimezone: usersTable.quietHoursTimezone,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!recipient) return null;
  const { quietHoursEnabled, quietHoursStart, quietHoursEnd, quietHoursTimezone, ...rest } = recipient;
  return {
    ...rest,
    quietHours: {
      enabled: quietHoursEnabled,
      start: quietHoursStart,
      end: quietHoursEnd,
      timezone: quietHoursTimezone,
    },
  };
}

interface ActorRow extends NotificationActor {
  isDeleted?: boolean;
  isBanned?: boolean;
  isAi?: boolean;
}

async function loadActor(actorId: number): Promise<ActorRow | null> {
  const [actor] = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isDeleted: usersTable.isDeleted,
      isBanned: usersTable.isBanned,
      isAi: usersTable.isAi,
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
  /** Await the email send and report it (official notices); default fire-and-forget. */
  awaitEmail?: boolean;
  quietHours?: QuietHours;
}): Promise<{ emailSent: boolean }> {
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

  // Quiet hours hold push/email (never the in-app row). Held messages
  // are not queued for later — the in-app notification is the record —
  // and account/safety types are exempt.
  const held = !QUIET_HOURS_EXEMPT_TYPES.has(canonicalNotificationType(args.type))
    && isInQuietHours(args.quietHours);

  if (prefs.push && !held) {
    void sendPushToUser(args.userId, {
      title: heading,
      body,
      type: args.type,
      url,
    }).catch((err) => logger.error({ err, userId: args.userId, type: args.type }, "notification_push_failed"));
  }

  let emailSent = false;
  if (prefs.email && !held && args.recipientEmail) {
    const appUrl = getPublicAppUrl();
    const link = `${appUrl}${url}`;
    const sending = sendEmail({
      to: args.recipientEmail,
      subject: heading,
      text: `${body}\n\nOpen QuillHive: ${link}\n\nManage notification emails: ${appUrl}/settings`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;padding:24px"><p style="font-size:18px;font-weight:800;margin:0 0 16px">QuillHive</p><h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(heading)}</h1><p style="line-height:1.6">${escapeHtml(body)}</p><p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 24px;background:#7c3aed;color:#fff;font-weight:700;text-decoration:none;border-radius:10px">Open QuillHive</a></p><p style="color:#666;font-size:12px">You are receiving this because notification emails are on for your account. Manage them in <a href="${escapeHtml(appUrl)}/settings">Settings</a>.</p></div>`,
    }).then((result) => {
      emailSent = result.ok;
      if (!result.ok) {
        logger.warn({ userId: args.userId, type: args.type, provider: result.provider, error: result.error }, "notification_email_failed");
      }
    }).catch((err) => logger.error({ err, userId: args.userId, type: args.type }, "notification_email_failed"));
    if (args.awaitEmail) await sending;
  }
  return { emailSent };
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
interface CreateResult { created: boolean; emailSent: boolean }

async function createNotification(
  opts: NotifyOpts,
  options: {
    forceInApp?: boolean;
    throwOnError?: boolean;
    /** Force the email channel on/off regardless of the type default. */
    emailOverride?: boolean;
    awaitEmail?: boolean;
  } = {},
): Promise<CreateResult> {
  const none: CreateResult = { created: false, emailSent: false };
  try {
    let actorId = opts.actorId && opts.actorId > 0 ? opts.actorId : null;
    if (actorId === opts.userId) {
      if (SELF_SYSTEM_TYPES.has(opts.type)) {
        actorId = null;
      } else if (!ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
        return none; // self-notification
      }
    }

    const recipient = await loadRecipient(opts.userId);
    if (!recipient || recipient.isDeleted) return none;
    // Banned accounts get no ordinary notifications; staff/official
    // notices still land so a banned user can read what happened.
    if (recipient.isBanned && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) return none;

    // Per-group mute/toggles: a muted group sends no announcement or
    // digest notifications to that member (other types, e.g. a warning
    // about the member themselves, still land).
    if (opts.groupId && (opts.type === "group_announcement" || opts.type === "group_digest")) {
      try {
        const [groupPrefs] = await db.select().from(groupNotificationPrefsTable)
          .where(and(
            eq(groupNotificationPrefsTable.groupId, opts.groupId),
            eq(groupNotificationPrefsTable.userId, opts.userId),
          ))
          .limit(1);
        if (!groupNotificationAllowed(resolveGroupNotificationPrefs(groupPrefs), opts.type)) return none;
      } catch (err) {
        logger.warn({ err, groupId: opts.groupId }, "group notification prefs unavailable");
      }
    }

    const prefs = resolveNotificationPrefs(recipient.notificationPrefs, opts.type);
    if (options.emailOverride !== undefined) prefs.email = options.emailOverride;
    const inAppEnabled = options.forceInApp || prefs.inApp;
    if (!inAppEnabled && !prefs.push && !prefs.email) return none;

    // Never notify someone about an actor they blocked or muted.
    // Admin/official types are exempt: staff actions must still land.
    if (actorId !== null && actorId !== opts.userId && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
      const [blocked, muted] = await Promise.all([
        getBlockedByUser(opts.userId),
        getMutedByUser(opts.userId),
      ]);
      if (blocked.includes(actorId) || muted.includes(actorId)) return none;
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
      if (recent) return none;
    }

    const actor = actorId !== null ? await loadActor(actorId) : null;
    // A real actor who no longer exists cannot be referenced (FK); drop
    // the notification rather than failing the insert. Deleted/banned
    // actors are revalidated here too: their pending actions must not
    // keep notifying people (staff/official actors are exempt).
    if (actorId !== null && !actor) return none;
    if (actor && (actor.isDeleted || actor.isBanned) && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
      return none;
    }

    // Verb-only stored message; the UI prepends the actor name.
    const message = stripActorPrefix(opts.message, actor);

    // Generic dedupe: callers pass digestGroup as an event key
    // (mention:<post>, poll:<id>, strike:<id>, official:<post>, ...).
    // Previously nothing enforced it outside birthdays, so retries and
    // double-fires produced duplicate rows.
    if (opts.digestGroup && opts.type !== "like") {
      const windowMs = opts.dedupeWindowMs ?? 24 * 60 * 60_000;
      const conditions = [
        eq(notificationsTable.userId, opts.userId),
        eq(notificationsTable.type, opts.type),
        eq(notificationsTable.digestGroup, opts.digestGroup),
        actorId !== null
          ? eq(notificationsTable.actorId, actorId)
          : isNull(notificationsTable.actorId),
      ];
      if (windowMs > 0) {
        conditions.push(gte(notificationsTable.createdAt, new Date(Date.now() - windowMs)));
      }
      const [duplicate] = await db
        .select({ id: notificationsTable.id })
        .from(notificationsTable)
        .where(and(...conditions))
        .limit(1);
      if (duplicate) return none;
    }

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
          // Count distinct people, not like events: A->B->A is 2.
          const knownActors = new Set<number>(
            Array.isArray(existing.groupActorIds)
              ? existing.groupActorIds.filter((id) => Number.isInteger(id))
              : existing.actorId !== null ? [existing.actorId] : [],
          );
          if (actorId !== null) knownActors.add(actorId);
          // Legacy rows have no actor set: never shrink their stored
          // count, but never grow it for a repeat actor either.
          const groupCount = Math.max(knownActors.size, existing.groupCount ?? 1);
          const groupActorIds = [...knownActors];
          const actorName = actor?.displayName || actor?.username || "Someone";
          const title = groupCount > 1
            ? `${actorName} and ${groupCount - 1} other${groupCount > 2 ? "s" : ""} liked your post`
            : null;
          [notif] = await db
            .update(notificationsTable)
            .set({
              actorId,
              title,
              message,
              url: opts.url ?? existing.url,
              groupCount,
              groupActorIds,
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
          message,
          title: opts.title ?? null,
          groupActorIds: actorId !== null ? [actorId] : null,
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
          if (!notif) return none; // already sent this year
        } else {
          [notif] = await db
            .insert(notificationsTable)
            .values(values)
            .returning();
        }
      }
    }

    const delivered = await deliverChannels({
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
      message,
      url: opts.url ?? null,
      postId: opts.postId ?? null,
      awaitEmail: options.awaitEmail,
      quietHours: recipient.quietHours,
    });
    return { created: Boolean(notif) || !inAppEnabled, emailSent: delivered.emailSent };
  } catch (err) {
    logger.error({ err, opts }, "notify_failed");
    if (options.throwOnError) throw err;
    return none;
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
  await createNotification(opts);
}

export async function notifyStrict(opts: NotifyOpts): Promise<void> {
  if ((opts as { type: string }).type === "official_notice") {
    throw new Error("Official notices must use notifyOfficialNotice");
  }
  await createNotification(opts, { throwOnError: true });
}

/**
 * The only notification creation capability for official notices.
 *
 * Email is single-sourced here: callers must NOT also sendEmail() for the
 * same notice (the admin users/:id/notice route historically did, which
 * double-sent when the user had email on and ignored an explicit
 * email-off). Pass `sendEmail: true` for a one-to-one staff notice: the
 * email then goes out unless the recipient explicitly saved email-off
 * for official_notice. Broadcasts pass nothing, so the email-off product
 * default keeps a broadcast from mass-emailing (burn). Returns whether
 * the email was actually sent so the caller can report it honestly.
 */
export async function notifyOfficialNotice(
  opts: Omit<NotifyOpts, "type"> & { sendEmail?: boolean },
): Promise<{ created: boolean; emailSent: boolean }> {
  const { sendEmail: wantEmail, ...rest } = opts;
  // No sendEmail flag (broadcast): respect saved prefs as-is — default
  // email-off, explicit email-on honoured.
  let emailOverride: boolean | undefined;
  if (wantEmail) {
    const recipient = await loadRecipient(opts.userId);
    const prefs = resolveNotificationPrefs(recipient?.notificationPrefs, "official_notice");
    const explicit = hasExplicitChannelPref(recipient?.notificationPrefs, "official_notice", "email");
    emailOverride = explicit ? prefs.email : true;
  }
  return createNotification(
    { ...rest, type: "official_notice" },
    { forceInApp: true, throwOnError: true, emailOverride, awaitEmail: wantEmail },
  );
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
    if (recipient.isBanned && !ALLOW_SELF_ACTOR_TYPES.has(notif.type as NotificationType)) return;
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
      quietHours: recipient.quietHours,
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
    if (!recipient || recipient.isDeleted || recipient.isBanned) return;
    const prefs = resolveNotificationPrefs(recipient.notificationPrefs, type);
    if (!prefs.push) return;
    if (!QUIET_HOURS_EXEMPT_TYPES.has(canonicalNotificationType(type)) && isInQuietHours(recipient.quietHours)) return;
    await sendPushToUser(userId, { ...payload, type });
  } catch (err) {
    logger.error({ err, userId, type }, "notification_push_failed");
  }
}

// ─── Bulk notifications ────────────────────────────────────────────────────
//
// One shared path for every multi-recipient send (official posts, topic
// followers, admin broadcast, retention nudges, daily prompt, group
// digest, matching opportunities). Before this, each caller hand-rolled
// inserts and silently skipped some subset of: preferences, block/mute,
// AI/banned/deleted recipients, audience targeting, and dedupe.

export type NotificationAudience =
  | "all"
  | "creators"
  | "readers"
  | "new_users"
  | "power_users";

export interface AudienceSignals {
  createdAt: Date;
  hasCreatorProfile: boolean;
  publishedPostCount: number;
  trustUti: number;
  activeWeeks: number;
}

/** Pure audience test so targeting rules are unit-testable. */
export function audienceMatches(
  audience: NotificationAudience,
  signals: AudienceSignals,
  now: Date = new Date(),
): boolean {
  switch (audience) {
    case "all":
      return true;
    case "creators":
      return signals.hasCreatorProfile || signals.publishedPostCount > 0;
    case "readers":
      return !signals.hasCreatorProfile && signals.publishedPostCount === 0;
    case "new_users":
      return now.getTime() - signals.createdAt.getTime() <= 30 * 24 * 60 * 60_000;
    case "power_users":
      return signals.trustUti >= 50 || signals.activeWeeks >= 8;
  }
}

export interface BulkRecipient {
  id: number;
  displayName: string | null;
  username: string;
}

export interface BulkNotifyOpts {
  userIds: number[];
  actorId?: number | null;
  type: NotificationType;
  message: string | ((recipient: BulkRecipient) => string);
  title?: string;
  url?: string;
  postId?: number | null;
  groupId?: number | null;
  /** Stored as digestGroup; existing rows with this key suppress resends. */
  dedupeKey?: string;
  /** Dedupe lookback; 0 = ever. Default 24h when dedupeKey is set. */
  dedupeWindowMs?: number;
  audience?: NotificationAudience;
  /** Default true: AI persona accounts never receive bulk sends (burn). */
  excludeAiRecipients?: boolean;
  forceInApp?: boolean;
  /** Cap per recipient across the given types inside the window. */
  rateLimit?: { types: NotificationType[]; max: number; windowMs: number };
}

export interface BulkNotifyResult {
  created: number;
  delivered: number;
  skipped: number;
}

async function notifyManyInternal(
  opts: BulkNotifyOpts,
  internal: { allowOfficial?: boolean } = {},
): Promise<BulkNotifyResult> {
  const result: BulkNotifyResult = { created: 0, delivered: 0, skipped: 0 };
  if (opts.type === "official_notice" && !internal.allowOfficial) {
    logger.error({}, "blocked unofficial bulk official_notice creation");
    return result;
  }
  const actorId = opts.actorId && opts.actorId > 0 ? opts.actorId : null;
  const uniqueIds = [...new Set(opts.userIds)].filter(
    (id) => Number.isInteger(id) && id > 0 && (id !== actorId || ALLOW_SELF_ACTOR_TYPES.has(opts.type)),
  );
  result.skipped += opts.userIds.length - uniqueIds.length;
  if (uniqueIds.length === 0) return result;

  const actor = actorId !== null ? await loadActor(actorId) : null;
  if (actorId !== null && !actor) return { ...result, skipped: result.skipped + uniqueIds.length };
  if (actor && (actor.isDeleted || actor.isBanned) && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
    return { ...result, skipped: result.skipped + uniqueIds.length };
  }

  const recipients = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      username: usersTable.username,
      displayName: usersTable.displayName,
      notificationPrefs: usersTable.notificationPrefs,
      isDeleted: usersTable.isDeleted,
      isBanned: usersTable.isBanned,
      isAi: usersTable.isAi,
      createdAt: usersTable.createdAt,
      quietHoursEnabled: usersTable.quietHoursEnabled,
      quietHoursStart: usersTable.quietHoursStart,
      quietHoursEnd: usersTable.quietHoursEnd,
      quietHoursTimezone: usersTable.quietHoursTimezone,
    })
    .from(usersTable)
    .where(inArray(usersTable.id, uniqueIds));

  // Block/mute, batched: who has blocked or muted this actor?
  const suppressedBy = new Set<number>();
  if (actorId !== null && actorId !== undefined && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) {
    const [safetyRows, muteRows] = await Promise.all([
      db
        .select({ userId: safetyPreferencesTable.userId, blocked: safetyPreferencesTable.blockedUserIds })
        .from(safetyPreferencesTable)
        .where(inArray(safetyPreferencesTable.userId, uniqueIds)),
      db
        .select({ muterId: mutedUsersTable.muterId })
        .from(mutedUsersTable)
        .where(and(
          inArray(mutedUsersTable.muterId, uniqueIds),
          eq(mutedUsersTable.mutedId, actorId),
        )),
    ]);
    for (const row of safetyRows) {
      try {
        const ids = JSON.parse(row.blocked || "[]") as unknown;
        if (Array.isArray(ids) && ids.includes(actorId)) suppressedBy.add(row.userId);
      } catch { /* malformed legacy JSON: treat as no blocks */ }
    }
    for (const row of muteRows) suppressedBy.add(row.muterId);
  }

  // Audience signals, only when targeting actually needs them.
  const audience = opts.audience ?? "all";
  const signalsByUser = new Map<number, AudienceSignals>();
  if (audience !== "all") {
    const [creatorRows, trustRows, postRows] = await Promise.all([
      db.select({ userId: creatorProfilesTable.userId })
        .from(creatorProfilesTable)
        .where(inArray(creatorProfilesTable.userId, uniqueIds)),
      db.select({
        userId: userTrustScoresTable.userId,
        uti: userTrustScoresTable.uti,
        activeWeeks: userTrustScoresTable.activeWeeks,
      })
        .from(userTrustScoresTable)
        .where(inArray(userTrustScoresTable.userId, uniqueIds)),
      db.select({ authorId: postsTable.authorId, total: count() })
        .from(postsTable)
        .where(and(
          inArray(postsTable.authorId, uniqueIds),
          eq(postsTable.isPublished, true),
          eq(postsTable.isDeleted, false),
        ))
        .groupBy(postsTable.authorId),
    ]);
    const creatorIds = new Set(creatorRows.map((r) => r.userId));
    const trustByUser = new Map(trustRows.map((r) => [r.userId, r]));
    const postsByUser = new Map(postRows.map((r) => [r.authorId, Number(r.total)]));
    for (const recipient of recipients) {
      signalsByUser.set(recipient.id, {
        createdAt: recipient.createdAt,
        hasCreatorProfile: creatorIds.has(recipient.id),
        publishedPostCount: postsByUser.get(recipient.id) ?? 0,
        trustUti: trustByUser.get(recipient.id)?.uti ?? 0,
        activeWeeks: trustByUser.get(recipient.id)?.activeWeeks ?? 0,
      });
    }
  }

  // Dedupe against persisted rows so retries/restarts cannot resend.
  const alreadyNotified = new Set<number>();
  if (opts.dedupeKey) {
    const windowMs = opts.dedupeWindowMs ?? 24 * 60 * 60_000;
    const conditions = [
      inArray(notificationsTable.userId, uniqueIds),
      eq(notificationsTable.type, opts.type),
      eq(notificationsTable.digestGroup, opts.dedupeKey),
    ];
    if (windowMs > 0) {
      conditions.push(gte(notificationsTable.createdAt, new Date(Date.now() - windowMs)));
    }
    const existing = await db
      .select({ userId: notificationsTable.userId })
      .from(notificationsTable)
      .where(and(...conditions));
    for (const row of existing) alreadyNotified.add(row.userId);
  }

  // Optional per-recipient rate cap across a family of types.
  const rateCounts = new Map<number, number>();
  if (opts.rateLimit) {
    const rows = await db
      .select({ userId: notificationsTable.userId, total: count() })
      .from(notificationsTable)
      .where(and(
        inArray(notificationsTable.userId, uniqueIds),
        inArray(notificationsTable.type, opts.rateLimit.types),
        gte(notificationsTable.createdAt, new Date(Date.now() - opts.rateLimit.windowMs)),
      ))
      .groupBy(notificationsTable.userId);
    for (const row of rows) rateCounts.set(row.userId, Number(row.total));
  }

  const excludeAi = opts.excludeAiRecipients ?? true;
  const eligible: Array<{
    recipient: (typeof recipients)[number];
    prefs: NotificationChannelPrefs;
    inApp: boolean;
    message: string;
  }> = [];
  for (const recipient of recipients) {
    const prefs = resolveNotificationPrefs(recipient.notificationPrefs, opts.type);
    const inApp = Boolean(opts.forceInApp || prefs.inApp);
    const signals = signalsByUser.get(recipient.id);
    const skip =
      recipient.isDeleted ||
      (recipient.isBanned && !ALLOW_SELF_ACTOR_TYPES.has(opts.type)) ||
      (excludeAi && recipient.isAi) ||
      suppressedBy.has(recipient.id) ||
      alreadyNotified.has(recipient.id) ||
      (opts.rateLimit !== undefined && (rateCounts.get(recipient.id) ?? 0) >= opts.rateLimit.max) ||
      (audience !== "all" && (!signals || !audienceMatches(audience, signals))) ||
      (!inApp && !prefs.push && !prefs.email);
    if (skip) {
      result.skipped += 1;
      continue;
    }
    const rawMessage = typeof opts.message === "function"
      ? opts.message({ id: recipient.id, displayName: recipient.displayName, username: recipient.username })
      : opts.message;
    eligible.push({ recipient, prefs, inApp, message: stripActorPrefix(rawMessage, actor) });
  }
  result.skipped += uniqueIds.length - recipients.length;
  if (eligible.length === 0) return result;

  const rowByUser = new Map<number, NotificationRow>();
  const inAppEligible = eligible.filter((e) => e.inApp);
  const CHUNK = 500;
  for (let i = 0; i < inAppEligible.length; i += CHUNK) {
    const chunk = inAppEligible.slice(i, i + CHUNK);
    const created = await db.insert(notificationsTable).values(
      chunk.map(({ recipient, message }) => ({
        userId: recipient.id,
        actorId,
        type: opts.type,
        message,
        title: opts.title ?? null,
        postId: opts.postId ?? null,
        groupId: opts.groupId ?? null,
        url: opts.url ?? null,
        category: NOTIFICATION_CATEGORY_MAP[opts.type] ?? "social",
        digestGroup: opts.dedupeKey ?? null,
        groupActorIds: actorId !== null ? [actorId] : null,
        isRead: false,
      })),
    ).returning();
    for (const row of created) rowByUser.set(row.userId, row);
    result.created += created.length;
  }

  for (const { recipient, prefs, inApp, message } of eligible) {
    await deliverChannels({
      userId: recipient.id,
      type: opts.type,
      prefs: { ...prefs, inApp },
      recipientEmail: recipient.email,
      notif: rowByUser.get(recipient.id) ?? null,
      actor,
      title: opts.title ?? null,
      message,
      url: opts.url ?? null,
      postId: opts.postId ?? null,
      quietHours: {
        enabled: recipient.quietHoursEnabled,
        start: recipient.quietHoursStart,
        end: recipient.quietHoursEnd,
        timezone: recipient.quietHoursTimezone,
      },
    });
    result.delivered += 1;
  }
  return result;
}

/** Shared bulk send; see BulkNotifyOpts. Official notices use the wrapper below. */
export async function notifyMany(opts: BulkNotifyOpts): Promise<BulkNotifyResult> {
  return notifyManyInternal(opts);
}

/**
 * Admin broadcast: official_notice to many recipients, in-app forced,
 * email only for recipients who explicitly enabled it (default off, so
 * no mass-email burn), AI/banned/deleted excluded, deduped by key so a
 * retried broadcast job cannot double-send.
 */
export async function notifyOfficialBroadcast(
  opts: Omit<BulkNotifyOpts, "type" | "forceInApp">,
): Promise<BulkNotifyResult> {
  return notifyManyInternal(
    { ...opts, type: "official_notice", forceInApp: true },
    { allowOfficial: true },
  );
}
