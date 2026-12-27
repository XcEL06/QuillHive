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
  postsTable,
  userTrustScoresTable,
  usersTable,
  reportsTable,
} from "@workspace/db/schema";
import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { optionalAuth, requireAuth, requireSuperAdmin } from "../../middleware/admin";
import { enrichPost } from "../profiles/profile.service";
import { deletePostsPermanently } from "../posts/post.service";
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

interface AuthedRequest extends Request {
  currentUser: { id: number };
}

export const groupAdminRouter = Router();

const ALLOWED_ROLES: GroupRole[] = ["member", "moderator", "admin"];

async function getActorRole(groupId: number, userId: number): Promise<GroupRole | null> {
  const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (group?.creatorId === userId) return "owner";
  const [member] = await db
    .select({ role: groupMembersTable.role, status: groupMembersTable.status })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, userId)));
  if (!member || member.status !== "active") return null;
  return (member.role as GroupRole) ?? "member";
}

async function checkGroupReadAccess(groupId: number, viewerId: number | null, isSuperAdmin = false): Promise<"missing" | "forbidden" | null> {
  const [group] = await db.select({ privacy: groupsTable.privacy }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group) return "missing";
  if (group.privacy === "private" && !isSuperAdmin && (!viewerId || !(await getActorRole(groupId, viewerId)))) return "forbidden";
  return null;
}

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
  const enriched = await Promise.all(pinned.map(async ({ post }) => ({
    ...(await enrichPost(post, viewerId)),
    authorGroupRole: authorRoles.get(post.authorId) ?? null,
  })));
  return res.json({ pinned: enriched });
});

groupAdminRouter.post("/:id/posts/:postId/pin", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  if (!Number.isFinite(groupId) || !Number.isFinite(postId)) return res.status(400).json({ error: "Invalid id" });
  const role = await getActorRole(groupId, userId);
  if (!canModerate(role)) return res.status(403).json({ error: "Forbidden" });
  const [post] = await db.select({ id: postsTable.id }).from(postsTable).where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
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
  const members = await db
    .select({
      id: groupMembersTable.id,
      userId: groupMembersTable.userId,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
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
    .where(eq(groupMembersTable.groupId, groupId))
    .orderBy(desc(groupMembersTable.joinedAt))
    .limit(200);
  const badges = await resolveTrustBadges(viewerId, members.map((m) => m.userId));
  return res.json({
    members: members.map((m) => {
      const badge = badges.get(m.userId) ?? null;
      return {
        ...m,
        // Numeric scores (current and at-join snapshot) only when the
        // owner's settings disclose the score itself to this viewer.
        trustScore: badge?.uti ?? null,
        trustScoreAtJoin: badge?.uti != null ? m.trustScoreAtJoin : null,
        trustBadge: badge,
      };
    }),
  });
});

groupAdminRouter.post("/:id/invite", requireAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  const targetUserId = Number(req.body?.userId);
  const inviterId = (req as AuthedRequest).currentUser.id;
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid group or user id" });
  }
  if (!(await getActorRole(groupId, inviterId))) return res.status(403).json({ error: "Join this group before inviting someone" });
  const [group] = await db.select({ privacy: groupsTable.privacy }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group) return res.status(404).json({ error: "Group not found" });
  if (group.privacy === "private") return res.status(400).json({ error: "Private groups require an invite link that the recipient accepts" });
  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, targetUserId)));
  if (ban) return res.status(403).json({ error: "This user is banned from the group" });
  const [existing] = await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (existing && ["active", "muted"].includes(existing.status)) return res.status(409).json({ error: "This user is already a member" });

  const [trust] = await db.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable)
    .where(eq(userTrustScoresTable.userId, targetUserId));
  await db.insert(groupMembersTable).values({
    groupId,
    userId: targetUserId,
    role: "member",
    status: "active",
    trustScoreAtJoin: trust?.uti ?? null,
  }).onConflictDoUpdate({
    target: [groupMembersTable.groupId, groupMembersTable.userId],
    set: { status: "active", mutedUntil: null, role: "member", trustScoreAtJoin: trust?.uti ?? null },
  });
  await db.delete(groupJoinRequestsTable).where(and(eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.userId, targetUserId)));
  return res.status(201).json({ ok: true });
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
  if (!canManageGroupSettings(actorRole)) return res.status(403).json({ error: "Only group admins can update settings" });
  const {
    name, description, privacy, type, rules, coverUrl, coverImage, avatarUrl, iconImage, iconUrl,
    category, tags, isAnnouncementOnly, requireApprovalFirstThree, requireApprovalAll,
    announcementPolicy, minJoinReputation, minPostReputation, minReviewBypassReputation,
  } = req.body ?? {};
  if (actorRole !== "owner" && (privacy !== undefined || type !== undefined || announcementPolicy !== undefined)) {
    return res.status(403).json({ error: "Only the group owner can change privacy, group type, or announcement authority" });
  }
  const normalizedPrivacy = privacy ?? (type === undefined ? undefined : type === "public" ? "open" : type === "private" ? "public" : "private");
  const validPrivacy = normalizedPrivacy === undefined || ["open", "public", "private"].includes(normalizedPrivacy);
  if (!validPrivacy) return res.status(400).json({ error: "Privacy must be open, public, or private" });
  if (type !== undefined && !["public", "private", "secret"].includes(type)) return res.status(400).json({ error: "Invalid group type" });
  const normalizedType = type === "secret" ? "private" : type;
  const [currentGroup] = await db.select({ type: groupsTable.type }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!currentGroup) return res.status(404).json({ error: "Group not found" });
  if (normalizedType === "public" && currentGroup.type !== "public") {
    const viewer = await loadCurrentUser(req);
    if (viewer?.role !== "super_admin") return res.status(403).json({ error: "Only a super admin can make a private group public" });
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
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: "No settings provided" });
  const [updated] = await db.update(groupsTable).set(updates).where(eq(groupsTable.id, groupId)).returning();
  return updated ? res.json({ group: updated }) : res.status(404).json({ error: "Group not found" });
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
    .orderBy(desc(groupJoinRequestsTable.createdAt));
  const badges = await resolveTrustBadges(actorId, requests.map((r) => r.userId));
  return res.json({
    requests: requests.map((r) => {
      const badge = badges.get(r.userId) ?? null;
      return { ...r, trustScore: badge?.uti ?? null, trustBadge: badge };
    }),
  });
});

groupAdminRouter.post("/:id/join-requests/:requestId/approve", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const requestId = Number(req.params.requestId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(requestId) || requestId <= 0) return res.status(400).json({ error: "Invalid group or request id" });
  const actorRole = await getActorRole(groupId, actorId);
  if (actorRole !== "owner" && actorRole !== "admin") return res.status(403).json({ error: "Only group admins can review join requests" });
  const [group] = await db.select({ name: groupsTable.name, privacy: groupsTable.privacy }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group) return res.status(404).json({ error: "Group not found" });
  if (group.privacy !== "public") return res.status(409).json({ error: "This group no longer accepts join requests" });
  const [request] = await db.select({ id: groupJoinRequestsTable.id, userId: groupJoinRequestsTable.userId })
    .from(groupJoinRequestsTable)
    .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")));
  if (!request) return res.status(404).json({ error: "Pending join request not found" });
  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, request.userId)));
  if (ban) return res.status(409).json({ error: "This requester is banned from the group" });

  const reviewed = await db.transaction(async (tx) => {
    const [updated] = await tx.update(groupJoinRequestsTable)
      .set({ status: "approved", reviewedBy: actorId, reviewedAt: new Date() })
      .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")))
      .returning({ id: groupJoinRequestsTable.id });
    if (!updated) return false;
    const [trust] = await tx.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, request.userId));
    await tx.insert(groupMembersTable).values({ groupId, userId: request.userId, role: "member", status: "active", trustScoreAtJoin: trust?.uti ?? null })
      .onConflictDoUpdate({ target: [groupMembersTable.groupId, groupMembersTable.userId], set: { status: "active", mutedUntil: null } });
    return true;
  });
  if (!reviewed) return res.status(409).json({ error: "This join request has already been reviewed" });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "join_request_approved", details: { requestId, userId: request.userId } });
  const { notify } = await import("../notifications/notification.service");
  await notify({ userId: request.userId, actorId, type: "system", title: "Join request approved", message: `Your request to join ${group.name} was approved.`, url: `/g/${groupId}`, groupId });
  return res.json({ ok: true, status: "approved" });
});

groupAdminRouter.post("/:id/join-requests/:requestId/deny", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const requestId = Number(req.params.requestId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(requestId) || requestId <= 0) return res.status(400).json({ error: "Invalid group or request id" });
  const actorRole = await getActorRole(groupId, actorId);
  if (actorRole !== "owner" && actorRole !== "admin") return res.status(403).json({ error: "Only group admins can review join requests" });
  const [request] = await db.select({ id: groupJoinRequestsTable.id, userId: groupJoinRequestsTable.userId })
    .from(groupJoinRequestsTable)
    .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")));
  if (!request) return res.status(404).json({ error: "Pending join request not found" });
  const [reviewed] = await db.update(groupJoinRequestsTable)
    .set({ status: "denied", reviewedBy: actorId, reviewedAt: new Date() })
    .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")))
    .returning({ id: groupJoinRequestsTable.id, userId: groupJoinRequestsTable.userId });
  if (!reviewed) return res.status(409).json({ error: "This join request has already been reviewed" });
  await db.delete(groupMembersTable).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, request.userId), eq(groupMembersTable.status, "pending")));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "join_request_denied", details: { requestId, userId: request.userId } });
  const [group] = await db.select({ name: groupsTable.name }).from(groupsTable).where(eq(groupsTable.id, groupId));
  const { notify } = await import("../notifications/notification.service");
  await notify({ userId: request.userId, actorId, type: "system", title: "Join request declined", message: `Your request to join ${group?.name ?? "the group"} was declined.`, url: `/g/${groupId}`, groupId });
  return res.json({ ok: true, status: "denied" });
});

groupAdminRouter.post("/:id/invites", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid group id" });
  if (!(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Join this group before creating an invite" });
  const [group] = await db.select({ privacy: groupsTable.privacy }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group) return res.status(404).json({ error: "Group not found" });
  if (group.privacy !== "private") return res.status(400).json({ error: "Invite links are only used for private groups" });
  const expiresInDays = req.body?.expiresInDays ?? 7;
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 30) return res.status(400).json({ error: "expiresInDays must be between 1 and 30" });
  const inviteCode = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
  await db.insert(groupInvitesTable).values({ groupId, invitedByUserId: actorId, inviteCode, expiresAt });
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "invite_link_created", details: { expiresAt: expiresAt.toISOString() } });
  return res.status(201).json({ inviteCode, expiresAt });
});

groupAdminRouter.post("/invites/:code/accept", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const code = String(req.params.code);
  const now = new Date();
  const [invite] = await db.select().from(groupInvitesTable)
    .where(and(eq(groupInvitesTable.inviteCode, code), eq(groupInvitesTable.status, "pending"), gt(groupInvitesTable.expiresAt, now)));
  if (!invite) return res.status(404).json({ error: "Invite is invalid, expired, or already used" });
  const [group] = await db.select({
    id: groupsTable.id,
    privacy: groupsTable.privacy,
    minJoinReputation: groupsTable.minJoinReputation,
  }).from(groupsTable)
    .where(and(eq(groupsTable.id, invite.groupId), eq(groupsTable.isDeleted, false), eq(groupsTable.isArchived, false)));
  if (!group || group.privacy !== "private") return res.status(404).json({ error: "Private group not found" });
  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, group.id), eq(groupBansTable.userId, userId)));
  if (ban) return res.status(403).json({ error: "You are banned from this group" });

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
      });
    } else {
      const [trust] = await tx.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable)
        .where(eq(userTrustScoresTable.userId, userId));
      await tx.insert(groupMembersTable).values({ groupId: group.id, userId, role: "member", status: "active", trustScoreAtJoin: trust?.uti ?? null })
        .onConflictDoUpdate({ target: [groupMembersTable.groupId, groupMembersTable.userId], set: { status: "active", mutedUntil: null } });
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
  const pending = await db.select({ post: postsTable, details: groupPostDetailsTable })
    .from(groupPostDetailsTable)
    .innerJoin(postsTable, eq(postsTable.id, groupPostDetailsTable.postId))
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.approvalStatus, "pending"), eq(postsTable.isDeleted, false)))
    .orderBy(desc(groupPostDetailsTable.createdAt));
  const posts = await Promise.all(pending.map(async ({ post, details }) => ({
    ...(await enrichPost(post, actorId)),
    groupDetails: details,
  })));
  return res.json({ posts });
});

groupAdminRouter.get("/:id/archived-posts", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const role = await getActorRole(groupId, actorId);
  const [actor] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, actorId));
  if (!canModerate(role) && actor?.role !== "super_admin") {
    return res.status(403).json({ error: "Only group moderators can view archived posts" });
  }
  const posts = await db.select({ post: postsTable, details: groupPostDetailsTable })
    .from(postsTable)
    .leftJoin(groupPostDetailsTable, eq(groupPostDetailsTable.postId, postsTable.id))
    .where(and(
      eq(postsTable.groupId, groupId),
      eq(postsTable.isArchived, true),
      eq(postsTable.archiveType, "moderation"),
      eq(postsTable.isDeleted, false),
    ))
    .orderBy(desc(postsTable.updatedAt));
  return res.json({ posts: await Promise.all(posts.map(async ({ post, details }) => ({
    ...(await enrichPost(post, actorId)),
    groupDetails: details,
  }))) });
});

groupAdminRouter.patch("/:id/posts/:postId/approval", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const decision = req.body?.decision;
  if (decision !== "approve" && decision !== "reject") return res.status(400).json({ error: "Decision must be approve or reject" });
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can review posts" });
  const [details] = await db.select().from(groupPostDetailsTable)
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.postId, postId), eq(groupPostDetailsTable.approvalStatus, "pending")));
  if (!details) return res.status(404).json({ error: "Pending post not found" });
  const approved = decision === "approve";
  const [groupPost] = await db.select({ authorId: postsTable.authorId, title: postsTable.title })
    .from(postsTable).where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
  await db.update(groupPostDetailsTable).set({ approvalStatus: approved ? "approved" : "rejected" })
    .where(eq(groupPostDetailsTable.id, details.id));
  await db.update(postsTable).set(approved ? { isPublished: true } : { isDeleted: true, deletedAt: new Date() })
    .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
  if (groupPost && groupPost.authorId !== actorId) {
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
  if (approved && details.isAnnouncement) {
    await db.insert(groupPinnedPostsTable).values({ groupId, postId, pinnedBy: actorId }).onConflictDoNothing();
    const [group] = await db.select({ name: groupsTable.name }).from(groupsTable).where(eq(groupsTable.id, groupId));
    const recipients = await db.select({ userId: groupMembersTable.userId }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.status, "active")));
    const { notifyMany } = await import("../notifications/notification.service");
    await notifyMany({
      userIds: recipients.map(({ userId }) => userId),
      // The announcement's author, not the approving moderator.
      actorId: groupPost?.authorId ?? actorId,
      type: "group_announcement", title: "New group announcement",
      message: `A new announcement was posted in ${group?.name ?? "your group"}.`,
      url: `/g/${groupId}`, postId, groupId,
      dedupeKey: `group_announcement:${postId}`,
      dedupeWindowMs: 0,
    });
  }
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: approved ? "post_approved" : "post_rejected", details: { postId } });
  return res.json({ ok: true, status: approved ? "approved" : "rejected" });
});

groupAdminRouter.get("/:id/activity", optionalAuth, async (req, res: Response) => {
  const groupId = Number(req.params.id);
  const viewer = await loadCurrentUser(req);
  const access = await checkGroupReadAccess(groupId, viewer?.id ?? null, viewer?.role === "super_admin");
  if (access === "missing") return res.status(404).json({ error: "Group not found" });
  if (access === "forbidden") return res.status(403).json({ error: "Forbidden" });
  const activity = await db.select({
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
    .limit(50);
  const endedPolls = await db.select({ postId: groupPostDetailsTable.postId, poll: groupPostDetailsTable.poll })
    .from(groupPostDetailsTable)
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.type, "poll")));
  const pollEvents = endedPolls.flatMap(({ postId, poll }) => {
    if (!poll?.endsAt || Date.parse(poll.endsAt) > Date.now()) return [];
    return [{ id: -postId, actorId: null, actorName: null, actorUsername: null, action: "poll_ended", details: { postId }, createdAt: new Date(poll.endsAt) }];
  });
  const timeline = [...activity, ...pollEvents]
    .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
    .slice(0, 50);
  return res.json({ activity: timeline });
});

groupAdminRouter.get("/:id/reports", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!canModerate(await getActorRole(groupId, actorId))) return res.status(403).json({ error: "Only group moderators can review reports" });
  const posts = await db.select({ id: postsTable.id }).from(postsTable).where(eq(postsTable.groupId, groupId));
  if (posts.length === 0) return res.json({ reports: [] });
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
    .where(and(eq(reportsTable.targetType, "group_post"), inArray(reportsTable.targetId, posts.map(post => post.id)), eq(reportsTable.status, "group_review")))
    .orderBy(desc(reportsTable.createdAt));
  return res.json({ reports });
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
  if (decision === "remove_post") await deletePostsPermanently([post.id]);
  await db.update(reportsTable).set({
    status: decision === "escalate" ? "pending" : "resolved",
    resolvedBy: decision === "escalate" ? null : actorId,
    resolvedAt: decision === "escalate" ? null : new Date(),
  }).where(eq(reportsTable.id, reportId));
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

groupAdminRouter.patch("/:id/join-requests/:requestId", requireAuth, async (req, res: Response) => {
  const actorId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  const requestId = Number(req.params.requestId);
  const actorRole = await getActorRole(groupId, actorId);
  if (actorRole !== "owner" && actorRole !== "admin") return res.status(403).json({ error: "Only group admins can review join requests" });
  const decision = req.body?.decision as string;
  if (!["approve", "reject", "block"].includes(decision)) return res.status(400).json({ error: "Decision must be approve, reject, or block" });
  const [request] = await db.select().from(groupJoinRequestsTable)
    .where(and(eq(groupJoinRequestsTable.id, requestId), eq(groupJoinRequestsTable.groupId, groupId), eq(groupJoinRequestsTable.status, "pending")));
  if (!request) return res.status(404).json({ error: "Join request not found" });
  const status = decision === "approve" ? "approved" : "rejected";
  await db.update(groupJoinRequestsTable).set({ status, reviewedBy: actorId, reviewedAt: new Date() }).where(eq(groupJoinRequestsTable.id, requestId));
  if (decision === "approve") {
    const [membership] = await db.update(groupMembersTable).set({ status: "active", mutedUntil: null })
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, request.userId)))
      .returning({ id: groupMembersTable.id });
    if (!membership) {
      const [trust] = await db.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, request.userId));
      await db.insert(groupMembersTable).values({ groupId, userId: request.userId, role: "member", trustScoreAtJoin: trust?.uti ?? null }).onConflictDoNothing();
    }
  } else {
    await db.delete(groupMembersTable).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, request.userId), eq(groupMembersTable.status, "pending")));
    if (decision === "block") {
      await db.insert(groupBansTable).values({ groupId, userId: request.userId, bannedBy: actorId, reason: "Blocked from join request" }).onConflictDoNothing();
      await db.update(groupMembersTable).set({ status: "banned" }).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, request.userId)));
    }
  }
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: `join_request_${decision}`, details: { userId: request.userId } });
  return res.json({ ok: true, status });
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
      .where(and(eq(postsTable.groupId, groupId), eq(postsTable.authorId, targetUserId)));
    await deletePostsPermanently(posts.map(({ id }) => id));
  }
  await db.delete(groupMembersTable).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "member_removed", details: { userId: targetUserId } });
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
      .where(and(eq(postsTable.groupId, groupId), eq(postsTable.authorId, targetUserId)));
    await deletePostsPermanently(posts.map(({ id }) => id));
  }
  await db.insert(groupBansTable).values({ groupId, userId: targetUserId, bannedBy: actorId, reason: req.body?.reason || null }).onConflictDoNothing();
  await db.update(groupMembersTable).set({ status: "banned" })
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId, action: "member_banned", details: { userId: targetUserId } });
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
  await db.delete(groupBansTable).where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, targetUserId)));
  await db.update(groupMembersTable).set({ status: "active" }).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId), eq(groupMembersTable.status, "banned")));
  return res.json({ ok: true });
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
  const [target] = await db.select({ role: groupMembersTable.role }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId)));
  if (!target) return res.status(404).json({ error: "Member not found" });
  if (!canRestrictGroupMember(actorRole, target.role as GroupRole)) return res.status(403).json({ error: "You cannot restrict this member" });
  const [updated] = await db.update(groupMembersTable).set({ status: req.body.status, mutedUntil })
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, targetUserId), ne(groupMembersTable.status, "banned")))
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
  await deletePostsPermanently([post.id]);
  return res.json({ ok: true });
});

groupAdminRouter.get("/:id/my-role", requireAuth, async (req, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const groupId = Number(req.params.id);
  if (!Number.isFinite(groupId)) return res.status(400).json({ error: "Invalid id" });
  const role = await getActorRole(groupId, userId);
  return res.json({ role });
});

// ensure sql import retained for future use
void sql;
