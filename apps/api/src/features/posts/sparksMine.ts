import type { Request, Response } from "express";
import { db } from "@workspace/db";
import { postsTable } from "@workspace/db/schema";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { getViewerId } from "../../lib/auth-types";
import { isFeatureEnabled } from "../../lib/featureFlags";

/** Own expired Sparks archive: only the owner ever sees these. */
export async function listMyExpiredSparks(req: Request, res: Response) {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  if (!(await isFeatureEnabled("quick_posts_enabled"))) {
    return res.status(403).json({ error: "feature_disabled", feature: "quick_posts_enabled" });
  }
  const page = Math.min(100, Math.max(1, Number(req.query.page) || 1));
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 24));
  const now = new Date();
  const rows = await db
    .select({
      id: postsTable.id,
      content: postsTable.content,
      imageUrl: postsTable.imageUrl,
      sparkBackground: postsTable.sparkBackground,
      visibility: postsTable.visibility,
      createdAt: postsTable.createdAt,
      expiresAt: postsTable.expiresAt,
    })
    .from(postsTable)
    .where(and(
      eq(postsTable.authorId, viewerId),
      eq(postsTable.type, "spark"),
      eq(postsTable.isDeleted, false),
      or(
        lt(postsTable.expiresAt, now),
        and(isNull(postsTable.expiresAt), lt(postsTable.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000))),
      ),
    ))
    .orderBy(desc(postsTable.createdAt))
    .limit(limit + 1)
    .offset((page - 1) * limit);
  return res.json({ sparks: rows.slice(0, limit), page, hasMore: rows.length > limit });
}
