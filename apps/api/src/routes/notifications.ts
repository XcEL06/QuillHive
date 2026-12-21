import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { notificationsTable, usersTable } from "@workspace/db/schema";
import { and, count, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { requireAuth } from "../middleware/admin";

const router = Router();

interface AuthedRequest extends Request {
  currentUser: { id: number };
}

function viewerId(req: Request): number {
  return (req as AuthedRequest).currentUser.id;
}

async function removeOrphanedDraftReminders(userId: number): Promise<void> {
  await db.execute(sql`
    DELETE FROM notifications n
    WHERE n.user_id = ${userId}
      AND n.type = 'draft_reminder'
      AND NOT EXISTS (
        SELECT 1
        FROM posts p
        WHERE p.id = n.post_id
          AND p.author_id = n.user_id
          AND p.is_published = false
          AND p.is_deleted = false
          AND p.scheduled_at IS NULL
      )
  `);
}

async function unreadCount(userId: number): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(notificationsTable)
    .where(and(eq(notificationsTable.userId, userId), eq(notificationsTable.isRead, false)));
  return Number(row?.total ?? 0);
}

// Every route requires a fully validated session (blacklist, session
// activity and auth-version checks), not just a well-signed token: a
// revoked session must not keep reading or mutating notifications.
router.use(requireAuth);

router.get("/count", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  await removeOrphanedDraftReminders(userId);
  return res.json({ unread: await unreadCount(userId) });
});

router.get("/", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  await removeOrphanedDraftReminders(userId);

  const requestedLimit = Number(req.query.limit);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 100)
    : 50;
  // Cursor pagination: pass the last seen notification id as ?before=.
  const before = Number(req.query.before);
  const conditions = [eq(notificationsTable.userId, userId)];
  if (Number.isInteger(before) && before > 0) {
    conditions.push(lt(notificationsTable.id, before));
  }

  const notifications = await db
    .select()
    .from(notificationsTable)
    .where(and(...conditions))
    .orderBy(desc(notificationsTable.createdAt), desc(notificationsTable.id))
    .limit(limit);

  // Batch-load actors instead of one query per notification.
  const actorIds = [...new Set(
    notifications.map((n) => n.actorId).filter((id): id is number => id !== null),
  )];
  const actors = actorIds.length > 0
    ? await db
        .select({
          id: usersTable.id,
          username: usersTable.username,
          displayName: usersTable.displayName,
          avatarUrl: usersTable.avatarUrl,
        })
        .from(usersTable)
        .where(inArray(usersTable.id, actorIds))
    : [];
  const actorById = new Map(actors.map((actor) => [actor.id, actor]));

  return res.json(notifications.map((n) => ({
    ...n,
    actor: n.actorId !== null ? actorById.get(n.actorId) ?? null : null,
  })));
});

router.get("/digest", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  await removeOrphanedDraftReminders(userId);
  const notifications = await db
    .select()
    .from(notificationsTable)
    .where(and(eq(notificationsTable.userId, userId), eq(notificationsTable.isRead, false)))
    .orderBy(desc(notificationsTable.createdAt), desc(notificationsTable.id))
    .limit(50);

  const byCategory: Record<string, typeof notifications> = {};
  for (const n of notifications) {
    const cat = n.category || "social";
    if (!byCategory[cat]) byCategory[cat] = [];
    byCategory[cat].push(n);
  }

  const digest = Object.entries(byCategory).map(([category, items]) => ({
    category,
    count: items.length,
    latest: items.slice(0, 5),
  }));

  return res.json(digest);
});

async function markAllRead(req: Request, res: Response) {
  const userId = viewerId(req);
  await db
    .update(notificationsTable)
    .set({ isRead: true })
    .where(and(eq(notificationsTable.userId, userId), eq(notificationsTable.isRead, false)));
  return res.json({ success: true, unread: 0 });
}

// POST /read is the original generated-client contract; PATCH/POST
// /read-all are the RESTful aliases. All three mark everything read.
router.post("/read", markAllRead);
router.patch("/read-all", markAllRead);
router.post("/read-all", markAllRead);

router.patch("/:id/read", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const updated = await db
    .update(notificationsTable)
    .set({ isRead: true })
    .where(and(eq(notificationsTable.id, id), eq(notificationsTable.userId, userId)))
    .returning({ id: notificationsTable.id });
  if (updated.length === 0) return res.status(404).json({ error: "Notification not found" });

  return res.json({ success: true, unread: await unreadCount(userId) });
});

router.delete("/:id", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const deleted = await db
    .delete(notificationsTable)
    .where(and(eq(notificationsTable.id, id), eq(notificationsTable.userId, userId)))
    .returning({ id: notificationsTable.id });
  if (deleted.length === 0) return res.status(404).json({ error: "Notification not found" });

  return res.json({ success: true, unread: await unreadCount(userId) });
});

export default router;
