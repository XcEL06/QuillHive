import { db } from "@workspace/db";
import {
  groupsTable,
  groupMembersTable,
  groupPinnedPostsTable,
  groupPostDetailsTable,
} from "@workspace/db/schema";
import { and, eq, inArray } from "drizzle-orm";

/**
 * Batched group card payload for post surfaces (feed / search / explore /
 * trending / profile). One constant set of queries per page — groups,
 * group-post details, pinned ids, author memberships, viewer
 * memberships — never one query per post.
 *
 * Privacy is re-checked here as defence in depth: a private/secret
 * group's metadata is only attached for its members (and creator), even
 * if a caller forgot to filter the post itself.
 */

export type GroupRoleValue = "owner" | "admin" | "moderator" | "member";

export function normalizeGroupRole(role: unknown): GroupRoleValue {
  return role === "owner" || role === "admin" || role === "moderator" ? role : "member";
}

/** Plain privacy semantics: private (or legacy secret) = members only. */
export function isPrivateGroup(group: { privacy?: string | null; type?: string | null }): boolean {
  return group.privacy === "private" || group.type === "secret";
}

export function canViewGroupMetadata(
  group: { privacy?: string | null; type?: string | null; isArchived?: boolean | null; creatorId?: number | null },
  viewer: { isMember: boolean; isCreator: boolean; isSuperAdmin?: boolean },
): boolean {
  if (viewer.isSuperAdmin || viewer.isCreator || viewer.isMember) return true;
  if (group.isArchived) return false;
  return !isPrivateGroup(group);
}

export interface GroupCard {
  id: number;
  name: string;
  slug: string;
  avatarUrl: string | null;
  privacy: string;
  isMember: boolean;
}

export function shapeGroupCard(
  group: { id: number; name: string; slug: string; avatarUrl?: string | null; iconImage?: string | null; privacy: string },
  isMember: boolean,
): GroupCard {
  return {
    id: group.id,
    name: group.name,
    slug: group.slug,
    avatarUrl: group.avatarUrl ?? group.iconImage ?? null,
    privacy: group.privacy,
    isMember,
  };
}

export interface GroupPollPayload {
  options: string[];
  endsAt: string | null;
  allowMultiple: boolean;
  voteCounts: number[];
  totalVotes: number;
  myVotes: number[];
}

export function shapeGroupPoll(
  poll: { options: string[]; endsAt: string | null; allowMultiple: boolean; votes?: Record<string, number[]> } | null | undefined,
  viewerId: number | null,
): GroupPollPayload | null {
  if (!poll || !Array.isArray(poll.options)) return null;
  const votes = poll.votes ?? {};
  const voteCounts = poll.options.map((_, i) => (Array.isArray(votes[String(i)]) ? votes[String(i)].length : 0));
  return {
    options: poll.options,
    endsAt: poll.endsAt ?? null,
    allowMultiple: Boolean(poll.allowMultiple),
    voteCounts,
    totalVotes: voteCounts.reduce((a, b) => a + b, 0),
    myVotes: viewerId
      ? poll.options.map((_, i) => (votes[String(i)]?.includes(viewerId) ? i : -1)).filter((i) => i >= 0)
      : [],
  };
}

export interface GroupPostCard {
  type: string;
  pinned: boolean;
  isAnnouncement: boolean;
  authorRole: GroupRoleValue | null;
  commentsEnabled: boolean;
  poll: GroupPollPayload | null;
  question: { isAnswered: boolean; bestAnswerId: number | null } | null;
  opportunity: { id: number | null; title: string; budget: number | null; currency: string | null; type: string } | null;
}

export function shapeGroupPostCard(
  details: {
    type: string;
    isPinned?: boolean | null;
    isAnnouncement?: boolean | null;
    commentsEnabled?: boolean | null;
    poll?: any;
    question?: any;
    opportunityId?: number | null;
    opportunitySnapshot?: any;
  } | null | undefined,
  opts: { pinned?: boolean; authorRole?: string | null; viewerId: number | null },
): GroupPostCard | null {
  if (!details) return null;
  const snap = details.opportunitySnapshot ?? null;
  return {
    type: details.type,
    pinned: Boolean(opts.pinned || details.isPinned),
    isAnnouncement: Boolean(details.isAnnouncement || details.type === "announcement"),
    authorRole: opts.authorRole == null ? null : normalizeGroupRole(opts.authorRole),
    commentsEnabled: details.commentsEnabled !== false,
    poll: shapeGroupPoll(details.poll, opts.viewerId),
    question: details.question
      ? { isAnswered: Boolean(details.question.isAnswered), bestAnswerId: details.question.bestAnswerId ?? null }
      : null,
    opportunity: snap
      ? { id: details.opportunityId ?? null, title: snap.title, budget: snap.budget ?? null, currency: snap.currency ?? null, type: snap.type }
      : null,
  };
}

/**
 * Attach `group`, `groupPost` and legacy `authorGroupRole` to a page of
 * posts (mutates copies via map; returns new array). Posts without a
 * group get group/groupPost = null so clients can rely on the keys.
 */
export async function attachGroupCards<T extends Record<string, any>>(
  posts: T[],
  viewerId: number | null,
): Promise<Array<T & { group: GroupCard | null; groupPost: GroupPostCard | null; authorGroupRole: GroupRoleValue | null }>> {
  const groupIds = [...new Set(posts.map((p) => p.groupId).filter((id) => Number.isInteger(id) && id > 0))] as number[];
  if (groupIds.length === 0) {
    return posts.map((p) => ({ ...p, group: null, groupPost: null, authorGroupRole: null }));
  }
  const postIds = posts.filter((p) => p.groupId).map((p) => p.id);
  const authorIds = [...new Set(posts.filter((p) => p.groupId).map((p) => p.authorId))];

  const [groupRows, detailRows, pinnedRows, authorMemberships, viewerMemberships] = await Promise.all([
    db.select({
      id: groupsTable.id, name: groupsTable.name, slug: groupsTable.slug,
      avatarUrl: groupsTable.avatarUrl, iconImage: groupsTable.iconImage,
      privacy: groupsTable.privacy, type: groupsTable.type,
      isArchived: groupsTable.isArchived, isDeleted: groupsTable.isDeleted,
      creatorId: groupsTable.creatorId,
    }).from(groupsTable).where(inArray(groupsTable.id, groupIds)),
    db.select().from(groupPostDetailsTable).where(inArray(groupPostDetailsTable.postId, postIds)),
    db.select({ postId: groupPinnedPostsTable.postId }).from(groupPinnedPostsTable)
      .where(inArray(groupPinnedPostsTable.postId, postIds)),
    authorIds.length
      ? db.select({ groupId: groupMembersTable.groupId, userId: groupMembersTable.userId, role: groupMembersTable.role })
          .from(groupMembersTable)
          .where(and(
            inArray(groupMembersTable.groupId, groupIds),
            inArray(groupMembersTable.userId, authorIds),
            inArray(groupMembersTable.status, ["active", "muted"]),
          ))
      : Promise.resolve([] as Array<{ groupId: number; userId: number; role: string }>),
    viewerId
      ? db.select({ groupId: groupMembersTable.groupId, role: groupMembersTable.role })
          .from(groupMembersTable)
          .where(and(
            inArray(groupMembersTable.groupId, groupIds),
            eq(groupMembersTable.userId, viewerId),
            inArray(groupMembersTable.status, ["active", "muted"]),
          ))
      : Promise.resolve([] as Array<{ groupId: number; role: string }>),
  ]);

  const groupById = new Map(groupRows.map((g) => [g.id, g]));
  const detailsByPost = new Map(detailRows.map((d) => [d.postId, d]));
  const pinnedPostIds = new Set(pinnedRows.map((r) => r.postId));
  const authorRoleByKey = new Map(authorMemberships.map((m) => [`${m.groupId}:${m.userId}`, m.role]));
  const viewerGroupIds = new Set(viewerMemberships.map((m) => m.groupId));

  return posts.map((post) => {
    if (!post.groupId) return { ...post, group: null, groupPost: null, authorGroupRole: null };
    const group = groupById.get(post.groupId);
    if (!group || group.isDeleted) return { ...post, group: null, groupPost: null, authorGroupRole: null };
    const isMember = viewerGroupIds.has(group.id) || group.creatorId === viewerId;
    if (!canViewGroupMetadata(group, { isMember, isCreator: group.creatorId === viewerId })) {
      return { ...post, group: null, groupPost: null, authorGroupRole: null };
    }
    const authorRole = group.creatorId === post.authorId
      ? "owner"
      : authorRoleByKey.get(`${group.id}:${post.authorId}`) ?? null;
    const groupPost = shapeGroupPostCard(detailsByPost.get(post.id), {
      pinned: pinnedPostIds.has(post.id),
      authorRole,
      viewerId,
    });
    return {
      ...post,
      group: shapeGroupCard(group, isMember),
      groupPost,
      authorGroupRole: groupPost?.authorRole ?? (authorRole == null ? null : normalizeGroupRole(authorRole)),
    };
  });
}

// ── Slug rules ──────────────────────────────────────────────────────────────

export const RESERVED_GROUP_SLUGS = new Set([
  "admin", "api", "new", "create", "edit", "settings", "members", "join",
  "invite", "invites", "search", "suggested", "discover", "explore",
  "trending", "groups", "group", "g", "me", "my", "official", "quillhive",
  "support", "help", "about", "login", "signup", "notifications", "feed",
  "home", "workspace", "library", "series", "chains", "post", "posts",
  "profile", "user", "users", "u", "moderator", "moderators", "owner",
]);

export function validateGroupSlug(raw: unknown): { ok: true; slug: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Slug must be text" };
  const slug = raw.trim().toLowerCase();
  if (slug.length < 3 || slug.length > 64) return { ok: false, error: "Slug must be 3 to 64 characters" };
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    return { ok: false, error: "Slug can only use lowercase letters, numbers and single hyphens" };
  }
  if (/^\d+$/.test(slug)) return { ok: false, error: "Slug cannot be only numbers" };
  if (RESERVED_GROUP_SLUGS.has(slug)) return { ok: false, error: "That slug is reserved" };
  return { ok: true, slug };
}

// ── Notification prefs / warn ladder (pure) ─────────────────────────────────

export interface GroupNotificationPrefs { muted: boolean; announcements: boolean; digest: boolean }

export const DEFAULT_GROUP_NOTIFICATION_PREFS: GroupNotificationPrefs = {
  muted: false, announcements: true, digest: true,
};

export function resolveGroupNotificationPrefs(row: Partial<GroupNotificationPrefs> | null | undefined): GroupNotificationPrefs {
  return {
    muted: row?.muted === true,
    announcements: row?.announcements !== false,
    digest: row?.digest !== false,
  };
}

/** Muted suppresses both; per-kind toggles suppress their own kind. */
export function groupNotificationAllowed(
  prefs: GroupNotificationPrefs,
  type: string,
): boolean {
  if (type === "group_announcement") return !prefs.muted && prefs.announcements;
  if (type === "group_digest") return !prefs.muted && prefs.digest;
  return true;
}

/** Ladder suggestion only — a human moderator still chooses the action. */
export function warnLadderNextAction(warningCount: number): "warn" | "mute" | "ban" {
  if (warningCount >= 3) return "ban";
  if (warningCount === 2) return "mute";
  return "warn";
}
