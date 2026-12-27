import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { notificationsTable, usersTable, postsTable, groupsTable } from "@workspace/db/schema";
import { and, count, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { requireAuth } from "../middleware/admin";
import { getBlockedByUser, getMutedByUser } from "../features/safety/blocks.service";
import { stripActorPrefix } from "../features/notifications/notificationText";

const router = Router();

interface AuthedRequest extends Request {
  currentUser: { id: number };
}

function viewerId(req: Request): number {
  return (req as AuthedRequest).currentUser.id;
}

const actorUsers = alias(usersTable, "actor_users");

/**
 * Render-time revalidation, shared by list, digest and unread count so
 * the badge can never disagree with the list:
 * - actor deleted/banned, or blocked/muted by the viewer since the
 *   notification was created → hidden (staff types exempt);
 * - target post deleted, unpublished, or moderation-hidden → hidden,
 *   except a draft reminder whose draft is still a live own draft
 *   (this replaces the old GET handlers that DELETEd orphaned draft
 *   reminders as a read side-effect);
 * - target group deleted/archived → hidden.
 * Rows are hidden, never deleted by a read.
 */
async function visibleCondition(userId: number): Promise<SQL> {
  const [blocked, muted] = await Promise.all([
    getBlockedByUser(userId),
    getMutedByUser(userId),
  ]);
  const suppressedActorIds = [...new Set([...blocked, ...muted])];
  const conditions: SQL[] = [
    sql`(
      ${notificationsTable.actorId} IS NULL
      OR ${notificationsTable.type} IN ('admin_action', 'admin_alert', 'official_notice')
      OR (${actorUsers.id} IS NOT NULL AND ${actorUsers.isDeleted} = false AND ${actorUsers.isBanned} = false)
    )`,
    sql`(
      ${notificationsTable.postId} IS NULL
      OR (${notificationsTable.type} = 'draft_reminder'
        AND ${postsTable.id} IS NOT NULL
        AND ${postsTable.authorId} = ${notificationsTable.userId}
        AND ${postsTable.isPublished} = false
        AND ${postsTable.isDeleted} = false
        AND ${postsTable.scheduledAt} IS NULL)
      OR (${postsTable.id} IS NOT NULL
        AND ${postsTable.isPublished} = true
        AND ${postsTable.isDeleted} = false
        AND ${postsTable.moderationHiddenAt} IS NULL)
    )`,
    sql`(
      ${notificationsTable.groupId} IS NULL
      OR (${groupsTable.id} IS NOT NULL AND ${groupsTable.isDeleted} = false AND ${groupsTable.isArchived} = false)
    )`,
  ];
  if (suppressedActorIds.length > 0) {
    conditions.push(sql`(
      ${notificationsTable.actorId} IS NULL
      OR ${notificationsTable.type} IN ('admin_action', 'admin_alert', 'official_notice')
      OR ${notificationsTable.actorId} NOT IN (${sql.join(suppressedActorIds.map((id) => sql`${id}`), sql`, `)})
    )`);
  }
  return and(...conditions) as SQL;
}

function baseQuery() {
  return db
    .select({
      notification: notificationsTable,
      actor: {
        id: actorUsers.id,
        username: actorUsers.username,
        displayName: actorUsers.displayName,
        avatarUrl: actorUsers.avatarUrl,
      },
    })
    .from(notificationsTable)
    .leftJoin(actorUsers, eq(notificationsTable.actorId, actorUsers.id))
    .leftJoin(postsTable, eq(notificationsTable.postId, postsTable.id))
    .leftJoin(groupsTable, eq(notificationsTable.groupId, groupsTable.id));
}

async function unreadCount(userId: number): Promise<number> {
  const visible = await visibleCondition(userId);
  const [row] = await db
    .select({ total: count() })
    .from(notificationsTable)
    .leftJoin(actorUsers, eq(notificationsTable.actorId, actorUsers.id))
    .leftJoin(postsTable, eq(notificationsTable.postId, postsTable.id))
    .leftJoin(groupsTable, eq(notificationsTable.groupId, groupsTable.id))
    .where(and(
      eq(notificationsTable.userId, userId),
      eq(notificationsTable.isRead, false),
      visible,
    ));
  return Number(row?.total ?? 0);
}

const FILTERS: Record<string, SQL | undefined> = {
  all: undefined,
  unread: eq(notificationsTable.isRead, false),
  mentions: inArray(notificationsTable.type, ["mention", "reply", "quote"]),
  social: eq(notificationsTable.category, "social"),
  opportunities: eq(notificationsTable.category, "opportunity"),
  system: inArray(notificationsTable.category, ["system", "admin"]),
};

// Every route requires a fully validated session (blacklist, session
// activity and auth-version checks), not just a well-signed token: a
// revoked session must not keep reading or mutating notifications.
router.use(requireAuth);

router.get("/count", async (req: Request, res: Response) => {
  // Read-only: this endpoint previously DELETEd orphaned draft
  // reminders on every badge poll.
  return res.json({ unread: await unreadCount(viewerId(req)) });
});

router.get("/", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  const requestedLimit = Number(req.query.limit);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 100)
    : 50;
  const filter = typeof req.query.filter === "string" ? req.query.filter : "all";
  if (!(filter in FILTERS)) {
    return res.status(400).json({ error: "Invalid filter" });
  }

  const conditions: SQL[] = [
    eq(notificationsTable.userId, userId),
    await visibleCondition(userId),
  ];
  const filterCondition = FILTERS[filter];
  if (filterCondition) conditions.push(filterCondition);

  // Composite cursor (createdAt, id). Aggregated rows bump createdAt
  // while keeping their original id, so the old id-only cursor skipped
  // and duplicated rows across pages. ?before=<id>&beforeAt=<iso> is
  // the cursor; a bare ?before=<id> keeps working for old clients.
  const before = Number(req.query.before);
  const beforeAtRaw = typeof req.query.beforeAt === "string" ? req.query.beforeAt : null;
  const beforeAt = beforeAtRaw ? new Date(beforeAtRaw) : null;
  if (Number.isInteger(before) && before > 0) {
    if (beforeAt && !Number.isNaN(beforeAt.getTime())) {
      conditions.push(or(
        lt(notificationsTable.createdAt, beforeAt),
        and(
          eq(notificationsTable.createdAt, beforeAt),
          lt(notificationsTable.id, before),
        ),
      ) as SQL);
    } else {
      conditions.push(lt(notificationsTable.id, before));
    }
  }

  const rows = await baseQuery()
    .where(and(...conditions))
    .orderBy(desc(notificationsTable.createdAt), desc(notificationsTable.id))
    .limit(limit);

  return res.json(rows.map(({ notification, actor }) => ({
    ...notification,
    // Legacy rows stored "Jane liked your post"; the UI prepends the
    // actor name, rendering "Jane Jane…". Normalise on the way out.
    message: stripActorPrefix(notification.message, actor?.id ? actor : null),
    actor: notification.actorId !== null && actor?.id ? actor : null,
  })));
});

router.get("/digest", async (req: Request, res: Response) => {
  const userId = viewerId(req);
  const rows = await baseQuery()
    .where(and(
      eq(notificationsTable.userId, userId),
      eq(notificationsTable.isRead, false),
      await visibleCondition(userId),
    ))
    .orderBy(desc(notificationsTable.createdAt), desc(notificationsTable.id))
    .limit(50);
  const notifications = rows.map(({ notification, actor }) => ({
    ...notification,
    message: stripActorPrefix(notification.message, actor?.id ? actor : null),
    actor: notification.actorId !== null && actor?.id ? actor : null,
  }));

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

async function setReadState(req: Request, res: Response, isRead: boolean) {
  const userId = viewerId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const updated = await db
    .update(notificationsTable)
    .set({ isRead })
    .where(and(eq(notificationsTable.id, id), eq(notificationsTable.userId, userId)))
    .returning({ id: notificationsTable.id });
  if (updated.length === 0) return res.status(404).json({ error: "Notification not found" });

  return res.json({ success: true, unread: await unreadCount(userId) });
}

router.patch("/:id/read", (req, res) => setReadState(req, res, true));
router.patch("/:id/unread", (req, res) => setReadState(req, res, false));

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
