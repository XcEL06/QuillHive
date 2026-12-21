import { db } from "@workspace/db";
import { boostRequestsTable } from "@workspace/db/schema";
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { strongestBoostByPost } from "./boost.logic";

export interface ActiveBoost {
  postId: number;
  reachMultiplier: number | null;
  placementPriority: number | null;
  status: string;
  boostStartsAt: Date | null;
  boostEndsAt: Date | null;
}

/** Strongest currently-live boost per post, for ranking surfaces. */
export async function fetchActiveBoostMap(
  postIds: number[],
  now = new Date(),
): Promise<Map<number, ActiveBoost>> {
  if (postIds.length === 0) return new Map();
  const rows = await db
    .select({
      postId: boostRequestsTable.postId,
      reachMultiplier: boostRequestsTable.reachMultiplier,
      placementPriority: boostRequestsTable.placementPriority,
      status: boostRequestsTable.status,
      boostStartsAt: boostRequestsTable.boostStartsAt,
      boostEndsAt: boostRequestsTable.boostEndsAt,
    })
    .from(boostRequestsTable)
    .where(and(
      inArray(boostRequestsTable.postId, postIds),
      eq(boostRequestsTable.status, "approved"),
      or(isNull(boostRequestsTable.boostStartsAt), lte(boostRequestsTable.boostStartsAt, now)),
      gt(boostRequestsTable.boostEndsAt, now),
    ));
  return strongestBoostByPost(rows, now);
}

/**
 * Post ids with a live boost, strongest placement first. Within a tier the
 * order rotates every 10 minutes so more than `limit` simultaneous boosts
 * share candidate slots instead of the same rows starving the rest for
 * their whole paid window.
 */
export async function fetchBoostedPostIds(limit = 50, now = new Date()): Promise<number[]> {
  const bucket = Math.floor(now.getTime() / 600_000);
  const result = await db.execute(sql`
    SELECT post_id AS "postId"
    FROM boost_requests
    WHERE status = 'approved'
      AND (boost_starts_at IS NULL OR boost_starts_at <= ${now})
      AND boost_ends_at > ${now}
    GROUP BY post_id
    ORDER BY MAX(placement_priority) DESC,
             md5(post_id::text || ':' || ${String(bucket)}) ASC
    LIMIT ${limit}
  `);
  const rows = (result as unknown as { rows?: Array<{ postId: number }> }).rows ?? [];
  return rows.map((r) => Number(r.postId)).filter((id) => Number.isInteger(id));
}
