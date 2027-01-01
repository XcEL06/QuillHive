import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requirePermission } from "../../middleware/admin";
import { getAllFeatureFlags } from "../../lib/featureFlags";
import {
  countryShare,
  parseDashboardRange,
  parseGranularity,
  percentChange,
  signupsCsv,
} from "./dashboard.logic";

/**
 * Standard admin dashboard aggregates (Emmanuel, 2026-12-28).
 *
 * One cached aggregate payload: KPI cards, signups over time, signups
 * per country, active sign-ins, queues, revenue, recent admin actions,
 * feature-flag summary, system health. Aggregate only — no per-user
 * rows, no emails, country is a count never a person. AI persona
 * accounts and deleted accounts are excluded from people metrics and
 * labelled where included. Cached 60s per range so an open dashboard
 * tab cannot burn the free-tier database.
 */

export const dashboardRouter: IRouter = Router();
dashboardRouter.use(requirePermission("view_analytics"));

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; payload: unknown }>();

const COUNTRY_EXPR = sql.raw(`CASE
  WHEN signup_country ~ '^[A-Z]{2}$' THEN signup_country
  WHEN last_known_country ~ '^[A-Z]{2}$' THEN last_known_country
  WHEN upper(country) ~ '^[A-Z]{2}$' THEN upper(country)
  ELSE NULL END`);

async function buildDashboard(range: number, granularity: string) {
  const trunc = granularity; // day | week | month (validated)
  const [kpi, series, countries, recentActions, flags] = await Promise.all([
    db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false) AS total_accounts,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=false) AS total_users,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=true) AS ai_users,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_official_account=true) AS official_accounts,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=false AND created_at >= current_date) AS signups_today,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=false AND created_at >= now() - interval '7 days') AS signups_7d,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=false AND created_at >= now() - interval '30 days') AS signups_30d,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=false
           AND created_at >= now() - (${range}::int * interval '1 day')) AS signups_range,
        (SELECT COUNT(*)::int FROM users WHERE is_deleted=false AND is_ai=false
           AND created_at >= now() - (${range}::int * 2 * interval '1 day')
           AND created_at <  now() - (${range}::int * interval '1 day')) AS signups_prev_range,
        (SELECT COUNT(DISTINCT user_id)::int FROM login_events WHERE created_at >= now() - interval '1 day') AS dau,
        (SELECT COUNT(DISTINCT user_id)::int FROM login_events WHERE created_at >= now() - interval '7 days') AS wau,
        (SELECT COUNT(DISTINCT user_id)::int FROM login_events WHERE created_at >= now() - interval '30 days') AS mau,
        (SELECT COUNT(*)::int FROM posts WHERE is_deleted=false AND is_published=true) AS total_posts,
        (SELECT COUNT(*)::int FROM posts WHERE is_deleted=false AND is_published=true
           AND created_at >= now() - (${range}::int * interval '1 day')) AS posts_range,
        (SELECT COUNT(*)::int FROM groups WHERE is_archived=false) AS total_groups,
        (SELECT COUNT(*)::int FROM jobs WHERE moderation_status='published') AS open_jobs,
        (SELECT COUNT(*)::int FROM opportunity_applications) AS total_applications,
        (SELECT COUNT(*)::int FROM opportunity_applications
           WHERE created_at >= now() - (${range}::int * interval '1 day')) AS applications_range,
        (SELECT COALESCE(SUM(paid_amount_cents - refund_credit_cents),0)::int FROM boost_requests WHERE paid_amount_cents IS NOT NULL) AS boost_revenue_cents,
        (SELECT COALESCE(SUM(paid_amount_cents - refund_credit_cents),0)::int FROM ad_campaigns WHERE paid_amount_cents IS NOT NULL) AS ads_revenue_cents,
        (SELECT COALESCE(SUM(refund_credit_cents),0)::int FROM boost_requests WHERE refund_status='credit_owed') AS boost_refund_owed_cents,
        (SELECT COALESCE(SUM(refund_credit_cents),0)::int FROM ad_campaigns WHERE refund_status='credit_owed') AS ads_refund_owed_cents,
        (SELECT COUNT(*)::int FROM creator_withdraw_requests WHERE status IN ('pending','approved')) AS withdrawals_pending,
        (SELECT COUNT(*)::int FROM support_tickets WHERE status IN ('open','pending')) AS support_open,
        (SELECT COUNT(*)::int FROM reports WHERE status='pending') AS reports_pending,
        (SELECT COUNT(*)::int FROM library_entries WHERE moderation_status='pending') AS library_pending,
        (SELECT COUNT(*)::int FROM users WHERE is_banned=true AND is_deleted=false
           AND (banned_until IS NULL OR banned_until > now())) AS bans_in_force
    `),
    db.execute(sql`
      WITH buckets AS (
        SELECT generate_series(
          date_trunc(${trunc}, now() - (${range}::int * interval '1 day')),
          date_trunc(${trunc}, now()),
          ('1 ' || ${trunc})::interval
        ) AS bucket
      )
      SELECT to_char(b.bucket, 'YYYY-MM-DD') AS bucket,
        (SELECT COUNT(*)::int FROM users u WHERE u.is_deleted=false AND u.is_ai=false
           AND date_trunc(${trunc}, u.created_at) = b.bucket) AS signups,
        (SELECT COUNT(*)::int FROM posts p WHERE p.is_deleted=false AND p.is_published=true
           AND date_trunc(${trunc}, p.created_at) = b.bucket) AS posts
      FROM buckets b ORDER BY b.bucket
    `),
    db.execute(sql`
      SELECT ${COUNTRY_EXPR} AS country, COUNT(*)::int AS signups
      FROM users
      WHERE is_deleted=false AND is_ai=false AND is_banned=false
        AND created_at >= now() - (${range}::int * interval '1 day')
      GROUP BY 1 ORDER BY signups DESC, country ASC NULLS LAST LIMIT 15
    `),
    db.execute(sql`
      SELECT l.action, l.target_type, l.target_id, l.admin_id, l.created_at, u.username AS admin_username
      FROM admin_logs l JOIN users u ON u.id = l.admin_id
      ORDER BY l.created_at DESC LIMIT 10
    `),
    getAllFeatureFlags(),
  ]);

  const k = (kpi.rows[0] ?? {}) as Record<string, number>;
  const num = (v: unknown) => Number(v) || 0;
  const flagEntries = Object.entries(flags);
  return {
    generatedAt: new Date().toISOString(),
    rangeDays: range,
    granularity,
    kpis: {
      totalUsers: num(k.total_users),
      totalAccounts: num(k.total_accounts),
      aiUsers: num(k.ai_users),
      officialAccounts: num(k.official_accounts),
      signupsToday: num(k.signups_today),
      signups7d: num(k.signups_7d),
      signups30d: num(k.signups_30d),
      signupsRange: num(k.signups_range),
      signupsChangePercent: percentChange(num(k.signups_range), num(k.signups_prev_range)),
      dau: num(k.dau),
      wau: num(k.wau),
      mau: num(k.mau),
      totalPosts: num(k.total_posts),
      postsRange: num(k.posts_range),
      totalGroups: num(k.total_groups),
      openJobs: num(k.open_jobs),
      totalApplications: num(k.total_applications),
      applicationsRange: num(k.applications_range),
      bansInForce: num(k.bans_in_force),
    },
    money: {
      boostRevenueCents: num(k.boost_revenue_cents),
      adsRevenueCents: num(k.ads_revenue_cents),
      refundOwedCents: num(k.boost_refund_owed_cents) + num(k.ads_refund_owed_cents),
      withdrawalsPending: num(k.withdrawals_pending),
    },
    queues: {
      reportsPending: num(k.reports_pending),
      supportOpen: num(k.support_open),
      libraryPending: num(k.library_pending),
      withdrawalsPending: num(k.withdrawals_pending),
    },
    series: (series.rows as Array<Record<string, unknown>>).map((r) => ({
      bucket: String(r.bucket),
      signups: num(r.signups),
      posts: num(r.posts),
    })),
    signupsByCountry: countryShare(
      (countries.rows as Array<Record<string, unknown>>).map((r) => ({
        country: r.country ? String(r.country) : null,
        signups: num(r.signups),
      })),
    ),
    countryNote:
      "Country at signup (edge geo header); older accounts fall back to last-known/profile country. Aggregate counts only.",
    recentAdminActions: (recentActions.rows as Array<Record<string, unknown>>).map((r) => ({
      action: String(r.action),
      targetType: String(r.target_type),
      // Ids let the console open the actor/target in the in-Admin
      // inspect drawer instead of sending staff out to the app.
      targetId: r.target_id == null ? null : Number(r.target_id),
      adminId: r.admin_id == null ? null : Number(r.admin_id),
      adminUsername: String(r.admin_username),
      createdAt: new Date(r.created_at as string).toISOString(),
    })),
    featureFlags: {
      enabled: flagEntries.filter(([, v]) => v).length,
      total: flagEntries.length,
      enabledKeys: flagEntries.filter(([, v]) => v).map(([key]) => key),
    },
    health: { api: "ok", uptimeSeconds: Math.round(process.uptime()) },
  };
}

dashboardRouter.get("/", async (req: Request, res: Response) => {
  const range = parseDashboardRange(req.query.range);
  const granularity = parseGranularity(req.query.granularity, range);
  const key = `${range}:${granularity}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS && req.query.refresh !== "1") {
    return res.json(hit.payload);
  }
  const payload = await buildDashboard(range, granularity);
  cache.set(key, { at: Date.now(), payload });
  return res.json(payload);
});

dashboardRouter.get("/signups.csv", async (req: Request, res: Response) => {
  const range = parseDashboardRange(req.query.range);
  const granularity = parseGranularity(req.query.granularity, range);
  const result = await db.execute(sql`
    SELECT to_char(date_trunc(${granularity}, created_at), 'YYYY-MM-DD') AS bucket,
      ${COUNTRY_EXPR} AS country, COUNT(*)::int AS signups
    FROM users
    WHERE is_deleted=false AND is_ai=false AND is_banned=false
      AND created_at >= now() - (${range}::int * interval '1 day')
    GROUP BY 1, 2 ORDER BY 1, signups DESC
  `);
  const csv = signupsCsv(
    (result.rows as Array<Record<string, unknown>>).map((r) => ({
      bucket: String(r.bucket),
      country: r.country ? String(r.country) : null,
      signups: Number(r.signups) || 0,
    })),
  );
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="quillhive-signups-${range}d.csv"`);
  return res.send(csv);
});
