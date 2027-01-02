import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import {
  postsTable,
  usersTable,
  notificationsTable,
  adminLogsTable,
  behaviorEventsTable,
} from "@workspace/db/schema";
import { publicPostCondition } from "../posts/postVisibility";
import { rateLimit } from "../../middleware/rateLimit";
import { logger } from "../../lib/logger";
import { getViewerId } from "../../lib/auth-types";
import { eq, desc, and, inArray, sql, or } from "drizzle-orm";
import { requireAuth, requireAdmin, requireSuperAdmin } from "../../middleware/admin";
import { z } from "zod";
import { assertOfficialSystemAccount, OFFICIAL_SYSTEM_ACCOUNT } from "../../lib/officialSystemAccount";
import * as PostService from "../posts/post.service";
import { sanitizedPostFields } from "../../lib/sanitize";

export const officialPostsRouter: Router = Router();
export const officialPublicRouter: Router = Router();

// ─── Types ─────────────────────────────────────────────────────────────────

interface AuthedReq extends Request {
  currentUser: { id: number; role: string };
}

type PostCategory =
  | "announcement"
  | "creator_tip"
  | "spotlight"
  | "challenge"
  | "update"
  | "featured_creator"
  | "growth"
  | "event"
  | "milestone"
  | "community";

interface CtaButton {
  label: string;
  url: string;
  style: "primary" | "secondary" | "outline";
}

// ─── Validation Schemas ────────────────────────────────────────────────────

const ctaButtonSchema = z.object({
  label: z.string().min(1).max(60),
  url: z.string().min(1).max(500),
  style: z.enum(["primary", "secondary", "outline"]).default("primary"),
});

const createOfficialPostSchema = z.object({
  title: z.string().min(1).max(180).optional(),
  content: z.string().min(1).max(20000),
  excerpt: z.string().max(500).optional(),
  imageUrl: z.string().max(500).optional(),
  attachments: z.array(z.object({
    url: z.string(),
    mimeType: z.string(),
    filename: z.string().optional(),
    sizeBytes: z.number().optional(),
  })).max(10).optional(),
  tags: z.array(z.string().max(50)).max(15).optional(),
  postCategory: z.enum([
    "announcement", "creator_tip", "spotlight", "challenge",
    "update", "featured_creator", "growth", "event", "milestone", "community",
  ]),
  officialPostPriority: z.number().int().min(0).max(10).default(0),
  ctaButtons: z.array(ctaButtonSchema).max(3).optional(),
  officialTargetAudience: z.enum(["all", "creators", "readers", "new_users", "power_users"]).default("all").optional(),
  officialLanguage: z.string().max(10).optional(),
  isPublished: z.boolean().default(true),
  scheduledAt: z.string().optional(),
  commentsEnabled: z.boolean().default(true),
  likesEnabled: z.boolean().default(true),
  repostsEnabled: z.boolean().default(true),
  sharingEnabled: z.boolean().default(true),
  // Challenge fields
  challengeHashtag: z.string().max(80).optional(),
  challengeEndsAt: z.string().optional(),
  challengeRewardText: z.string().max(300).optional(),
  // Spotlight fields
  featuredCreatorId: z.number().int().optional(),
  // Notification options
  sendNotification: z.boolean().default(false),
  notificationType: z.enum(["official_announcement", "challenge_started", "creator_spotlight", "feature_release"]).optional(),
  notificationTitle: z.string().max(120).optional(),
  notificationBody: z.string().max(300).optional(),
});

type CreateOfficialPostInput = z.infer<typeof createOfficialPostSchema>;

// ─── Helpers ───────────────────────────────────────────────────────────────

async function auditLog(adminId: number, action: string, targetId?: number, details?: string) {
  await db.insert(adminLogsTable).values({
    adminId,
    action,
    targetType: "official_post",
    targetId: targetId ?? null,
    details: details ?? null,
  });
}

async function ensureQuillHiveAccount(): Promise<number> {
  const officialIdentity = { ...OFFICIAL_SYSTEM_ACCOUNT, isOfficialAccount: true };
  assertOfficialSystemAccount(officialIdentity);
  const [existing] = await db
    .select({ id: usersTable.id, username: usersTable.username, email: usersTable.email, isOfficialAccount: usersTable.isOfficialAccount })
    .from(usersTable)
    .where(eq(usersTable.email, OFFICIAL_SYSTEM_ACCOUNT.email))
    .limit(1);
  if (existing) {
    assertOfficialSystemAccount(existing);
    return existing.id;
  }

  const [usernameCollision] = await db
    .select({ id: usersTable.id, username: usersTable.username, email: usersTable.email, isOfficialAccount: usersTable.isOfficialAccount })
    .from(usersTable)
    .where(eq(usersTable.username, OFFICIAL_SYSTEM_ACCOUNT.username))
    .limit(1);
  if (usernameCollision) {
    assertOfficialSystemAccount(usernameCollision);
    throw new Error("Official system account email lookup returned no matching account.");
  }

  const [created] = await db
    .insert(usersTable)
    .values({
      ...OFFICIAL_SYSTEM_ACCOUNT,
      displayName: "QuillHive",
      passwordHash: "",
      bio: "Your quill is your voice. Your hive is where it grows. For everyone.",
      role: "admin",
      isOfficialAccount: officialIdentity.isOfficialAccount,
      reachMultiplier: 3.0,
      visibilityPenalty: 0,
      isEmailVerified: true,
    } as typeof usersTable.$inferInsert)
    .returning({ id: usersTable.id });
  if (!created) throw new Error("Could not create the official system account because its identity conflicts with an existing account.");
  return created.id;
}

/**
 * Seed the @quillhive system account safely - called from app startup.
 * Will update the account if it already exists but needs elevation.
 */
export async function seedQuillHiveAccount(): Promise<void> {
  try {
    const accountId = await ensureQuillHiveAccount();
    await db
      .update(usersTable)
      .set({ reachMultiplier: 3.0, visibilityPenalty: 0 })
      .where(and(
        eq(usersTable.id, accountId),
        eq(usersTable.username, OFFICIAL_SYSTEM_ACCOUNT.username),
        eq(usersTable.email, OFFICIAL_SYSTEM_ACCOUNT.email),
        eq(usersTable.isOfficialAccount, true),
      ));
  } catch (err) {
    const { logger } = await import("../../lib/logger");
    logger.error({ err }, "Failed to seed @quillhive account");
    throw err;
  }
}

/**
 * Send targeted notifications for an official post through the shared
 * bulk helper, which applies preferences, block/mute, AI/banned/deleted
 * exclusion, audience targeting (previously accepted but ignored),
 * dedupe, and the max-3-official-notifications-per-user-per-24h cap.
 * Recipients are paged by id cursor instead of a silent 5000-user cap.
 */
async function sendOfficialNotifications(
  postId: number,
  notifType: string,
  title: string,
  body: string,
  targetAudience: string,
): Promise<void> {
  try {
    const officialAccountId = await ensureQuillHiveAccount();
    const { notifyMany } = await import("../notifications/notification.service");
    const audience = (["all", "creators", "readers", "new_users", "power_users"].includes(targetAudience)
      ? targetAudience
      : "all") as "all" | "creators" | "readers" | "new_users" | "power_users";

    // Legacy rows for this post carry no dedupe key; exclude their
    // recipients explicitly so a re-send cannot duplicate them.
    const alreadyNotified = await db
      .select({ userId: notificationsTable.userId })
      .from(notificationsTable)
      .where(and(
        eq(notificationsTable.type, notifType as "official_announcement"),
        eq(notificationsTable.postId, postId),
      ));
    const notifiedSet = new Set(alreadyNotified.map((n) => n.userId as number));

    const { gt, asc } = await import("drizzle-orm");
    let lastUserId = 0;
    for (;;) {
      const users = await db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(gt(usersTable.id, lastUserId))
        .orderBy(asc(usersTable.id))
        .limit(500);
      if (users.length === 0) break;
      lastUserId = users[users.length - 1].id as number;
      const userIds = users
        .map((u) => u.id as number)
        .filter((uid) => !notifiedSet.has(uid));
      if (userIds.length > 0) {
        await notifyMany({
          userIds,
          actorId: officialAccountId,
          type: notifType as "official_announcement",
          title,
          message: body || title,
          postId,
          url: `/post/${postId}`,
          audience,
          dedupeKey: `official:${postId}:${notifType}`,
          dedupeWindowMs: 0,
          rateLimit: {
            types: ["official_announcement", "challenge_started", "creator_spotlight", "feature_release"],
            max: 3,
            windowMs: 24 * 60 * 60_000,
          },
        });
      }
      if (users.length < 500) break;
    }
  } catch (err) {
    const { logger } = await import("../../lib/logger");
    logger.warn({ err }, "Failed to send official notifications");
  }
}

// ─── Admin Routes ──────────────────────────────────────────────────────────

// GET /admin/official-posts - list all official posts (paginated)
officialPostsRouter.get("/official-posts", requireAdmin, async (req: AuthedReq, res: Response) => {
  const rawLimit = Number(req.query["limit"]);
  const rawOffset = Number(req.query["offset"]);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const category = typeof req.query["category"] === "string" ? req.query["category"] : null;

  const conds = [eq(postsTable.isOfficialPost, true), eq(postsTable.isDeleted, false)];
  if (category) conds.push(eq(postsTable.postCategory, category));

  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(postsTable)
    .where(and(...conds));

  const posts = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      content: sql<string>`substring(${postsTable.content} from 1 for 200)`,
      postCategory: postsTable.postCategory,
      officialPostPriority: postsTable.officialPostPriority,
      isPublished: postsTable.isPublished,
      scheduledAt: postsTable.scheduledAt,
      ctaButtons: postsTable.ctaButtons,
      commentsEnabled: postsTable.commentsEnabled,
      likesEnabled: postsTable.likesEnabled,
      repostsEnabled: postsTable.repostsEnabled,
      sharingEnabled: postsTable.sharingEnabled,
      officialTargetAudience: postsTable.officialTargetAudience,
      officialLanguage: postsTable.officialLanguage,
      challengeHashtag: postsTable.challengeHashtag,
      challengeEndsAt: postsTable.challengeEndsAt,
      createdAt: postsTable.createdAt,
    })
    .from(postsTable)
    .where(and(...conds))
    .orderBy(desc(postsTable.createdAt))
    .limit(limit)
    .offset(offset);

  return res.json({ posts, total, limit, offset });
});

// POST /admin/official-posts - create an official post (super admin only:
// the official voice speaks for the platform, like communications)
officialPostsRouter.post("/official-posts", requireSuperAdmin, async (req: AuthedReq, res: Response) => {
  const parse = createOfficialPostSchema.safeParse(req.body);
  if (!parse.success) {
    return res.status(400).json({ error: "Validation failed", issues: parse.error.issues });
  }
  const data: CreateOfficialPostInput = parse.data;

  const qhAccountId = await ensureQuillHiveAccount();

  const cleanOfficial = sanitizedPostFields({
    type: "post", title: data.title ?? null, content: data.content, excerpt: data.excerpt ?? null,
  });
  const [post] = await db
    .insert(postsTable)
    .values({
      authorId: qhAccountId,
      title: cleanOfficial.title,
      content: cleanOfficial.content,
      excerpt: cleanOfficial.excerpt,
      type: "post",
      imageUrl: data.imageUrl ?? null,
      attachments: JSON.stringify(data.attachments ?? []),
      tags: JSON.stringify(data.tags ?? []),
      isPublished: data.scheduledAt ? false : (data.isPublished ?? true),
      commentsEnabled: data.commentsEnabled ?? true,
      likesEnabled: data.likesEnabled ?? true,
      repostsEnabled: data.repostsEnabled ?? true,
      sharingEnabled: data.sharingEnabled ?? true,
      scheduledAt: data.scheduledAt ? new Date(data.scheduledAt) : null,
      isOfficialPost: true,
      postCategory: data.postCategory,
      officialPostPriority: data.officialPostPriority ?? 0,
      ctaButtons: data.ctaButtons ? JSON.parse(JSON.stringify(data.ctaButtons)) : null,
      officialTargetAudience: data.officialTargetAudience ?? "all",
      officialLanguage: data.officialLanguage ?? null,
      challengeHashtag: data.challengeHashtag ?? null,
      challengeEndsAt: data.challengeEndsAt ? new Date(data.challengeEndsAt) : null,
      challengeRewardText: data.challengeRewardText ?? null,
      featuredCreatorId: data.featuredCreatorId ?? null,
      aiTextScore: 0,
    })
    .returning();

  // Link topics / hashtags
  if (data.tags && data.tags.length > 0) {
    const { linkPostTopics } = await import("../posts/post.service");
    await linkPostTopics(post.id, data.tags).catch(() => {});
  }

  await auditLog(req.currentUser.id, "official_post_created", post.id, data.postCategory);

  // Send optional notifications
  if (data.sendNotification && data.notificationType) {
    void sendOfficialNotifications(
      post.id,
      data.notificationType,
      data.notificationTitle ?? (data.title ?? "New from QuillHive"),
      data.notificationBody ?? (data.excerpt ?? data.content.slice(0, 200)),
      data.officialTargetAudience ?? "all",
    );
  }

  return res.status(201).json({ post });
});

// PATCH /admin/official-posts/:id - update an official post
officialPostsRouter.patch("/official-posts/:id", requireSuperAdmin, async (req: AuthedReq, res: Response) => {
  const id = Number(req.params["id"]);
  if (!id) return res.status(400).json({ error: "Invalid id" });

  const [existing] = await db
    .select({ id: postsTable.id, isOfficialPost: postsTable.isOfficialPost, moderationHiddenAt: postsTable.moderationHiddenAt })
    .from(postsTable)
    .where(and(eq(postsTable.id, id), eq(postsTable.isOfficialPost, true), eq(postsTable.isDeleted, false)));

  if (!existing) return res.status(404).json({ error: "Official post not found" });
  if (existing.moderationHiddenAt && req.body?.isPublished === true) {
    return res.status(409).json({ error: "Restore this post through content moderation before publishing it" });
  }

  const allowed = [
    "title", "content", "excerpt", "imageUrl", "attachments", "tags",
    "isPublished", "scheduledAt", "postCategory", "officialPostPriority",
    "ctaButtons", "officialTargetAudience", "officialLanguage",
    "challengeHashtag", "challengeEndsAt", "challengeRewardText",
    "featuredCreatorId", "commentsEnabled", "likesEnabled", "repostsEnabled", "sharingEnabled",
  ] as const;

  const patch: Record<string, unknown> = {};
  const booleanKeys = new Set(["isPublished", "commentsEnabled", "likesEnabled", "repostsEnabled", "sharingEnabled"]);
  const dateKeys = new Set(["scheduledAt", "challengeEndsAt"]);
  for (const key of allowed) {
    if (key in (req.body ?? {})) {
      const value = req.body[key];
      if (booleanKeys.has(key) && typeof value !== "boolean") {
        return res.status(400).json({ error: `${key} must be a boolean` });
      }
      if (dateKeys.has(key) && value !== null && Number.isNaN(new Date(value).getTime())) {
        return res.status(400).json({ error: `${key} must be a valid date or null` });
      }
      patch[key] = dateKeys.has(key) && value !== null ? new Date(value) : value;
    }
  }

  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: "No valid fields to update" });
  }
  if ("title" in patch || "content" in patch || "excerpt" in patch) {
    const [stored] = await db.select({
      title: postsTable.title, content: postsTable.content, excerpt: postsTable.excerpt,
    }).from(postsTable).where(eq(postsTable.id, id));
    const cleanPatch = sanitizedPostFields({
      type: "post",
      title: ("title" in patch ? patch["title"] : stored?.title) as string | null,
      content: ("content" in patch ? patch["content"] : stored?.content) as string,
      excerpt: ("excerpt" in patch ? patch["excerpt"] : stored?.excerpt) as string | null,
    });
    if ("title" in patch) patch["title"] = cleanPatch.title;
    if ("content" in patch) patch["content"] = cleanPatch.content;
    if ("excerpt" in patch) patch["excerpt"] = cleanPatch.excerpt;
  }

  patch["updatedAt"] = new Date();

  const [updated] = await db
    .update(postsTable)
    .set(patch as Partial<typeof postsTable.$inferInsert>)
    .where(eq(postsTable.id, id))
    .returning();

  await auditLog(req.currentUser.id, "official_post_updated", id);

  return res.json({ post: updated });
});

// DELETE /admin/official-posts/:id - soft-delete an official post
officialPostsRouter.delete("/official-posts/:id", requireSuperAdmin, async (req: AuthedReq, res: Response) => {
  const id = Number(req.params["id"]);
  if (!id) return res.status(400).json({ error: "Invalid id" });

  const [existing] = await db
    .select({ id: postsTable.id, isOfficialPost: postsTable.isOfficialPost })
    .from(postsTable)
    .where(and(eq(postsTable.id, id), eq(postsTable.isOfficialPost, true), eq(postsTable.isDeleted, false)));

  if (!existing) return res.status(404).json({ error: "Official post not found" });

  await PostService.deletePost(id, req.currentUser.id, true);

  await auditLog(req.currentUser.id, "official_post_deleted", id);

  return res.json({ ok: true });
});

// POST /admin/official-posts/:id/publish - publish a draft/scheduled post now
officialPostsRouter.post("/official-posts/:id/publish", requireSuperAdmin, async (req: AuthedReq, res: Response) => {
  const id = Number(req.params["id"]);
  if (!id) return res.status(400).json({ error: "Invalid id" });

  const [existing] = await db.select({
    id: postsTable.id,
    type: postsTable.type,
    title: postsTable.title,
    content: postsTable.content,
    excerpt: postsTable.excerpt,
    moderationHiddenAt: postsTable.moderationHiddenAt,
  }).from(postsTable).where(and(eq(postsTable.id, id), eq(postsTable.isOfficialPost, true), eq(postsTable.isDeleted, false)));
  if (!existing) return res.status(404).json({ error: "Official post not found" });
  if (existing.moderationHiddenAt) {
    return res.status(409).json({ error: "Restore this post through content moderation before publishing it" });
  }

  await db
    .update(postsTable)
    .set({ ...sanitizedPostFields(existing), isPublished: true, scheduledAt: null, updatedAt: new Date() })
    .where(and(eq(postsTable.id, id), eq(postsTable.isOfficialPost, true), eq(postsTable.isDeleted, false)));

  await auditLog(req.currentUser.id, "official_post_published", id);

  return res.json({ ok: true });
});

// GET /admin/official-posts/analytics - per-category performance stats
officialPostsRouter.get("/official-posts/analytics", requireAdmin, async (_req: Request, res: Response) => {
  const rows = await db
    .select({
      category: postsTable.postCategory,
      count: sql<number>`count(*)::int`,
      avgPriority: sql<number>`avg(${postsTable.officialPostPriority})::float`,
    })
    .from(postsTable)
    .where(and(eq(postsTable.isOfficialPost, true), eq(postsTable.isDeleted, false)))
    .groupBy(postsTable.postCategory)
    .orderBy(desc(sql`count(*)`));

  return res.json({ stats: rows });
});

// POST /posts/:id/cta-click - track CTA button clicks (public, no auth required)
officialPublicRouter.post("/posts/:id/cta-click", rateLimit({ windowMs: 60_000, max: 30, prefix: "official-cta-click" }), async (req: Request, res: Response) => {
  const id = Number(req.params["id"]);
  const ctaLabel = typeof req.body?.label === "string" ? req.body.label.slice(0, 80) : "unknown";

  if (!id) return res.status(400).json({ error: "Invalid id" });

  // Only count clicks on publicly visible official posts.
  const updated = await db
    .update(postsTable)
    .set({ shareClickCount: sql`${postsTable.shareClickCount} + 1` })
    .where(and(eq(postsTable.id, id), eq(postsTable.isOfficialPost, true), publicPostCondition()))
    .returning({ id: postsTable.id })
    .catch((err) => {
      logger.warn({ err, postId: id }, "official_cta_click_tracking_failed");
      return [] as Array<{ id: number }>;
    });

  // Behaviour event only for signed-in viewers: behavior_events.user_id
  // is a FK to users, so the previous userId 0 insert always failed.
  const viewerId = getViewerId(req);
  if (updated.length > 0 && viewerId) {
    void db.insert(behaviorEventsTable).values({
      userId: viewerId,
      eventType: `official_cta_click:${ctaLabel}`,
      severity: 0,
      details: JSON.stringify({ postId: id, ctaLabel }),
    }).catch((err) => logger.warn({ err, postId: id }, "official_cta_behavior_event_failed"));
  }

  return res.json({ ok: true });
});

// GET /official/feed - public endpoint returning current official posts for feed injection
officialPublicRouter.get("/official/feed", async (req: Request, res: Response) => {
  const limit = Math.min(Number(req.query["limit"] ?? 5), 20);

  const posts = await db
    .select()
    .from(postsTable)
    .where(
      and(
        eq(postsTable.isOfficialPost, true),
        publicPostCondition(),
      ),
    )
    .orderBy(desc(postsTable.officialPostPriority), desc(postsTable.createdAt))
    .limit(limit);

  return res.json({ posts });
});
