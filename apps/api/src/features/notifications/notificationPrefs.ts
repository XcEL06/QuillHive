/**
 * Single source of truth for notification preference defaults.
 *
 * Both the preferences API (what Settings shows) and the notification
 * service (what actually gets delivered) resolve through here, so the
 * defaults a user sees are the defaults that are applied even when the
 * user has never saved preferences.
 */
export interface NotificationChannelPrefs {
  inApp: boolean;
  push: boolean;
  email: boolean;
}

export type NotificationPrefsMap = Record<string, NotificationChannelPrefs>;

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefsMap = {
  like: { inApp: true, push: false, email: false },
  comment: { inApp: true, push: true, email: false },
  comment_like: { inApp: true, push: false, email: false },
  reply: { inApp: true, push: true, email: false },
  follow: { inApp: true, push: true, email: false },
  mention: { inApp: true, push: true, email: true },
  quote: { inApp: true, push: true, email: false },
  share: { inApp: true, push: false, email: false },
  poll_vote: { inApp: true, push: false, email: false },
  appreciation: { inApp: true, push: false, email: false },
  highlight: { inApp: true, push: true, email: false },
  message: { inApp: true, push: true, email: false },
  system: { inApp: true, push: true, email: true },
  birthday: { inApp: true, push: false, email: false },
  admin_action: { inApp: true, push: true, email: true },
  admin_alert: { inApp: true, push: true, email: true },
  // In-app delivery is forced for official notices; push/email stay off by
  // default so an admin broadcast does not mass-push every subscriber.
  official_notice: { inApp: true, push: false, email: false },
  official_announcement: { inApp: true, push: false, email: false },
  challenge_started: { inApp: true, push: false, email: false },
  creator_spotlight: { inApp: true, push: false, email: false },
  feature_release: { inApp: true, push: false, email: false },
  group_invite: { inApp: true, push: true, email: true },
  group_announcement: { inApp: true, push: false, email: false },
  milestone: { inApp: true, push: true, email: true },
  trending: { inApp: true, push: true, email: false },
  trending_notif: { inApp: true, push: true, email: false },
  view_milestone: { inApp: true, push: false, email: false },
  level_up: { inApp: true, push: true, email: false },
  topic_post: { inApp: true, push: false, email: false },
  referral_reward: { inApp: true, push: true, email: true },
  achievement: { inApp: true, push: true, email: true },
  streak_milestone: { inApp: true, push: true, email: true },
  opportunity_nudge: { inApp: true, push: true, email: true },
  library_save: { inApp: true, push: false, email: false },
  library_feature: { inApp: true, push: true, email: true },
  library_entry: { inApp: true, push: false, email: false },
  commission_request: { inApp: true, push: true, email: true },
  commission_response: { inApp: true, push: true, email: true },
  skill_endorsement: { inApp: true, push: false, email: false },
  collaboration_request: { inApp: true, push: true, email: true },
  collaboration_accepted: { inApp: true, push: true, email: true },
  collaboration_declined: { inApp: true, push: true, email: false },
  post_approved: { inApp: true, push: true, email: false },
  post_rejected: { inApp: true, push: true, email: true },
  draft_reminder: { inApp: true, push: false, email: false },
  digest: { inApp: false, push: false, email: true },
};

const FALLBACK_PREFS: NotificationChannelPrefs = { inApp: true, push: false, email: false };

function isChannelPrefs(value: unknown): value is NotificationChannelPrefs {
  if (!value || typeof value !== "object") return false;
  const prefs = value as Record<string, unknown>;
  return typeof prefs.inApp === "boolean"
    && typeof prefs.push === "boolean"
    && typeof prefs.email === "boolean";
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
  const savedForType = saved && typeof saved === "object"
    ? (saved as Record<string, unknown>)[type]
    : undefined;
  if (isChannelPrefs(savedForType)) return savedForType;
  return DEFAULT_NOTIFICATION_PREFS[type] ?? FALLBACK_PREFS;
}

/** Defaults overlaid with the user's saved choices, for the Settings UI. */
export function mergeNotificationPrefs(saved: unknown): NotificationPrefsMap {
  const merged: NotificationPrefsMap = { ...DEFAULT_NOTIFICATION_PREFS };
  if (saved && typeof saved === "object") {
    for (const type of Object.keys(merged)) {
      const savedForType = (saved as Record<string, unknown>)[type];
      if (isChannelPrefs(savedForType)) merged[type] = savedForType;
    }
  }
  return merged;
}
