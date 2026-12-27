import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requirePermission } from "../../middleware/admin";

/**
 * First-party retention (D1/D7/D30), aggregate only.
 *
 * Cohorts are signup weeks. A user is "retained on day N" when any
 * existing first-party activity lands in [signup + N days, signup +
 * N+1 days): login events, posts, comments, likes, follows, and
 * signed-in post views. No new tracking, no third-party analytics, no
 * per-user rows leave this endpoint. AI persona accounts are excluded
 * from both numerator and denominator; deleted/banned accounts are
 * excluded too (documented survivorship bias — with pre-launch numbers
 * the trend matters more than the absolute rate).
 *
 * Known limitation: login_events only record logins, so a returning
 * user on a persistent session who only reads without a recorded view
 * can be missed; the activity union mitigates but does not erase this.
 */

export const RETENTION_HORIZONS = [1, 7, 30] as const;

export interface RetentionBucket {
  eligible: number;
  retained: number;
  rate: number | null;
}

export function retentionBucket(retained: number, eligible: number): RetentionBucket {
  return {
    eligible,
    retained,
    rate: eligible > 0 ? Math.round((retained / eligible) * 1000) / 10 : null,
  };
}

interface CohortRow extends Record<string, unknown> {
  cohort_week: string;
  cohort_size: number;
  d1_eligible: number;
  d1_retained: number;
  d7_eligible: number;
  d7_retained: number;
  d30_eligible: number;
  d30_retained: number;
}

export function shapeRetention(rows: CohortRow[]) {
  const cohorts = rows.map((row) => ({
    cohortWeek: new Date(row.cohort_week).toISOString().slice(0, 10),
    cohortSize: Number(row.cohort_size),
    d1: retentionBucket(Number(row.d1_retained), Number(row.d1_eligible)),
    d7: retentionBucket(Number(row.d7_retained), Number(row.d7_eligible)),
    d30: retentionBucket(Number(row.d30_retained), Number(row.d30_eligible)),
  }));
  const sum = (pick: (c: (typeof cohorts)[number]) => RetentionBucket) =>
    retentionBucket(
      cohorts.reduce((total, c) => total + pick(c).retained, 0),
      cohorts.reduce((total, c) => total + pick(c).eligible, 0),
    );
  return {
    cohorts,
    overall: {
      cohortSize: cohorts.reduce((total, c) => total + c.cohortSize, 0),
      d1: sum((c) => c.d1),
      d7: sum((c) => c.d7),
      d30: sum((c) => c.d30),
    },
  };
}

export const retentionRouter: IRouter = Router();
retentionRouter.use(requirePermission("view_analytics"));

retentionRouter.get("/", async (req: Request, res: Response) => {
  const requestedWeeks = Number(req.query.weeks);
  const weeks = Number.isInteger(requestedWeeks)
    ? Math.min(Math.max(requestedWeeks, 1), 52)
    : 12;
  const since = new Date(Date.now() - weeks * 7 * 24 * 60 * 60_000);

  const result = await db.execute<CohortRow>(sql`
    WITH cohort AS (
      SELECT id, created_at, date_trunc('week', created_at) AS cohort_week
      FROM users
      WHERE is_ai = false
        AND is_deleted = false
        AND is_banned = false
        AND created_at >= ${since}
    ),
    activity AS (
      SELECT user_id, created_at FROM login_events
      UNION ALL SELECT author_id, created_at FROM posts WHERE is_deleted = false
      UNION ALL SELECT author_id, created_at FROM comments
      UNION ALL SELECT user_id, created_at FROM likes
      UNION ALL SELECT follower_id, created_at FROM follows
      UNION ALL SELECT viewer_id, created_at FROM post_views WHERE viewer_id IS NOT NULL
    ),
    retained AS (
      SELECT
        c.id AS user_id,
        MAX(CASE WHEN FLOOR(EXTRACT(EPOCH FROM (a.created_at - c.created_at)) / 86400) = 1 THEN 1 ELSE 0 END) AS d1,
        MAX(CASE WHEN FLOOR(EXTRACT(EPOCH FROM (a.created_at - c.created_at)) / 86400) = 7 THEN 1 ELSE 0 END) AS d7,
        MAX(CASE WHEN FLOOR(EXTRACT(EPOCH FROM (a.created_at - c.created_at)) / 86400) = 30 THEN 1 ELSE 0 END) AS d30
      FROM cohort c
      JOIN activity a
        ON a.user_id = c.id
        AND a.created_at >= c.created_at + INTERVAL '1 day'
        AND a.created_at < c.created_at + INTERVAL '31 days'
      GROUP BY c.id
    )
    SELECT
      c.cohort_week,
      COUNT(*)::int AS cohort_size,
      COUNT(*) FILTER (WHERE c.created_at <= NOW() - INTERVAL '2 days')::int AS d1_eligible,
      COALESCE(SUM(r.d1) FILTER (WHERE c.created_at <= NOW() - INTERVAL '2 days'), 0)::int AS d1_retained,
      COUNT(*) FILTER (WHERE c.created_at <= NOW() - INTERVAL '8 days')::int AS d7_eligible,
      COALESCE(SUM(r.d7) FILTER (WHERE c.created_at <= NOW() - INTERVAL '8 days'), 0)::int AS d7_retained,
      COUNT(*) FILTER (WHERE c.created_at <= NOW() - INTERVAL '31 days')::int AS d30_eligible,
      COALESCE(SUM(r.d30) FILTER (WHERE c.created_at <= NOW() - INTERVAL '31 days'), 0)::int AS d30_retained
    FROM cohort c
    LEFT JOIN retained r ON r.user_id = c.id
    GROUP BY c.cohort_week
    ORDER BY c.cohort_week DESC
  `);

  return res.json({
    weeks,
    generatedAt: new Date().toISOString(),
    definition:
      "Retained on day N = any login/post/comment/like/follow/signed-in view in [signup+N days, signup+N+1 days). AI, deleted and banned accounts excluded. Aggregate only.",
    ...shapeRetention(result.rows as CohortRow[]),
  });
});
