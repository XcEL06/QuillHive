import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { db } from "@workspace/db";
import { groupsTable, groupMembersTable, groupJoinRequestsTable, groupBansTable, groupPostDetailsTable, groupPinnedPostsTable, groupActivityLogsTable, groupSlugHistoryTable, postsTable, jobsTable, userTrustScoresTable, commentsTable, reportsTable, usersTable } from "@workspace/db/schema";
import { eq, and, sql, ilike, desc, inArray, gte, ne, or } from "drizzle-orm";
import { getSessionUserId } from "../lib/auth";
import { loadCurrentUser } from "../lib/auth-types";
import { enrichPost, enrichPosts } from "../features/profiles/profile.service";
import { softRemoveGroupPosts } from "../features/groups/groupPostRemoval";
import { canReportGroupPost, pickOwnerSuccessor } from "../features/groups/groupGuards";
import { escapeLike, likeContainsPattern } from "../lib/likeEscape";
import { isBlockedBetween } from "../features/safety/blocks.service";
import { postVisibilityCondition } from "../features/posts/postVisibility";
import { sanitizePlain, sanitizeRichText } from "../lib/sanitize";
import { deleteCachePattern } from "../lib/cache";
import { assessGroupReputation, readTrustScoreAtJoin } from "../features/groups/groupReputation";
import { isValidMediaUrl } from "../features/uploads/upload.logic";
import { assertOwnedMediaUrls } from "../features/uploads/upload.ownership";
import { evaluateGroupPostReview, requiresManualJoinReview } from "../features/groups/groupPermissions";
import { canViewGroupMetadata, isPrivateGroup } from "../features/groups/groupCard";

const router = Router();
// Canonical resolution: numeric id, publicId, current slug and old
// (renamed) slugs all resolve to the same group. Responses carry the
// current slug so clients can redirect to the canonical URL.
router.param("id", async (req: Request, res: Response, next: NextFunction, id: string) => {
  if (/^\d+$/.test(id)) return next();
  try {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const [group] = await db.select({ id: groupsTable.id }).from(groupsTable)
      .where(isUuid ? eq(groupsTable.publicId, id) : eq(groupsTable.slug, id.toLowerCase()));
    if (group) {
      req.params.id = String(group.id);
      return next();
    }
    if (!isUuid) {
      const [historical] = await db.select({ groupId: groupSlugHistoryTable.groupId })
        .from(groupSlugHistoryTable).where(eq(groupSlugHistoryTable.slug, id.toLowerCase()));
      if (historical) {
        req.params.id = String(historical.groupId);
        return next();
      }
    }
    return res.status(404).json({ error: "Group not found" });
  } catch (error) {
    return next(error);
  }
});

export function normalizeGroupCreateInput(input: Record<string, any> = {}) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const requestedType = typeof input.type === "string" ? input.type.trim().toLowerCase() : "";
  const legacyPrivacy = typeof input.privacy === "string" ? input.privacy.trim().toLowerCase() : "";
  if (legacyPrivacy && !["open", "public", "private"].includes(legacyPrivacy)) throw new Error("Group privacy must be open, public, or private");
  const type = requestedType === "secret" ? "private" : requestedType || (legacyPrivacy === "private" ? "private" : "public");
  const explicitPrivacy = ["open", "public", "private"].includes(legacyPrivacy);
  const privacy = explicitPrivacy
    ? legacyPrivacy
    : requestedType === "secret"
      ? "private"
      : requestedType === "private"
        ? "public"
        : "open";

  if (!name) throw new Error("Name is required");
  if (name.length > 80) throw new Error("Group name must be 80 characters or fewer");
  if (!["public", "private", "secret"].includes(type)) throw new Error("Group type must be public, private, or secret");
  if (!["open", "public", "private"].includes(privacy)) throw new Error("Group privacy must be open, public, or private");

  const description = typeof input.description === "string" ? input.description.trim() || null : input.description ?? null;
  if (typeof description === "string" && description.length > 280) throw new Error("Description must be 280 characters or fewer");
  const category = typeof input.category === "string" && input.category.trim() ? input.category.trim() : "general";
  const rules = Array.isArray(input.rules)
    ? input.rules
    : typeof input.rules === "string"
      ? input.rules.split("\n")
      : [];
  const normalizedRules = rules.map((rule: unknown) => String(rule).trim()).filter(Boolean);
  if (normalizedRules.length > 5 || normalizedRules.some((rule: string) => rule.length > 240)) {
    throw new Error("Groups can have up to 5 rules, each 240 characters or fewer");
  }
  const tags = Array.isArray(input.tags)
    ? input.tags.filter((tag: unknown): tag is string => typeof tag === "string").map((tag: string) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, 20)
    : [];
  const coverImage = input.coverImage || input.coverUrl || null;
  // The web client sends the uploaded icon as iconUrl (create) / iconImage;
  // accept every alias so an uploaded icon is never silently dropped.
  const iconImage = input.iconImage || input.iconUrl || input.avatarUrl || null;
  for (const [field, value] of [["coverUrl", coverImage], ["iconUrl", iconImage]] as const) {
    if (value !== null && !isValidMediaUrl(value)) {
      throw new Error(`${field} must be an uploaded file URL or an http(s) URL`);
    }
  }

  return {
    name,
    description,
    category,
    tags,
    iconImage,
    avatarUrl: iconImage,
    coverImage,
    coverUrl: coverImage,
    privacy,
    type,
    rules: normalizedRules,
    isAnnouncementOnly: Boolean(input.isAnnouncementOnly),
    features: { eventsEnabled: false },
  };
}

export function canCreateGroupPost({ status, role, isAnnouncementOnly, announcementPolicy = "admins", type, mutedUntil }: {
  status: string;
  role: string;
  isAnnouncementOnly: boolean;
  announcementPolicy?: string;
  type: string;
  mutedUntil?: Date | string | null;
}): boolean {
  const muteExpired = status === "muted" && mutedUntil != null && new Date(mutedUntil).getTime() <= Date.now();
  if (status !== "active" && !muteExpired) return false;
  if (type === "announcement") return announcementPolicy === "owner" ? role === "owner" : ["owner", "admin"].includes(role);
  if (isAnnouncementOnly) return false;
  if (type === "opportunity_reshare") return true;
  return ["discussion", "poll", "question"].includes(type);
}

function makeGroupSlug(name: string, ownerId: number): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "community";
  return `${base}-${ownerId}-${Date.now().toString(36)}`;
}

export function groupCreateErrorMessage(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && ["42703", "42P01", "42704", "42883", "42701"].includes(code)) {
      return "Group creation is temporarily unavailable because the database schema needs an update. Please try again later.";
    }
    current = (current as { cause?: unknown }).cause;
  }
  return "Could not create group. Please try again.";
}

export function canViewGroupPosts(privacy: string, isMember: boolean, isSuperAdmin: boolean): boolean {
  return privacy !== "private" || isMember || isSuperAdmin;
}

export function getGroupJoinAction(privacy: string): "join" | "request" | "invite" {
  // Private groups are previewable (about/rules/member count) and
  // joinable by request; posts stay members-only. Legacy secret
  // groups remain invite-only (handled by type check at join time).
  if (privacy === "private" || privacy === "public") return "request";
  return "join";
}

function getViewerId(req: any): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

async function getGroupRole(groupId: number, userId: number): Promise<string | null> {
  const [group] = await db.select({ creatorId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (group?.creatorId === userId) return "owner";
  const [member] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status })
    .from(groupMembersTable).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, userId)));
  return member?.status === "active" ? member.role : null;
}

function canModerateGroup(role: string | null): boolean {
  return role === "owner" || role === "admin" || role === "moderator";
}

/**
 * Batch-enrich a page of groups in a constant number of queries
 * (member counts, post counts, viewer memberships, pending requests)
 * instead of ~4 queries per group.
 */
async function enrichGroups(groups: any[], viewerId: number | null, isSuperAdmin = false) {
  if (groups.length === 0) return [];
  const groupIds = groups.map((g) => g.id);
  const memberCounts = await db.select({
    groupId: groupMembersTable.groupId,
    count: sql<number>`count(*)::int`,
  }).from(groupMembersTable)
    .where(and(inArray(groupMembersTable.groupId, groupIds), inArray(groupMembersTable.status, ["active", "muted"])))
    .groupBy(groupMembersTable.groupId);
  const postCounts = await db.select({
    groupId: postsTable.groupId,
    count: sql<number>`count(*)::int`,
  }).from(postsTable)
    .where(and(inArray(postsTable.groupId, groupIds), eq(postsTable.isPublished, true), eq(postsTable.isArchived, false), eq(postsTable.isDeleted, false), postVisibilityCondition(viewerId, isSuperAdmin)))
    .groupBy(postsTable.groupId);
  const memberCountByGroup = new Map(memberCounts.map((r) => [r.groupId, r.count]));
  const postCountByGroup = new Map(postCounts.map((r) => [r.groupId as number, r.count]));

  const membershipByGroup = new Map<number, { role: string; status: string; mutedUntil: Date | null }>();
  const pendingByGroup = new Set<number>();
  if (viewerId) {
    const memberships = await db.select({
      groupId: groupMembersTable.groupId,
      role: groupMembersTable.role,
      status: groupMembersTable.status,
      mutedUntil: groupMembersTable.mutedUntil,
    }).from(groupMembersTable)
      .where(and(inArray(groupMembersTable.groupId, groupIds), eq(groupMembersTable.userId, viewerId)));
    const expiredMuteGroupIds: number[] = [];
    for (const m of memberships) {
      if (m.status === "muted" && m.mutedUntil && m.mutedUntil <= new Date()) {
        expiredMuteGroupIds.push(m.groupId);
        membershipByGroup.set(m.groupId, { ...m, status: "active", mutedUntil: null });
      } else {
        membershipByGroup.set(m.groupId, m);
      }
    }
    if (expiredMuteGroupIds.length > 0) {
      await db.update(groupMembersTable).set({ status: "active", mutedUntil: null })
        .where(and(inArray(groupMembersTable.groupId, expiredMuteGroupIds), eq(groupMembersTable.userId, viewerId), eq(groupMembersTable.status, "muted")));
    }
    const pending = await db.select({ groupId: groupJoinRequestsTable.groupId }).from(groupJoinRequestsTable)
      .where(and(inArray(groupJoinRequestsTable.groupId, groupIds), eq(groupJoinRequestsTable.userId, viewerId), eq(groupJoinRequestsTable.status, "pending")));
    for (const row of pending) pendingByGroup.add(row.groupId);
  }

  return groups.map((group) => {
    const membership = membershipByGroup.get(group.id);
    const isMember = ["active", "muted"].includes(membership?.status ?? "");
    return {
      ...group,
      ownerId: group.creatorId,
      memberCount: memberCountByGroup.get(group.id) ?? 0,
      postCount: postCountByGroup.get(group.id) ?? 0,
      membersCount: memberCountByGroup.get(group.id) ?? 0,
      postsCount: postCountByGroup.get(group.id) ?? 0,
      isMember,
      isInvited: membership?.status === "invited",
      memberRole: isMember ? membership?.role ?? null : group.creatorId === viewerId ? "owner" : null,
      hasPendingJoinRequest: pendingByGroup.has(group.id),
    };
  });
}

async function enrichGroup(group: any, viewerId: number | null, isSuperAdmin = false) {
  const [enriched] = await enrichGroups([group], viewerId, isSuperAdmin);
  return enriched;
}

router.get("/", async (req, res) => {
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  const category = typeof req.query.category === "string" ? req.query.category.trim().slice(0, 80) : "";
  const scope = req.query.scope === "joined" ? "joined" : "discover";
  const requestedPage = Number.parseInt(req.query.page as string, 10);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 10_000) : 1;
  const limit = 20;
  // Membership scope/visibility as EXISTS subqueries instead of loading
  // every group id the viewer belongs to into memory and an IN list.
  const viewerIsMember = viewerId
    ? sql`EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = ${groupsTable.id} AND gm.user_id = ${viewerId} AND gm.status IN ('active', 'muted'))`
    : sql`FALSE`;
  const conditions: any[] = [
    eq(groupsTable.isDeleted, false),
    eq(groupsTable.isArchived, false),
  ];
  if (search) {
    const searchPattern = likeContainsPattern(search);
    conditions.push(or(
      ilike(groupsTable.name, searchPattern),
      ilike(groupsTable.description, searchPattern),
      ilike(groupsTable.category, searchPattern),
      sql`coalesce(array_to_string(${groupsTable.tags}, ' '), '') ilike ${searchPattern}`,
    )!);
  }
  if (category) conditions.push(ilike(groupsTable.category, escapeLike(category)));
  if (scope === "joined") {
    if (!viewerId) return res.json({ groups: [], total: 0, page });
    conditions.push(or(viewerIsMember, eq(groupsTable.creatorId, viewerId))!);
  }
  if (viewer?.role !== "super_admin") {
    conditions.push(or(
      and(ne(groupsTable.privacy, "private"), ne(groupsTable.type, "secret")),
      viewerId ? eq(groupsTable.creatorId, viewerId) : sql`FALSE`,
      viewerIsMember,
    )!);
  }

  const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`count(*)::int` })
    .from(groupsTable)
    .where(and(...conditions));
  const sort = ["activity", "members", "newest"].includes(String(req.query.sort)) ? String(req.query.sort) : "newest";
  const activityOrder = sql`(SELECT count(*) FROM posts browse_post WHERE browse_post.group_id = ${groupsTable.id} AND browse_post.is_published = true AND browse_post.is_deleted = false AND browse_post.is_archived = false AND browse_post.created_at > now() - interval '30 days') DESC`;
  const membersOrder = sql`(SELECT count(*) FROM group_members browse_member WHERE browse_member.group_id = ${groupsTable.id} AND browse_member.status IN ('active', 'muted')) DESC`;
  const groups = await db.select().from(groupsTable).where(and(...conditions))
    .orderBy(
      sql`(case when ${groupsTable.isPromoted} = true and (${groupsTable.promotedUntil} is null or ${groupsTable.promotedUntil} > now()) then 0 else 1 end)`,
      ...(sort === "activity" ? [activityOrder] : sort === "members" ? [membersOrder] : []),
      desc(groupsTable.createdAt),
    )
    .limit(limit)
    .offset((page - 1) * limit);
  const enriched = await enrichGroups(groups, viewerId, viewer?.role === "super_admin");

  return res.json({ groups: enriched, total, page, limit, sort });
});

// Suggested groups: public, active groups the viewer has not joined,
// ranked by shared category/tags with their groups, then recent
// activity. Anonymous viewers get active public groups. Capped page.
router.get("/suggested", async (req, res) => {
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const limit = Math.min(20, Math.max(1, Number.parseInt(req.query.limit as string, 10) || 8));
  let categories: string[] = [];
  let tags: string[] = [];
  if (viewerId) {
    const mine = await db.select({ category: groupsTable.category, tags: groupsTable.tags })
      .from(groupsTable)
      .innerJoin(groupMembersTable, eq(groupMembersTable.groupId, groupsTable.id))
      .where(and(eq(groupMembersTable.userId, viewerId), inArray(groupMembersTable.status, ["active", "muted"])))
      .limit(50);
    categories = [...new Set(mine.map((g) => g.category).filter(Boolean))].slice(0, 10);
    tags = [...new Set(mine.flatMap((g) => g.tags ?? []))].slice(0, 20);
  }
  const notJoined = viewerId
    ? sql`NOT EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = ${groupsTable.id} AND gm.user_id = ${viewerId} AND gm.status IN ('active', 'muted', 'pending', 'invited', 'banned')) AND ${groupsTable.creatorId} <> ${viewerId}`
    : sql`TRUE`;
  const affinity = categories.length || tags.length
    ? sql`(case when ${groupsTable.category} IN (${sql.join(categories.length ? categories.map((c) => sql`${c}`) : [sql`''`], sql`, `)}) then 2 else 0 end)
        + (case when ${groupsTable.tags} && ARRAY[${sql.join(tags.length ? tags.map((t) => sql`${t}`) : [sql`''`], sql`, `)}]::text[] then 1 else 0 end)`
    : sql`0`;
  const groups = await db.select().from(groupsTable).where(and(
    eq(groupsTable.isDeleted, false),
    eq(groupsTable.isArchived, false),
    ne(groupsTable.privacy, "private"),
    ne(groupsTable.type, "secret"),
    notJoined,
  )).orderBy(
    sql`${affinity} DESC`,
    sql`(SELECT count(*) FROM posts suggested_post WHERE suggested_post.group_id = ${groupsTable.id} AND suggested_post.is_published = true AND suggested_post.is_deleted = false AND suggested_post.is_archived = false AND suggested_post.created_at > now() - interval '30 days') DESC`,
    sql`(SELECT count(*) FROM group_members suggested_member WHERE suggested_member.group_id = ${groupsTable.id} AND suggested_member.status IN ('active', 'muted')) DESC`,
    desc(groupsTable.createdAt),
  ).limit(limit);
  const enriched = await enrichGroups(groups, viewerId, viewer?.role === "super_admin");
  return res.json({ groups: enriched, limit });
});

router.post("/", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  let normalized;
  try {
    normalized = normalizeGroupCreateInput(req.body ?? {});
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid group payload";
    return res.status(400).json({ error: message });
  }

  const ownership = await assertOwnedMediaUrls(viewerId, [normalized.coverUrl, normalized.avatarUrl]);
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });

  try {
    const [group] = await db.transaction(async (tx) => {
      const [createdGroup] = await tx.insert(groupsTable).values({
        name: normalized.name,
        slug: makeGroupSlug(normalized.name, viewerId),
        description: normalized.description,
        category: normalized.category,
        tags: normalized.tags,
        iconImage: normalized.iconImage,
        coverImage: normalized.coverImage,
        avatarUrl: normalized.avatarUrl,
        coverUrl: normalized.coverUrl,
        creatorId: viewerId,
        privacy: normalized.privacy,
        type: normalized.type,
        rules: normalized.rules,
        isAnnouncementOnly: normalized.isAnnouncementOnly,
        features: normalized.features,
      }).returning();

      if (!createdGroup) {
        throw new Error("Failed to create group");
      }

      await tx.insert(groupMembersTable).values({
        groupId: createdGroup.id,
        userId: viewerId,
        role: "owner",
        trustScoreAtJoin: (await tx.select({ uti: userTrustScoresTable.uti }).from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, viewerId)))[0]?.uti ?? null,
      }).onConflictDoNothing();

      const [membership] = await tx.select({ id: groupMembersTable.id })
        .from(groupMembersTable)
        .where(and(eq(groupMembersTable.groupId, createdGroup.id), eq(groupMembersTable.userId, viewerId)));

      if (!membership) {
        throw new Error("Creator membership was not recorded");
      }

      return [createdGroup] as const;
    });

    const enriched = await enrichGroup(group, viewerId);
    return res.status(201).json(enriched);
  } catch (error) {
    return res.status(500).json({ error: groupCreateErrorMessage(error) });
  }
});

const groupPostTypes = ["discussion", "poll", "question", "announcement"] as const;

router.post("/:id/posts", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid group id" });

  const { content, title, type = "discussion", tags = [], poll, attachments = [] } = req.body ?? {};
  if (typeof content !== "string" || !content.trim() || content.length > 50_000) {
    return res.status(400).json({ error: "Post content is required and must be 50,000 characters or fewer." });
  }
  if (![...groupPostTypes, "opportunity_reshare"].includes(type)) {
    return res.status(400).json({ error: "Groups support discussions, polls, questions, and announcements. Use an opportunity's share action to bring it into the group." });
  }

  const [group] = await db.select({
    isAnnouncementOnly: groupsTable.isAnnouncementOnly,
    announcementPolicy: groupsTable.announcementPolicy,
    requireApprovalFirstThree: groupsTable.requireApprovalFirstThree,
    requireApprovalAll: groupsTable.requireApprovalAll,
    minPostReputation: groupsTable.minPostReputation,
    minReviewBypassReputation: groupsTable.minReviewBypassReputation,
    name: groupsTable.name,
    isArchived: groupsTable.isArchived,
  }).from(groupsTable).where(and(eq(groupsTable.id, groupId), eq(groupsTable.isDeleted, false)));
  if (!group) return res.status(404).json({ error: "Group not found" });
  if (group.isArchived) return res.status(403).json({ error: "This group is archived and no longer accepts posts" });
  const [postBan] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, viewerId)));
  if (postBan) return res.status(403).json({ error: "You are banned from this group" });
  const [membership] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status, mutedUntil: groupMembersTable.mutedUntil })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
  if (!membership) return res.status(403).json({ error: "Join this group before posting" });
  if (!canCreateGroupPost({ status: membership.status, role: membership.role, isAnnouncementOnly: group.isAnnouncementOnly, announcementPolicy: group.announcementPolicy, type, mutedUntil: membership.mutedUntil })) {
    return res.status(403).json({ error: "You do not have permission to create this post in the group." });
  }

  if (type === "announcement") {
    const [recentAnnouncement] = await db.select({ id: groupPostDetailsTable.id })
      .from(groupPostDetailsTable)
      .where(and(
        eq(groupPostDetailsTable.groupId, groupId),
        eq(groupPostDetailsTable.isAnnouncement, true),
        gte(groupPostDetailsTable.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
      ))
      .limit(1);
    if (recentAnnouncement) return res.status(429).json({ error: "This group can publish one announcement every 24 hours." });
  }
  if (membership.status === "muted" && membership.mutedUntil && membership.mutedUntil <= new Date()) {
    await db.update(groupMembersTable).set({ status: "active", mutedUntil: null })
      .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
  }

  const reputationThresholds = [group.minPostReputation, group.minReviewBypassReputation].filter((value): value is number => value !== null);
  const reputation = reputationThresholds.length
    ? await assessGroupReputation(viewerId, Math.max(...reputationThresholds))
    : { score: null, status: "not_required" as const, reviewReason: null };
  const [authorPostCount] = await db.select({ count: sql<number>`count(*)::int` }).from(postsTable)
    .where(and(eq(postsTable.groupId, groupId), eq(postsTable.authorId, viewerId), eq(postsTable.isDeleted, false)));
  const { needsApproval, approvalReason } = evaluateGroupPostReview({
    requireApprovalAll: group.requireApprovalAll,
    requireApprovalFirstThree: group.requireApprovalFirstThree,
    authorPostCount: authorPostCount?.count ?? 0,
    minPostReputation: group.minPostReputation,
    minReviewBypassReputation: group.minReviewBypassReputation,
    reputationStatus: reputation.status,
    reputationScore: reputation.score,
  });

  let pollData: { options: string[]; endsAt: string | null; allowMultiple: boolean; votes: Record<string, number[]> } | null = null;
  if (type === "poll") {
    const options = Array.isArray(poll?.options)
      ? poll.options.map((option: unknown) => typeof option === "string" ? sanitizePlain(option).slice(0, 120) : "").filter(Boolean).slice(0, 6)
      : [];
    if (options.length < 2 || options.length > 5) return res.status(400).json({ error: "Polls need between two and five non-empty options." });
    const duration = ["1d", "3d", "1w", "never"].includes(poll.duration) ? poll.duration : "1d";
    const durationMs = duration === "1d" ? 24 * 60 * 60 * 1000 : duration === "3d" ? 3 * 24 * 60 * 60 * 1000 : duration === "1w" ? 7 * 24 * 60 * 60 * 1000 : null;
    const endsAt = durationMs ? new Date(Date.now() + durationMs).toISOString() : null;
    pollData = { options, endsAt, allowMultiple: Boolean(poll.allowMultiple), votes: {} };
  }

  if (type === "question" && (typeof title !== "string" || !title.trim())) {
    return res.status(400).json({ error: "Add a title to your question." });
  }
  const normalizedTags = Array.isArray(tags)
    ? tags.filter((tag: unknown): tag is string => typeof tag === "string").map((tag: string) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, type === "question" ? 3 : 12)
    : [];
  if (!Array.isArray(attachments) || attachments.length > 4 || attachments.some((attachment: any) => !attachment || !isValidMediaUrl(attachment.url) || !attachment.mimeType?.startsWith("image/"))) {
    return res.status(400).json({ error: "Group posts support up to four image attachments." });
  }
  const attachmentOwnership = await assertOwnedMediaUrls(viewerId, attachments.map((a: any) => a.url));
  if (!attachmentOwnership.ok) return res.status(attachmentOwnership.status).json({ error: attachmentOwnership.error });
  const normalizedAttachments = attachments;
  const cleanContent = sanitizeRichText(content.trim());
  const [post] = await db.insert(postsTable).values({
    authorId: viewerId,
    title: typeof title === "string" ? sanitizePlain(title).slice(0, 180) || null : null,
    content: cleanContent,
    excerpt: sanitizePlain(cleanContent).slice(0, 500),
    type: "post",
    visibility: "public",
    tags: JSON.stringify(normalizedTags),
    attachments: JSON.stringify(normalizedAttachments),
    imageUrl: normalizedAttachments[0]?.url ?? null,
    groupId,
    isPublished: !needsApproval,
  }).returning();
  const [details] = await db.insert(groupPostDetailsTable).values({
    postId: post.id,
    groupId,
    type,
    poll: pollData,
    question: type === "question" ? { isAnswered: false, bestAnswerId: null } : null,
    isAnnouncement: type === "announcement",
    isPinned: type === "announcement",
    approvalStatus: needsApproval ? "pending" : "approved",
    approvalReason,
  }).returning();
  if (type === "announcement" && !needsApproval) {
    if (!needsApproval) await db.insert(groupPinnedPostsTable).values({ groupId, postId: post.id, pinnedBy: viewerId });
  }
  await db.insert(groupActivityLogsTable).values({
    groupId,
    actorId: viewerId,
    action: needsApproval ? "post_pending" : type === "announcement" ? "announcement_posted" : "post_created",
    details: { postId: post.id, type },
  });
  // Mentions only once the post is actually published: notifying
  // mentioned users about a pending-approval post leaks its existence
  // (and content link) before moderators approve it. The approval
  // endpoint processes mentions when it publishes the post.
  if (!needsApproval) {
    import("../features/mentions/mentions.routes")
      .then(module => module.processMentions(post.id, cleanContent, viewerId))
      .catch(() => {});
  }
  // Only notify once the announcement is actually published; pending
  // announcements notify from the approval endpoint instead (notifying
  // here too sent members to a post they could not see, then duplicated).
  if (type === "announcement" && !needsApproval) {
    const recipients = await db.select({ userId: groupMembersTable.userId })
      .from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, groupId), inArray(groupMembersTable.status, ["active", "muted"])));
    const { notifyMany } = await import("../features/notifications/notification.service");
    await notifyMany({
      userIds: recipients.map(({ userId }) => userId),
      actorId: viewerId,
      type: "group_announcement",
      title: "New group announcement",
      message: `A new announcement was posted in ${group.name}.`,
      url: `/g/${groupId}`,
      postId: post.id,
      groupId,
      dedupeKey: `group_announcement:${post.id}`,
      dedupeWindowMs: 0,
    });
  }
  return res.status(201).json({ ...(await enrichPost(post, viewerId)), groupDetails: details });
});

router.post("/:id/opportunities/:opportunityId/reshare", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const opportunityId = Number(req.params.opportunityId);
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(opportunityId) || opportunityId <= 0) {
    return res.status(400).json({ error: "Invalid group or opportunity id" });
  }

  const [group] = await db.select({
    isDeleted: groupsTable.isDeleted,
    isArchived: groupsTable.isArchived,
    isAnnouncementOnly: groupsTable.isAnnouncementOnly,
    announcementPolicy: groupsTable.announcementPolicy,
    requireApprovalFirstThree: groupsTable.requireApprovalFirstThree,
    requireApprovalAll: groupsTable.requireApprovalAll,
    minPostReputation: groupsTable.minPostReputation,
    minReviewBypassReputation: groupsTable.minReviewBypassReputation,
    name: groupsTable.name,
  }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted || group.isArchived) return res.status(404).json({ error: "Group not found" });

  const [membership] = await db.select({
    status: groupMembersTable.status,
    role: groupMembersTable.role,
    mutedUntil: groupMembersTable.mutedUntil,
  })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
  if (!membership || !canCreateGroupPost({
    status: membership.status,
    role: membership.role,
    isAnnouncementOnly: group.isAnnouncementOnly,
    announcementPolicy: group.announcementPolicy,
    type: "opportunity_reshare",
    mutedUntil: membership.mutedUntil,
  })) return res.status(403).json({ error: "You do not have permission to reshare opportunities in this group" });

  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, viewerId)));
  if (ban) return res.status(403).json({ error: "You are banned from this group" });

  const [opportunity] = await db.select().from(jobsTable).where(and(
    eq(jobsTable.id, opportunityId),
    eq(jobsTable.isActive, true),
    eq(jobsTable.isApproved, true),
    eq(jobsTable.moderationStatus, "published"),
  ));
  if (!opportunity) return res.status(404).json({ error: "Opportunity not found or unavailable" });

  const snapshot = {
    title: opportunity.title,
    budget: opportunity.budget,
    currency: null,
    type: opportunity.type,
  };
  const reputationThresholds = [group.minPostReputation, group.minReviewBypassReputation].filter((value): value is number => value !== null);
  const reputation = reputationThresholds.length
    ? await assessGroupReputation(viewerId, Math.max(...reputationThresholds))
    : { score: null, status: "not_required" as const, reviewReason: null };
  const [authorPostCount] = await db.select({ count: sql<number>`count(*)::int` }).from(postsTable)
    .where(and(eq(postsTable.groupId, groupId), eq(postsTable.authorId, viewerId), eq(postsTable.isDeleted, false)));
  const { needsApproval, approvalReason } = evaluateGroupPostReview({
    requireApprovalAll: group.requireApprovalAll,
    requireApprovalFirstThree: group.requireApprovalFirstThree,
    authorPostCount: authorPostCount?.count ?? 0,
    minPostReputation: group.minPostReputation,
    minReviewBypassReputation: group.minReviewBypassReputation,
    reputationStatus: reputation.status,
    reputationScore: reputation.score,
  });
  const [post] = await db.insert(postsTable).values({
    authorId: viewerId,
    title: sanitizePlain(opportunity.title).slice(0, 180),
    content: `<p>Shared an opportunity: <strong>${sanitizePlain(opportunity.title)}</strong></p>`,
    excerpt: sanitizePlain(opportunity.title).slice(0, 500),
    type: "post",
    visibility: "public",
    groupId,
    isPublished: !needsApproval,
  }).returning();
  const [details] = await db.insert(groupPostDetailsTable).values({
    postId: post.id,
    groupId,
    type: "opportunity_reshare",
    opportunityId,
    opportunitySnapshot: snapshot,
    approvalStatus: needsApproval ? "pending" : "approved",
    approvalReason,
  }).returning();
  return res.status(201).json({ ...(await enrichPost(post, viewerId)), groupDetails: details });
});

router.post("/:id/posts/:postId/vote", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const optionIndexes = Array.isArray(req.body?.optionIndexes) ? [...new Set(req.body.optionIndexes)] : [];
  if (!optionIndexes.length || optionIndexes.some((index: unknown) => !Number.isInteger(index))) {
    return res.status(400).json({ error: "Choose at least one poll option." });
  }

  const [group] = await db.select({ isArchived: groupsTable.isArchived, isDeleted: groupsTable.isDeleted })
    .from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if (group.isArchived) return res.status(403).json({ error: "This group is archived" });
  const [membership] = await db.select({ status: groupMembersTable.status })
    .from(groupMembersTable).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
  if (membership?.status !== "active") return res.status(403).json({ error: "Only active members can vote" });
  const [ban] = await db.select({ id: groupBansTable.id }).from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, viewerId)));
  if (ban) return res.status(403).json({ error: "You are banned from this group" });

  // Atomic vote: lock the poll row inside a transaction so concurrent
  // votes cannot read the same JSON, overwrite each other, and lose
  // votes (the previous read-modify-write raced).
  type VoteOutcome = { error: string; status: number } | { myVotes: number[]; voteCounts: number[] };
  const outcome: VoteOutcome = await db.transaction(async (tx): Promise<VoteOutcome> => {
    const [details] = await tx.select().from(groupPostDetailsTable)
      .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.postId, postId)))
      .for("update");
    if (!details || details.type !== "poll" || !details.poll) return { error: "Poll not found", status: 404 } as const;
    const [post] = await tx.select({ isPublished: postsTable.isPublished, isDeleted: postsTable.isDeleted })
      .from(postsTable).where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
    if (!post || post.isDeleted || !post.isPublished) return { error: "Poll not found", status: 404 } as const;

    const poll = details.poll;
    if (poll.endsAt && Date.parse(poll.endsAt) <= Date.now()) return { error: "This poll has ended", status: 400 } as const;
    if (optionIndexes.some((index: number) => index < 0 || index >= poll.options.length)) return { error: "Invalid poll option", status: 400 } as const;
    if (!poll.allowMultiple && optionIndexes.length > 1) return { error: "Choose only one option", status: 400 } as const;

    const votes: Record<string, number[]> = Object.fromEntries(Object.entries(poll.votes ?? {}).map(([index, userIds]) => [
      index,
      [...new Set(userIds.filter((userId) => userId !== viewerId))],
    ]));
    for (const index of optionIndexes as number[]) votes[String(index)] = [...(votes[String(index)] ?? []), viewerId];
    await tx.update(groupPostDetailsTable).set({ poll: { ...poll, votes } }).where(eq(groupPostDetailsTable.id, details.id));
    return {
      myVotes: optionIndexes as number[],
      voteCounts: poll.options.map((_, index) => votes[String(index)]?.length ?? 0),
    } as const;
  });
  if ("error" in outcome) return res.status(outcome.status).json({ error: outcome.error });
  return res.json(outcome);
});

router.post("/:id/posts/:postId/report", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const reason = req.body?.reason;
  if (!["spam", "harassment", "off_topic", "scam_reshare"].includes(reason)) return res.status(400).json({ error: "Choose a valid group report reason" });
  const viewer = await loadCurrentUser(req);
  const isSuperAdmin = viewer?.role === "super_admin";
  const [group] = await db.select({
    name: groupsTable.name,
    creatorId: groupsTable.creatorId,
    privacy: groupsTable.privacy,
    type: groupsTable.type,
    isDeleted: groupsTable.isDeleted,
  }).from(groupsTable).where(eq(groupsTable.id, groupId));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  const [membership] = await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
  const isMember = ["active", "muted"].includes(membership?.status ?? "") || group.creatorId === viewerId;

  // Dedupe, count and escalation are decided under a lock on the post
  // row so concurrent reports cannot double-insert or skip escalation.
  type ReportOutcome = { error: string; status: number } | { reportId: number; escalated: boolean };
  const outcome: ReportOutcome = await db.transaction(async (tx): Promise<ReportOutcome> => {
    const [post] = await tx.select({
      id: postsTable.id,
      isPublished: postsTable.isPublished,
      authorId: postsTable.authorId,
    }).from(postsTable)
      .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId), eq(postsTable.isDeleted, false)))
      .for("update");
    if (!post) return { error: "Group post not found", status: 404 } as const;
    // Reporting requires view access to the post.
    if (!canReportGroupPost({
      privacy: group.privacy,
      type: group.type,
      isMember,
      isSuperAdmin,
      postPublished: post.isPublished,
    })) {
      return { error: "Group post not found", status: 404 } as const;
    }
    const [existing] = await tx.select({ id: reportsTable.id }).from(reportsTable)
      .where(and(eq(reportsTable.targetType, "group_post"), eq(reportsTable.targetId, postId), eq(reportsTable.reporterId, viewerId), inArray(reportsTable.status, ["group_review", "pending"])));
    if (existing) return { error: "You already reported this post", status: 409 } as const;
    const [count] = await tx.select({ total: sql<number>`count(*)::int` }).from(reportsTable)
      .where(and(eq(reportsTable.targetType, "group_post"), eq(reportsTable.targetId, postId), inArray(reportsTable.status, ["group_review", "pending"])));
    const escalated = (count?.total ?? 0) + 1 >= 3;
    const [report] = await tx.insert(reportsTable).values({
      reporterId: viewerId,
      targetType: "group_post",
      targetId: postId,
      reason,
      category: "group_content",
      status: escalated ? "pending" : "group_review",
    }).returning({ id: reportsTable.id });
    if (escalated) {
      await tx.update(reportsTable).set({ status: "pending" })
        .where(and(eq(reportsTable.targetType, "group_post"), eq(reportsTable.targetId, postId), eq(reportsTable.status, "group_review")));
    }
    return { reportId: report.id, escalated } as const;
  });
  if ("error" in outcome) return res.status(outcome.status).json({ error: outcome.error });
  const { escalated } = outcome;
  const moderators = await db.select({ userId: groupMembersTable.userId }).from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), inArray(groupMembersTable.role, ["admin", "moderator"]), eq(groupMembersTable.status, "active")));
  const { notify } = await import("../features/notifications/notification.service");
  const recipients = escalated
    ? await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.role, "super_admin")).limit(20)
    : [{ id: group.creatorId }, ...moderators.map(member => ({ id: member.userId }))];
  await Promise.all([...new Map(recipients.filter(recipient => recipient.id > 0).map(r => [r.id, r])).values()].map(recipient => notify({
    userId: recipient.id,
    actorId: viewerId,
    type: "system",
    title: escalated ? "Group post report escalated" : "Group post reported",
    message: escalated ? "A group post received three reports and needs review." : `A post in ${group.name ?? "a group"} needs moderator review.`,
    url: `/g/${groupId}`,
    groupId,
    postId,
  })));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: viewerId, action: "post_reported", details: { postId, reportId: outcome.reportId } });
  return res.status(201).json({ ok: true, escalated });
});

router.patch("/:id/posts/:postId/comments", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled must be a boolean" });
  const [post] = await db.select({ authorId: postsTable.authorId }).from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  const role = await getGroupRole(groupId, viewerId);
  if (post.authorId !== viewerId && !canModerateGroup(role)) return res.status(403).json({ error: "Forbidden" });
  const [details] = await db.update(groupPostDetailsTable).set({ commentsEnabled: req.body.enabled })
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.postId, postId)))
    .returning({ commentsEnabled: groupPostDetailsTable.commentsEnabled });
  return details ? res.json(details) : res.status(404).json({ error: "Group post not found" });
});

router.post("/:id/posts/:postId/archive", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const [post] = await db.select({ authorId: postsTable.authorId, isDeleted: postsTable.isDeleted }).from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  const role = await getGroupRole(groupId, viewerId);
  const isSuperAdmin = (await loadCurrentUser(req))?.role === "super_admin";
  if (post.authorId !== viewerId && !canModerateGroup(role) && !isSuperAdmin) return res.status(403).json({ error: "Forbidden" });
  await db.update(postsTable).set({
    isArchived: true,
    archiveType: post.authorId === viewerId && !isSuperAdmin ? "owner" : "moderation",
    updatedAt: new Date(),
  }).where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: viewerId, action: "post_archived", details: { postId } });
  await deleteCachePattern("feed:*");
  return res.json({ ok: true, archived: true });
});

router.delete("/:id/posts/:postId/archive", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const role = await getGroupRole(groupId, viewerId);
  const isSuperAdmin = (await loadCurrentUser(req))?.role === "super_admin";
  const [post] = await db.select({
    authorId: postsTable.authorId,
    archiveType: postsTable.archiveType,
  }).from(postsTable).where(and(
    eq(postsTable.id, postId),
    eq(postsTable.groupId, groupId),
    eq(postsTable.isArchived, true),
    eq(postsTable.isDeleted, false),
  ));
  if (!post) return res.status(404).json({ error: "Archived group post not found" });
  const ownerCanRestore = post.authorId === viewerId && post.archiveType === "owner";
  const moderatorCanRestore = canModerateGroup(role) && post.archiveType === "moderation";
  if (!ownerCanRestore && !moderatorCanRestore && !isSuperAdmin) return res.status(403).json({ error: "You cannot restore this group post" });
  await db.update(postsTable).set({ isArchived: false, updatedAt: new Date() })
    .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
  await db.insert(groupActivityLogsTable).values({ groupId, actorId: viewerId, action: "post_restored", details: { postId } });
  await deleteCachePattern("feed:*");
  return res.json({ ok: true, archived: false });
});

router.post("/:id/posts/:postId/best-answer", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  const postId = Number(req.params.postId);
  const commentId = Number(req.body?.commentId);
  if (!Number.isInteger(commentId) || commentId <= 0) return res.status(400).json({ error: "A valid answer is required" });

  const [details] = await db.select().from(groupPostDetailsTable)
    .where(and(eq(groupPostDetailsTable.groupId, groupId), eq(groupPostDetailsTable.postId, postId)));
  if (!details || details.type !== "question" || !details.question) return res.status(404).json({ error: "Question not found" });
  const [post] = await db.select({ authorId: postsTable.authorId }).from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.groupId, groupId)));
  if (!post) return res.status(404).json({ error: "Question not found" });
  const [membership] = await db.select({ role: groupMembersTable.role, status: groupMembersTable.status })
    .from(groupMembersTable).where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, viewerId)));
  const canChoose = post.authorId === viewerId || (membership?.status === "active" && ["owner", "admin"].includes(membership.role));
  if (!canChoose) return res.status(403).json({ error: "Only the question author or a group moderator can select the best answer" });
  if (details.question.isAnswered) return res.status(409).json({ error: "This question already has a best answer." });
  const [comment] = await db.select({ id: commentsTable.id, authorId: commentsTable.authorId }).from(commentsTable)
    .where(and(eq(commentsTable.id, commentId), eq(commentsTable.postId, postId)));
  if (!comment) return res.status(404).json({ error: "Answer not found on this question" });
  const question = { isAnswered: true, bestAnswerId: commentId };
  // Atomic claim: only the first concurrent selection wins (and only
  // it awards reputation); later ones get a clean 409.
  const [claimed] = await db.update(groupPostDetailsTable).set({ question })
    .where(and(
      eq(groupPostDetailsTable.id, details.id),
      sql`coalesce(${groupPostDetailsTable.question}->>'isAnswered', 'false') <> 'true'`,
    ))
    .returning({ id: groupPostDetailsTable.id });
  if (!claimed) return res.status(409).json({ error: "This question already has a best answer." });
  const { addReputationEvent } = await import("../features/trust/reputation.service");
  await addReputationEvent(comment.authorId, "milestone", "Your reply was marked as the best answer", 5, `best-answer:${commentId}`);
  return res.json({ question });
});

router.get("/:id", async (req, res) => {
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const identifier = String(req.params.id);
  const id = Number(identifier);
  const [group] = await db.select().from(groupsTable).where(and(
    Number.isInteger(id) && id > 0 ? eq(groupsTable.id, id) : eq(groupsTable.slug, identifier),
    eq(groupsTable.isDeleted, false),
  ));
  if (!group) return res.status(404).json({ error: "Group not found" });

  // Plain privacy semantics: secret and archived groups are invisible
  // (404, no metadata) to non-members. Private groups give a
  // logged-in non-member a preview only, about, rules and member
  // count, with a request-to-join action, never posts, members or
  // activity. Logged-out viewers get 404 for private groups.
  // Open/public groups are readable by anyone.
  if ((isPrivateGroup(group) || group.isArchived) && group.creatorId !== viewerId && viewer?.role !== "super_admin") {
    const [membership] = viewerId ? await db.select({ id: groupMembersTable.id, status: groupMembersTable.status })
      .from(groupMembersTable).where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, viewerId))) : [];
    const isMember = Boolean(membership && ["active", "muted"].includes(membership.status));
    if (!canViewGroupMetadata(group, { isMember, isCreator: false })) {
      const isPreviewablePrivate = group.privacy === "private" && group.type !== "secret" && !group.isArchived && viewerId;
      if (!isPreviewablePrivate) {
        return res.status(404).json({ error: "Group not found" });
      }
      const [{ count: memberCount } = { count: 0 }] = await db.select({ count: sql<number>`count(*)::int` })
        .from(groupMembersTable)
        .where(and(eq(groupMembersTable.groupId, group.id), inArray(groupMembersTable.status, ["active", "muted"])));
      return res.json({
        id: group.id,
        name: group.name,
        slug: group.slug,
        canonicalSlug: group.slug,
        canonicalPath: `/g/${group.slug}`,
        description: group.description,
        category: group.category,
        tags: group.tags ?? [],
        rules: group.rules ?? [],
        avatarUrl: group.avatarUrl,
        iconImage: group.iconImage,
        coverUrl: group.coverUrl,
        coverImage: group.coverImage,
        privacy: group.privacy,
        type: group.type,
        isVerified: group.isVerified,
        createdAt: group.createdAt,
        memberCount,
        membersCount: memberCount,
        isMember: false,
        memberRole: null,
        hasPendingJoinRequest: membership?.status === "pending",
        isPreview: true,
      });
    }
  }

  const enriched = await enrichGroup(group, viewerId, viewer?.role === "super_admin");
  return res.json({ ...enriched, slug: group.slug, canonicalSlug: group.slug, canonicalPath: `/g/${group.slug}` });
});

router.delete("/:id", async (req, res) => {
  const actorId = getViewerId(req);
  if (!actorId) return res.status(401).json({ error: "Unauthorized" });
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) return res.status(400).json({ error: "Invalid group id" });

  // Soft-delete only: the group, its posts and memberships are
  // retained (hidden) so reports/appeals keep evidence. Permanent
  // purge belongs to an explicitly approved retention job, never to
  // this endpoint.
  const outcome = await db.transaction(async (tx) => {
    const [group] = await tx.select({ creatorId: groupsTable.creatorId, isDeleted: groupsTable.isDeleted })
      .from(groupsTable)
      .where(eq(groupsTable.id, groupId))
      .for("update");
    if (!group || group.isDeleted) return "missing" as const;
    if (group.creatorId !== actorId) return "forbidden" as const;
    const groupPosts = await tx.select({ id: postsTable.id })
      .from(postsTable)
      .where(and(eq(postsTable.groupId, groupId), eq(postsTable.isDeleted, false)));
    await softRemoveGroupPosts(groupPosts.map(({ id }) => id), tx);
    await tx.update(groupsTable).set({ isDeleted: true, isArchived: true })
      .where(eq(groupsTable.id, groupId));
    await tx.insert(groupActivityLogsTable).values({ groupId, actorId, action: "group_deleted", details: { softDelete: true } });
    return "deleted" as const;
  });

  if (outcome === "missing") return res.status(404).json({ error: "Group not found" });
  if (outcome === "forbidden") return res.status(403).json({ error: "Only the group owner can delete the group" });
  await deleteCachePattern("feed:*");
  return res.json({ ok: true });
});

router.post("/:id/join", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid group id" });

  const screeningAnswers = req.body?.screeningAnswers && typeof req.body.screeningAnswers === "object" && !Array.isArray(req.body.screeningAnswers)
    ? Object.fromEntries(Object.entries(req.body.screeningAnswers).slice(0, 10).map(([key, value]) => [String(key).slice(0, 80), String(value).slice(0, 500)]))
    : {};

  // The whole toggle (join / request / cancel / leave / accept invite
  // / owner succession) runs under a lock on the group row so
  // concurrent toggles cannot duplicate memberships or strand the
  // group without an owner.
  type Outcome =
    | { kind: "error"; status: number; error: string }
    | { kind: "left"; transferredTo?: number }
    | { kind: "joined" }
    | { kind: "requested"; reviewReason: string | null; groupName: string | null; creatorId: number };
  const outcome: Outcome = await db.transaction(async (tx): Promise<Outcome> => {
    const [group] = await tx.select({
      privacy: groupsTable.privacy,
      type: groupsTable.type,
      minJoinReputation: groupsTable.minJoinReputation,
      name: groupsTable.name,
      creatorId: groupsTable.creatorId,
      isArchived: groupsTable.isArchived,
      isDeleted: groupsTable.isDeleted,
    }).from(groupsTable).where(eq(groupsTable.id, id)).for("update");
    if (!group || group.isDeleted) return { kind: "error", status: 404, error: "Group not found" };

    const [existing] = await tx.select().from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId)));
    const isOwner = group.creatorId === viewerId;
    const leaving = existing && ["active", "muted", "pending"].includes(existing.status);

    if (!leaving) {
      // Joining (or accepting an invite) is blocked for archived
      // groups, banned users, and users in a mutual block with the
      // group owner. Leaving/cancelling stays allowed when archived.
      if (group.isArchived) return { kind: "error", status: 403, error: "This group is archived and no longer accepts members" };
      if (existing?.status === "banned") return { kind: "error", status: 403, error: "You are banned from this group" };
      const [ban] = await tx.select({ id: groupBansTable.id }).from(groupBansTable)
        .where(and(eq(groupBansTable.groupId, id), eq(groupBansTable.userId, viewerId)));
      if (ban) return { kind: "error", status: 403, error: "You are banned from this group" };
      if (!isOwner && await isBlockedBetween(viewerId, group.creatorId)) {
        return { kind: "error", status: 403, error: "You cannot join this group" };
      }
      if (group.type === "secret" && existing?.status !== "invited") {
        return { kind: "error", status: 404, error: "Secret groups are invite-only" };
      }
      const joinAction = getGroupJoinAction(group.privacy);
      if (joinAction === "invite" && existing?.status !== "invited") {
        return { kind: "error", status: 403, error: "This group is invite-only" };
      }
    }

    if (existing?.status === "pending") {
      await tx.update(groupMembersTable).set({ status: "left", mutedUntil: null })
        .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId), eq(groupMembersTable.status, "pending")));
      await tx.update(groupJoinRequestsTable).set({ status: "cancelled" })
        .where(and(eq(groupJoinRequestsTable.groupId, id), eq(groupJoinRequestsTable.userId, viewerId), eq(groupJoinRequestsTable.status, "pending")));
      await tx.insert(groupActivityLogsTable).values({ groupId: id, actorId: viewerId, action: "join_request_cancelled", details: {} });
      return { kind: "left" };
    }

    if (existing && ["active", "muted"].includes(existing.status)) {
      if (isOwner) {
        // Owner leaving must never strand the group: ownership passes
        // to the longest-serving eligible admin/moderator/member in
        // the same transaction, or the leave is refused.
        const members = await tx.select({
          userId: groupMembersTable.userId,
          role: groupMembersTable.role,
          status: groupMembersTable.status,
          joinedAt: groupMembersTable.joinedAt,
        }).from(groupMembersTable).where(eq(groupMembersTable.groupId, id));
        const successorId = pickOwnerSuccessor(members, viewerId);
        if (!successorId) {
          return { kind: "error", status: 409, error: "You are the only member. Archive or delete the group instead of leaving it ownerless." };
        }
        await tx.update(groupsTable).set({ creatorId: successorId })
          .where(and(eq(groupsTable.id, id), eq(groupsTable.creatorId, viewerId)));
        await tx.update(groupMembersTable).set({ role: "owner", status: "active", mutedUntil: null })
          .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, successorId)));
        await tx.update(groupMembersTable).set({ status: "left", role: "member", mutedUntil: null })
          .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId)));
        await tx.insert(groupActivityLogsTable).values({
          groupId: id, actorId: viewerId, action: "ownership_transferred",
          details: { previousOwnerId: viewerId, newOwnerId: successorId, reason: "owner_left" },
        });
        return { kind: "left", transferredTo: successorId };
      }
      await tx.update(groupMembersTable).set({ status: "left", mutedUntil: null })
        .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId)));
      await tx.insert(groupActivityLogsTable).values({ groupId: id, actorId: viewerId, action: "member_left", details: {} });
      return { kind: "left" };
    }

    // New join, or accepting a direct invite (the invitee's own
    // action is the consent; nobody is force-added).
    const reputation = await assessGroupReputation(viewerId, group.minJoinReputation);
    const requiresReputationReview = requiresManualJoinReview(group.minJoinReputation, reputation.status, reputation.score);
    const trustScoreAtJoin = reputation.score ?? await readTrustScoreAtJoin(viewerId);
    const joinAction = getGroupJoinAction(group.privacy);
    const acceptedInvite = existing?.status === "invited";
    if ((joinAction === "request" && !acceptedInvite) || requiresReputationReview) {
      const reviewReason = requiresReputationReview ? reputation.reviewReason : "member_request";
      await tx.insert(groupJoinRequestsTable).values({ groupId: id, userId: viewerId, status: "pending", screeningAnswers, reviewReason })
        .onConflictDoUpdate({ target: [groupJoinRequestsTable.groupId, groupJoinRequestsTable.userId], set: { status: "pending", reviewedBy: null, reviewedAt: null, screeningAnswers, reviewReason } });
      await tx.insert(groupMembersTable).values({ groupId: id, userId: viewerId, role: "member", status: "pending", trustScoreAtJoin })
        .onConflictDoUpdate({
          target: [groupMembersTable.groupId, groupMembersTable.userId],
          set: { status: "pending", mutedUntil: null },
          setWhere: sql`${groupMembersTable.status} IN ('invited', 'pending', 'left')`,
        });
      await tx.insert(groupActivityLogsTable).values({ groupId: id, actorId: viewerId, action: requiresReputationReview ? "reputation_join_review_requested" : "join_request_created", details: { reviewReason } });
      return { kind: "requested", reviewReason, groupName: group.name, creatorId: group.creatorId };
    }
    await tx.insert(groupMembersTable).values({ groupId: id, userId: viewerId, role: "member", status: "active", trustScoreAtJoin })
      .onConflictDoUpdate({
        target: [groupMembersTable.groupId, groupMembersTable.userId],
        set: { status: "active", mutedUntil: null, trustScoreAtJoin },
        setWhere: sql`${groupMembersTable.status} IN ('invited', 'left')`,
      });
    const [membershipNow] = await tx.select({ status: groupMembersTable.status }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId)));
    if (membershipNow?.status !== "active") {
      return { kind: "error", status: 409, error: "Your membership could not be activated. Please try again." };
    }
    await tx.update(groupJoinRequestsTable).set({ status: "cancelled" })
      .where(and(eq(groupJoinRequestsTable.groupId, id), eq(groupJoinRequestsTable.userId, viewerId), eq(groupJoinRequestsTable.status, "pending")));
    await tx.insert(groupActivityLogsTable).values({ groupId: id, actorId: viewerId, action: acceptedInvite ? "member_joined_by_invite" : "member_joined", details: {} });
    return { kind: "joined" };
  });

  if (outcome.kind === "error") return res.status(outcome.status).json({ error: outcome.error });
  if (outcome.kind === "requested") {
    const moderators = await db.select({ userId: groupMembersTable.userId }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, id), inArray(groupMembersTable.role, ["admin", "moderator"]), eq(groupMembersTable.status, "active")));
    const recipientIds = [...new Set([outcome.creatorId, ...moderators.map((m) => m.userId)])]
      .filter((userId) => userId > 0 && userId !== viewerId);
    const { notify } = await import("../features/notifications/notification.service");
    await Promise.all(recipientIds.map((userId) => notify({
      userId,
      actorId: viewerId,
      type: "group_invite",
      title: "New group join request",
      message: `asked to join ${outcome.groupName ?? "your group"}`,
      url: `/groups/${id}`,
      groupId: id,
    })));
    return res.json({ isMember: false, hasPendingJoinRequest: true, reviewReason: outcome.reviewReason });
  }
  const [membersResult] = await db.select({ count: sql<number>`count(*)::int` })
    .from(groupMembersTable).where(and(eq(groupMembersTable.groupId, id), inArray(groupMembersTable.status, ["active", "muted"])));
  return res.json({
    isMember: outcome.kind === "joined",
    hasPendingJoinRequest: false,
    membersCount: membersResult?.count ?? 0,
    ...(outcome.kind === "left" && outcome.transferredTo ? { transferredTo: outcome.transferredTo } : {}),
  });
});

router.get("/:id/posts", async (req, res) => {
  const viewer = await loadCurrentUser(req);
  const viewerId = viewer?.id ?? null;
  const isSuperAdmin = viewer?.role === "super_admin";
  const id = parseInt(req.params.id);
  const requestedPage = Number(req.query.page);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const limit = 20;

  const [group] = await db.select({ privacy: groupsTable.privacy, type: groupsTable.type, creatorId: groupsTable.creatorId, isArchived: groupsTable.isArchived, isDeleted: groupsTable.isDeleted }).from(groupsTable).where(eq(groupsTable.id, id));
  if (!group || group.isDeleted) return res.status(404).json({ error: "Group not found" });
  if ((group.type === "secret" || group.isArchived) && group.creatorId !== viewerId && !isSuperAdmin) {
    const [secretMembership] = viewerId ? await db.select({ status: groupMembersTable.status }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId))) : [];
    if (!secretMembership || !["active", "muted"].includes(secretMembership.status)) return res.status(404).json({ error: "Group not found" });
  }
  if (!canViewGroupPosts(group.privacy, false, isSuperAdmin)) {
    if (!viewerId) return res.status(404).json({ error: "Group not found" });
    const [membership] = await db.select({ id: groupMembersTable.id }).from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, id), eq(groupMembersTable.userId, viewerId), inArray(groupMembersTable.status, ["active", "muted"])));
    if (!canViewGroupPosts(group.privacy, Boolean(membership), isSuperAdmin)) {
      return res.status(404).json({ error: "Group not found" });
    }
  }

  const visibility = and(eq(postsTable.groupId, id), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false), eq(postsTable.isArchived, false), sql`${postsTable.moderationHiddenAt} IS NULL`, postVisibilityCondition(viewerId, isSuperAdmin));
  const [totalResult] = await db.select({ count: sql<number>`count(*)::int` }).from(postsTable).where(visibility);
  const posts = await db.select({ post: postsTable, groupDetails: groupPostDetailsTable }).from(postsTable)
    .leftJoin(groupPostDetailsTable, eq(groupPostDetailsTable.postId, postsTable.id))
    .where(visibility)
    .orderBy(desc(postsTable.createdAt))
    .limit(limit).offset((page - 1) * limit);

  const authorIds = [...new Set(posts.map(({ post }) => post.authorId).filter(authorId => authorId !== group.creatorId))];
  const authorMemberships = authorIds.length > 0
    ? await db.select({ userId: groupMembersTable.userId, role: groupMembersTable.role })
      .from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, id), inArray(groupMembersTable.userId, authorIds), inArray(groupMembersTable.status, ["active", "muted"])))
    : [];
  const authorRoles = new Map(authorMemberships.map(member => [member.userId, member.role]));
  const enrichedPosts = await enrichPosts(posts.map(({ post }) => post), viewerId);
  const enriched = posts.map(({ post, groupDetails }, index) => {
    const poll = groupDetails?.poll;
    const votes = poll?.votes ?? {};
    return {
      ...enrichedPosts[index],
      authorGroupRole: post.authorId === group.creatorId ? "owner" : authorRoles.get(post.authorId) ?? null,
      groupDetails: groupDetails ? {
        ...groupDetails,
        poll: poll ? {
          options: poll.options,
          endsAt: poll.endsAt,
          allowMultiple: poll.allowMultiple,
          voteCounts: poll.options.map((_, index) => votes[String(index)]?.length ?? 0),
          myVotes: viewerId ? poll.options.map((_, index) => votes[String(index)]?.includes(viewerId) ? index : -1).filter(index => index >= 0) : [],
        } : null,
      } : null,
    };
  });
  return res.json({ posts: enriched, total: totalResult?.count ?? 0, page, limit });
});

export default router;
