import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { notify } from "../notifications/notification.service";
import {
  adminLogsTable,
  libraryEntriesTable,
  librarySavesTable,
  reportsTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, and, desc, ilike, sql, or, count, inArray } from "drizzle-orm";
import { z } from "zod";
import { requireAuth } from "../../middleware/admin";
import { sanitizeRichText } from "../../lib/sanitize";
import { logger } from "../../lib/logger";
import { parsePagination } from "../../lib/pagination";
import { mediaUrlSchema } from "../uploads/upload.logic";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { libraryContentChanged, libraryEditOutcome } from "./libraryEdit.logic";

interface AuthedReq extends Request {
  currentUser: { id: number; role: string };
}

export const libraryRouter = Router();

// Public library reads are the SEO surface: anonymous, cacheable at the
// edge, and ONLY ever public + approved entries by live, unbanned authors.
// Anything else must 404 identically to a missing slug so private or
// unapproved entries cannot be probed.
const PUBLIC_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
const BOT_UA = /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegram|discordbot|preview/i;
function isCrawler(req: Request): boolean {
  return BOT_UA.test(req.headers["user-agent"] ?? "") || req.headers["x-quillhive-prerender"] === "1";
}

function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 80);
}

async function uniqueSlug(base: string, authorUsername: string): Promise<string> {
  const year = new Date().getFullYear();
  const candidate = `${slugify(base)}-${slugify(authorUsername)}-${year}`;
  let suffix = 0;
  while (true) {
    const slug = suffix === 0 ? candidate : `${candidate}-${suffix}`;
    const exists = await db
      .select({ id: libraryEntriesTable.id })
      .from(libraryEntriesTable)
      .where(eq(libraryEntriesTable.slug, slug))
      .limit(1);
    if (exists.length === 0) return slug;
    suffix++;
  }
}

const createSchema = z.object({
  title: z.string().min(3).max(200),
  summary: z.string().min(10).max(400),
  body: z.string().max(200_000).optional(),
  category: z.enum([
    "writing_literature",
    "science_research",
    "technology_code",
    "business_strategy",
    "art_design",
    "music_audio",
    "film_motion",
    "philosophy_ideas",
    "history_culture",
    "education_learning",
    "health_wellbeing",
    "environment_nature",
    "law_society",
    "language_communication",
    "open_reference",
  ]),
  contentType: z
    .enum(["article", "audio", "video", "document", "collection", "reference"])
    .default("article"),
  tags: z.array(z.string().max(50)).max(10).default([]),
  mediaUrl: mediaUrlSchema.optional(),
  thumbnailUrl: mediaUrlSchema.optional(),
  externalUrl: z.string().url().optional(),
  license: z
    .enum(["cc_by", "cc_by_sa", "cc_by_nc", "cc0", "all_rights_reserved"])
    .default("cc_by"),
  isPublic: z.boolean().default(true),
});

const schemaTypeMap: Record<string, string> = {
  article: "Article",
  audio: "AudioObject",
  video: "VideoObject",
  document: "DigitalDocument",
  collection: "CreativeWork",
  reference: "CreativeWork",
};

// ── CREATE entry ──────────────────────────────────────────────────────────────
libraryRouter.post("/", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const ownership = await assertOwnedMediaUrls(userId, [parsed.data.mediaUrl, parsed.data.thumbnailUrl]);
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });

  const [author] = await db
    .select({ username: usersTable.username })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  if (!author) return res.status(404).json({ error: "User not found" });

  const slug = await uniqueSlug(parsed.data.title, author.username);

  const [entry] = await db
    .insert(libraryEntriesTable)
    .values({
      authorId: userId,
      slug,
      title: parsed.data.title,
      summary: parsed.data.summary,
      body: parsed.data.body ? sanitizeRichText(parsed.data.body) : null,
      category: parsed.data.category,
      contentType: parsed.data.contentType,
      tags: parsed.data.tags,
      mediaUrl: parsed.data.mediaUrl ?? null,
      thumbnailUrl: parsed.data.thumbnailUrl ?? null,
      externalUrl: parsed.data.externalUrl ?? null,
      license: parsed.data.license,
      isPublic: parsed.data.isPublic,
      // Pre-moderation ON: every new submission (user or AI) starts
      // pending and is invisible publicly until an admin approves it.
      isApproved: false,
      moderationStatus: "pending",
      schemaType: schemaTypeMap[parsed.data.contentType] ?? "Article",
      publishedAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();

  logger.info({ entryId: entry.id, slug }, "Library entry created");
  return res.status(201).json({ entry, status: "pending_review", message: "Submitted for review. It becomes public once an admin approves it." });
});

// ── LIST entries (public) ─────────────────────────────────────────────────────
libraryRouter.get("/", async (req: Request, res: Response) => {
  const {
    category,
    contentType,
    q,
    page = "1",
    limit = "20",
    featured,
  } = req.query as Record<string, string | undefined>;

  const { limit: limitNum, offset, page: pageNum } = parsePagination(
    { page, limit },
    { defaultLimit: 20, maxLimit: 50 },
  );

  const conditions = [
    eq(libraryEntriesTable.isPublic, true),
    eq(libraryEntriesTable.isApproved, true),
    eq(usersTable.isBanned, false),
    eq(usersTable.isDeleted, false),
  ];
  if (category) conditions.push(eq(libraryEntriesTable.category, category));
  if (contentType) conditions.push(eq(libraryEntriesTable.contentType, contentType));
  if (featured === "true") conditions.push(eq(libraryEntriesTable.isFeatured, true));
  if (q) {
    const escaped = q.slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`);
    conditions.push(
      or(
        ilike(libraryEntriesTable.title, `%${escaped}%`),
        ilike(libraryEntriesTable.summary, `%${escaped}%`),
      )!,
    );
  }

  const entries = await db
    .select({
      id: libraryEntriesTable.id,
      slug: libraryEntriesTable.slug,
      title: libraryEntriesTable.title,
      summary: libraryEntriesTable.summary,
      category: libraryEntriesTable.category,
      contentType: libraryEntriesTable.contentType,
      thumbnailUrl: libraryEntriesTable.thumbnailUrl,
      tags: libraryEntriesTable.tags,
      license: libraryEntriesTable.license,
      viewCount: libraryEntriesTable.viewCount,
      saveCount: libraryEntriesTable.saveCount,
      isFeatured: libraryEntriesTable.isFeatured,
      publishedAt: libraryEntriesTable.publishedAt,
      authorId: libraryEntriesTable.authorId,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
      authorAvatarUrl: usersTable.avatarUrl,
    })
    .from(libraryEntriesTable)
    .innerJoin(usersTable, eq(usersTable.id, libraryEntriesTable.authorId))
    .where(and(...conditions))
    .orderBy(
      desc(libraryEntriesTable.isFeatured),
      desc(libraryEntriesTable.publishedAt),
    )
    .limit(limitNum)
    .offset(offset);

  const [{ total }] = await db
    .select({ total: count() })
    .from(libraryEntriesTable)
    .innerJoin(usersTable, eq(usersTable.id, libraryEntriesTable.authorId))
    .where(and(...conditions));

  res.set("Cache-Control", PUBLIC_CACHE);
  return res.json({ entries, total, page: pageNum, limit: limitNum });
});

// ── MY SAVES (must be before /:slug to avoid route collision) ─────────────────
libraryRouter.get("/my/saved", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const saves = await db
    .select({
      entryId: librarySavesTable.entryId,
      savedAt: librarySavesTable.savedAt,
      slug: libraryEntriesTable.slug,
      title: libraryEntriesTable.title,
      summary: libraryEntriesTable.summary,
      thumbnailUrl: libraryEntriesTable.thumbnailUrl,
      category: libraryEntriesTable.category,
      contentType: libraryEntriesTable.contentType,
    })
    .from(librarySavesTable)
    .innerJoin(
      libraryEntriesTable,
      eq(libraryEntriesTable.id, librarySavesTable.entryId),
    )
    .where(eq(librarySavesTable.userId, userId))
    .orderBy(desc(librarySavesTable.savedAt));
  return res.json({ saves });
});

// ── MY CONTRIBUTIONS ──────────────────────────────────────────────────────────
libraryRouter.get("/my/entries", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const entries = await db
    .select()
    .from(libraryEntriesTable)
    .where(eq(libraryEntriesTable.authorId, userId))
    .orderBy(desc(libraryEntriesTable.createdAt));
  return res.json({ entries });
});


// ── ADMIN moderation queue (pre-moderation) ───────────────────────────────
// Registered before /:slug so "admin" is never treated as a slug.
function requireLibraryAdmin(req: Request, res: Response): boolean {
  const role = (req as AuthedReq).currentUser?.role;
  if (!["admin", "super_admin"].includes(role ?? "")) {
    res.status(403).json({ error: "Forbidden" });
    return false;
  }
  return true;
}

async function notifyLibraryDecision(entry: { authorId: number; title: string; slug: string }, decision: "approved" | "rejected" | "hidden", reason?: string | null) {
  await notify({
    userId: entry.authorId,
    type: "system",
    title: decision === "approved" ? "Library entry approved" : "Library entry not approved",
    message: decision === "approved"
      ? `Your Library entry "${entry.title}" was approved and is now public.`
      : `Your Library entry "${entry.title}" was ${decision}${reason ? `: ${reason}` : "."}`,
    url: decision === "approved" ? `/library/${entry.slug}` : "/library",
  }).catch(() => undefined);
}

libraryRouter.get("/admin/queue", requireAuth, async (req: Request, res: Response) => {
  if (!requireLibraryAdmin(req, res)) return;
  const status = ["pending", "approved", "rejected", "hidden", "all"].includes(String(req.query.status))
    ? String(req.query.status) : "pending";
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const conditions = status === "all" ? [] : [eq(libraryEntriesTable.moderationStatus, status)];
  const [totalRow] = await db.select({ total: count() }).from(libraryEntriesTable)
    .where(conditions.length ? and(...conditions) : undefined);
  const entries = await db.select({
    entry: libraryEntriesTable,
    authorUsername: usersTable.username,
    authorDisplayName: usersTable.displayName,
    authorIsAi: usersTable.isAi,
  }).from(libraryEntriesTable)
    .innerJoin(usersTable, eq(usersTable.id, libraryEntriesTable.authorId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(libraryEntriesTable.createdAt))
    .limit(limit).offset(offset);
  return res.json({
    entries: entries.map((row) => ({
      ...row.entry,
      author: { username: row.authorUsername, displayName: row.authorDisplayName, isAi: row.authorIsAi === true },
    })),
    total: Number(totalRow?.total ?? 0), page, limit, status,
  });
});

async function reviewLibraryEntry(req: Request, res: Response, decision: "approved" | "rejected") {
  if (!requireLibraryAdmin(req, res)) return;
  const adminId = (req as AuthedReq).currentUser.id;
  const entryId = Number(req.params.id);
  if (!Number.isInteger(entryId) || entryId <= 0) return res.status(400).json({ error: "Invalid id" });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) || null : null;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(libraryEntriesTable).set({
      isApproved: decision === "approved",
      moderationStatus: decision,
      moderationReason: reason,
      reviewedBy: adminId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
      ...(decision === "approved" ? { publishedAt: new Date() } : {}),
    }).where(eq(libraryEntriesTable.id, entryId)).returning();
    if (!row) return null;
    await tx.insert(adminLogsTable).values({
      adminId, action: decision === "approved" ? "library_entry_approved" : "library_entry_rejected",
      targetType: "library_entry", targetId: entryId,
      details: JSON.stringify({ reason }),
    });
    return row;
  });
  if (!updated) return res.status(404).json({ error: "Library entry not found" });
  await notifyLibraryDecision(updated, decision, reason);
  return res.json({ ok: true, entry: updated });
}

libraryRouter.post("/admin/:id/approve", requireAuth, (req, res) => reviewLibraryEntry(req, res, "approved"));
libraryRouter.post("/admin/:id/reject", requireAuth, (req, res) => reviewLibraryEntry(req, res, "rejected"));

const adminEditSchema = z.object({
  title: z.string().min(3).max(200).optional(),
  summary: z.string().min(10).max(400).optional(),
  body: z.string().max(200_000).nullable().optional(),
  category: z.string().max(80).optional(),
  tags: z.array(z.string().max(50)).max(10).optional(),
  isFeatured: z.boolean().optional(),
  isPublic: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, { message: "Provide at least one field" });

libraryRouter.patch("/admin/:id", requireAuth, async (req: Request, res: Response) => {
  if (!requireLibraryAdmin(req, res)) return;
  const entryId = Number(req.params.id);
  if (!Number.isInteger(entryId) || entryId <= 0) return res.status(400).json({ error: "Invalid id" });
  const parsed = adminEditSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const updates: Record<string, unknown> = { ...parsed.data, updatedAt: new Date() };
  if (typeof parsed.data.body === "string") updates.body = sanitizeRichText(parsed.data.body);
  const [updated] = await db.update(libraryEntriesTable).set(updates)
    .where(eq(libraryEntriesTable.id, entryId)).returning();
  if (!updated) return res.status(404).json({ error: "Library entry not found" });
  await db.insert(adminLogsTable).values({
    adminId: (req as AuthedReq).currentUser.id, action: "library_entry_edited",
    targetType: "library_entry", targetId: entryId,
    details: JSON.stringify({ fields: Object.keys(parsed.data) }),
  });
  return res.json({ ok: true, entry: updated });
});

// ── Report an entry + admin report queue ──────────────────────────────────
libraryRouter.post("/:id/report", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const entryId = Number(req.params.id);
  if (!Number.isInteger(entryId) || entryId <= 0) return res.status(400).json({ error: "Invalid id" });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (!reason) return res.status(400).json({ error: "A report reason is required" });
  const [entry] = await db.select({ id: libraryEntriesTable.id, authorId: libraryEntriesTable.authorId })
    .from(libraryEntriesTable)
    .where(and(eq(libraryEntriesTable.id, entryId), eq(libraryEntriesTable.isPublic, true), eq(libraryEntriesTable.isApproved, true)));
  if (!entry) return res.status(404).json({ error: "Entry not found" });
  if (entry.authorId === userId) return res.status(400).json({ error: "You cannot report your own entry" });
  const [existing] = await db.select({ id: reportsTable.id }).from(reportsTable)
    .where(and(
      eq(reportsTable.targetType, "library_entry"),
      eq(reportsTable.targetId, entryId),
      eq(reportsTable.reporterId, userId),
      eq(reportsTable.status, "pending"),
    ));
  if (existing) return res.status(409).json({ error: "You already reported this entry" });
  const [report] = await db.insert(reportsTable).values({
    reporterId: userId, targetType: "library_entry", targetId: entryId,
    reason, category: "library_content", status: "pending",
  }).returning({ id: reportsTable.id });
  return res.status(201).json({ ok: true, reportId: report.id });
});

libraryRouter.get("/admin/reports", requireAuth, async (req: Request, res: Response) => {
  if (!requireLibraryAdmin(req, res)) return;
  const status = ["pending", "resolved", "dismissed", "all"].includes(String(req.query.status))
    ? String(req.query.status) : "pending";
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });
  const conditions = [
    eq(reportsTable.targetType, "library_entry"),
    ...(status === "all" ? [] : [eq(reportsTable.status, status)]),
  ];
  const [totalRow] = await db.select({ total: count() }).from(reportsTable).where(and(...conditions));
  const reports = await db.select({
    report: reportsTable,
    entryTitle: libraryEntriesTable.title,
    entrySlug: libraryEntriesTable.slug,
    reporterUsername: usersTable.username,
  }).from(reportsTable)
    .leftJoin(libraryEntriesTable, eq(libraryEntriesTable.id, reportsTable.targetId))
    .leftJoin(usersTable, eq(usersTable.id, reportsTable.reporterId))
    .where(and(...conditions))
    .orderBy(desc(reportsTable.createdAt))
    .limit(limit).offset(offset);
  return res.json({ reports, total: Number(totalRow?.total ?? 0), page, limit, status });
});

libraryRouter.patch("/admin/reports/:id", requireAuth, async (req: Request, res: Response) => {
  if (!requireLibraryAdmin(req, res)) return;
  const adminId = (req as AuthedReq).currentUser.id;
  const reportId = Number(req.params.id);
  const action = req.body?.action;
  if (!Number.isInteger(reportId) || reportId <= 0) return res.status(400).json({ error: "Invalid id" });
  if (!["dismiss", "hide"].includes(action)) return res.status(400).json({ error: "action must be dismiss or hide" });
  const outcome = await db.transaction(async (tx) => {
    const [report] = await tx.select().from(reportsTable)
      .where(and(eq(reportsTable.id, reportId), eq(reportsTable.targetType, "library_entry"), eq(reportsTable.status, "pending")))
      .for("update");
    if (!report) return null;
    await tx.update(reportsTable).set({
      status: action === "hide" ? "resolved" : "dismissed",
      resolvedBy: adminId, resolvedAt: new Date(),
    }).where(eq(reportsTable.id, reportId));
    let entry: typeof libraryEntriesTable.$inferSelect | null = null;
    if (action === "hide") {
      [entry] = await tx.update(libraryEntriesTable).set({
        isApproved: false, moderationStatus: "hidden",
        moderationReason: report.reason, reviewedBy: adminId, reviewedAt: new Date(), updatedAt: new Date(),
      }).where(eq(libraryEntriesTable.id, report.targetId)).returning();
    }
    await tx.insert(adminLogsTable).values({
      adminId, action: action === "hide" ? "library_entry_hidden" : "library_report_dismissed",
      targetType: "library_entry", targetId: report.targetId,
      details: JSON.stringify({ reportId }),
    });
    return { report, entry };
  });
  if (!outcome) return res.status(404).json({ error: "Pending report not found" });
  if (outcome.entry) await notifyLibraryDecision(outcome.entry, "hidden", outcome.report.reason);
  return res.json({ ok: true, action });
});

// ── GET single entry by slug ──────────────────────────────────────────────────
libraryRouter.get("/:slug", async (req: Request, res: Response) => {
  const slug = req.params.slug as string;

  const [entry] = await db
    .select({
      id: libraryEntriesTable.id,
      slug: libraryEntriesTable.slug,
      title: libraryEntriesTable.title,
      summary: libraryEntriesTable.summary,
      body: libraryEntriesTable.body,
      category: libraryEntriesTable.category,
      contentType: libraryEntriesTable.contentType,
      tags: libraryEntriesTable.tags,
      mediaUrl: libraryEntriesTable.mediaUrl,
      thumbnailUrl: libraryEntriesTable.thumbnailUrl,
      externalUrl: libraryEntriesTable.externalUrl,
      license: libraryEntriesTable.license,
      schemaType: libraryEntriesTable.schemaType,
      viewCount: libraryEntriesTable.viewCount,
      saveCount: libraryEntriesTable.saveCount,
      downloadCount: libraryEntriesTable.downloadCount,
      isFeatured: libraryEntriesTable.isFeatured,
      isPublic: libraryEntriesTable.isPublic,
      publishedAt: libraryEntriesTable.publishedAt,
      updatedAt: libraryEntriesTable.updatedAt,
      authorId: libraryEntriesTable.authorId,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
      authorAvatarUrl: usersTable.avatarUrl,
      authorHeadline: usersTable.headline,
      authorBio: usersTable.bio,
    })
    .from(libraryEntriesTable)
    .innerJoin(usersTable, eq(usersTable.id, libraryEntriesTable.authorId))
    .where(
      and(
        eq(libraryEntriesTable.slug, slug),
        eq(libraryEntriesTable.isPublic, true),
        eq(libraryEntriesTable.isApproved, true),
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
      ),
    )
    .limit(1);

  if (!entry) return res.status(404).json({ error: "Entry not found" });

  // Crawlers and the edge prerenderer must not inflate view counts or
  // cause a DB write per crawl.
  if (!isCrawler(req)) {
    db.update(libraryEntriesTable)
      .set({ viewCount: sql`${libraryEntriesTable.viewCount} + 1` })
      .where(eq(libraryEntriesTable.id, entry.id))
      .catch(() => {});
  }

  res.set("Cache-Control", PUBLIC_CACHE);
  return res.json({ entry });
});

// ── SAVE / UNSAVE entry ───────────────────────────────────────────────────────
libraryRouter.post("/:id/save", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const entryId = parseInt(req.params.id);
  if (isNaN(entryId)) return res.status(400).json({ error: "Invalid id" });

  const existing = await db
    .select()
    .from(librarySavesTable)
    .where(
      and(
        eq(librarySavesTable.userId, userId),
        eq(librarySavesTable.entryId, entryId),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    await db
      .delete(librarySavesTable)
      .where(
        and(
          eq(librarySavesTable.userId, userId),
          eq(librarySavesTable.entryId, entryId),
        ),
      );
    await db
      .update(libraryEntriesTable)
      .set({ saveCount: sql`${libraryEntriesTable.saveCount} - 1` })
      .where(eq(libraryEntriesTable.id, entryId));
    return res.json({ saved: false });
  }

  const [target] = await db
    .select({ id: libraryEntriesTable.id })
    .from(libraryEntriesTable)
    .where(and(
      eq(libraryEntriesTable.id, entryId),
      eq(libraryEntriesTable.isPublic, true),
      eq(libraryEntriesTable.isApproved, true),
    ))
    .limit(1);
  if (!target) return res.status(404).json({ error: "Entry not found" });

  await db.insert(librarySavesTable).values({ userId, entryId });
  await db
    .update(libraryEntriesTable)
    .set({ saveCount: sql`${libraryEntriesTable.saveCount} + 1` })
    .where(eq(libraryEntriesTable.id, entryId));

  // Notify entry author (skip self-saves)
  const [entry] = await db
    .select({ authorId: libraryEntriesTable.authorId, title: libraryEntriesTable.title, slug: libraryEntriesTable.slug })
    .from(libraryEntriesTable)
    .where(eq(libraryEntriesTable.id, entryId))
    .limit(1);
  if (entry && entry.authorId !== userId) {
    await notify({
      userId: entry.authorId,
      actorId: userId,
      type: "library_save",
      message: `Your Library entry "${entry.title}" was saved.`,
      title: "Library entry saved",
      url: `/library/${entry.slug}`,
    }).catch(() => undefined);
  }

  return res.json({ saved: true });
});

// ── EDIT own entry ────────────────────────────────────────────────────────────
// Owner-only. Content changes re-enter the admin review queue (approved
// entries come down until re-approved — pre-moderation is the contract);
// a no-op save keeps the current state. The slug never changes, so
// existing links keep working.
const ownEditSchema = z.object({
  title: z.string().min(3).max(200).optional(),
  summary: z.string().min(10).max(400).optional(),
  body: z.string().max(200_000).nullable().optional(),
  category: createSchema.shape.category.optional(),
  contentType: z.enum(["article", "audio", "video", "document", "collection", "reference"]).optional(),
  tags: z.array(z.string().max(50)).max(10).optional(),
  mediaUrl: mediaUrlSchema.nullable().optional(),
  thumbnailUrl: mediaUrlSchema.nullable().optional(),
  externalUrl: z.string().url().nullable().optional(),
  license: z.enum(["cc_by", "cc_by_sa", "cc_by_nc", "cc0", "all_rights_reserved"]).optional(),
  isPublic: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, { message: "Provide at least one field" });

libraryRouter.patch("/:id", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const entryId = Number(req.params.id);
  if (!Number.isInteger(entryId) || entryId <= 0) return res.status(400).json({ error: "Invalid id" });
  const parsed = ownEditSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const [entry] = await db.select().from(libraryEntriesTable)
    .where(eq(libraryEntriesTable.id, entryId)).limit(1);
  if (!entry) return res.status(404).json({ error: "Entry not found" });
  if (entry.authorId !== userId) return res.status(403).json({ error: "Not your entry" });

  const ownership = await assertOwnedMediaUrls(userId, [
    parsed.data.mediaUrl ?? undefined,
    parsed.data.thumbnailUrl ?? undefined,
  ]);
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });

  const updates: Record<string, unknown> = { ...parsed.data };
  if (typeof parsed.data.body === "string") updates.body = sanitizeRichText(parsed.data.body);
  if (parsed.data.contentType) {
    updates.schemaType = schemaTypeMap[parsed.data.contentType] ?? "Article";
  }
  const contentChanged = libraryContentChanged(
    entry as unknown as Record<string, unknown>,
    updates as Parameters<typeof libraryContentChanged>[1],
  );
  const isPublicAfter = parsed.data.isPublic ?? entry.isPublic;
  const outcome = libraryEditOutcome(
    entry.moderationStatus, entry.isApproved, contentChanged, isPublicAfter,
  );

  const [updated] = await db.update(libraryEntriesTable).set({
    ...updates,
    moderationStatus: outcome.moderationStatus,
    isApproved: outcome.isApproved,
    ...(outcome.reenteredReview
      ? { moderationReason: null, reviewedBy: null, reviewedAt: null }
      : {}),
    updatedAt: new Date(),
  }).where(and(
    eq(libraryEntriesTable.id, entryId),
    eq(libraryEntriesTable.authorId, userId),
  )).returning();
  if (!updated) return res.status(404).json({ error: "Entry not found" });

  if (outcome.reenteredReview) {
    // Tell the admin queue; deduped per entry so repeated saves in one
    // sitting do not spam every admin.
    const admins = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(
        inArray(usersTable.role, ["admin", "super_admin"]),
        eq(usersTable.isDeleted, false),
        eq(usersTable.isBanned, false),
      ))
      .limit(20);
    await Promise.all(admins
      .filter((admin) => admin.id !== userId)
      .map((admin) => notify({
        userId: admin.id,
        actorId: userId,
        type: "admin_alert",
        title: "Library entry awaiting review",
        message: `Library entry "${updated.title}" was edited and is back in the review queue.`,
        url: "/library",
        digestGroup: `library_review:${entryId}`,
        dedupeWindowMs: 24 * 60 * 60_000,
      }).catch(() => undefined)));
  }

  return res.json({
    ok: true,
    entry: updated,
    status: outcome.reenteredReview ? "pending_review" : outcome.moderationStatus,
    reenteredReview: outcome.reenteredReview,
    message: outcome.reenteredReview
      ? "Saved. Your edit is back in the review queue and the entry is not public until an admin approves it again."
      : "Saved.",
  });
});

// ── DELETE own entry ──────────────────────────────────────────────────────────
libraryRouter.delete("/:id", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const entryId = parseInt(req.params.id);
  const [entry] = await db
    .select({ authorId: libraryEntriesTable.authorId })
    .from(libraryEntriesTable)
    .where(eq(libraryEntriesTable.id, entryId))
    .limit(1);
  if (!entry) return res.status(404).json({ error: "Not found" });
  if (entry.authorId !== userId) {
    return res.status(403).json({ error: "Not your entry" });
  }
  await db
    .delete(libraryEntriesTable)
    .where(eq(libraryEntriesTable.id, entryId));
  return res.json({ deleted: true });
});

// ── ADMIN: feature / approve ──────────────────────────────────────────────────
libraryRouter.patch("/:id/admin", requireAuth, async (req: Request, res: Response) => {
  const role = (req as AuthedReq).currentUser.role;
  if (!["admin", "super_admin"].includes(role)) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const entryId = Number(req.params.id);
  if (!Number.isInteger(entryId) || entryId <= 0) return res.status(400).json({ error: "Invalid id" });
  const { isFeatured, isApproved } = (req.body ?? {}) as {
    isFeatured?: boolean;
    isApproved?: boolean;
  };
  if ((isFeatured !== undefined && typeof isFeatured !== "boolean")
    || (isApproved !== undefined && typeof isApproved !== "boolean")
    || (isFeatured === undefined && isApproved === undefined)) {
    return res.status(400).json({ error: "Provide isFeatured and/or isApproved as booleans" });
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(libraryEntriesTable)
      .set({
        ...(isFeatured !== undefined ? { isFeatured } : {}),
        ...(isApproved !== undefined ? {
          isApproved,
          moderationStatus: isApproved ? "approved" : "rejected",
          reviewedBy: (req as AuthedReq).currentUser.id,
          reviewedAt: new Date(),
        } : {}),
      })
      .where(eq(libraryEntriesTable.id, entryId))
      .returning();
    if (!row) return null;
    await tx.insert(adminLogsTable).values({
      adminId: (req as AuthedReq).currentUser.id, action: "library_entry_moderated",
      targetType: "library_entry", targetId: entryId,
      details: JSON.stringify({ isFeatured, isApproved }),
    });
    return row;
  });
  if (!updated) return res.status(404).json({ error: "Library entry not found" });
  if (isApproved !== undefined) {
    await notifyLibraryDecision(updated, isApproved ? "approved" : "rejected");
  }
  return res.json({ ok: true, entry: updated });
});
