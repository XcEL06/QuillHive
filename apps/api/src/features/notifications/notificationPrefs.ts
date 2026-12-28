/**
 * Single source of truth for notification types and preference defaults.
 *
 * The registry drives three things that must never drift apart:
 *   1. the preferences API (what Settings shows, incl. labels/groups),
 *   2. the notification service (what actually gets delivered), and
 *   3. channel honesty (channels a type cannot use, or that are forced).
 *
 * Every type the service can emit has a registry row, so Settings can
 * render a toggle for each one; a type with no row would be delivered
 * under fallback defaults the user could never change.
 */

export interface NotificationChannelPrefs {
  inApp: boolean;
  push: boolean;
  email: boolean;
}

export type NotificationPrefsMap = Record<string, NotificationChannelPrefs>;
export type NotificationChannel = keyof NotificationChannelPrefs;

export interface NotificationTypeDef {
  key: string;
  label: string;
  group: string;
  defaults: NotificationChannelPrefs;
  /** Short honest note shown under the label in Settings. */
  description?: string;
  /** Channels this type never uses; Settings disables them, resolve forces them off. */
  unavailableChannels?: NotificationChannel[];
  /** Channels always on regardless of the saved toggle (e.g. official notices in-app). */
  forcedChannels?: NotificationChannel[];
  /** Only shown in Settings while creator earnings are enabled. */
  earningsOnly?: boolean;
}

const on = (push: boolean, email: boolean): NotificationChannelPrefs => ({ inApp: true, push, email });

export const NOTIFICATION_REGISTRY: readonly NotificationTypeDef[] = [
  // Social
  { key: "like", label: "Likes on your posts", group: "Social", defaults: on(false, false) },
  { key: "comment", label: "Comments on your posts", group: "Social", defaults: on(true, false) },
  { key: "reply", label: "Replies to your comments", group: "Social", defaults: on(true, false) },
  { key: "comment_like", label: "Likes on your comments", group: "Social", defaults: on(false, false) },
  { key: "follow", label: "New followers", group: "Social", defaults: on(true, false) },
  { key: "mention", label: "Mentions", group: "Social", defaults: on(true, true) },
  { key: "quote", label: "Quotes of your posts", group: "Social", defaults: on(true, false) },
  { key: "appreciation", label: "Appreciations", group: "Social", defaults: on(false, false) },
  { key: "share", label: "Shares of your posts", group: "Social", defaults: on(false, false) },
  { key: "topic_post", label: "New posts in topics you follow", group: "Social", defaults: on(false, false) },
  // Content & discovery ("trending_notif" was a duplicate of "trending";
  // it is merged into this one row — see canonicalNotificationType).
  { key: "highlight", label: "Post highlighted", group: "Content & Discovery", defaults: on(true, false) },
  { key: "poll_vote", label: "Poll votes", group: "Content & Discovery", defaults: on(false, false) },
  { key: "trending", label: "Your post is trending", group: "Content & Discovery", defaults: on(true, false) },
  { key: "view_milestone", label: "Post view milestones", group: "Content & Discovery", defaults: on(false, false) },
  // Messages. In-app here only controls the toast alert: the message
  // itself always arrives in the inbox, and DMs never send email.
  {
    key: "message",
    label: "Direct messages",
    group: "Messages",
    defaults: on(true, false),
    description: "In-app controls the pop-up alert only — messages always arrive in your inbox. Direct messages never send email.",
    unavailableChannels: ["email"],
  },
  // Community
  { key: "group_invite", label: "Group invitations", group: "Community", defaults: on(true, true) },
  { key: "group_announcement", label: "Group announcements", group: "Community", defaults: on(false, false) },
  { key: "group_digest", label: "Weekly group digest", group: "Community", defaults: on(false, false) },
  { key: "series_new_part", label: "New parts in series you follow", group: "Community", defaults: on(true, false) },
  // Library
  { key: "library_save", label: "Someone saved your entry", group: "Library", defaults: on(false, false) },
  { key: "library_feature", label: "Entry featured by admin", group: "Library", defaults: on(true, true) },
  { key: "library_entry", label: "New library entries in your topics", group: "Library", defaults: on(false, false) },
  // Workspace & opportunities. Application/workspace updates used to ride
  // on the generic "system" type, so they could not be tuned separately.
  { key: "application_update", label: "Opportunity application updates", group: "Workspace & Opportunities", defaults: on(true, true) },
  { key: "workspace_update", label: "Workspace updates", group: "Workspace & Opportunities", defaults: on(true, false) },
  { key: "workspace_review", label: "Reviews of your completed work", group: "Workspace & Opportunities", defaults: on(true, false) },
  { key: "collaboration_request", label: "Collaboration requests", group: "Workspace & Opportunities", defaults: on(true, true) },
  { key: "collaboration_accepted", label: "Collaboration accepted", group: "Workspace & Opportunities", defaults: on(true, true) },
  { key: "collaboration_declined", label: "Collaboration declined", group: "Workspace & Opportunities", defaults: on(true, false) },
  { key: "commission_request", label: "Commission requests", group: "Workspace & Opportunities", defaults: on(true, true), earningsOnly: true },
  { key: "commission_response", label: "Commission responses", group: "Workspace & Opportunities", defaults: on(true, true), earningsOnly: true },
  { key: "skill_endorsement", label: "Skill endorsements", group: "Workspace & Opportunities", defaults: on(false, false), earningsOnly: true },
  { key: "withdrawal_update", label: "Withdrawal and payout updates", group: "Workspace & Opportunities", defaults: on(true, true), earningsOnly: true },
  // Growth & milestones
  { key: "milestone", label: "Milestone reached", group: "Growth & Milestones", defaults: on(true, true) },
  { key: "achievement", label: "Achievement unlocked", group: "Growth & Milestones", defaults: on(true, true) },
  { key: "level_up", label: "Trust level up", group: "Growth & Milestones", defaults: on(true, false) },
  { key: "streak_milestone", label: "Writing streak milestone", group: "Growth & Milestones", defaults: on(true, true) },
  { key: "referral_reward", label: "Referral rewards", group: "Growth & Milestones", defaults: on(true, true) },
  { key: "opportunity_nudge", label: "Opportunity nudges", group: "Growth & Milestones", defaults: on(true, true), earningsOnly: true },
  { key: "opportunity_insight", label: "Opportunity insights", group: "Growth & Milestones", defaults: on(false, false) },
  { key: "daily_prompt", label: "Daily writing prompt", group: "Growth & Milestones", defaults: on(false, false) },
  { key: "draft_reminder", label: "Draft reminders", group: "Growth & Milestones", defaults: on(false, false) },
  { key: "dormant_nudge", label: "We-miss-you nudges", group: "Growth & Milestones", defaults: on(false, false) },
  { key: "birthday", label: "Birthday notification", group: "Growth & Milestones", defaults: on(false, false) },
  // System & official. Official notices always land in-app (staff must be
  // able to reach you); push/email stay yours to choose, email off by
  // default so a broadcast never mass-emails.
  {
    key: "official_notice",
    label: "Official notices from the QuillHive team",
    group: "System",
    defaults: on(false, false),
    description: "Official notices always appear in-app so account and safety messages reach you.",
    forcedChannels: ["inApp"],
  },
  { key: "official_announcement", label: "Official announcements", group: "System", defaults: on(false, false) },
  { key: "challenge_started", label: "Challenge started", group: "System", defaults: on(false, false) },
  { key: "creator_spotlight", label: "Creator spotlight", group: "System", defaults: on(false, false) },
  { key: "feature_release", label: "New feature announcements", group: "System", defaults: on(false, false) },
  { key: "system", label: "System notifications", group: "System", defaults: on(true, true) },
  { key: "admin_action", label: "Admin actions on your account", group: "System", defaults: on(true, true) },
  { key: "admin_alert", label: "Alerts needing your review", group: "System", defaults: on(true, true) },
  { key: "post_approved", label: "Post approved", group: "System", defaults: on(true, false) },
  { key: "post_rejected", label: "Post rejected", group: "System", defaults: on(true, true) },
  {
    key: "digest",
    label: "Email digest",
    group: "System",
    defaults: { inApp: false, push: false, email: true },
    description: "Email only — there is no in-app or push version of the digest.",
    unavailableChannels: ["inApp", "push"],
  },
];

const REGISTRY_BY_KEY = new Map(NOTIFICATION_REGISTRY.map((def) => [def.key, def]));

export function notificationTypeDef(type: string): NotificationTypeDef | undefined {
  return REGISTRY_BY_KEY.get(canonicalNotificationType(type));
}

/**
 * Legacy duplicate types folded into one canonical type. Saved
 * preferences under the old key keep applying (see resolve/merge), and
 * new notifications are emitted under the canonical key only.
 */
const TYPE_ALIASES: Record<string, string> = {
  trending_notif: "trending",
};

export function canonicalNotificationType(type: string): string {
  return TYPE_ALIASES[type] ?? type;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefsMap = Object.fromEntries(
  NOTIFICATION_REGISTRY.map((def) => [def.key, { ...def.defaults }]),
);

const FALLBACK_PREFS: NotificationChannelPrefs = { inApp: true, push: false, email: false };

/**
 * Overlay a saved (possibly partial, e.g. legacy) channel object on the
 * defaults channel-by-channel. Previously a saved object missing any one
 * channel was discarded wholesale, so a stored `false` silently reverted
 * to the default on read-back and at send time.
 */
function overlayChannelPrefs(
  defaults: NotificationChannelPrefs,
  value: unknown,
): NotificationChannelPrefs {
  // Copy: callers may adjust channels (e.g. official-notice email
  // override); returning the shared default object would mutate the
  // product defaults for every later recipient.
  if (!value || typeof value !== "object") return { ...defaults };
  const prefs = value as Record<string, unknown>;
  return {
    inApp: typeof prefs.inApp === "boolean" ? prefs.inApp : defaults.inApp,
    push: typeof prefs.push === "boolean" ? prefs.push : defaults.push,
    email: typeof prefs.email === "boolean" ? prefs.email : defaults.email,
  };
}

/** Apply the registry's channel honesty rules to resolved prefs. */
function applyChannelRules(type: string, prefs: NotificationChannelPrefs): NotificationChannelPrefs {
  const def = REGISTRY_BY_KEY.get(type);
  if (!def) return prefs;
  const result = { ...prefs };
  for (const channel of def.unavailableChannels ?? []) result[channel] = false;
  for (const channel of def.forcedChannels ?? []) result[channel] = true;
  return result;
}

function savedForType(saved: unknown, type: string): unknown {
  if (!saved || typeof saved !== "object") return undefined;
  const record = saved as Record<string, unknown>;
  if (record[type] !== undefined) return record[type];
  // A preference saved under a legacy alias still applies to the
  // canonical type until the user saves the merged row.
  for (const [alias, canonical] of Object.entries(TYPE_ALIASES)) {
    if (canonical === type && record[alias] !== undefined) return record[alias];
  }
  return undefined;
}

/**
 * Resolve the effective channel preferences for one notification type:
 * the user's saved choice when present and well-formed, otherwise the
 * product default for that type.
 */
export function resolveNotificationPrefs(
  saved: unknown,
  type: string,
): NotificationChannelPrefs {
  const canonical = canonicalNotificationType(type);
  const resolved = overlayChannelPrefs(
    DEFAULT_NOTIFICATION_PREFS[canonical] ?? FALLBACK_PREFS,
    savedForType(saved, canonical),
  );
  return applyChannelRules(canonical, resolved);
}

/**
 * True only when the user explicitly saved a value for this channel.
 * Official-notice email needs this distinction: the product default is
 * email-off (so broadcasts never mass-email), but a one-to-one staff
 * notice should still email a user who never touched the toggle, while
 * honouring an explicit saved `false`.
 */
export function hasExplicitChannelPref(
  saved: unknown,
  type: string,
  channel: keyof NotificationChannelPrefs,
): boolean {
  const forType = savedForType(saved, canonicalNotificationType(type));
  if (!forType || typeof forType !== "object") return false;
  return typeof (forType as Record<string, unknown>)[channel] === "boolean";
}

/** Defaults overlaid with the user's saved choices, for the Settings UI. */
export function mergeNotificationPrefs(saved: unknown): NotificationPrefsMap {
  const merged: NotificationPrefsMap = {};
  for (const def of NOTIFICATION_REGISTRY) {
    merged[def.key] = applyChannelRules(
      def.key,
      overlayChannelPrefs(def.defaults, savedForType(saved, def.key)),
    );
  }
  return merged;
}

// ── Quiet hours ─────────────────────────────────────────────────────────────

export interface QuietHours {
  enabled: boolean;
  /** "HH:MM" local start (inclusive). */
  start: string;
  /** "HH:MM" local end (exclusive); may be earlier than start (overnight). */
  end: string;
  /** IANA timezone; null/invalid falls back to UTC. */
  timezone: string | null;
}

export function isValidQuietTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function minutesOfDay(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** Local minutes-of-day for `now` in `timezone` (UTC when unusable). */
export function localMinutesOfDay(now: Date, timezone: string | null): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
    const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
    return hour * 60 + minute;
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
}

/**
 * True when push/email delivery should be held. In-app notifications are
 * never held. Identical start/end is treated as no quiet window, so a
 * half-configured row cannot mute everything around the clock.
 */
export function isInQuietHours(quiet: QuietHours | null | undefined, now = new Date()): boolean {
  if (!quiet?.enabled) return false;
  if (!isValidQuietTime(quiet.start) || !isValidQuietTime(quiet.end)) return false;
  const start = minutesOfDay(quiet.start);
  const end = minutesOfDay(quiet.end);
  if (start === end) return false;
  const local = localMinutesOfDay(now, quiet.timezone);
  return start < end
    ? local >= start && local < end
    : local >= start || local < end;
}

/** Types whose push/email is never held by quiet hours. */
export const QUIET_HOURS_EXEMPT_TYPES = new Set(["admin_action", "official_notice"]);
