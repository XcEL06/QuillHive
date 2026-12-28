import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { adminLogsTable, chainsTable, chainEntriesTable, chainInvitesTable, postsTable, reportsTable, usersTable } from "@workspace/db/schema";
import { and, eq, desc, sql, ne, inArray, or, ilike } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { getViewerId, loadCurrentUser } from "../../lib/auth-types";
import { parsePagination } from "../../lib/pagination";
import { accessiblePostCondition, postVisibilityCondition, publicPostCondition } from "../posts/postVisibility";
import { rateLimit } from "../../middleware/rateLimit";
import { preventSpam } from "../../middleware/abuseProtection";
import { canAddChainLink, canInviteToChain, canViewChain, CHAIN_INVITE_LIMIT } from "./chains.logic";
import { isBlockedBetween } from "../safety/blocks.service";

/**
 * entryCount must count only entries whose post is visible to the
 * viewer. Counting every chain_entries row leaked how many
 * draft/private/followers-only/deleted posts a chain contains.
 */
function visibleEntryCountSql(viewerId: number | null) {
  const viewer = viewerId ?? -1;
  return sql<number>`(select count(*)::int from chain_entries ce
    join posts p on p.id = ce.post_id
    where ce.chain_id = ${chainsTable.id} and ce.is_hidden = false
      and p.is_published = true and p.is_deleted = false and p.is_archived = false
      and (p.visibility = 'public' or p.author_id = ${viewer}
        or (p.visibility = 'followers' and exists (
          select 1 from follows f where f.follower_id = ${viewer} and f.following_id = p.author_id))))`;
}

export const chainsRouter = Router();

async function chainAccess(chainId: number, viewerId: number | null) {
  const [chain] = await db.select().from(chainsTable).where(eq(chainsTable.id, chainId));
  if (!chain) return { chain: null, isInvitee: false, isAdmin: false, canView: false };
  const viewer = viewerId ? await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, viewerId)) : [];
  const isAdmin = ["admin", "super_admin"].includes(viewer[0]?.role ?? "");
  let isInvitee = false;
  if (viewerId && chain.creatorId !== viewerId) {
    const [invite] = await db.select({ status: chainInvitesTable.status }).from(chainInvitesTable)
      .where(and(eq(chainInvitesTable.chainId, chainId), eq(chainInvitesTable.userId, viewerId)));
    isInvitee = Boolean(invite && ["invited", "accepted"].includes(invite.status));
  }
  return { chain, isInvitee, isAdmin, canView: canViewChain(chain, viewerId, { isInvitee, isAdmin }) };
}

const createChainSchema = z.object({
  title: z.string().min(3).max(120),
  description: z.string().max(500).optional(),
  prompt: z.string().max(300).optional(),
  maxEntries: z.number().int().min(2).max(50).optional(),
  isPublic: z.boolean().optional(),
  category: z.string().max(50).optional(),
});

const addEntrySchema = z.object({
  postId: z.number().int().positive(),
});

async function getChainWithEntries(chainId: number, viewerId: number | null, showHidden = false) {
  const [chain] = await db
    .select({
      id: chainsTable.id,
      title: chainsTable.title,
      description: chainsTable.description,
      prompt: chainsTable.prompt,
      category: chainsTable.category,
      maxEntries: chainsTable.maxEntries,
      isComplete: chainsTable.isComplete,
      isPublic: chainsTable.isPublic,
      isHidden: chainsTable.isHidden,
      totalViews: chainsTable.totalViews,
      createdAt: chainsTable.createdAt,
      creatorId: chainsTable.creatorId,
      creatorName: usersTable.displayName,
      creatorUsername: usersTable.username,
      creatorAvatar: usersTable.avatarUrl,
    })
    .from(chainsTable)
    .leftJoin(usersTable, eq(chainsTable.creatorId, usersTable.id))
    .where(eq(chainsTable.id, chainId));

  if (!chain) return null;

  const entries = await db
    .select({
      id: chainEntriesTable.id,
      chainId: chainEntriesTable.chainId,
      postId: chainEntriesTable.postId,
      authorId: chainEntriesTable.authorId,
      position: chainEntriesTable.position,
      isHidden: chainEntriesTable.isHidden,
      addedAt: chainEntriesTable.addedAt,
      postTitle: postsTable.title,
      postExcerpt: postsTable.excerpt,
      postCoverImage: postsTable.imageUrl,
      authorName: usersTable.displayName,
      authorUsername: usersTable.username,
      authorAvatar: usersTable.avatarUrl,
    })
    .from(chainEntriesTable)
    .leftJoin(postsTable, eq(chainEntriesTable.postId, postsTable.id))
    .leftJoin(usersTable, eq(chainEntriesTable.authorId, usersTable.id))
    .where(and(eq(chainEntriesTable.chainId, chainId), ...(showHidden ? [] : [eq(chainEntriesTable.isHidden, false)]), eq(postsTable.isPublished, true), accessiblePostCondition(viewerId)))
    .orderBy(chainEntriesTable.position, chainEntriesTable.id);

  const myEntryIds = viewerId
    ? entries.filter((e) => e.authorId === viewerId).map((e) => e.postId)
    : [];

  return { ...chain, entries, hasJoined: myEntryIds.length > 0, entryCount: entries.length };
}

// E5: GET /api/chains - discover chains
chainsRouter.get("/", async (req, res) => {
  const viewerId = getViewerId(req);
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const category = req.query.category as string | undefined;
  const tab = z.enum(["recent", "active", "complete"]).catch("recent").parse(req.query.tab);
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";

  const conditions = [eq(chainsTable.isPublic, true), eq(chainsTable.isHidden, false)];
  if (category) conditions.push(eq(chainsTable.category, category));
  if (tab === "active") conditions.push(eq(chainsTable.isComplete, false));
  if (tab === "complete") conditions.push(eq(chainsTable.isComplete, true));
  if (q) {
    const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`);
    conditions.push(or(
      ilike(chainsTable.title, `%${escaped}%`),
      ilike(chainsTable.description, `%${escaped}%`),
      ilike(chainsTable.prompt, `%${escaped}%`),
    )!);
  }

  const chains = await db
    .select({
      id: chainsTable.id,
      title: chainsTable.title,
      description: chainsTable.description,
      prompt: chainsTable.prompt,
      category: chainsTable.category,
      maxEntries: chainsTable.maxEntries,
      isComplete: chainsTable.isComplete,
      totalViews: chainsTable.totalViews,
      createdAt: chainsTable.createdAt,
      creatorId: chainsTable.creatorId,
      entryCount: visibleEntryCountSql(viewerId),
      creatorName: usersTable.displayName,
      creatorUsername: usersTable.username,
      creatorAvatar: usersTable.avatarUrl,
    })
    .from(chainsTable)
    .leftJoin(usersTable, eq(chainsTable.creatorId, usersTable.id))
    .where(and(...conditions))
    .orderBy(desc(chainsTable.createdAt))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = chains.length > limit;
  res.json({
    chains: hasMore ? chains.slice(0, limit) : chains,
    hasMore,
    page,
    limit,
    offset,
    nextOffset: hasMore ? offset + limit : null,
  });
});

// E6: GET /api/chains/mine - my chains (created + participated)
chainsRouter.get("/mine", requireAuth, async (req, res) => {
  const viewerId = getViewerId(req)!;

  const created = await db
    .select({
      id: chainsTable.id,
      title: chainsTable.title,
      description: chainsTable.description,
      category: chainsTable.category,
      isComplete: chainsTable.isComplete,
      totalViews: chainsTable.totalViews,
      createdAt: chainsTable.createdAt,
      entryCount: visibleEntryCountSql(viewerId),
    })
    .from(chainsTable)
    .where(eq(chainsTable.creatorId, viewerId))
    .orderBy(desc(chainsTable.createdAt));

  const participated = await db
    .select({
      id: chainsTable.id,
      title: chainsTable.title,
      description: chainsTable.description,
      category: chainsTable.category,
      isComplete: chainsTable.isComplete,
      totalViews: chainsTable.totalViews,
      createdAt: chainsTable.createdAt,
      entryCount: visibleEntryCountSql(viewerId),
    })
    .from(chainsTable)
    .innerJoin(
      chainEntriesTable,
      and(eq(chainEntriesTable.chainId, chainsTable.id), eq(chainEntriesTable.authorId, viewerId)),
    )
    .where(and(ne(chainsTable.creatorId, viewerId), eq(chainsTable.isHidden, false)))
    .orderBy(desc(chainsTable.createdAt));

  const invited = await db
    .select({
      id: chainsTable.id, title: chainsTable.title, description: chainsTable.description,
      category: chainsTable.category, isComplete: chainsTable.isComplete, isPublic: chainsTable.isPublic,
      totalViews: chainsTable.totalViews, createdAt: chainsTable.createdAt,
      entryCount: visibleEntryCountSql(viewerId), inviteStatus: chainInvitesTable.status,
    })
    .from(chainsTable)
    .innerJoin(chainInvitesTable, and(eq(chainInvitesTable.chainId, chainsTable.id), eq(chainInvitesTable.userId, viewerId), inArray(chainInvitesTable.status, ["invited", "accepted"])))
    .where(and(ne(chainsTable.creatorId, viewerId), eq(chainsTable.isHidden, false)))
    .orderBy(desc(chainsTable.createdAt));

  res.json({ created, participated, invited });
});

// E3: GET /api/chains/:id - view chain + entries
chainsRouter.get("/:id", rateLimit({ windowMs: 60_000, max: 60, prefix: "chain-view" }), async (req, res, next) => {
  // /admin/* routes are registered below; never swallow them as an id.
  if (req.params.id === "admin") return next();
  const chainId = parseInt(req.params.id, 10);
  if (isNaN(chainId)) return res.status(400).json({ error: "Invalid chain ID" });

  const viewerId = getViewerId(req);
  const access = await chainAccess(chainId, viewerId);
  if (!access.chain || !access.canView) return res.status(404).json({ error: "Chain not found" });
  const chain = await getChainWithEntries(chainId, viewerId, access.isAdmin || access.chain.creatorId === viewerId);
  if (!chain) return res.status(404).json({ error: "Chain not found" });

  if (chain.creatorId !== viewerId) {
    await db
      .update(chainsTable)
      .set({ totalViews: sql`${chainsTable.totalViews} + 1` })
      .where(eq(chainsTable.id, chainId));
  }

  res.json({ ...chain, isInvitee: access.isInvitee });
});

// E4: GET /api/chains/:id/analytics - chain analytics
chainsRouter.get("/:id/analytics", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  if (isNaN(chainId)) return res.status(400).json({ error: "Invalid chain ID" });
  const viewerId = getViewerId(req)!;

  const [chain] = await db.select().from(chainsTable).where(eq(chainsTable.id, chainId));
  if (!chain) return res.status(404).json({ error: "Chain not found" });
  if (chain.creatorId !== viewerId) return res.status(403).json({ error: "Only the chain creator can view analytics" });

  const entries = await db
    .select({
      authorId: chainEntriesTable.authorId,
      addedAt: chainEntriesTable.addedAt,
      authorName: usersTable.displayName,
      authorUsername: usersTable.username,
      authorAvatar: usersTable.avatarUrl,
    })
    .from(chainEntriesTable)
    .leftJoin(usersTable, eq(chainEntriesTable.authorId, usersTable.id))
    .where(eq(chainEntriesTable.chainId, chainId));

  const uniqueContributors = new Map();
  entries.forEach((e) => {
    if (!uniqueContributors.has(e.authorId)) {
      uniqueContributors.set(e.authorId, {
        id: e.authorId,
        name: e.authorName,
        username: e.authorUsername,
        avatar: e.authorAvatar,
        count: 0,
      });
    }
    uniqueContributors.get(e.authorId).count++;
  });

  // Build daily timeline buckets
  const dailyMap = new Map<string, number>();
  entries.forEach((e) => {
    const day = new Date(e.addedAt).toISOString().slice(0, 10);
    dailyMap.set(day, (dailyMap.get(day) ?? 0) + 1);
  });
  const dailyTimeline = Array.from(dailyMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }));

  // Cumulative growth curve
  let cumulative = 0;
  const growthCurve = dailyTimeline.map(({ date, count }) => {
    cumulative += count;
    return { date, total: cumulative };
  });

  // Funnel: how far the chain has progressed
  const funnelStages = chain.maxEntries
    ? Array.from({ length: Math.min(chain.maxEntries, 10) }, (_, i) => ({
        link: i + 1,
        filled: i < entries.length,
      }))
    : [];

  res.json({
    chainId,
    chainTitle: chain.title,
    chainCategory: chain.category,
    chainCreatedAt: chain.createdAt,
    totalViews: chain.totalViews ?? 0,
    totalEntries: entries.length,
    maxEntries: chain.maxEntries,
    completionRate: chain.maxEntries ? Math.round((entries.length / chain.maxEntries) * 100) : null,
    isComplete: chain.isComplete,
    contributors: Array.from(uniqueContributors.values()),
    dailyTimeline,
    growthCurve,
    funnelStages,
    timeline: entries.map((e) => ({ authorId: e.authorId, addedAt: e.addedAt })),
  });
});

// E1: POST /api/chains - create chain
chainsRouter.post("/", requireAuth, async (req, res) => {
  const viewerId = getViewerId(req)!;
  const body = createChainSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "Invalid input", details: body.error });

  const { title, description, prompt, maxEntries, isPublic, category } = body.data;

  const [chain] = await db
    .insert(chainsTable)
    .values({
      title,
      description,
      prompt,
      maxEntries: maxEntries ?? 10,
      isPublic: isPublic ?? true,
      category,
      creatorId: viewerId,
    })
    .returning();

  res.status(201).json(chain);
});

// E2: POST /api/chains/:id/entries - add a post to the chain
chainsRouter.post("/:id/entries", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  if (isNaN(chainId)) return res.status(400).json({ error: "Invalid chain ID" });

  const viewerId = getViewerId(req)!;
  const body = addEntrySchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "Invalid input" });

  const access = await chainAccess(chainId, viewerId);
  const chain = access.chain;
  if (!chain) return res.status(404).json({ error: "Chain not found" });
  // Private chains: creator + invitees only; hidden chains are locked.
  // The 404 does not confirm a private/hidden chain exists.
  if (!canAddChainLink(chain, viewerId, { isInvitee: access.isInvitee, isAdmin: access.isAdmin })) return res.status(404).json({ error: "Chain not found" });
  if (chain.isComplete) return res.status(409).json({ error: "Chain is already complete" });

  const existingEntries = await db
    .select({ id: chainEntriesTable.id, authorId: chainEntriesTable.authorId, postId: chainEntriesTable.postId })
    .from(chainEntriesTable)
    .where(eq(chainEntriesTable.chainId, chainId));

  if (existingEntries.some((e) => e.postId === body.data.postId)) {
    return res.status(409).json({ error: "This post is already in the chain" });
  }
  if (existingEntries.some((e) => e.authorId === viewerId)) {
    return res.status(409).json({ error: "You have already added a link to this chain" });
  }

  const [post] = await db.select({ id: postsTable.id, authorId: postsTable.authorId }).from(postsTable)
    .where(and(
      eq(postsTable.id, body.data.postId),
      eq(postsTable.isPublished, true),
      // A public chain must not become a window into private content.
      chain.isPublic ? publicPostCondition() : accessiblePostCondition(viewerId),
    ));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (post.authorId !== viewerId) return res.status(403).json({ error: "You can only add your own posts to a chain" });

  if (chain.maxEntries !== null && existingEntries.length >= chain.maxEntries) {
    return res.status(409).json({ error: "Chain is already complete" });
  }
  const position = existingEntries.length + 1;
  const [entry] = await db
    .insert(chainEntriesTable)
    .values({ chainId, postId: body.data.postId, authorId: viewerId, position })
    .returning();

  const isNowComplete = chain.maxEntries !== null && position >= chain.maxEntries;
  if (isNowComplete) {
    await db.update(chainsTable).set({ isComplete: true, updatedAt: new Date() }).where(eq(chainsTable.id, chainId));
  }

  // Tell the people already in the chain (creator, earlier
  // contributors, accepted invitees) — capped, deduped per chain+actor
  // for an hour so a busy chain does not spam. There is no chain
  // follow feature, so participants are the audience.
  try {
    const acceptedInvitees = await db.select({ userId: chainInvitesTable.userId })
      .from(chainInvitesTable)
      .where(and(eq(chainInvitesTable.chainId, chainId), eq(chainInvitesTable.status, "accepted")));
    const recipients = [...new Set([
      chain.creatorId,
      ...existingEntries.map((e) => e.authorId),
      ...acceptedInvitees.map((row) => row.userId),
    ])].filter((id) => id !== viewerId).slice(0, 50);
    if (recipients.length) {
      const { notify } = await import("../notifications/notification.service");
      await Promise.all(recipients.map((userId) => notify({
        userId,
        actorId: viewerId,
        type: "system",
        title: isNowComplete ? "Chain complete" : "New chain link",
        message: isNowComplete
          ? `added the final link to "${chain.title}" — the chain is complete.`
          : `added a new link to "${chain.title}".`,
        url: `/chains/${chainId}`,
        digestGroup: `chain_entry:${chainId}`,
        dedupeWindowMs: 60 * 60_000,
      }).catch(() => undefined)));
    }
  } catch {
    // Notification failure must not fail the entry itself.
  }

  res.status(201).json({ ...entry, isChainComplete: isNowComplete });
});

// INVITE: POST /api/chains/:id/invites - invite a user by username
chainsRouter.post("/:id/invites", requireAuth, preventSpam("chain-invites", {
  max: CHAIN_INVITE_LIMIT.max,
  windowMs: CHAIN_INVITE_LIMIT.windowMs,
  contentField: "username",
  duplicateWindowMs: CHAIN_INVITE_LIMIT.duplicateWindowMs,
  duplicateThreshold: CHAIN_INVITE_LIMIT.duplicateThreshold,
  ipMax: 30,
}), async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  if (isNaN(chainId)) return res.status(400).json({ error: "Invalid chain ID" });
  const viewerId = getViewerId(req)!;

  const { username } = req.body as { username?: string };
  if (!username?.trim()) return res.status(400).json({ error: "Username required" });

  const [chain] = await db.select({ id: chainsTable.id, title: chainsTable.title, creatorId: chainsTable.creatorId, isComplete: chainsTable.isComplete, isPublic: chainsTable.isPublic })
    .from(chainsTable).where(eq(chainsTable.id, chainId));
  if (!chain) return res.status(404).json({ error: "Chain not found" });
  // Creator-only, matching the share-sheet UI; previously any member
  // could invite anyone to any chain (notification spam vector).
  if (!canInviteToChain(chain, viewerId)) {
    return canViewChain(chain, viewerId)
      ? res.status(403).json({ error: "Only the chain creator can invite people" })
      : res.status(404).json({ error: "Chain not found" });
  }
  if (chain.isComplete) return res.status(409).json({ error: "Chain is already complete" });

  const [target] = await db.select({ id: usersTable.id, displayName: usersTable.displayName, isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned })
    .from(usersTable).where(eq(usersTable.username, username.trim().replace(/^@/, "")));
  if (!target || target.isDeleted || target.isBanned) return res.status(404).json({ error: "User not found" });
  if (target.id === viewerId) return res.status(400).json({ error: "You cannot invite yourself" });
  if (await isBlockedBetween(viewerId, target.id)) return res.status(403).json({ error: "You cannot invite this user" });
  const [alreadyIn] = await db.select({ id: chainEntriesTable.id }).from(chainEntriesTable)
    .where(and(eq(chainEntriesTable.chainId, chainId), eq(chainEntriesTable.authorId, target.id))).limit(1);
  if (alreadyIn) return res.status(409).json({ error: "That user has already added a link to this chain" });

  await db.insert(chainInvitesTable)
    .values({ chainId, userId: target.id, invitedBy: viewerId, status: "invited" })
    .onConflictDoUpdate({
      target: [chainInvitesTable.chainId, chainInvitesTable.userId],
      set: { status: "invited", invitedBy: viewerId, updatedAt: new Date() },
    });
  const { notify } = await import("../notifications/notification.service");
  const [actor] = await db.select({ displayName: usersTable.displayName, username: usersTable.username })
    .from(usersTable).where(eq(usersTable.id, viewerId));

  await notify({
    userId: target.id,
    actorId: viewerId,
    type: "system",
    title: "Chain invite",
    message: `${actor.displayName ?? actor.username} invited you to add a link to the chain: "${chain.title}"`,
    url: `/chains/${chainId}`,
  });

  res.json({ success: true, invitedUser: target.displayName });
});

// DELETE /api/chains/:id - delete chain (creator only)
chainsRouter.delete("/:id", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  if (isNaN(chainId)) return res.status(400).json({ error: "Invalid chain ID" });
  const viewerId = getViewerId(req)!;

  const [chain] = await db.select({ creatorId: chainsTable.creatorId }).from(chainsTable).where(eq(chainsTable.id, chainId));
  if (!chain) return res.status(404).json({ error: "Chain not found" });
  if (chain.creatorId !== viewerId) return res.status(403).json({ error: "Only the creator can delete a chain" });

  // Soft delete only: hiding preserves entries/reports as evidence.
  await db.update(chainsTable).set({ isHidden: true, updatedAt: new Date() }).where(eq(chainsTable.id, chainId));
  res.json({ success: true, hidden: true });
});

// ── Invitee ACL: accept / decline / revoke ────────────────────────────────
chainsRouter.post("/:id/invites/accept", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  const viewerId = getViewerId(req)!;
  const [updated] = await db.update(chainInvitesTable)
    .set({ status: "accepted", updatedAt: new Date() })
    .where(and(eq(chainInvitesTable.chainId, chainId), eq(chainInvitesTable.userId, viewerId), eq(chainInvitesTable.status, "invited")))
    .returning({ id: chainInvitesTable.id });
  if (!updated) return res.status(404).json({ error: "Invite not found" });
  return res.json({ ok: true, status: "accepted" });
});

chainsRouter.post("/:id/invites/decline", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  const viewerId = getViewerId(req)!;
  const [updated] = await db.update(chainInvitesTable)
    .set({ status: "declined", updatedAt: new Date() })
    .where(and(eq(chainInvitesTable.chainId, chainId), eq(chainInvitesTable.userId, viewerId), inArray(chainInvitesTable.status, ["invited", "accepted"])))
    .returning({ id: chainInvitesTable.id });
  if (!updated) return res.status(404).json({ error: "Invite not found" });
  return res.json({ ok: true, status: "declined" });
});

chainsRouter.delete("/:id/invites/:userId", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  const targetUserId = parseInt(req.params.userId, 10);
  const viewerId = getViewerId(req)!;
  const [chain] = await db.select({ creatorId: chainsTable.creatorId }).from(chainsTable).where(eq(chainsTable.id, chainId));
  if (!chain) return res.status(404).json({ error: "Chain not found" });
  if (chain.creatorId !== viewerId) return res.status(403).json({ error: "Only the chain creator can revoke invites" });
  const [updated] = await db.update(chainInvitesTable)
    .set({ status: "revoked", updatedAt: new Date() })
    .where(and(eq(chainInvitesTable.chainId, chainId), eq(chainInvitesTable.userId, targetUserId), inArray(chainInvitesTable.status, ["invited", "accepted"])))
    .returning({ id: chainInvitesTable.id });
  if (!updated) return res.status(404).json({ error: "Invite not found" });
  return res.json({ ok: true, status: "revoked" });
});

// ── Reports: chain + entry ────────────────────────────────────────────────
async function reportChainTarget(req: any, res: any, targetType: "chain" | "chain_entry", targetId: number) {
  const viewerId = getViewerId(req)!;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (!reason) return res.status(400).json({ error: "A report reason is required" });
  const [existing] = await db.select({ id: reportsTable.id }).from(reportsTable)
    .where(and(
      eq(reportsTable.targetType, targetType), eq(reportsTable.targetId, targetId),
      eq(reportsTable.reporterId, viewerId), eq(reportsTable.status, "pending"),
    ));
  if (existing) return res.status(409).json({ error: "You already reported this" });
  const [report] = await db.insert(reportsTable).values({
    reporterId: viewerId, targetType, targetId, reason, category: "chain_content", status: "pending",
  }).returning({ id: reportsTable.id });
  return res.status(201).json({ ok: true, reportId: report.id });
}

chainsRouter.post("/:id/report", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  const viewerId = getViewerId(req)!;
  const access = await chainAccess(chainId, viewerId);
  if (!access.chain || !access.canView) return res.status(404).json({ error: "Chain not found" });
  if (access.chain.creatorId === viewerId) return res.status(400).json({ error: "You cannot report your own chain" });
  return reportChainTarget(req, res, "chain", chainId);
});

chainsRouter.post("/:id/entries/:entryId/report", requireAuth, async (req, res) => {
  const chainId = parseInt(req.params.id, 10);
  const entryId = parseInt(req.params.entryId, 10);
  const viewerId = getViewerId(req)!;
  const access = await chainAccess(chainId, viewerId);
  if (!access.chain || !access.canView) return res.status(404).json({ error: "Chain not found" });
  const [entry] = await db.select({ id: chainEntriesTable.id, authorId: chainEntriesTable.authorId })
    .from(chainEntriesTable)
    .where(and(eq(chainEntriesTable.id, entryId), eq(chainEntriesTable.chainId, chainId), eq(chainEntriesTable.isHidden, false)));
  if (!entry) return res.status(404).json({ error: "Entry not found" });
  if (entry.authorId === viewerId) return res.status(400).json({ error: "You cannot report your own entry" });
  return reportChainTarget(req, res, "chain_entry", entryId);
});

// ── Admin moderation: report queue + soft hide/unhide ─────────────────────
async function requireChainAdmin(req: any, res: any): Promise<number | null> {
  const viewer = await loadCurrentUser(req);
  if (!viewer || !["admin", "super_admin"].includes(viewer.role)) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return viewer.id;
}

chainsRouter.get("/admin/reports", requireAuth, async (req, res) => {
  if ((await requireChainAdmin(req, res)) === null) return;
  const status = ["pending", "resolved", "dismissed", "all"].includes(String(req.query.status))
    ? String(req.query.status) : "pending";
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const conditions = [
    inArray(reportsTable.targetType, ["chain", "chain_entry"]),
    ...(status === "all" ? [] : [eq(reportsTable.status, status)]),
  ];
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` }).from(reportsTable).where(and(...conditions));
  const reports = await db.select({
    report: reportsTable, reporterUsername: usersTable.username,
  }).from(reportsTable)
    .leftJoin(usersTable, eq(usersTable.id, reportsTable.reporterId))
    .where(and(...conditions))
    .orderBy(desc(reportsTable.createdAt))
    .limit(limit).offset(offset);
  return res.json({ reports, total: totalRow?.total ?? 0, page, limit, status });
});

chainsRouter.patch("/admin/reports/:id", requireAuth, async (req, res) => {
  const adminId = await requireChainAdmin(req, res);
  if (adminId === null) return;
  const reportId = parseInt(req.params.id, 10);
  const action = req.body?.action;
  if (!["dismiss", "hide"].includes(action)) return res.status(400).json({ error: "action must be dismiss or hide" });
  const outcome = await db.transaction(async (tx) => {
    const [report] = await tx.select().from(reportsTable)
      .where(and(eq(reportsTable.id, reportId), inArray(reportsTable.targetType, ["chain", "chain_entry"]), eq(reportsTable.status, "pending")))
      .for("update");
    if (!report) return null;
    await tx.update(reportsTable).set({
      status: action === "hide" ? "resolved" : "dismissed", resolvedBy: adminId, resolvedAt: new Date(),
    }).where(eq(reportsTable.id, reportId));
    if (action === "hide") {
      // Soft hide only — rows and evidence are preserved.
      if (report.targetType === "chain") {
        await tx.update(chainsTable).set({ isHidden: true, updatedAt: new Date() }).where(eq(chainsTable.id, report.targetId));
      } else {
        await tx.update(chainEntriesTable).set({ isHidden: true }).where(eq(chainEntriesTable.id, report.targetId));
      }
    }
    await tx.insert(adminLogsTable).values({
      adminId, action: action === "hide" ? "chain_content_hidden" : "chain_report_dismissed",
      targetType: report.targetType, targetId: report.targetId,
      details: JSON.stringify({ reportId }),
    });
    return report;
  });
  if (!outcome) return res.status(404).json({ error: "Pending report not found" });
  return res.json({ ok: true, action });
});

async function setChainHidden(req: any, res: any, hidden: boolean) {
  const adminId = await requireChainAdmin(req, res);
  if (adminId === null) return;
  const chainId = parseInt(req.params.id, 10);
  const [updated] = await db.update(chainsTable)
    .set({ isHidden: hidden, updatedAt: new Date() })
    .where(eq(chainsTable.id, chainId))
    .returning({ id: chainsTable.id, isHidden: chainsTable.isHidden });
  if (!updated) return res.status(404).json({ error: "Chain not found" });
  await db.insert(adminLogsTable).values({
    adminId, action: hidden ? "chain_hidden" : "chain_unhidden",
    targetType: "chain", targetId: chainId, details: JSON.stringify({}),
  });
  return res.json({ ok: true, chain: updated });
}
chainsRouter.post("/admin/:id/hide", requireAuth, (req, res) => setChainHidden(req, res, true));
chainsRouter.post("/admin/:id/unhide", requireAuth, (req, res) => setChainHidden(req, res, false));

async function setChainEntryHidden(req: any, res: any, hidden: boolean) {
  const adminId = await requireChainAdmin(req, res);
  if (adminId === null) return;
  const chainId = parseInt(req.params.id, 10);
  const entryId = parseInt(req.params.entryId, 10);
  const [updated] = await db.update(chainEntriesTable)
    .set({ isHidden: hidden })
    .where(and(eq(chainEntriesTable.id, entryId), eq(chainEntriesTable.chainId, chainId)))
    .returning({ id: chainEntriesTable.id, isHidden: chainEntriesTable.isHidden });
  if (!updated) return res.status(404).json({ error: "Entry not found" });
  await db.insert(adminLogsTable).values({
    adminId, action: hidden ? "chain_entry_hidden" : "chain_entry_unhidden",
    targetType: "chain_entry", targetId: entryId, details: JSON.stringify({ chainId }),
  });
  return res.json({ ok: true, entry: updated });
}
chainsRouter.post("/admin/:id/entries/:entryId/hide", requireAuth, (req, res) => setChainEntryHidden(req, res, true));
chainsRouter.post("/admin/:id/entries/:entryId/unhide", requireAuth, (req, res) => setChainEntryHidden(req, res, false));
