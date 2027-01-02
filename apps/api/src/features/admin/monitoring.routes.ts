import { Router, type IRouter, type Request, type Response } from "express";
import { requirePermission, requireSuperAdmin } from "../../middleware/admin";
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
import { passkeyConfig } from "../auth/passkeyConfig";
import { totpEncryptionKeyStatus } from "../twofa/totpSecretCrypto";
import { isFeatureEnabled } from "../../lib/featureFlags";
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
// Reads follow the permission matrix (view_security_alerts: admin and
// super admin, never moderators). Actions that clear evidence or send
// mail are super-admin only.
monitoringRouter.use(requirePermission("view_security_alerts"));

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

monitoringRouter.post("/clear", requireSuperAdmin, async (req: Request, res: Response) => {
  clearEventBuffer();
  await audit(req, "monitoring_events_cleared");
  res.json({ ok: true });
});

monitoringRouter.post("/test-email", requireSuperAdmin, async (req: Request, res: Response) => {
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

monitoringRouter.post("/digest/send", requireSuperAdmin, async (req: Request, res: Response) => {
  await sendDailyDigest();
  await audit(req, "monitoring_digest_sent");
  res.json({ ok: true });
});
