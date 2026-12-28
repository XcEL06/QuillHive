import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { seriesTable, postsTable, seriesFollowsTable, usersTable, readingProgressTable, reportsTable } from "@workspace/db/schema";
import { eq, and, desc, asc, count, gte, lt, inArray } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate";
import { getViewerId } from "../../lib/auth-types";
import { postVisibilityCondition } from "../posts/postVisibility";
import { canViewProfile } from "../profiles/profileAccess.service";
import { seriesCoverImageSchema } from "./series.logic";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { recomputeSeriesPostCount, recomputeSeriesPostCounts } from "./seriesCount";
import { notifySeriesFollowers } from "./seriesNotify";
import { parsePagination } from "../../lib/pagination";

export const seriesRouter = Router();

const createSeriesSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(1000).nullable().optional(),
  coverImage: seriesCoverImageSchema,
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/).optional(),
});

const updateSeriesSchema = createSeriesSchema.partial();

const idParams = z.object({ id: z.coerce.number().int().positive() });

seriesRouter.get("/", requireAuth, async (req: any, res) => {
  const rows = await db
    .select()
    .from(seriesTable)
    .where(eq(seriesTable.userId, req.currentUser.id))
    .orderBy(desc(seriesTable.createdAt));
  // postCount is derived from actual assignments on read, so any legacy
  // drift in the cached column is never shown to the owner.
  const counts = rows.length
    ? await db.select({ seriesId: postsTable.seriesId, total: count() }).from(postsTable)
        .where(and(eq(postsTable.isDeleted, false), inArray(postsTable.seriesId, rows.map((r) => r.id))))
        .groupBy(postsTable.seriesId)
    : [];
  const bySeries = new Map(counts.map((r) => [r.seriesId, Number(r.total)]));
  return res.json(rows.map((row) => ({ ...row, postCount: bySeries.get(row.id) ?? 0 })));
});


// Discovery: series with at least one part visible to the viewer,
// ranked by followers then recent parts. Private/draft-only series and
// private-profile authors never appear.
seriesRouter.get("/discover", async (req, res) => {
  const viewerId = getViewerId(req);
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const rows = await db.select({
    series: seriesTable,
    authorUsername: usersTable.username,
    authorDisplayName: usersTable.displayName,
    authorAvatarUrl: usersTable.avatarUrl,
    authorIsAi: usersTable.isAi,
  }).from(seriesTable)
    .innerJoin(usersTable, eq(usersTable.id, seriesTable.userId))
    .where(and(
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
      eq(usersTable.profileVisibility, "public"),
    ))
    .orderBy(desc(seriesTable.updatedAt))
    .limit(200);
  const filtered = q
    ? rows.filter((r) => r.series.title.toLowerCase().includes(q.toLowerCase())
        || (r.series.description ?? "").toLowerCase().includes(q.toLowerCase()))
    : rows;
  const ids = filtered.map((r) => r.series.id);
  const [visibleCounts, followerCounts, myFollows] = ids.length ? await Promise.all([
    db.select({ seriesId: postsTable.seriesId, total: count() }).from(postsTable)
      .where(and(inArray(postsTable.seriesId, ids), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false), postVisibilityCondition(viewerId)))
      .groupBy(postsTable.seriesId),
    db.select({ seriesId: seriesFollowsTable.seriesId, total: count() }).from(seriesFollowsTable)
      .where(inArray(seriesFollowsTable.seriesId, ids)).groupBy(seriesFollowsTable.seriesId),
    viewerId
      ? db.select({ seriesId: seriesFollowsTable.seriesId }).from(seriesFollowsTable)
          .where(and(eq(seriesFollowsTable.followerId, viewerId), inArray(seriesFollowsTable.seriesId, ids)))
      : Promise.resolve([] as Array<{ seriesId: number }>),
  ]) : [[], [], []];
  const visibleBy = new Map(visibleCounts.map((r) => [r.seriesId, Number(r.total)]));
  const followersBy = new Map(followerCounts.map((r) => [r.seriesId, Number(r.total)]));
  const following = new Set(myFollows.map((r) => r.seriesId));
  const series = filtered
    .filter((r) => (visibleBy.get(r.series.id) ?? 0) > 0)
    .map((r) => ({
      ...r.series,
      postCount: visibleBy.get(r.series.id) ?? 0,
      followerCount: followersBy.get(r.series.id) ?? 0,
      isFollowing: following.has(r.series.id),
      author: {
        id: r.series.userId, username: r.authorUsername,
        displayName: r.authorDisplayName, avatarUrl: r.authorAvatarUrl, isAi: r.authorIsAi === true,
      },
    }))
    .sort((a, b) => b.followerCount - a.followerCount || b.postCount - a.postCount);
  return res.json({ series: series.slice(offset, offset + limit), total: series.length, page, limit });
});

seriesRouter.get("/user/:username", async (req, res) => {
  const viewerId = getViewerId(req);
  const [user] = await db.select().from(usersTable).where(and(eq(usersTable.username, req.params.username), eq(usersTable.isDeleted, false)));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!(await canViewProfile(user, viewerId))) return res.status(404).json({ error: "User not found" });
  const allRows = await db.select().from(seriesTable).where(eq(seriesTable.userId, user.id)).orderBy(desc(seriesTable.createdAt));
  const rows = await Promise.all(allRows.map(async (series) => {
    const visibleRows = await db.select({ id: postsTable.id }).from(postsTable)
      .where(and(eq(postsTable.seriesId, series.id), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false), postVisibilityCondition(viewerId)));
    if (!visibleRows.length && viewerId !== user.id) return null;
    // Non-owners see only the count of parts visible to them; the cached
    // total would leak how many draft/private parts exist.
    return viewerId === user.id ? series : { ...series, postCount: visibleRows.length };
  }));
  return res.json(rows.filter(Boolean));
});

seriesRouter.get("/:id", validateParams(idParams), async (req, res) => {
  const viewerId = getViewerId(req);
  const [series] = await db.select().from(seriesTable).where(eq(seriesTable.id, Number(req.params.id)));
  if (!series) return res.status(404).json({ error: "Series not found" });
  const posts = await db
    .select({ id: postsTable.id, title: postsTable.title, excerpt: postsTable.excerpt, seriesOrder: postsTable.seriesOrder })
    .from(postsTable)
    .where(and(eq(postsTable.seriesId, series.id), eq(postsTable.isDeleted, false), eq(postsTable.isPublished, true), postVisibilityCondition(viewerId)))
    .orderBy(asc(postsTable.seriesOrder), asc(postsTable.id));
  if (!posts.length && viewerId !== series.userId) return res.status(404).json({ error: "Series not found" });
  const [follow] = viewerId
    ? await db.select({ id: seriesFollowsTable.id }).from(seriesFollowsTable)
      .where(and(eq(seriesFollowsTable.seriesId, series.id), eq(seriesFollowsTable.followerId, viewerId))).limit(1)
    : [];
  const [followers] = await db.select({ total: count() }).from(seriesFollowsTable).where(eq(seriesFollowsTable.seriesId, series.id));
  const [resumePost] = viewerId && posts.length
    ? await db.select({
      id: postsTable.id,
      title: postsTable.title,
      percent: readingProgressTable.percent,
    }).from(readingProgressTable)
      .innerJoin(postsTable, eq(readingProgressTable.postId, postsTable.id))
      .where(and(
        eq(readingProgressTable.userId, viewerId),
        eq(postsTable.seriesId, series.id),
        gte(readingProgressTable.percent, 1),
        lt(readingProgressTable.percent, 95),
        eq(postsTable.isPublished, true),
        eq(postsTable.isDeleted, false),
        postVisibilityCondition(viewerId),
      ))
      .orderBy(desc(readingProgressTable.lastReadAt))
      .limit(1)
    : [];
  return res.json({
    ...series,
    // Owner: derived total. Everyone else: visible parts only.
    postCount: viewerId === series.userId
      ? await recomputeSeriesPostCount(series.id)
      : posts.length,
    posts, resumePost: resumePost ?? null, isFollowing: Boolean(follow), followerCount: followers?.total ?? 0,
  });
});

seriesRouter.post("/:id/follow", requireAuth, validateParams(idParams), async (req: any, res) => {
  const seriesId = Number(req.params.id);
  const viewerId = req.currentUser.id;
  const [series] = await db.select({ id: seriesTable.id, userId: seriesTable.userId }).from(seriesTable).where(eq(seriesTable.id, seriesId));
  if (!series) return res.status(404).json({ error: "Series not found" });
  if (series.userId === viewerId) return res.status(400).json({ error: "You already own this series." });
  const [visiblePost] = await db.select({ id: postsTable.id }).from(postsTable)
    .where(and(eq(postsTable.seriesId, seriesId), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false), postVisibilityCondition(viewerId)))
    .limit(1);
  if (!visiblePost) return res.status(404).json({ error: "Series not found" });
  await db.insert(seriesFollowsTable).values({ seriesId, followerId: viewerId }).onConflictDoNothing();
  return res.json({ following: true });
});

seriesRouter.delete("/:id/follow", requireAuth, validateParams(idParams), async (req: any, res) => {
  await db.delete(seriesFollowsTable).where(and(
    eq(seriesFollowsTable.seriesId, Number(req.params.id)),
    eq(seriesFollowsTable.followerId, req.currentUser.id),
  ));
  return res.json({ following: false });
});

seriesRouter.post("/", requireAuth, validateBody(createSeriesSchema), async (req: any, res) => {
  if (req.body.coverImage) {
    const ownership = await assertOwnedMediaUrls(req.currentUser.id, [req.body.coverImage]);
    if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });
  }
  const baseSlug = req.body.slug ?? (req.body.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "series");
  let slug = baseSlug.slice(0, 100);
  for (let suffix = 2; ; suffix++) {
    const [existing] = await db.select({ id: seriesTable.id }).from(seriesTable)
      .where(and(eq(seriesTable.userId, req.currentUser.id), eq(seriesTable.slug, slug)));
    if (!existing) break;
    const ending = `-${suffix}`;
    slug = `${baseSlug.slice(0, 100 - ending.length)}${ending}`;
  }
  const [series] = await db
    .insert(seriesTable)
    .values({ userId: req.currentUser.id, ...req.body, coverImage: req.body.coverImage ?? null, slug, postCount: 0 })
    .returning();
  return res.status(201).json(series);
});

seriesRouter.patch("/:id", requireAuth, validateParams(idParams), validateBody(updateSeriesSchema), async (req: any, res) => {
  const [series] = await db.select().from(seriesTable).where(eq(seriesTable.id, Number(req.params.id)));
  if (!series) return res.status(404).json({ error: "Not found" });
  if (series.userId !== req.currentUser.id) return res.status(403).json({ error: "Forbidden" });
  if (req.body.coverImage) {
    const ownership = await assertOwnedMediaUrls(req.currentUser.id, [req.body.coverImage]);
    if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });
  }
  const [updated] = await db.update(seriesTable).set({ ...req.body, updatedAt: new Date() }).where(eq(seriesTable.id, series.id)).returning();
  return res.json(updated);
});

seriesRouter.delete("/:id", requireAuth, validateParams(idParams), async (req: any, res) => {
  const [series] = await db.select().from(seriesTable).where(eq(seriesTable.id, Number(req.params.id)));
  if (!series) return res.status(404).json({ error: "Not found" });
  if (series.userId !== req.currentUser.id) return res.status(403).json({ error: "Forbidden" });
  await db.update(postsTable).set({ seriesId: null, seriesOrder: null }).where(eq(postsTable.seriesId, series.id));
  await db.delete(seriesTable).where(eq(seriesTable.id, series.id));
  return res.json({ ok: true });
});

seriesRouter.post("/:id/posts/:postId", requireAuth, validateParams(z.object({ id: z.coerce.number().int().positive(), postId: z.coerce.number().int().positive() })), validateBody(z.object({ order: z.number().int().min(0).optional() })), async (req: any, res) => {
  const [series] = await db.select().from(seriesTable).where(eq(seriesTable.id, Number(req.params.id)));
  if (!series) return res.status(404).json({ error: "Series not found" });
  if (series.userId !== req.currentUser.id) return res.status(403).json({ error: "Forbidden" });
  const [post] = await db.select().from(postsTable).where(and(eq(postsTable.id, Number(req.params.postId)), eq(postsTable.authorId, req.currentUser.id)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  const order = req.body.order ?? 0;
  const previousSeriesId = post.seriesId;
  await db.update(postsTable).set({ seriesId: series.id, seriesOrder: order }).where(eq(postsTable.id, post.id));
  // Recompute (never +1): re-adding a member is idempotent and moving a
  // post decrements its previous series.
  const postCount = await recomputeSeriesPostCount(series.id);
  if (previousSeriesId && previousSeriesId !== series.id) {
    await recomputeSeriesPostCounts([previousSeriesId]);
  }
  if (previousSeriesId !== series.id) {
    void notifySeriesFollowers(series.id, post.id);
  }
  return res.json({ ok: true, postCount });
});

seriesRouter.delete("/:id/posts/:postId", requireAuth, validateParams(z.object({ id: z.coerce.number().int().positive(), postId: z.coerce.number().int().positive() })), async (req: any, res) => {
  const [series] = await db.select().from(seriesTable).where(eq(seriesTable.id, Number(req.params.id)));
  if (!series) return res.status(404).json({ error: "Series not found" });
  if (series.userId !== req.currentUser.id) return res.status(403).json({ error: "Forbidden" });
  const removed = await db.update(postsTable).set({ seriesId: null, seriesOrder: null })
    .where(and(eq(postsTable.id, Number(req.params.postId)), eq(postsTable.seriesId, series.id)))
    .returning({ id: postsTable.id });
  // Removing a non-member changes nothing; the count is recomputed from
  // actual assignments either way.
  const postCount = await recomputeSeriesPostCount(series.id);
  return res.json({ ok: true, removed: removed.length > 0, postCount });
});

/**
 * Report a series for moderation. Same visibility rule as following:
 * a series with no part visible to the reporter 404s identically to a
 * missing one. One pending report per reporter per series.
 */
seriesRouter.post("/:id/report", requireAuth, validateParams(idParams), async (req: any, res) => {
  const seriesId = Number(req.params.id);
  const viewerId = req.currentUser.id;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (!reason) return res.status(400).json({ error: "A report reason is required" });
  const [series] = await db.select({ id: seriesTable.id, userId: seriesTable.userId })
    .from(seriesTable).where(eq(seriesTable.id, seriesId));
  if (!series) return res.status(404).json({ error: "Series not found" });
  if (series.userId === viewerId) return res.status(400).json({ error: "You cannot report your own series" });
  const [visiblePost] = await db.select({ id: postsTable.id }).from(postsTable)
    .where(and(eq(postsTable.seriesId, seriesId), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false), postVisibilityCondition(viewerId)))
    .limit(1);
  if (!visiblePost) return res.status(404).json({ error: "Series not found" });
  const [existing] = await db.select({ id: reportsTable.id }).from(reportsTable)
    .where(and(
      eq(reportsTable.targetType, "series"),
      eq(reportsTable.targetId, seriesId),
      eq(reportsTable.reporterId, viewerId),
      eq(reportsTable.status, "pending"),
    ));
  if (existing) return res.status(409).json({ error: "You already reported this series" });
  const [report] = await db.insert(reportsTable).values({
    reporterId: viewerId, targetType: "series", targetId: seriesId,
    reason, category: "series_content", status: "pending",
  }).returning({ id: reportsTable.id });
  return res.status(201).json({ ok: true, reportId: report.id });
});
