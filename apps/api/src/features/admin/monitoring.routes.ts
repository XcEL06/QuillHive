import { Router, type IRouter, type Request, type Response } from "express";
import { requireAdmin } from "../../middleware/admin";
import {
  getRecentEvents,
  getEventCounters,
  clearEventBuffer,
  type SystemEventType,
} from "../../lib/events";
import { detectAnomalies, alertCooldownStatus, sendDailyDigest } from "../../lib/alertEngine";
import { isEmailConfigured, ADMIN_EMAIL, sendAlertEmail } from "../../lib/emailAlerts";
import { getCacheMetrics } from "../../lib/cache";
import { parseLimit } from "../../lib/pagination";
import { db } from "@workspace/db";
import { adminLogsTable } from "@workspace/db/schema";

async function audit(req: Request, action: string) {
  const adminId = (req as any).currentUser?.id;
  if (adminId) {
    await db.insert(adminLogsTable).values({ adminId, action, targetType: "system", targetId: null, details: null })
      .catch(() => {});
  }
}

export const monitoringRouter: IRouter = Router();
monitoringRouter.use(requireAdmin);

monitoringRouter.get("/events", (req: Request, res: Response) => {
  const limit = parseLimit(req.query["limit"], { defaultLimit: 100, maxLimit: 500 });
  const type = (req.query["type"] as SystemEventType | undefined) || undefined;
  res.json({ events: getRecentEvents(limit, type) });
});

monitoringRouter.get("/metrics", (_req: Request, res: Response) => {
  const counters = getEventCounters();
  const uptimeMs = Date.now() - (counters["startedAt"] ?? Date.now());
  const anomaly = detectAnomalies();
  res.json({
    counters,
    cache: getCacheMetrics(),
    uptimeMs,
    anomaly,
    rateLimit: alertCooldownStatus(),
    email: { configured: isEmailConfigured(), to: ADMIN_EMAIL ? "***" : null },
  });
});

monitoringRouter.get("/health", (_req: Request, res: Response) => {
  const counters = getEventCounters();
  const anomaly = detectAnomalies();
  const status =
    anomaly.metrics.errorRatePct > 10 ? "degraded" : counters["errors"] > 100 ? "warning" : "healthy";
  res.json({
    status,
    uptimeMs: Date.now() - (counters["startedAt"] ?? Date.now()),
    metrics: anomaly.metrics,
    totals: { errors: counters["errors"], uploadFailures: counters["uploadFailures"], pushFailures: counters["pushFailures"] },
  });
});

monitoringRouter.post("/clear", async (req: Request, res: Response) => {
  clearEventBuffer();
  await audit(req, "monitoring_events_cleared");
  res.json({ ok: true });
});

monitoringRouter.post("/test-email", async (req: Request, res: Response) => {
  if (!isEmailConfigured()) {
    res.status(400).json({ ok: false, error: "SMTP_HOST / SMTP_USER / SMTP_PASS not configured" });
    return;
  }
  await audit(req, "monitoring_test_email_sent");
  const ok = await sendAlertEmail(
    "✅ QuillHive Test Alert",
    `This is a test alert from your QuillHive Owner Intelligence system.\nIf you can read this, alerts are working.\n\nTime: ${new Date().toISOString()}\n\n- Owner Intelligence`,
  );
  if (!ok) return res.status(502).json({ ok: false, error: "Test email could not be sent" });
  return res.json({ ok });
});

monitoringRouter.post("/digest/send", async (req: Request, res: Response) => {
  await sendDailyDigest();
  await audit(req, "monitoring_digest_sent");
  res.json({ ok: true });
});
