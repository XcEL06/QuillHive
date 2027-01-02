import { Router, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import { db } from "@workspace/db";
import {
  adminLogsTable,
  groupsTable,
  groupMembersTable,
  groupJoinRequestsTable,
  groupInvitesTable,
  groupBansTable,
  groupPinnedPostsTable,
  groupPostDetailsTable,
  groupActivityLogsTable,
  groupNotificationPrefsTable,
  groupSlugHistoryTable,
  groupMemberWarningsTable,
  postsTable,
  userTrustScoresTable,
  usersTable,
  reportsTable,
} from "@workspace/db/schema";
import { and, desc, eq, gt, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { optionalAuth, requireAuth, requireSuperAdmin } from "../../middleware/admin";
import { enrichPosts } from "../profiles/profile.service";
import { softRemoveGroupPosts } from "./groupPostRemoval";
import {
  canTransitionMemberStatus,
  groupInviteCodeCandidates,
  hashGroupInviteCode,
  isGroupVisibilityLoosening,
  isModerationActivity,
} from "./groupGuards";
import { parsePagination } from "../../lib/pagination";
import { sanitizedPostFields } from "../../lib/sanitize";
import { rateLimit } from "../../middleware/rateLimit";
import { isBlockedBetween } from "../safety/blocks.service";
import { loadCurrentUser } from "../../lib/auth-types";
import {
  canManageGroupSettings,
  canManageMemberRole,
  canRestrictGroupMember,
  type GroupRole,
} from "./groupPermissions";
import { assessGroupReputation } from "./groupReputation";
import { resolveTrustBadges } from "../trust/trustVisibility";
import { isValidMediaUrl } from "../uploads/upload.logic";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { requiresManualJoinReview } from "./groupPermissions";
import {
  normalizeGroupRole, resolveGroupNotificationPrefs, validateGroupSlug, warnLadderNextAction,
} from "./groupCard";
import { likeContainsPattern } from "../../lib/likeEscape";

interface AuthedRequest extends Request {
  currentUser: { id: number };
}

export const groupAdminRouter = Router();

// Same canonical resolution as the main groups router: id, publicId,
// current slug and old slugs all reach the same group.
groupAdminRouter.param("id", async (req, res, next, id: string) => {
  if (/^\d+$/.test(id)) return next();
  try {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const [group] = await db.select({ id: groupsTable.id }).from(groupsTable)
      .where(isUuid ? eq(groupsTable.publicId, id) : eq(groupsTable.slug, id.toLowerCase()));
    if (group) { req.params.id = String(group.id); return next(); }
    if (!isUuid) {
      const [historical] = await db.select({ groupId: groupSlugHistoryTable.groupId })
        .from(groupSlugHistoryTable).where(eq(groupSlugHistoryTable.slug, id.toLowerCase()));
      if (historical) { req.params.id = String(historical.groupId); return next(); }
    }
    return res.status(404).json({ error: "Group not found" });
  } catch (error) {
    return next(error);
  }
});

const ALLOWED_ROLES: GroupRole[] = ["member", "moderator", "admin"];

async function getActorRole(groupId: number, userId: number): Promise<GroupRole | null> {
  const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (group?.creatorId === userId) return "owner";
  const [member] = await db
    .select({ role: groupMembersTable.role, status: groupMembersTable.status })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, userId)));
  if (!member || member.status !== "active") return null;
  return normalizeGroupRole(member.role);
}

async function checkGroupReadAccess(groupId: number, viewerId: number | null, isSuperAdmin = false): Promise<"missing" | "forbidden" | null> {
  const [group] = await db.select({
    privacy: groupsTable.privacy,
    type: groupsTable.type,
    isArchived: groupsTable.isArchived,
    isDeleted: groupsTable.isDeleted,
    creatorId: groupsTable.creatorId,
  }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return "missing";
  if (isSuperAdmin || group.creatorId === viewerId) return null;
  const restricted = group.privacy === "private" || group.type === "secret" || group.isArchived;
  if (restricted) {
    if (!viewerId) return "forbidden";
    const [membership] = await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
    if (!membership || !["active", "muted"].includes(membership.status)) return "forbidden";
  }
  return null;
}

const groupInviteLimit = rateLimit({ windowMs: 60 * 60_000, max: 30, prefix: "group-invite" });
const groupInviteAcceptLimit = rateLimit({ windowMs: 15 * 60_000, max: 20, prefix: "group-invite-accept" });

function canModerate(role: GroupRole | null): boolean {
  return role === "owner" || role === "admin" || role === "moderator";
}

groupAdminRouter.get("/:id/pinned", optionalAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const access = await checkGroupReadAccess(groupId, viewerId, viewer?.role === "super_admin");
  if (access === "missing") return res.status(404).json({ error: "Group not found" });
  if (access === "forbidden") return res.status(403).json({ error: "Forbidden" });
  const pinned = await db
    .select({ post: postsTable, pinnedAt: groupPinnedPostsTable.pinnedAt })
    .from(groupPinnedPostsTable)
    .innerJoin(postsTable, eq(postsTable.id, groupPinnedPostsTable.postId))
    .where(and(
      eq(groupPinnedPostsTable.groupId, groupId),
      eq(postsTable.isPublished, true),
      eq(postsTable.isDeleted, false),
      eq(postsTable.isArchived, false),
      isNull(postsTable.moderationHiddenAt),
    ))
    .orderBy(desc(groupPinnedPostsTable.pinnedAt))
    .limit(3);
  const authorIds = [...new Set(pinned.map(({ post }) => post.authorId))];
  const authorMemberships = authorIds.length > 0
    ? await db.select({ userId: groupMembersTable.userId, role: groupMembersTable.role })
      .from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, groupId), inArray(groupMembersTable.userId, authorIds), inArray(groupMembersTable.status, ["active", "muted"])))
    : [];
  const authorRoles = new Map(authorMemberships.map(member => [member.userId, member.role]));
  const enrichedPinned = await enrichPosts(pinned.map(({ post }) => post), viewerId);
  const enriched = pinned.map(({ post }, index) => ({
    ...enrichedPinned[index],
    authorGroupRole: authorRoles.get(post.authorId) ?? null,
  }));
  return res.json({ pinned: enriched });
});

groupAdminRouter.post("/:id/posts/:postId/pin", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  if (!Number.isFinite(groupId) || !Number.isFinite(postId)) return res.status(400).json({ error: "Invalid id" });
  const role = await getActorRole(groupId, userId);
  if (!canModerate(role)) return res.status(403).json({ error: "Forbidden" });
  const [post] = await db.select({ id: postsTable.id }).from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Post not in this group" });
  await db
    .insert(groupPinnedPostsTable)
    .values({ groupId, postId, pinnedBy: userId })
    .onConflictDoNothing();
  await db.update(groupPostDetailsTable).set({ isPinned: true })
    .where(and(eq(groupPostDetailsTable.postId, postId), eq(groupPostDetailsTable.groupId, groupId)));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: userId, action: "post_pinned", details: { postId } });
  return res.json({ ok: true });
});

groupAdminRouter.delete("/:id/posts/:postId/pin", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  if (!Number.isFinite(groupId) || !Number.isFinite(postId)) return res.status(400).json({ error: "Invalid id" });
  const role = await getActorRole(groupId, userId);
  if (!canModerate(role)) return res.status(403).json({ error: "Forbidden" });
  await db
    .delete(groupPinnedPostsTable)
    .where(and(eq(groupPinnedPostsTable.groupId, groupId), eq(groupPinnedPostsTable.postId, postId)));
  await db.update(groupPostDetailsTable).set({ isPinned: false })
    .where(and(eq(groupPostDetailsTable.postId, postId), eq(groupPostDetailsTable.groupId, groupId)));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: userId, action: "post_unpinned", details: { postId } });
  return res.json({ ok: true });
});

groupAdminRouter.get("/:id/members", optionalAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const access = await checkGroupReadAccess(groupId, viewerId, viewer?.role === "super_admin");
  if (access === "missing") return res.status(404).json({ error: "Group not found" });
  if (access === "forbidden") return res.status(403).json({ error: "Forbidden" });
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 });
  const viewerRole = viewerId ? await getActorRole(groupId, viewerId) : null;
  const canSeeModeration = canModerate(viewerRole) || viewer?.role === "super_admin";
  // Public/non-moderator view: current members only, with no
  // moderation state (pending/banned/muted-until) exposed. AI members
  // are identified as AI.
  const statusCondition = canSeeModeration
    ? inArray(groupMembersTable.status, ["active", "muted", "pending", "banned", "invited"])
    : inArray(groupMembersTable.status, ["active", "muted"]);
  const memberSearch = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
  const memberSearchCondition = memberSearch
    ? or(ilike(usersTable.username, likeContainsPattern(memberSearch)), ilike(usersTable.displayName, likeContainsPattern(memberSearch)))!
    : sql`TRUE`;
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(groupMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, groupMembersTable.userId))
    .where(and(eq(groupMembersTable.groupId, groupId), statusCondition, memberSearchCondition));
  const members = await db
    .select({
      id: groupMembersTable.id,
      userId: groupMembersTable.userId,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi,
      role: groupMembersTable.role,
      joinedAt: groupMembersTable.joinedAt,
      status: groupMembersTable.status,
      mutedUntil: groupMembersTable.mutedUntil,
      trustScoreAtJoin: groupMembersTable.trustScoreAtJoin,
      trustScore: userTrustScoresTable.uti,
    })
    .from(groupMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, groupMembersTable.userId))
    .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, groupMembersTable.userId))
    .where(and(eq(groupMembersTable.groupId, groupId), statusCondition, memberSearchCondition))
    .orderBy(desc(groupMembersTable.joinedAt))
    .limit(limit)
    .offset(offset);
  const badges = await resolveTrustBadges(viewerId, members.map((m) => m.userId));
  return res.json({
    members: members.map((m) => {
      const badge = badges.get(m.userId) ?? null;
      return {
        ...m,
        role: normalizeGroupRole(m.role),
        // Numeric scores (current and at-join snapshot) only when the
        // owner's settings disclose the score itself to this viewer.
        trustScore: badge?.uti ?? null,
        trustScoreAtJoin: badge?.uti != null ? m.trustScoreAtJoin : null,
        trustBadge: badge,
        ...(canSeeModeration ? {} : { status: "active", mutedUntil: null }),
      };
    }),
    total: totalRow?.total ?? 0,
    page,
    limit,
  });
});

groupAdminRouter.post("/:id/invite", requireAuth, groupInviteLimit, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.body?.userId);
  const inviterId = (req as AuthedRequest).currentUser.id;
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid group or user id" });
  }
  if (targetUserId === inviterId) return res.status(400).json({ error: "You cannot invite yourself" });
  const inviterRole = await getActorRole(groupId, inviterId);
  if (!inviterRole) return res.status(403).json({ error: "Join this group before inviting someone" });
  const [group] = await db.select({
    privacy: groupsTable.privacy,
    name: groupsTable.name,
    isArchived: groupsTable.isArchived,
    isDeleted: groupsTable.isDeleted,
  }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if (group.isArchived) return res.status(403).json({ error: "This group is archived and no longer accepts members" });
  if (group.privacy === "private") return res.status(400).json({ error: "Private groups require an invite link that the recipient accepts" });
  const [target] = await db.select({ id: usersTable.id, isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned })
    .from(usersTable).where(eq(usersTable.id, targetUserId));
  if (!target || target.isDeleted) return res.status(404).json({ error: "User not found" });
  if (target.isBanned) return res.status(409).json({ error: "This user cannot join groups right now" });
  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, targetUserId)));
  if (ban) return res.status(403).json({ error: "This user is banned from the group" });
  if (await isBlockedBetween(inviterId, targetUserId)) {
    return res.status(403).json({ error: "You cannot invite this user" });
  }
  const [existing] = await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (existing && ["active", "muted"].includes(existing.status)) return res.status(409).json({ error: "This user is already a member" });
  if (existing?.status === "invited") return res.status(409).json({ error: "This user already has a pending invitation" });
  if (existing?.status === "banned") return res.status(403).json({ error: "This user is banned from the group" });
  if (existing?.status === "pending" && inviterRole !== "owner" && inviterRole !== "admin") {
    return res.status(409).json({ error: "This user already asked to join; a group admin can approve the request" });
  }

  // Consent: an invite never force-adds anyone. The target gets an
  // "invited" membership they accept (POST /:id/invite/accept or the
  // join toggle) or decline. The one exception is a target who
  // already asked to join (pending request = their consent) being
  // approved here by an owner/admin.
  const approvingRequest = existing?.status === "pending";
  const [trust] = await db.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable)
    .where(eq(userTrustScoresTable.userId, targetUserId));
  await db.transaction(async (tx) => {
    await tx.insert(groupMembersTable).values({
      groupId,
      userId: targetUserId,
      role: "member",
      status: approvingRequest ? "active" : "invited",
      trustScoreAtJoin: trust?.uti ?? null,
    }).onConflictDoUpdate({
      target: [groupMembersTable.groupId, groupMembersTable.userId],
      set: { status: approvingRequest ? "active" : "invited", mutedUntil: null, role: "member", trustScoreAtJoin: trust?.uti ?? null },
      setWhere: sql`${groupMembersTable.status} IN ('left', 'pending')`,
    });
    if (approvingRequest) {
      await tx.update(groupJoinRequestsTable).set({ status: "approved", reviewedBy: inviterId, reviewedAt: new Date() })
        .where(and(eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.userId, targetUserId), eq(groupJoinRequestsTable.status, "pending")));
    }
    await tx.insert(groupActivityLogsTable).values({
      groupId, actorId: inviterId,
      action: approvingRequest ? "join_request_approved" : "member_invited",
      details: { userId: targetUserId },
    });
  });
  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: targetUserId,
    actorId: inviterId,
    type: "group_invite",
    title: approvingRequest ? "Join request approved" : "Group invitation",
    message: approvingRequest
      ? `Your request to join ${group.name} was approved.`
      : `invited you to join ${group.name}. Accept the invitation to become a member.`,
    url: `/g/${groupId}`,
    groupId,
  });
  return res.status(201).json({ ok: true, status: approvingRequest ? "active" : "invited" });
});

groupAdminRouter.post("/:id/invite/decline", requireAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  const userId = (req as AuthedRequest).currentUser.id;
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid group id" });
  const [declined] = await db.update(groupMembersTable).set({ status: "left", mutedUntil: null })
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, userId), eq(groupMembersTable.status, "invited")))
    .returning({ id: groupMembersTable.id });
  if (!declined) return res.status(404).json({ error: "No pending invitation for this group" });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: userId, action: "invite_declined", details: {} });
  return res.json({ ok: true, status: "declined" });
});

groupAdminRouter.patch("/:id/members/:userId", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.params.userId);
  if (!Number.isFinite(groupId) || !Number.isFinite(targetUserId)) return res.status(400).json({ error: "Invalid id" });
  const role = req.body?.role as string | undefined;
  if (!role || !ALLOWED_ROLES.includes(role as GroupRole)) {
    return res.status(400).json({ error: "Invalid role" });
  }
  const actorRole = await getActorRole(groupId, actorId);
  const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group) return res.status(404).json({ error: "Group not found" });
  const [target] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (!target) return res.status(404).json({ error: "Member not found" });
  if (target.status !== "active") return res.status(409).json({ error: "Only active members can be assigned group roles" });
  if (group.creatorId === targetUserId || !canManageMemberRole(actorRole, target.role as GroupRole, role as Exclude<GroupRole, "owner">)) {
    return res.status(403).json({ error: "You cannot assign that role to this member" });
  }
  const [updated] = await db
    .update(groupMembersTable)
    .set({ role })
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)))
    .returning();
  if (!updated) return res.status(404).json({ error: "Member not found" });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "member_role_changed", details: { userId: targetUserId, role } });
  return res.json({ ok: true, member: updated });
});

groupAdminRouter.patch("/:id/settings", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isFinite(groupId)) return res.status(400).json({ error: "Invalid id" });
  const actorRole = await getActorRole(groupId, actorId);
  const settingsViewer = await loadCurrentUser(req);
  const isSuperAdmin = settingsViewer?.role === "super_admin";
  if (!canManageGroupSettings(actorRole) && !isSuperAdmin) return res.status(403).json({ error: "Only group admins can update settings" });
  const {
    name, description, privacy, type, rules, coverUrl, coverImage, avatarUrl, iconImage, iconUrl,
    category, tags, isAnnouncementOnly, requireApprovalFirstThree, requireApprovalAll,
    announcementPolicy, minJoinReputation, minPostReputation, minReviewBypassReputation, slug,
  } = req.body ?? {};
  if (actorRole !== "owner" && !isSuperAdmin && (privacy !== undefined || type !== undefined || announcementPolicy !== undefined)) {
    return res.status(403).json({ error: "Only the group owner can change privacy, group type, or announcement authority" });
  }
  const normalizedPrivacy = privacy ?? (type === undefined ? undefined : type === "public" ? "open" : type === "private" ? "public" : "private");
  const validPrivacy = normalizedPrivacy === undefined || ["open", "public", "private"].includes(normalizedPrivacy);
  if (!validPrivacy) return res.status(400).json({ error: "Privacy must be open, public, or private" });
  if (type !== undefined && !["public", "private", "secret"].includes(type)) return res.status(400).json({ error: "Invalid group type" });
  const normalizedType = type === "secret" ? "private" : type;
  const [currentGroup] = await db.select({ type: groupsTable.type, privacy: groupsTable.privacy, isDeleted: groupsTable.isDeleted, slug: groupsTable.slug })
    .from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!currentGroup || currentGroup.isDeleted) return res.status(404).json({ error: "Group not found" });
  // Any loosening of visibility, via privacy OR type, in any
  // combination, requires a super admin. Guarding only the type
  // field let an owner flip privacy private->open and expose a
  // private group while type stayed private.
  if (isGroupVisibilityLoosening(currentGroup, { privacy: normalizedPrivacy, type: normalizedType })) {
    if (!isSuperAdmin) {
      return res.status(403).json({ error: "Only the QuillHive team can make a private group more public" });
    }
  }
  if (typeof name === "string" && (!name.trim() || name.trim().length > 80)) return res.status(400).json({ error: "Group name must be 1 to 80 characters" });
  if (typeof description === "string" && description.trim().length > 280) return res.status(400).json({ error: "Description must be 280 characters or fewer" });
  const normalizedRules = Array.isArray(rules) ? rules.map((rule: unknown) => String(rule).trim()).filter(Boolean)
    : typeof rules === "string" ? rules.split("\n").map((rule: string) => rule.trim()).filter(Boolean) : undefined;
  if (normalizedRules && (normalizedRules.length > 5 || normalizedRules.some((rule: string) => rule.length > 240))) {
    return res.status(400).json({ error: "Groups can have up to 5 rules, each 240 characters or fewer" });
  }
  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = String(name).trim();
  if (description !== undefined) updates.description = String(description).trim() || null;
  if (normalizedType !== undefined) updates.type = normalizedType;
  if (normalizedPrivacy !== undefined) updates.privacy = normalizedPrivacy;
  if (normalizedRules !== undefined) updates.rules = normalizedRules;
  if (coverUrl !== undefined || coverImage !== undefined) {
    updates.coverUrl = coverUrl ?? coverImage ?? null;
    updates.coverImage = coverImage ?? coverUrl ?? null;
  }
  // The web settings form sends the uploaded icon as iconUrl; without this
  // alias the upload succeeded but the icon was silently never saved.
  const resolvedIcon = iconImage ?? iconUrl ?? avatarUrl;
  if (resolvedIcon !== undefined) {
    updates.avatarUrl = resolvedIcon || null;
    updates.iconImage = resolvedIcon || null;
  }
  for (const value of [updates.coverUrl, updates.avatarUrl]) {
    if (typeof value === "string" && value && !isValidMediaUrl(value)) {
      return res.status(400).json({ error: "Group images must be uploaded file URLs or http(s) URLs" });
    }
  }
  const mediaOwnership = await assertOwnedMediaUrls(actorId, [
    typeof updates.coverUrl === "string" ? updates.coverUrl : null,
    typeof updates.avatarUrl === "string" ? updates.avatarUrl : null,
  ]);
  if (!mediaOwnership.ok) return res.status(mediaOwnership.status).json({ error: mediaOwnership.error });
  if (category !== undefined) updates.category = String(category).trim().slice(0, 80) || "general";
  if (tags !== undefined) {
    if (!Array.isArray(tags)) return res.status(400).json({ error: "Tags must be a list" });
    updates.tags = tags.filter((tag: unknown): tag is string => typeof tag === "string").map((tag: string) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, 20);
  }
  if (isAnnouncementOnly !== undefined) {
    if (typeof isAnnouncementOnly !== "boolean") return res.status(400).json({ error: "isAnnouncementOnly must be a boolean" });
    updates.isAnnouncementOnly = isAnnouncementOnly;
  }
  if (requireApprovalFirstThree !== undefined) {
    if (typeof requireApprovalFirstThree !== "boolean") return res.status(400).json({ error: "requireApprovalFirstThree must be a boolean" });
    updates.requireApprovalFirstThree = requireApprovalFirstThree;
  }
  if (requireApprovalAll !== undefined) {
    if (typeof requireApprovalAll !== "boolean") return res.status(400).json({ error: "requireApprovalAll must be a boolean" });
    updates.requireApprovalAll = requireApprovalAll;
  }
  if (announcementPolicy !== undefined) {
    if (announcementPolicy !== "owner" && announcementPolicy !== "admins") return res.status(400).json({ error: "announcementPolicy must be owner or admins" });
    updates.announcementPolicy = announcementPolicy;
  }
  for (const [field, value] of [
    ["minJoinReputation", minJoinReputation],
    ["minPostReputation", minPostReputation],
    ["minReviewBypassReputation", minReviewBypassReputation],
  ] as const) {
    if (value !== undefined) {
      if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)) {
        return res.status(400).json({ error: `${field} must be a number from 0 to 100 or null` });
      }
      updates[field] = value;
    }
  }
  // Editable clean slug (owner/admin via canManageGroupSettings above):
  // validated, reserved words refused, unique across current + old
  // slugs of other groups. The old slug is kept in history so existing
  // links keep resolving to this group.
  let slugChange: { from: string; to: string } | null = null;
  if (slug !== undefined) {
    const validated = validateGroupSlug(slug);
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    if (validated.slug !== currentGroup.slug) {
      const [taken] = await db.select({ id: groupsTable.id }).from(groupsTable)
        .where(and(eq(groupsTable.slug, validated.slug), ne(groupsTable.id, groupId)));
      const [historical] = await db.select({ groupId: groupSlugHistoryTable.groupId })
        .from(groupSlugHistoryTable).where(eq(groupSlugHistoryTable.slug, validated.slug));
      if (taken || (historical && historical.groupId !== groupId)) {
        return res.status(409).json({ error: "That slug is already taken" });
      }
      slugChange = { from: currentGroup.slug, to: validated.slug };
      updates.slug = validated.slug;
    }
  }
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: "No settings provided" });
  try {
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(groupsTable).set(updates).where(eq(groupsTable.id, groupId)).returning();
      if (row && slugChange?.from) {
        await tx.insert(groupSlugHistoryTable)
          .values({ slug: slugChange.from, groupId })
          .onConflictDoNothing();
        await tx.insert(groupActivityLogsTable).values({
          groupId, actorId, action: "group_slug_changed",
          details: { from: slugChange.from, to: slugChange.to },
        });
      }
      return row;
    });
    return updated
      ? res.json({ group: updated, slug: updated.slug, canonicalSlug: updated.slug, canonicalPath: `/g/${updated.slug}` })
      : res.status(404).json({ error: "Group not found" });
  } catch (error: any) {
    if (error?.code === "23505" || error?.cause?.code === "23505") {
      return res.status(409).json({ error: "That slug is already taken" });
    }
    throw error;
  }
});

groupAdminRouter.post("/:id/transfer-ownership", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.body?.userId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid group or user id" });
  }
  if (actorId === targetUserId) return res.status(400).json({ error: "Choose another active member" });

  const transferred = await db.transaction(async tx => {
    const [group] = await tx.select({ creatorId: groupsTable.creatorId })
      .from(groupsTable).where(eq(groupsTable.id, groupId)).for("update");
    if (!group) return "missing" as const;
    if (group.creatorId !== actorId) return "forbidden" as const;
    const [target] = await tx.select({ id: groupMembersTable.id })
      .from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId), eq(groupMembersTable.status, "active")));
    if (!target) return "target_not_active" as const;
    const [targetBan] = await tx.select({ id: groupBansTable.id }).from(groupBansTable)
      .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, targetUserId)));
    if (targetBan) return "target_not_active" as const;
    const [updated] = await tx.update(groupsTable).set({ creatorId: targetUserId })
      .where(and(eq(groupsTable.id, groupId), eq(groupsTable.creatorId, actorId)))
      .returning({ id: groupsTable.id });
    if (!updated) return "forbidden" as const;
    await tx.insert(groupMembersTable).values({
      groupId,
      userId: actorId,
      role: "admin",
      status: "active",
      mutedUntil: null,
    }).onConflictDoUpdate({
      target: [groupMembersTable.groupId, groupMembersTable.userId],
      set: { role: "admin", status: "active", mutedUntil: null },
    });
    await tx.update(groupMembersTable).set({ role: "owner" })
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
    await tx.insert(groupActivityLogsTable).values({
      groupId,
      actorId,
      action: "ownership_transferred",
      details: { previousOwnerId: actorId, newOwnerId: targetUserId },
    });
    return "transferred" as const;
  });
  if (transferred === "missing") return res.status(404).json({ error: "Group not found" });
  if (transferred === "forbidden") return res.status(403).json({ error: "Only the current group owner can transfer ownership" });
  if (transferred === "target_not_active") return res.status(400).json({ error: "Ownership can only be transferred to an active group member" });
  return res.json({ ok: true, ownerId: targetUserId });
});

groupAdminRouter.patch("/:id/features", requireSuperAdmin, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  if (typeof req.body?.eventsEnabled !== "boolean") return res.status(400).json({ error: "eventsEnabled must be a boolean" });
  const updated = await db.transaction(async (tx) => {
    const [group] = await tx.select({ features: groupsTable.features }).from(groupsTable)
      .where(and(eq(groupsTable.id, groupId), eq(groupsTable.isDeleted, false))).for("update");
    if (!group) return null;
    // Merge instead of replacing so other per-group feature keys survive.
    const features = { ...(group.features ?? {}), eventsEnabled: req.body.eventsEnabled };
    const [row] = await tx.update(groupsTable)
      .set({ features })
      .where(eq(groupsTable.id, groupId))
      .returning();
    await tx.insert(adminLogsTable).values({
      adminId: (req as any).currentUser.id, action: "group_features_changed",
      targetType: "group", targetId: groupId,
      details: JSON.stringify({ eventsEnabled: req.body.eventsEnabled }),
    });
    return row;
  });
  return updated ? res.json({ features: updated.features }) : res.status(404).json({ error: "Group not found" });
});

groupAdminRouter.get("/:id/join-requests", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const actorRole = await getActorRole(groupId, actorId);
  if (actorRole !== "owner" && actorRole !== "admin") return res.status(403).json({ error: "Only group admins can view join requests" });
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 });
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(groupJoinRequestsTable)
    .where(and(eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")));
  const requests = await db.select({
    id: groupJoinRequestsTable.id,
    userId: groupJoinRequestsTable.userId,
    createdAt: groupJoinRequestsTable.createdAt,
    screeningAnswers: groupJoinRequestsTable.screeningAnswers,
    reviewReason: groupJoinRequestsTable.reviewReason,
    username: usersTable.username,
    displayName: usersTable.displayName,
    avatarUrl: usersTable.avatarUrl,
    trustScore: userTrustScoresTable.uti,
    joinedAt: usersTable.createdAt,
  }).from(groupJoinRequestsTable)
    .innerJoin(usersTable, eq(usersTable.id, groupJoinRequestsTable.userId))
    .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, groupJoinRequestsTable.userId))
    .where(and(eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")))
    .orderBy(desc(groupJoinRequestsTable.createdAt))
    .limit(limit)
    .offset(offset);
  const badges = await resolveTrustBadges(actorId, requests.map((r) => r.userId));
  return res.json({
    requests: requests.map((r) => {
      const badge = badges.get(r.userId) ?? null;
      return { ...r, trustScore: badge?.uti ?? null, trustBadge: badge };
    }),
    total: totalRow?.total ?? 0,
    page,
    limit,
  });
});

type JoinReviewDecision = "approve" | "deny" | "block";

/**
 * The single join-request review path. Both route shapes
 * (POST .../approve|deny and PATCH ... with a decision) delegate
 * here so ban/block/archived checks, status naming, dedupe and
 * notifications can never drift apart again.
 */
async function reviewJoinRequest(req: Request, res: Response, decision: JoinReviewDecision) {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const requestId = Number(req.params.requestId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(requestId) || requestId <= 0) {
    return res.status(400).json({ error: "Invalid group or request id" });
  }
  const actorRole = await getActorRole(groupId, actorId);
  if (actorRole !== "owner" && actorRole !== "admin") {
    return res.status(403).json({ error: "Only group admins can review join requests" });
  }
  const [group] = await db.select({
    name: groupsTable.name,
    creatorId: groupsTable.creatorId,
    isArchived: groupsTable.isArchived,
    isDeleted: groupsTable.isDeleted,
  }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if (decision === "approve" && group.isArchived) {
    return res.status(409).json({ error: "This group is archived and no longer accepts members" });
  }
  const [request] = await db.select({ id: groupJoinRequestsTable.id, userId: groupJoinRequestsTable.userId })
    .from(groupJoinRequestsTable)
    .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")));
  if (!request) return res.status(404).json({ error: "Pending join request not found" });

  if (decision === "approve") {
    const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
      .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, request.userId)));
    if (ban) return res.status(409).json({ error: "This requester is banned from the group" });
    const [requester] = await db.select({ isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned })
      .from(usersTable).where(eq(usersTable.id, request.userId));
    if (!requester || requester.isDeleted || requester.isBanned) {
      return res.status(409).json({ error: "This requester cannot join groups right now" });
    }
    if (await isBlockedBetween(group.creatorId, request.userId)) {
      return res.status(409).json({ error: "This requester is blocked by the group owner" });
    }
  }

  const finalStatus = decision === "approve" ? "approved" : "denied";
  // Atomic claim: exactly one concurrent review wins; the membership
  // change happens in the same transaction.
  const reviewed = await db.transaction(async (tx) => {
    const [updated] = await tx.update(groupJoinRequestsTable)
      .set({ status: finalStatus, reviewedBy: actorId, reviewedAt: new Date() })
      .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")))
      .returning({ id: groupJoinRequestsTable.id });
    if (!updated) return false;
    if (decision === "approve") {
      const [trust] = await tx.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable)
        .where(eq(userTrustScoresTable.userId, request.userId));
      await tx.insert(groupMembersTable).values({ groupId, userId: request.userId, role: "member", status: "active", trustScoreAtJoin: trust?.uti ?? null })
        .onConflictDoUpdate({
          target: [groupMembersTable.groupId, groupMembersTable.userId],
          set: { status: "active", mutedUntil: null },
          setWhere: sql`${groupMembersTable.status} IN ('pending', 'invited', 'left')`,
        });
    } else if (decision === "block") {
      await tx.insert(groupBansTable).values({ groupId, userId: request.userId, bannedBy: actorId, reason: "Blocked from join request" })
        .onConflictDoNothing();
      await tx.insert(groupMembersTable).values({ groupId, userId: request.userId, role: "member", status: "banned" })
        .onConflictDoUpdate({ target: [groupMembersTable.groupId, groupMembersTable.userId], set: { status: "banned", mutedUntil: null } });
    } else {
      await tx.update(groupMembersTable).set({ status: "left", mutedUntil: null })
        .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, request.userId), eq(groupMembersTable.status, "pending")));
    }
    await tx.insert(groupActivityLogsTable).values({
      groupId, actorId,
      action: decision === "approve" ? "join_request_approved" : decision === "block" ? "join_request_block" : "join_request_denied",
      details: { requestId, userId: request.userId },
    });
    return true;
  });
  if (!reviewed) return res.status(409).json({ error: "This join request has already been reviewed" });
  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: request.userId,
    actorId,
    type: "system",
    title: decision === "approve" ? "Join request approved" : "Join request declined",
    message: decision === "approve"
      ? `Your request to join ${group.name} was approved.`
      : `Your request to join ${group.name} was declined.`,
    url: `/g/${groupId}`,
    groupId,
  });
  return res.json({ ok: true, status: finalStatus });
}

groupAdminRouter.post("/:id/join-requests/:requestId/approve", requireAuth, (req, res: Response) => reviewJoinRequest(req, res, "approve"));
groupAdminRouter.post("/:id/join-requests/:requestId/deny", requireAuth, (req, res: Response) => reviewJoinRequest(req, res, "deny"));

groupAdminRouter.post("/:id/invites", requireAuth, groupInviteLimit, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid group id" });
  if (!(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Join this group before creating an invite" });
  const [group] = await db.select({ privacy: groupsTable.privacy, isArchived: groupsTable.isArchived, isDeleted: groupsTable.isDeleted })
    .from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if (group.isArchived) return res.status(403).json({ error: "This group is archived and no longer accepts members" });
  if (group.privacy !== "private") return res.status(400).json({ error: "Invite links are only used for private groups" });
  const expiresInDays = req.body?.expiresInDays ?? 7;
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 30) return res.status(400).json({ error: "expiresInDays must be between 1 and 30" });
  // Bound live bearer links per group so they cannot be minted
  // without limit.
  const [activeRow] = await db.select({ total: sql<number>`count(*)::int` }).from(groupInvitesTable)
    .where(and(eq(groupInvitesTable.groupId, groupId), eq(groupInvitesTable.status, "pending"), gt(groupInvitesTable.expiresAt, new Date())));
  if ((activeRow?.total ?? 0) >= 20) {
    return res.status(429).json({ error: "This group already has 20 active invite links. Wait for some to expire or be used." });
  }
  const inviteCode = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
  // Only the hash is stored; the raw code is returned once, here.
  await db.insert(groupInvitesTable).values({ groupId, invitedByUserId: actorId, inviteCode: hashGroupInviteCode(inviteCode), expiresAt });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "invite_link_created", details: { expiresAt: expiresAt.toISOString() } });
  return res.status(201).json({ inviteCode, expiresAt });
});

groupAdminRouter.post("/invites/:code/accept", requireAuth, groupInviteAcceptLimit, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const code = String(req.params.code);
  const now = new Date();
  if (!code || code.length > 128) return res.status(404).json({ error: "Invite is invalid, expired, or already used" });
  const [invite] = await db.select().from(groupInvitesTable)
    .where(and(inArray(groupInvitesTable.inviteCode, groupInviteCodeCandidates(code)), eq(groupInvitesTable.status, "pending"), gt(groupInvitesTable.expiresAt, now)));
  if (!invite) return res.status(404).json({ error: "Invite is invalid, expired, or already used" });
  const [group] = await db.select({
    id: groupsTable.id,
    privacy: groupsTable.privacy,
    creatorId: groupsTable.creatorId,
    minJoinReputation: groupsTable.minJoinReputation,
  }).from(groupsTable)
    .where(and(eq(groupsTable.id, invite.groupId), eq(groupsTable.isDeleted, false), eq(groupsTable.isArchived, false)));
  if (!group || group.privacy !== "private") return res.status(404).json({ error: "Private group not found" });
  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, group.id), eq(groupBansTable.userId, userId)));
  if (ban) return res.status(403).json({ error: "You are banned from this group" });
  if (await isBlockedBetween(userId, group.creatorId)) {
    return res.status(403).json({ error: "You cannot join this group" });
  }
  const [existingMembership] = await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, userId)));
  if (existingMembership && ["active", "muted"].includes(existingMembership.status)) {
    // Already in: do not burn the single-use invite.
    return res.json({ ok: true, groupId: group.id, isMember: true, hasPendingJoinRequest: false, reviewReason: null });
  }
  if (existingMembership?.status === "banned") return res.status(403).json({ error: "You are banned from this group" });

  const reputation = await assessGroupReputation(userId, group.minJoinReputation);
  const requiresReview = requiresManualJoinReview(group.minJoinReputation, reputation.status, reputation.score);
  const reviewReason = requiresReview ? reputation.reviewReason : null;
  const accepted = await db.transaction(async (tx) => {
    const [usedInvite] = await tx.update(groupInvitesTable).set({ status: "accepted" })
      .where(and(eq(groupInvitesTable.id, invite.id), eq(groupInvitesTable.status, "pending"), gt(groupInvitesTable.expiresAt, now)))
      .returning({ id: groupInvitesTable.id });
    if (!usedInvite) return false;
    if (requiresReview) {
      await tx.insert(groupJoinRequestsTable).values({
        groupId: group.id,
        userId,
        status: "pending",
        reviewReason,
      }).onConflictDoUpdate({
        target: [groupJoinRequestsTable.groupId, groupJoinRequestsTable.userId],
        set: { status: "pending", reviewedBy: null, reviewedAt: null, reviewReason },
      });
      await tx.insert(groupMembersTable).values({
        groupId: group.id,
        userId,
        role: "member",
        status: "pending",
        trustScoreAtJoin: reputation.score,
      }).onConflictDoUpdate({
        target: [groupMembersTable.groupId, groupMembersTable.userId],
        set: { status: "pending", mutedUntil: null },
        setWhere: sql`${groupMembersTable.status} IN ('pending', 'invited', 'left')`,
      });
    } else {
      const [trust] = await tx.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable)
        .where(eq(userTrustScoresTable.userId, userId));
      await tx.insert(groupMembersTable).values({ groupId: group.id, userId, role: "member", status: "active", trustScoreAtJoin: trust?.uti ?? null })
        .onConflictDoUpdate({
          target: [groupMembersTable.groupId, groupMembersTable.userId],
          set: { status: "active", mutedUntil: null },
          setWhere: sql`${groupMembersTable.status} IN ('pending', 'invited', 'left')`,
        });
    }
    if (!requiresReview) {
      await tx.update(groupJoinRequestsTable).set({ status: "cancelled" })
        .where(and(eq(groupJoinRequestsTable.groupId, group.id), eq(groupJoinRequestsTable.userId, userId), eq(groupJoinRequestsTable.status, "pending")));
    }
    return true;
  });
  if (!accepted) return res.status(409).json({ error: "This invite has already been used" });
  await db.insert(groupActivityLogsTable).values({
    groupId: group.id,
    actorId: userId,
    action: requiresReview ? "invite_join_review_requested" : "member_joined_by_invite",
    details: { inviteId: invite.id, reviewReason },
  });
  return res.json({
    ok: true,
    groupId: group.id,
    isMember: !requiresReview,
    hasPendingJoinRequest: requiresReview,
    reviewReason,
  });
});

groupAdminRouter.get("/:id/pending-posts", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can review posts" });
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(groupPostDetailsTable)
    .innerJoin(postsTable, eq(postsTable.id, groupPostDetailsTable.postId))
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.approvalStatus, "pending"), eq(postsTable.isDeleted, false)));
  const pending = await db.select({ post: postsTable, details: groupPostDetailsTable })
    .from(groupPostDetailsTable)
    .innerJoin(postsTable, eq(postsTable.id, groupPostDetailsTable.postId))
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.approvalStatus, "pending"), eq(postsTable.isDeleted, false)))
    .orderBy(desc(groupPostDetailsTable.createdAt))
    .limit(limit)
    .offset(offset);
  const enrichedPending = await enrichPosts(pending.map(({ post }) => post), actorId);
  const posts = pending.map(({ details }, index) => ({
    ...enrichedPending[index],
    groupDetails: details,
  }));
  return res.json({ posts, total: totalRow?.total ?? 0, page, limit });
});

groupAdminRouter.get("/:id/archived-posts", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const role = await getActorRole(groupId, actorId);
  const [actor] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, actorId));
  if (!canModerate(role) && actor?.role !== "super_admin") {
    return res.status(403).json({ error: "Only group moderators can view archived posts" });
  }
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const archivedCondition = and(
    eq(postsTable.groupId, groupId),
    eq(postsTable.isArchived, true),
    eq(postsTable.archiveType, "moderation"),
    eq(postsTable.isDeleted, false),
  );
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(postsTable).where(archivedCondition);
  const posts = await db.select({ post: postsTable, details: groupPostDetailsTable })
    .from(postsTable)
    .leftJoin(groupPostDetailsTable, eq(groupPostDetailsTable.postId, postsTable.id))
    .where(archivedCondition)
    .orderBy(desc(postsTable.updatedAt))
    .limit(limit)
    .offset(offset);
  const enrichedArchived = await enrichPosts(posts.map(({ post }) => post), actorId);
  return res.json({
    posts: posts.map(({ details }, index) => ({
      ...enrichedArchived[index],
      groupDetails: details,
    })),
    total: totalRow?.total ?? 0,
    page,
    limit,
  });
});

groupAdminRouter.patch("/:id/posts/:postId/approval", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const decision = req.body?.decision;
  if (decision !== "approve" && decision !== "reject") return res.status(400).json({ error: "Decision must be approve or reject" });
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can review posts" });
  const [group] = await db.select({ name: groupsTable.name, isArchived: groupsTable.isArchived, isDeleted: groupsTable.isDeleted })
    .from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if (decision === "approve" && group.isArchived) {
    return res.status(409).json({ error: "This group is archived; pending posts cannot be published" });
  }
  const [groupPost] = await db.select({
    authorId: postsTable.authorId, type: postsTable.type, title: postsTable.title,
    content: postsTable.content, excerpt: postsTable.excerpt,
  })
    .from(postsTable).where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId), eq(postsTable.isDeleted, false)));
  if (!groupPost) return res.status(404).json({ error: "Pending post not found" });
  const approved = decision === "approve";
  // Atomic claim: exactly one concurrent decision wins. Previously a
  // reject racing an approve could soft-delete a just-published post
  // (or publish a rejected one) and both moderators notified.
  const claimed = await db.transaction(async (tx) => {
    const [details] = await tx.update(groupPostDetailsTable)
      .set({ approvalStatus: approved ? "approved" : "rejected" })
      .where(and(
        eq(groupPostDetailsTable.groupId, groupId),
        eq(groupPostDetailsTable.postId, postId),
        eq(groupPostDetailsTable.approvalStatus, "pending"),
      ))
      .returning({ id: groupPostDetailsTable.id, isAnnouncement: groupPostDetailsTable.isAnnouncement });
    if (!details) return null;
    await tx.update(postsTable)
      // Approval publishes the stored row: re-sanitise it in the flip.
      .set(approved
        ? { ...sanitizedPostFields(groupPost), isPublished: true }
        : { isDeleted: true, deletedAt: new Date(), isPublished: false })
      .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
    await tx.insert(groupActivityLogsTable).values({ groupId, actorId, action: approved ? "post_approved" : "post_rejected", details: { postId } });
    return details;
  });
  if (!claimed) return res.status(409).json({ error: "This post has already been reviewed" });
  if (approved) {
    // Mentions are processed only now that the post is published.
    import("../mentions/mentions.routes")
      .then((module) => module.processMentions(postId, groupPost.content, groupPost.authorId))
      .catch(() => {});
  }
  if (groupPost.authorId !== actorId) {
    const { notify } = await import("../notifications/notification.service");
    await notify({
      userId: groupPost.authorId,
      actorId,
      type: approved ? "post_approved" : "post_rejected",
      title: approved ? "Your group post was approved" : "Your group post was not approved",
      message: approved
        ? `Your post${groupPost.title ? ` "${groupPost.title.slice(0, 80)}"` : ""} is now live in the group.`
        : `Your post${groupPost.title ? ` "${groupPost.title.slice(0, 80)}"` : ""} was not approved by the group moderators.`,
      url: approved ? `/post/${postId}` : `/groups/${groupId}`,
      postId: approved ? postId : null,
      groupId,
    });
  }
  if (approved && claimed.isAnnouncement) {
    await db.insert(groupPinnedPostsTable).values({ groupId, postId, pinnedBy: actorId }).onConflictDoNothing();
    const recipients = await db.select({ userId: groupMembersTable.userId }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.status, "active")));
    const { notifyMany } = await import("../notifications/notification.service");
    await notifyMany({
      userIds: recipients.map(({ userId }) => userId),
      // The announcement's author, not the approving moderator.
      actorId: groupPost.authorId,
      type: "group_announcement", title: "New group announcement",
      message: `A new announcement was posted in ${group.name ?? "your group"}.`,
      url: `/g/${groupId}`, postId, groupId,
      dedupeKey: `group_announcement:${postId}`,
      dedupeWindowMs: 0,
    });
  }
  return res.json({ ok: true, status: approved ? "approved" : "rejected" });
});

groupAdminRouter.get("/:id/activity", optionalAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  const viewer = await loadCurrentUser(req);
  const access = await checkGroupReadAccess(groupId, viewer?.id ?? null, viewer?.role === "super_admin");
  if (access === "missing") return res.status(404).json({ error: "Group not found" });
  if (access === "forbidden") return res.status(403).json({ error: "Forbidden" });
  const viewerRole = viewer?.id ? await getActorRole(groupId, viewer.id) : null;
  const canSeeModeration = canModerate(viewerRole) || viewer?.role === "super_admin";
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 50 });
  const activityRows = await db.select({
    id: groupActivityLogsTable.id,
    actorId: groupActivityLogsTable.actorId,
    actorName: usersTable.displayName,
    actorUsername: usersTable.username,
    action: groupActivityLogsTable.action,
    details: groupActivityLogsTable.details,
    createdAt: groupActivityLogsTable.createdAt,
  }).from(groupActivityLogsTable)
    .leftJoin(usersTable, eq(usersTable.id, groupActivityLogsTable.actorId))
    .where(eq(groupActivityLogsTable.groupId, groupId))
    .orderBy(desc(groupActivityLogsTable.createdAt))
    // Over-fetch bounded rows so filtering moderation entries for
    // non-moderators still yields a full page.
    .limit(canSeeModeration ? limit : 200)
    .offset(canSeeModeration ? offset : 0);
  // Moderation/enforcement activity (bans, mutes, reports, join
  // reviews) is not public: non-moderators only see community
  // activity, without internal details.
  const activity = (canSeeModeration ? activityRows : activityRows
    .filter((row) => !isModerationActivity(row.action))
    .slice(offset, offset + limit))
    .map((row) => canSeeModeration ? row : { ...row, details: {} });
  const endedPolls = await db.select({ postId: groupPostDetailsTable.postId, poll: groupPostDetailsTable.poll })
    .from(groupPostDetailsTable)
    .where(and(
      eq(groupPostDetailsTable.groupId, groupId),
      eq(groupPostDetailsTable.type, "poll"),
      sql`${groupPostDetailsTable.poll}->>'endsAt' IS NOT NULL AND ${groupPostDetailsTable.poll}->>'endsAt' <= ${new Date().toISOString()}`,
    ))
    .orderBy(desc(groupPostDetailsTable.createdAt))
    .limit(50);
  const pollEvents = endedPolls.flatMap(({ postId, poll }) => {
    if (!poll?.endsAt || Date.parse(poll.endsAt) > Date.now()) return [];
    return [{ id: -postId, actorId: null, actorName: null, actorUsername: null, action: "poll_ended", details: { postId }, createdAt: new Date(poll.endsAt) }];
  });
  const timeline = [...activity, ...pollEvents]
    .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
    .slice(0, limit);
  return res.json({ activity: timeline, page, limit });
});

groupAdminRouter.get("/:id/reports", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can review reports" });
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 });
  // Join straight to the group's posts instead of loading every post
  // id in the group into memory for an IN list.
  const reportCondition = and(
    eq(reportsTable.targetType, "group_post"),
    eq(postsTable.groupId, groupId),
    eq(reportsTable.status, "group_review"),
  );
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(reportsTable)
    .innerJoin(postsTable, eq(postsTable.id, reportsTable.targetId))
    .where(reportCondition);
  const reports = await db.select({
    id: reportsTable.id,
    targetId: reportsTable.targetId,
    reason: reportsTable.reason,
    status: reportsTable.status,
    createdAt: reportsTable.createdAt,
    postTitle: postsTable.title,
    reporterName: usersTable.displayName,
    reporterUsername: usersTable.username,
  }).from(reportsTable)
    .innerJoin(usersTable, eq(usersTable.id, reportsTable.reporterId))
    .innerJoin(postsTable, eq(postsTable.id, reportsTable.targetId))
    .where(reportCondition)
    .orderBy(desc(reportsTable.createdAt))
    .limit(limit)
    .offset(offset);
  return res.json({ reports, total: totalRow?.total ?? 0, page, limit });
});

groupAdminRouter.patch("/:id/reports/:reportId", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const reportId = Number(req.params.reportId);
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can review reports" });
  const decision = req.body?.decision;
  if (!["dismiss", "remove_post", "escalate"].includes(decision)) return res.status(400).json({ error: "Invalid report decision" });
  const [report] = await db.select({ targetId: reportsTable.targetId }).from(reportsTable)
    .where(and(eq(reportsTable.id, reportId), eq(reportsTable.targetType, "group_post"), eq(reportsTable.status, "group_review")));
  if (!report) return res.status(404).json({ error: "Report not found" });
  const [post] = await db.select({ id: postsTable.id }).from(postsTable)
    .where(and(eq(postsTable.id, report.targetId), eq(postsTable.groupId, groupId)));
  if (!post) return res.status(404).json({ error: "Reported post not found in this group" });
  // Atomic claim so two moderators cannot both act on one report.
  const [claimed] = await db.update(reportsTable).set({
    status: decision === "escalate" ? "pending" : "resolved",
    resolvedBy: decision === "escalate" ? null : actorId,
    resolvedAt: decision === "escalate" ? null : new Date(),
  }).where(and(eq(reportsTable.id, reportId), eq(reportsTable.status, "group_review")))
    .returning({ id: reportsTable.id });
  if (!claimed) return res.status(409).json({ error: "This report has already been reviewed" });
  if (decision === "remove_post") await softRemoveGroupPosts([post.id]);
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: `report_${decision}`, details: { postId: post.id, reportId } });
  return res.json({ ok: true });
});

groupAdminRouter.post("/:id/archive", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!canManageGroupSettings(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group owners and admins can archive groups" });
  const [group] = await db.update(groupsTable).set({ isArchived: true }).where(eq(groupsTable.id, groupId)).returning({ id: groupsTable.id });
  if (!group) return res.status(404).json({ error: "Group not found" });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "group_archived", details: {} });
  return res.json({ ok: true });
});

groupAdminRouter.post("/:id/unarchive", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!canManageGroupSettings(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group owners and admins can unarchive groups" });
  const [group] = await db.update(groupsTable).set({ isArchived: false })
    .where(and(eq(groupsTable.id, groupId), eq(groupsTable.isDeleted, false))).returning({ id: groupsTable.id });
  if (!group) return res.status(404).json({ error: "Group not found" });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "group_unarchived", details: {} });
  return res.json({ ok: true });
});

groupAdminRouter.patch("/:id/join-requests/:requestId", requireAuth, async (req, res: Response) => {
  const decision = req.body?.decision as string;
  if (!["approve", "reject", "block"].includes(decision)) {
    return res.status(400).json({ error: "Decision must be approve, reject, or block" });
  }
  return reviewJoinRequest(req, res, decision === "reject" ? "deny" : decision as JoinReviewDecision);
});

groupAdminRouter.delete("/:id/members/:userId", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.params.userId);
  const actorRole = await getActorRole(groupId, actorId);
  const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (group?.creatorId === targetUserId) return res.status(400).json({ error: "The group creator cannot be removed" });
  const [target] = await db.select({ role: groupMembersTable.role }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (!target) return res.status(404).json({ error: "Member not found" });
  if (!canRestrictGroupMember(actorRole, target.role as GroupRole)) return res.status(403).json({ error: "You cannot remove this member" });
  if (req.body?.deletePosts === true) {
    const posts = await db.select({ id: postsTable.id }).from(postsTable)
      .where(and(eq(postsTable.groupId, groupId), eq(postsTable.authorId, targetUserId), eq(postsTable.isDeleted, false)));
    await softRemoveGroupPosts(posts.map(({ id }) => id));
  }
  await db.transaction(async (tx) => {
    await tx.update(groupMembersTable).set({ status: "left", mutedUntil: null })
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
    await tx.update(groupJoinRequestsTable).set({ status: "cancelled" })
      .where(and(eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.userId, targetUserId), eq(groupJoinRequestsTable.status, "pending")));
    await tx.insert(groupActivityLogsTable).values({ groupId, actorId, action: "member_removed", details: { userId: targetUserId } });
  });
  return res.json({ ok: true });
});

groupAdminRouter.post("/:id/bans", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.body?.userId);
  const actorRole = await getActorRole(groupId, actorId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) return res.status(400).json({ error: "Invalid user id" });
  const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (group?.creatorId === targetUserId) return res.status(400).json({ error: "The group creator cannot be banned" });
  const [target] = await db.select({ role: groupMembersTable.role }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (target && !canRestrictGroupMember(actorRole, target.role as GroupRole)) return res.status(403).json({ error: "You cannot ban this member" });
  if (!target && !canManageGroupSettings(actorRole)) return res.status(403).json({ error: "Only group admins can ban non-members" });
  if (req.body?.deletePosts === true) {
    const posts = await db.select({ id: postsTable.id }).from(postsTable)
      .where(and(eq(postsTable.groupId, groupId), eq(postsTable.authorId, targetUserId), eq(postsTable.isDeleted, false)));
    await softRemoveGroupPosts(posts.map(({ id }) => id));
  }
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) || null : null;
  await db.transaction(async (tx) => {
    await tx.insert(groupBansTable).values({ groupId, userId: targetUserId, bannedBy: actorId, reason }).onConflictDoNothing();
    await tx.insert(groupMembersTable).values({ groupId, userId: targetUserId, role: "member", status: "banned" })
      .onConflictDoUpdate({ target: [groupMembersTable.groupId, groupMembersTable.userId], set: { status: "banned", mutedUntil: null } });
    await tx.update(groupJoinRequestsTable).set({ status: "denied", reviewedBy: actorId, reviewedAt: new Date() })
      .where(and(eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.userId, targetUserId), eq(groupJoinRequestsTable.status, "pending")));
    await tx.insert(groupActivityLogsTable).values({ groupId, actorId, action: "member_banned", details: { userId: targetUserId } });
  });
  return res.json({ ok: true });
});

groupAdminRouter.delete("/:id/bans/:userId", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const actorRole = await getActorRole(groupId, actorId);
  const targetUserId = Number(req.params.userId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) return res.status(400).json({ error: "Invalid user id" });
  const [target] = await db.select({ role: groupMembersTable.role }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (target && !canRestrictGroupMember(actorRole, target.role as GroupRole)) return res.status(403).json({ error: "You cannot unban this member" });
  if (!target && !canManageGroupSettings(actorRole)) return res.status(403).json({ error: "Only group admins can unban non-members" });
  // Unbanning never reactivates membership directly: the person may
  // have been pending/invited when banned, so they rejoin through the
  // normal consent/review path.
  await db.transaction(async (tx) => {
    await tx.delete(groupBansTable).where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, targetUserId)));
    await tx.update(groupMembersTable).set({ status: "left", mutedUntil: null })
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId), eq(groupMembersTable.status, "banned")));
    await tx.insert(groupActivityLogsTable).values({ groupId, actorId, action: "member_unbanned", details: { userId: targetUserId } });
  });
  return res.json({ ok: true, status: "left" });
});

groupAdminRouter.patch("/:id/members/:userId/status", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.params.userId);
  const actorRole = await getActorRole(groupId, actorId);
  if (!actorRole || !["owner", "admin", "moderator"].includes(actorRole)) return res.status(403).json({ error: "Only group moderators can change member status" });
  if (req.body?.status !== "active" && req.body?.status !== "muted") return res.status(400).json({ error: "Status must be active or muted" });
  const mutedUntil = req.body.status === "muted" && typeof req.body.mutedUntil === "string" ? new Date(req.body.mutedUntil) : null;
  if (mutedUntil && !Number.isFinite(mutedUntil.getTime())) return res.status(400).json({ error: "Invalid mute expiry" });
  const [banned] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, targetUserId)));
  if (banned) return res.status(409).json({ error: "Unban this member before reactivating them" });
  const [target] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (!target) return res.status(404).json({ error: "Member not found" });
  if (!canRestrictGroupMember(actorRole, target.role as GroupRole)) return res.status(403).json({ error: "You cannot restrict this member" });
  // Mute/unmute only: this endpoint must never activate a pending
  // join request or an unaccepted invitation.
  if (!canTransitionMemberStatus(target.status, req.body.status)) {
    return res.status(409).json({ error: "Only active or muted members can be muted or unmuted" });
  }
  const [updated] = await db.update(groupMembersTable).set({ status: req.body.status, mutedUntil })
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId), inArray(groupMembersTable.status, ["active", "muted"])))
    .returning({ userId: groupMembersTable.userId, status: groupMembersTable.status, mutedUntil: groupMembersTable.mutedUntil });
  if (updated) await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: req.body.status === "muted" ? "member_muted" : "member_unmuted", details: { userId: targetUserId, mutedUntil } });
  return updated ? res.json({ member: updated }) : res.status(404).json({ error: "Active member not found" });
});

groupAdminRouter.delete("/:id/posts/:postId", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can remove posts" });
  const [post] = await db.select({ id: postsTable.id }).from(postsTable)
    .where(and(eq(postsTable.id, Number(req.params.postId)), eq(postsTable.groupId, groupId)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  await softRemoveGroupPosts([post.id]);
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: (req as AuthedRequest).currentUser.id, action: "post_removed", details: { postId: post.id } });
  return res.json({ ok: true });
});

groupAdminRouter.get("/:id/my-role", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isFinite(groupId)) return res.status(400).json({ error: "Invalid id" });
  const role = await getActorRole(groupId, userId);
  return res.json({ role });
});

// ── Per-group notification preferences ─────────────────────────────────────
// GET/PUT /api/groups/:id/notification-prefs, members only. `muted`
// suppresses announcement + digest notifications for this group;
// announcements/digest toggle each kind. Defaults: all on, not muted.
async function requireGroupMembership(groupId: number, userId: number): Promise<boolean> {
  const [group] = await db.select({ creatorId: groupsTable.creatorId, isDeleted: groupsTable.isDeleted })
    .from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return false;
  if (group.creatorId === userId) return true;
  const [membership] = await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, userId)));
  return Boolean(membership && ["active", "muted"].includes(membership.status));
}

groupAdminRouter.get("/:id/notification-prefs", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  if (!(await requireGroupMembership(groupId, userId))) return res.status(404).json({ error: "Group not found" });
  const [row] = await db.select().from(groupNotificationPrefsTable)
    .where(and(eq(groupNotificationPrefsTable.groupId, groupId), eq(groupNotificationPrefsTable.userId, userId)));
  return res.json({ groupId, prefs: resolveGroupNotificationPrefs(row) });
});

groupAdminRouter.put("/:id/notification-prefs", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  const { muted, announcements, digest } = req.body ?? {};
  for (const [field, value] of [["muted", muted], ["announcements", announcements], ["digest", digest]] as const) {
    if (value !== undefined && typeof value !== "boolean") {
      return res.status(400).json({ error: `${field} must be a boolean` });
    }
  }
  if (muted === undefined && announcements === undefined && digest === undefined) {
    return res.status(400).json({ error: "Provide muted, announcements and/or digest" });
  }
  if (!(await requireGroupMembership(groupId, userId))) return res.status(404).json({ error: "Group not found" });
  const [existing] = await db.select().from(groupNotificationPrefsTable)
    .where(and(eq(groupNotificationPrefsTable.groupId, groupId), eq(groupNotificationPrefsTable.userId, userId)));
  const next = {
    ...resolveGroupNotificationPrefs(existing),
    ...(muted !== undefined ? { muted } : {}),
    ...(announcements !== undefined ? { announcements } : {}),
    ...(digest !== undefined ? { digest } : {}),
  };
  const [row] = await db.insert(groupNotificationPrefsTable)
    .values({ groupId, userId, ...next, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [groupNotificationPrefsTable.groupId, groupNotificationPrefsTable.userId],
      set: { ...next, updatedAt: new Date() },
    })
    .returning();
  return res.json({ groupId, prefs: resolveGroupNotificationPrefs(row) });
});

// ── Search within a group (posts + members, privacy gated) ────────────────
// GET /api/groups/:id/search?q=&type=all|posts|members&page=&limit=
groupAdminRouter.get("/:id/search", optionalAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid id" });
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const access = await checkGroupReadAccess(groupId, viewerId, viewer?.role === "super_admin");
  // Private/archived groups do not leak existence through search.
  if (access) return res.status(404).json({ error: "Group not found" });
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  if (q.length < 2) return res.status(400).json({ error: "Search needs at least 2 characters" });
  const type = ["posts", "members"].includes(String(req.query.type)) ? String(req.query.type) : "all";
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const pattern = likeContainsPattern(q);

  let posts: any[] = [];
  let postsTotal = 0;
  if (type !== "members") {
    const postConditions = and(
      eq(postsTable.groupId, groupId),
      eq(postsTable.isPublished, true),
      eq(postsTable.isDeleted, false),
      eq(postsTable.isArchived, false),
      isNull(postsTable.moderationHiddenAt),
      or(ilike(postsTable.title, pattern), ilike(postsTable.content, pattern), ilike(postsTable.excerpt, pattern))!,
      or(isNull(groupPostDetailsTable.id), eq(groupPostDetailsTable.approvalStatus, "approved"))!,
    );
    const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(postsTable)
      .leftJoin(groupPostDetailsTable, eq(groupPostDetailsTable.postId, postsTable.id))
      .where(postConditions);
    postsTotal = totalRow?.total ?? 0;
    const rows = await db.select({ post: postsTable }).from(postsTable)
      .leftJoin(groupPostDetailsTable, eq(groupPostDetailsTable.postId, postsTable.id))
      .where(postConditions)
      .orderBy(desc(postsTable.createdAt))
      .limit(limit).offset(offset);
    posts = await enrichPosts(rows.map((r) => r.post), viewerId);
  }

  let members: any[] = [];
  let membersTotal = 0;
  if (type !== "posts") {
    const viewerRole = viewerId ? await getActorRole(groupId, viewerId) : null;
    const canSeeModeration = canModerate(viewerRole) || viewer?.role === "super_admin";
    const statusCondition = canSeeModeration
      ? inArray(groupMembersTable.status, ["active", "muted", "pending", "banned", "invited"])
      : inArray(groupMembersTable.status, ["active", "muted"]);
    const memberConditions = and(
      eq(groupMembersTable.groupId, groupId),
      statusCondition,
      or(ilike(usersTable.username, pattern), ilike(usersTable.displayName, pattern))!,
    );
    const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(groupMembersTable)
      .innerJoin(usersTable, eq(usersTable.id, groupMembersTable.userId))
      .where(memberConditions);
    membersTotal = totalRow?.total ?? 0;
    const rows = await db.select({
      userId: groupMembersTable.userId,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi,
      role: groupMembersTable.role,
      status: groupMembersTable.status,
      joinedAt: groupMembersTable.joinedAt,
    }).from(groupMembersTable)
      .innerJoin(usersTable, eq(usersTable.id, groupMembersTable.userId))
      .where(memberConditions)
      .orderBy(desc(groupMembersTable.joinedAt))
      .limit(limit).offset(offset);
    members = rows.map((m) => ({
      ...m,
      role: normalizeGroupRole(m.role),
      ...(canSeeModeration ? {} : { status: "active" }),
    }));
  }
  return res.json({ q, type, page, limit, posts, postsTotal, members, membersTotal });
});

// ── Warn a member (ladder: warn -> mute -> ban) ───────────────────────────
// POST /api/groups/:id/members/:userId/warn { reason }
// Audit-logged, target notified, count + suggested next step returned.
// The warning itself changes no membership state.
groupAdminRouter.post("/:id/members/:userId/warn", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.params.userId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid id" });
  }
  if (targetUserId === actorId) return res.status(400).json({ error: "You cannot warn yourself" });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (!reason) return res.status(400).json({ error: "A warning reason is required" });
  const actorRole = await getActorRole(groupId, actorId);
  const [group] = await db.select({ creatorId: groupsTable.creatorId, name: groupsTable.name, slug: groupsTable.slug, isDeleted: groupsTable.isDeleted })
    .from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if (group.creatorId === targetUserId) return res.status(400).json({ error: "The group owner cannot be warned" });
  const [target] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (!target || !["active", "muted"].includes(target.status)) {
    return res.status(404).json({ error: "Active member not found" });
  }
  if (!canRestrictGroupMember(actorRole, normalizeGroupRole(target.role))) {
    return res.status(403).json({ error: "You cannot warn this member" });
  }
  const warning = await db.transaction(async (tx) => {
    const [row] = await tx.insert(groupMemberWarningsTable)
      .values({ groupId, userId: targetUserId, warnedBy: actorId, reason })
      .returning();
    await tx.insert(groupActivityLogsTable).values({
      groupId, actorId, action: "member_warned",
      details: { userId: targetUserId, warningId: row.id, reason },
    });
    const [countRow] = await tx.select({ total: sql<number>`count(*)::int` })
      .from(groupMemberWarningsTable)
      .where(and(eq(groupMemberWarningsTable.groupId, groupId), eq(groupMemberWarningsTable.userId, targetUserId)));
    return { row, total: countRow?.total ?? 1 };
  });
  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: targetUserId,
    actorId,
    type: "system",
    title: "Group warning",
    message: `You received a warning in ${group.name}: ${reason}`,
    url: `/g/${group.slug}`,
    groupId,
  });
  return res.status(201).json({
    ok: true,
    warning: warning.row,
    warningCount: warning.total,
    suggestedNextAction: warnLadderNextAction(warning.total),
  });
});

groupAdminRouter.get("/:id/members/:userId/warnings", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.params.userId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid id" });
  }
  const actorRole = await getActorRole(groupId, actorId);
  if (!canModerate(actorRole) && actorId !== targetUserId) {
    return res.status(403).json({ error: "Only group moderators can view warnings" });
  }
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(groupMemberWarningsTable)
    .where(and(eq(groupMemberWarningsTable.groupId, groupId), eq(groupMemberWarningsTable.userId, targetUserId)));
  const warnings = await db.select().from(groupMemberWarningsTable)
    .where(and(eq(groupMemberWarningsTable.groupId, groupId), eq(groupMemberWarningsTable.userId, targetUserId)))
    .orderBy(desc(groupMemberWarningsTable.createdAt))
    .limit(limit).offset(offset);
  const total = totalRow?.total ?? 0;
  return res.json({ warnings, total, page, limit, suggestedNextAction: warnLadderNextAction(total) });
});
