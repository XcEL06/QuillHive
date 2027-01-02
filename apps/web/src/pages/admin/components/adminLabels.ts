import { useI18n } from "@/lib/i18n";
// Human-readable labels for raw enum/status values stored by the API.
// Admin surfaces must never show a raw value like "super_admin",
// "pending_payment" or "new_voice" to staff: route every enum through
// adminLabel() (known values get a proper name, unknown values are
// de-snaked and sentence-cased rather than leaked verbatim).

const KNOWN_LABELS: Record<string, string> = {
  // Roles
  get user() { return useI18n.getState().t("profile.member", "Member"); },
  get moderator() { return useI18n.getState().t("post.moderator", "Moderator"); },
  get admin() { return useI18n.getState().t("nav.admin", "Admin"); },
  get super_admin() { return useI18n.getState().t("nav.admin", "Admin"); },
  // Account / content status
  get active() { return useI18n.getState().t("settings.activeStatus", "Active"); },
  banned: "Banned",
  get deleted() { return useI18n.getState().t("ui.deleted", "Deleted"); },
  deactivated: "Deactivated",
  pending: "Pending review",
  pending_payment: "Awaiting payment",
  get approved() { return useI18n.getState().t("ui.approved", "Approved"); },
  get rejected() { return useI18n.getState().t("ui.rejected", "Rejected"); },
  resolved: "Resolved",
  dismissed: "Dismissed",
  get open() { return useI18n.getState().t("groups.open", "Open"); },
  get in_progress() { return useI18n.getState().t("ui.inProgress", "In progress"); },
  get closed() { return useI18n.getState().t("ui.closed", "Closed"); },
  get published() { return useI18n.getState().t("library.publishedOn", "Published"); },
  get draft() { return useI18n.getState().t("write.draft", "Draft"); },
  scheduled: "Scheduled",
  get archived() { return useI18n.getState().t("ui.archived", "Archived"); },
  get hidden() { return useI18n.getState().t("ui.hidden", "Hidden"); },
  taken_down: "Taken down",
  distribution_limited: "Distribution limited",
  flagged_for_review: "Flagged for review",
  // Trust
  get new_voice() { return useI18n.getState().t("levels.new_voice", "New Voice"); },
  get rising() { return useI18n.getState().t("levels.rising", "Rising"); },
  get established() { return useI18n.getState().t("levels.established", "Established"); },
  get featured() { return useI18n.getState().t("levels.featured", "Featured"); },
  get luminary() { return useI18n.getState().t("levels.luminary", "Luminary"); },
  get restricted() { return useI18n.getState().t("nav.restricted", "Restricted"); },
  get limited() { return useI18n.getState().t("trust.limited", "Limited"); },
  get normal() { return useI18n.getState().t("trust.normal", "Normal"); },
  get trusted() { return useI18n.getState().t("trust.trusted", "Trusted"); },
  // Report targets / categories / priority
  get post() { return useI18n.getState().t("create.post", "Post"); },
  get comment() { return useI18n.getState().t("post.comment", "Comment"); },
  message: "Private message",
  get group() { return useI18n.getState().t("nav.group", "Group"); },
  get report() { return useI18n.getState().t("profile.report", "Report"); },
  job: "Job",
  get upload() { return useI18n.getState().t("nav.upload", "Upload"); },
  get other() { return useI18n.getState().t("profile.otherIdentity", "Other"); },
  get spam() { return useI18n.getState().t("ui.spam", "Spam"); },
  get harassment() { return useI18n.getState().t("ui.harassment", "Harassment"); },
  hate_speech: "Hate speech",
  get misinformation() { return useI18n.getState().t("ui.misinformation", "Misinformation"); },
  impersonation: "Impersonation",
  copyright: "Copyright",
  get urgent() { return useI18n.getState().t("notifications.urgent", "Urgent"); },
  get high() { return useI18n.getState().t("notifications.high", "High"); },
  get low() { return useI18n.getState().t("notifications.low", "Low"); },
  // Post / content types
  get spark() { return useI18n.getState().t("spark.post", "Spark"); },
  get article() { return useI18n.getState().t("create.article", "Article"); },
  get story() { return useI18n.getState().t("write.typeStory", "Story"); },
  poem: "Poem",
  get poll() { return useI18n.getState().t("create.poll", "Poll"); },
  get question() { return useI18n.getState().t("groups.question", "Question"); },
  get discussion() { return useI18n.getState().t("write.typePost", "Discussion"); },
  get announcement() { return useI18n.getState().t("groups.announcement", "Announcement"); },
  service: "Service",
  // Visibility / privacy
  get public() { return useI18n.getState().t("groups.public", "Public"); },
  get private() { return useI18n.getState().t("groups.private", "Private"); },
  followers: "Followers only",
  mutuals: "Mutuals only",
  members: "Members only",
  // Boost plans / payments
  starter: "Starter",
  growth: "Growth",
  get spotlight() { return useI18n.getState().t("post.spotlight", "Spotlight"); },
  refunded: "Refunded",
  get paid() { return useI18n.getState().t("ui.paid_e0010a", "Paid"); },
  get failed() { return useI18n.getState().t("common.failed", "Failed"); },
  get expired() { return useI18n.getState().t("ui.expired", "Expired"); },
  get cancelled() { return useI18n.getState().t("ui.cancelled", "Cancelled"); },
  get canceled() { return useI18n.getState().t("ui.cancelled", "Cancelled"); },
  // Appeal / misc
  none: "None",
  upheld: "Upheld",
  overturned: "Overturned",
  get unknown() { return useI18n.getState().t("ui.unknown", "Unknown"); },
  owner: "Owner",
  get member() { return useI18n.getState().t("profile.member", "Member"); },
};

export function adminLabel(value: unknown, fallback = "-"): string {
  if (value === null || value === undefined || value === "") return fallback;
  const raw = String(value).trim();
  if (!raw) return fallback;
  const known = KNOWN_LABELS[raw.toLowerCase()];
  if (known) return known;
  // Unknown enum: "some_new_status" -> "Some new status", never the raw key.
  const words = raw.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function accountStatusLabel(user: {
  isDeleted?: boolean;
  isBanned?: boolean;
  bannedUntil?: string | Date | null;
  deactivatedAt?: string | Date | null;
}): string {
  if (user.isDeleted) return useI18n.getState().t("ui.deleted", "Deleted");
  if (user.isBanned && user.bannedUntil && new Date(user.bannedUntil).getTime() > Date.now()) {
    return "Temporarily restricted";
  }
  if (user.isBanned) return "Banned";
  if (user.deactivatedAt) return "Deactivated";
  return useI18n.getState().t("settings.activeStatus", "Active");
}

export function postStatusLabel(post: {
  isDeleted?: boolean;
  moderationHiddenAt?: string | Date | null;
  isArchived?: boolean;
  distributionLimited?: boolean;
  isPublished?: boolean;
  scheduledAt?: string | Date | null;
}): string {
  if (post.isDeleted) return useI18n.getState().t("ui.deleted", "Deleted");
  if (post.moderationHiddenAt) return "Taken down";
  if (post.isArchived) return useI18n.getState().t("ui.archived", "Archived");
  if (post.scheduledAt && new Date(post.scheduledAt).getTime() > Date.now()) return "Scheduled";
  if (!post.isPublished) return useI18n.getState().t("write.draft", "Draft");
  if (post.distributionLimited) return "Published · distribution limited";
  return useI18n.getState().t("library.publishedOn", "Published");
}
