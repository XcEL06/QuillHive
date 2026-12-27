import { Router, type IRouter } from "express";
import { resolveStorageConfig } from "../features/uploads/upload.logic";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";
import { getRedis } from "../lib/redis";
import { getAnthropicConfig } from "./ai";
import { requireAdmin } from "../middleware/admin";
import { logger } from "../lib/logger";
import { isShuttingDown, withTimeout } from "../lib/resilience";

const router: IRouter = Router();

// Shallow probe for uptime monitors and host health checks. Deliberately
// does NOT touch the database or Redis: a monitor hitting this every few
// minutes must not burn Neon compute hours or Upstash commands, and the
// process only starts listening after migrations + DB verification, so
// "listening" already implies the deploy was healthy. Returns 503 while
// draining on SIGTERM so balancers stop sending new work.
router.get(["/healthz", "/api/healthz"], (_req, res) => {
  if (isShuttingDown()) {
    return res.status(503).json({ status: "draining", timestamp: new Date().toISOString() });
  }
  return res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Deep health for admins: DB ping (bounded), cache, media storage,
// version. Result cached briefly so repeated checks cannot burn Neon
// compute; admin-only so internals/version never leak publicly.
let deepHealthCache: { at: number; status: number; body: Record<string, unknown> } | null = null;
const DEEP_HEALTH_CACHE_MS = 30_000;

router.get("/health", requireAdmin, async (_req, res) => {
  if (deepHealthCache && Date.now() - deepHealthCache.at < DEEP_HEALTH_CACHE_MS) {
    return res.status(deepHealthCache.status).json(deepHealthCache.body);
  }
  const checks: Record<string, string> = {};
  const start = Date.now();
  try {
    await withTimeout(pool.query("SELECT 1"), 2_000, "database");
    checks.database = "ok";
  } catch {
    checks.database = "fail";
  }
  const dbLatencyMs = Date.now() - start;

  try {
    const redis = getRedis();
    if (!redis) {
      checks.cache = "in-process-fallback";
    } else {
      await withTimeout(redis.get("healthz:ping"), 2_000, "cache");
      checks.cache = "ok";
    }
  } catch {
    checks.cache = "fail";
  }

  const storage = resolveStorageConfig();
  checks.media_storage = storage.kind;

  const ok = checks.database === "ok" && !isShuttingDown();
  const body: Record<string, unknown> = {
    status: ok ? "ok" : "degraded",
    checks,
    database_latency_ms: dbLatencyMs,
    version:
      process.env.RENDER_GIT_COMMIT?.slice(0, 12) ||
      process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ||
      process.env.GIT_COMMIT_SHA?.slice(0, 12) ||
      null,
    uptime_seconds: Math.round(process.uptime()),
    checked_at: new Date().toISOString(),
  };
  const status = ok ? 200 : 503;
  deepHealthCache = { at: Date.now(), status, body };
  return res.status(status).json(body);
});

router.get("/health/db", requireAdmin, async (_req, res) => {
  const start = Date.now();
  try {
    const { rows } = await pool.query<{
      version: string;
      current_database: string;
      uptime_seconds: string;
      table_count: string;
    }>(`
      SELECT
        version()                                                    AS version,
        current_database()                                           AS current_database,
        EXTRACT(EPOCH FROM (NOW() - pg_postmaster_start_time()))::bigint AS uptime_seconds,
        (SELECT COUNT(*)::text
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_type = 'BASE TABLE')                          AS table_count
    `);

    const latencyMs = Date.now() - start;
    const row = rows[0];

    res.json({
      status: "ok",
      latency_ms: latencyMs,
      database: row.current_database,
      pg_version: row.version.split(" ").slice(0, 2).join(" "),
      uptime_seconds: Number(row.uptime_seconds),
      schema_tables: Number(row.table_count),
      migrations_applied: Number(row.table_count) > 0,
      checked_at: new Date().toISOString(),
    });
  } catch (err) {
    const latencyMs = Date.now() - start;
    logger.error({ err }, "health_db_check_failed");
    res.status(503).json({
      status: "error",
      latency_ms: latencyMs,
      error: "Database unreachable",
      checked_at: new Date().toISOString(),
    });
  }
});

router.get("/health/cache", requireAdmin, async (_req, res) => {
  const start = Date.now();
  const redis = getRedis();
  if (!redis) {
    return res.status(503).json({
      status: "unconfigured",
      message: "Redis is not configured",
      checked_at: new Date().toISOString(),
    });
  }

  try {
    const probe = `health:probe:${Date.now()}`;
    await redis.setex(probe, 10, "ok");
    const val = await redis.get(probe);
    await redis.del(probe);
    const latencyMs = Date.now() - start;

    if (val !== "ok") {
      return res.status(503).json({ status: "error", latency_ms: latencyMs, error: "Read-back mismatch", checked_at: new Date().toISOString() });
    }

    return res.json({ status: "ok", provider: "upstash", latency_ms: latencyMs, checked_at: new Date().toISOString() });
  } catch (err) {
    logger.error({ err }, "health_cache_check_failed");
    return res.status(503).json({
      status: "error",
      latency_ms: Date.now() - start,
      error: "Redis unreachable",
      checked_at: new Date().toISOString(),
    });
  }
});

router.get("/health/email", requireAdmin, async (_req, res) => {
  const hasResend = !!process.env.RESEND_API_KEY;
  const hasSMTP = !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const configured = hasResend || hasSMTP;
  const provider = hasResend ? "resend" : hasSMTP ? "smtp" : "none";
  return res.json({
    status: configured ? "ok" : "unconfigured",
    provider,
    from: process.env.MAIL_FROM || `noreply@${process.env.MAIL_DOMAIN || "quillhive.app"}`,
    checked_at: new Date().toISOString(),
  });
});

router.get("/health/ai", requireAdmin, async (_req, res) => {
  const directKeyConfigured = Boolean(process.env.ANTHROPIC_API_KEY);
  const integrationConfigured = Boolean(
    process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY && process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL,
  );
  const configured = Boolean(getAnthropicConfig());
  return res.status(configured ? 200 : 503).json({
    status: configured ? "ok" : "unconfigured",
    provider: directKeyConfigured ? "anthropic" : integrationConfigured ? "anthropic-integration" : "none",
    api_key_set: directKeyConfigured || integrationConfigured,
    base_url_set: directKeyConfigured || Boolean(process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL),
    checked_at: new Date().toISOString(),
  });
});

router.get("/health/cdn", requireAdmin, async (_req, res) => {
  const storage = resolveStorageConfig();
  if (storage.kind === "unconfigured") {
    return res.status(503).json({
      status: "unconfigured",
      provider: "none",
      missing: storage.missing,
      error: storage.error,
      checked_at: new Date().toISOString(),
    });
  }
  return res.json({
    status: "ok",
    provider: storage.kind,
    cloud_name: storage.kind === "cloudinary" ? storage.cloudName : null,
    checked_at: new Date().toISOString(),
  });
});

router.get("/health/payments", requireAdmin, async (_req, res) => {
  const configured = !!(process.env.FLW_PUBLIC_KEY && process.env.FLW_SECRET_KEY);
  return res.json({
    status: configured ? "ok" : "unconfigured",
    provider: "flutterwave",
    public_key_set: !!process.env.FLW_PUBLIC_KEY,
    secret_key_set: !!process.env.FLW_SECRET_KEY,
    encryption_key_set: !!process.env.FLW_ENCRYPTION_KEY,
    checked_at: new Date().toISOString(),
  });
});

export default router;
