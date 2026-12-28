import { createHash } from "node:crypto";

/**
 * Pure guard helpers for group privacy, membership transitions and
 * ownership succession. Kept side-effect free so the rules are unit
 * tested without a database.
 */

// Higher rank = more private. Loosening (rank decrease) on either axis
// exposes existing members/posts to a wider audience, so it requires a
// super admin no matter which field the client sends.
const PRIVACY_RANK: Record<string, number> = { open: 0, public: 1, private: 2 };
const TYPE_RANK: Record<string, number> = { public: 0, private: 1, secret: 2 };

export function isGroupVisibilityLoosening(
  current: { privacy: string; type: string },
  next: { privacy?: string; type?: string },
): boolean {
  if (next.privacy !== undefined) {
    const from = PRIVACY_RANK[current.privacy];
    const to = PRIVACY_RANK[next.privacy];
    if (from !== undefined && to !== undefined && to < from) return true;
  }
  if (next.type !== undefined) {
    const from = TYPE_RANK[current.type];
    const to = TYPE_RANK[next.type];
    if (from !== undefined && to !== undefined && to < from) return true;
  }
  return false;
}

/**
 * The member-status endpoint only mutes/unmutes people who are already
 * in. It must never activate a pending join request, an invited
 * (not-yet-consented) member, or a banned member — those transitions
 * have their own consent/review paths.
 */
export function canTransitionMemberStatus(currentStatus: string, nextStatus: string): boolean {
  if (nextStatus !== "active" && nextStatus !== "muted") return false;
  return currentStatus === "active" || currentStatus === "muted";
}

export interface SuccessorCandidate {
  userId: number;
  role: string;
  status: string;
  joinedAt: Date | string | null;
}

const SUCCESSOR_ROLE_RANK: Record<string, number> = { admin: 0, moderator: 1, member: 2 };

/**
 * Pick who inherits a group when the owner leaves: the longest-serving
 * active admin, else moderator, else member. Returns null when nobody
 * eligible remains (the owner must then archive/delete explicitly
 * instead of stranding the group ownerless).
 */
export function pickOwnerSuccessor(
  members: SuccessorCandidate[],
  excludeUserId: number,
): number | null {
  const eligible = members
    .filter((m) => m.userId !== excludeUserId && (m.status === "active" || m.status === "muted"))
    .sort((a, b) => {
      const roleDiff = (SUCCESSOR_ROLE_RANK[a.role] ?? 3) - (SUCCESSOR_ROLE_RANK[b.role] ?? 3);
      if (roleDiff !== 0) return roleDiff;
      const aTime = a.joinedAt ? new Date(a.joinedAt).getTime() : Number.MAX_SAFE_INTEGER;
      const bTime = b.joinedAt ? new Date(b.joinedAt).getTime() : Number.MAX_SAFE_INTEGER;
      if (aTime !== bTime) return aTime - bTime;
      return a.userId - b.userId;
    });
  return eligible[0]?.userId ?? null;
}

/**
 * Group invite links are bearer tokens: only their SHA-256 hash is
 * stored, so a database leak does not hand out working invite links.
 * The raw code is returned to the creator exactly once.
 */
export function hashGroupInviteCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/**
 * Lookup candidates for an invite code: the hash (all new invites) and
 * the raw code (invites created before hashing, still within their
 * short expiry). New rows are only ever written hashed.
 */
export function groupInviteCodeCandidates(code: string): string[] {
  return [hashGroupInviteCode(code), code];
}

/** Activity actions that reveal moderation/enforcement details. */
const MODERATION_ACTIVITY_ACTIONS = new Set([
  "member_muted",
  "member_warned",
  "group_slug_changed",
  "member_unmuted",
  "member_banned",
  "member_removed",
  "member_role_changed",
  "post_reported",
  "report_dismiss",
  "report_remove_post",
  "report_escalate",
  "post_archived",
  "post_restored",
  "post_pending",
  "post_approved",
  "post_rejected",
  "join_request_created",
  "join_request_approved",
  "join_request_denied",
  "join_request_reject",
  "join_request_block",
  "join_request_cancelled",
  "reputation_join_review_requested",
  "invite_join_review_requested",
  "invite_link_created",
  "member_unbanned",
  "member_invited",
  "invite_declined",
  "post_removed",
  "group_deleted",
  "ownership_transferred",
]);

export function isModerationActivity(action: string): boolean {
  return MODERATION_ACTIVITY_ACTIONS.has(action);
}

/**
 * Reporting requires being able to see the post: a published post in a
 * group the viewer can read (open/public), or membership of a
 * private/secret group. Otherwise the report endpoint becomes an
 * oracle/escalation lever against content the reporter cannot view.
 */
export function canReportGroupPost(input: {
  privacy: string;
  type: string;
  isMember: boolean;
  isSuperAdmin: boolean;
  postPublished: boolean;
}): boolean {
  if (!input.postPublished) return input.isMember || input.isSuperAdmin;
  if (input.privacy === "private" || input.type === "secret") {
    return input.isMember || input.isSuperAdmin;
  }
  return true;
}
