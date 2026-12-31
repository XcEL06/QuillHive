import { sendAlertEmail } from "./emailAlerts";
import type { SystemEvent } from "./events";
import { logger } from "./logger";
import { db } from "@workspace/db";
import { usersTable, postsTable, systemSettingsTable } from "@workspace/db/schema";
import { count, eq, gte, sql } from "drizzle-orm";

const RATE_WINDOW_MS = 5 * 60_000;
const lastSent = new Map<string, number>();

function shouldSend(key: string): boolean {
  const now = Date.now();
  const last = lastSent.get(key);
  if (last && now - last < RATE_WINDOW_MS) return false;
  lastSent.set(key, now);
  return true;
}

function fmtTime(ts: number): string {
  return new Date(ts).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function formatSystemAlert(event: SystemEvent): string {
  return [
    `🚨 SYSTEM ALERT - QuillHive`,
    ``,
    `Severity: ${event.severity.toUpperCase()}`,
    `Type:     ${event.type}`,
    `Time:     ${fmtTime(event.timestamp)}`,
    ``,
    `Message:`,
    event.message,
    ``,
    `Details:`,
    JSON.stringify(event.metadata ?? {}, null, 2),
    ``,
    `- Owner Intelligence`,
  ].join("\n");
}

function formatSecurityAlert(event: SystemEvent): string {
  return [
    `⚠️ SECURITY EVENT - QuillHive`,
    ``,
    `Time:    ${fmtTime(event.timestamp)}`,
    `Message: ${event.message}`,
    ``,
    `Context:`,
    JSON.stringify(event.metadata ?? {}, null, 2),
    ``,
    `Note: IP addresses are masked for privacy.`,
    `- Owner Intelligence`,
  ].join("\n");
}

export async function handleEvent(event: SystemEvent): Promise<void> {
  try {
    if (event.severity === "critical") {
      const key = `critical:${event.type}:${event.message.slice(0, 60)}`;
      if (shouldSend(key)) {
        await sendAlertEmail("🚨 QuillHive Critical Alert", formatSystemAlert(event));
      }
      return;
    }
    if (event.type === "SECURITY_ALERT" && (event.severity === "high" || event.severity === "medium")) {
      const key = `sec:${event.message.slice(0, 60)}`;
      if (shouldSend(key)) {
        await sendAlertEmail("⚠️ QuillHive Security Warning", formatSecurityAlert(event));
      }
      return;
    }
    if (event.type === "DB_FAILURE" || event.type === "SYSTEM_ERROR") {
      if (event.severity === "high") {
        const key = `err:${event.type}:${event.message.slice(0, 60)}`;
        if (shouldSend(key)) {
          await sendAlertEmail(`⚠️ QuillHive ${event.type}`, formatSystemAlert(event));
        }
      }
    }
  } catch (err) {
    logger.warn({ err }, "handleEvent failed");
  }
}

// ─── Daily digest ─────────────────────────────────────────────────────────────
export async function sendDailyDigest(): Promise<void> {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60_000);
    const [u] = await db.select({ c: count() }).from(usersTable).where(eq(usersTable.isDeleted, false));
    const [p] = await db.select({ c: count() }).from(postsTable).where(eq(postsTable.isDeleted, false));
    const [newUsers] = await db
      .select({ c: count() })
      .from(usersTable)
      .where(gte(usersTable.createdAt, since));
    const [newPosts] = await db
      .select({ c: count() })
      .from(postsTable)
      .where(gte(postsTable.createdAt, since));

    const body = [
      `📊 QUILLHIVE DAILY REPORT`,
      `Date: ${new Date().toISOString().slice(0, 10)}`,
      ``,
      `Total Users:     ${u?.c ?? 0}`,
      `Total Posts:     ${p?.c ?? 0}`,
      ``,
      `Last 24 hours:`,
      `  • New users:    ${newUsers?.c ?? 0}`,
      `  • New posts:    ${newPosts?.c ?? 0}`,
      ``,
      `- Owner Intelligence`,
    ].join("\n");

    await sendAlertEmail("📊 QuillHive Daily Report", body);
  } catch (err) {
    logger.warn({ err }, "sendDailyDigest failed");
  }
}

/**
 * Boot guard for the daily digest. It previously sent 60s after every
 * boot, so each restart/deploy (or a crash loop) re-sent the report and
 * re-ran its count queries. The last scheduled send is now claimed
 * atomically in system_settings (same pattern as the scheduler's
 * persisted claims): a restart within the interval sends nothing, and
 * the hourly check still delivers roughly one digest per day even if
 * the process restarts often. 23h (not 24h) keeps the daily cadence
 * from drifting later by up to an hour every day. A manual send from
 * the admin monitoring route calls sendDailyDigest directly and is
 * deliberately not gated by this claim.
 */
export const DAILY_DIGEST_MIN_INTERVAL_MS = 23 * 60 * 60_000;
const DAILY_DIGEST_CLAIM_KEY = "alert:daily-digest:last";

export function isDailyDigestDue(lastSentIso: string | null | undefined, now = new Date()): boolean {
  if (!lastSentIso) return true;
  const last = new Date(lastSentIso).getTime();
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= DAILY_DIGEST_MIN_INTERVAL_MS;
}

async function claimDailyDigest(now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${DAILY_DIGEST_CLAIM_KEY}))`);
    const [row] = await tx.select().from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, DAILY_DIGEST_CLAIM_KEY));
    if (!isDailyDigestDue(row?.value, now)) return false;
    await tx.insert(systemSettingsTable)
      .values({ key: DAILY_DIGEST_CLAIM_KEY, value: now.toISOString(), updatedAt: now })
      .onConflictDoUpdate({
        target: systemSettingsTable.key,
        set: { value: now.toISOString(), updatedAt: now },
      });
    return true;
  });
}

let digestTimer: NodeJS.Timeout | null = null;
let digestCheckInFlight = false;
export function startDailyDigest(): void {
  if (digestTimer) return;
  const check = async () => {
    if (digestCheckInFlight) return;
    digestCheckInFlight = true;
    try {
      // Fail closed: if the claim cannot be read/written, skip this
      // check rather than risk a duplicate digest on every boot.
      if (await claimDailyDigest()) await sendDailyDigest();
    } catch (err) {
      logger.warn({ err }, "daily digest claim failed; skipping this check");
    } finally {
      digestCheckInFlight = false;
    }
  };
  // First check shortly after boot (sends only if due / never sent),
  // then hourly so a digest missed during downtime goes out promptly.
  digestTimer = setTimeout(() => {
    void check();
    digestTimer = setInterval(() => void check(), 60 * 60_000);
    digestTimer.unref?.();
  }, 60_000);
  digestTimer.unref?.();
}

// ─── Anomaly detection (rule-based) ───────────────────────────────────────────
const buckets = {
  signups5m: [] as number[],
  errors5m: [] as number[],
  requests5m: [] as number[],
};

export function recordSignup(): void {
  buckets.signups5m.push(Date.now());
  pruneOld(buckets.signups5m);
}
export function recordError(): void {
  buckets.errors5m.push(Date.now());
  pruneOld(buckets.errors5m);
}
export function recordRequestForAnomaly(): void {
  buckets.requests5m.push(Date.now());
  pruneOld(buckets.requests5m);
}

function pruneOld(arr: number[]): void {
  const cutoff = Date.now() - 5 * 60_000;
  while (arr.length && (arr[0] ?? 0) < cutoff) arr.shift();
}

export interface AnomalyResult {
  anomalies: Array<{ kind: string; value: number; threshold: number; message: string }>;
  metrics: {
    signups5m: number;
    errors5m: number;
    requests5m: number;
    errorRatePct: number;
  };
}

export function detectAnomalies(): AnomalyResult {
  pruneOld(buckets.signups5m);
  pruneOld(buckets.errors5m);
  pruneOld(buckets.requests5m);
  const signups = buckets.signups5m.length;
  const errors = buckets.errors5m.length;
  const requests = buckets.requests5m.length;
  const errorRate = requests > 0 ? (errors / requests) * 100 : 0;
  const anomalies: AnomalyResult["anomalies"] = [];

  if (signups > 20) {
    anomalies.push({
      kind: "signup_spike",
      value: signups,
      threshold: 20,
      message: `Unusual signup volume: ${signups} in last 5 minutes`,
    });
  }
  if (errorRate > 5 && requests > 50) {
    anomalies.push({
      kind: "error_rate",
      value: Number(errorRate.toFixed(2)),
      threshold: 5,
      message: `Elevated error rate: ${errorRate.toFixed(1)}% over last 5 minutes`,
    });
  }
  return {
    anomalies,
    metrics: { signups5m: signups, errors5m: errors, requests5m: requests, errorRatePct: Number(errorRate.toFixed(2)) },
  };
}

let anomalyTimer: NodeJS.Timeout | null = null;
export function startAnomalyMonitor(): void {
  if (anomalyTimer) return;
  anomalyTimer = setInterval(() => {
    const result = detectAnomalies();
    for (const a of result.anomalies) {
      const key = `anomaly:${a.kind}`;
      if (shouldSend(key)) {
        void sendAlertEmail(
          `⚠️ QuillHive Anomaly Detected`,
          `Anomaly: ${a.kind}\nValue: ${a.value}\nThreshold: ${a.threshold}\n\n${a.message}\n\n- Owner Intelligence`,
        );
      }
    }
  }, 60_000);
}

// Re-export rate-limit signal for tests/admin
export function alertCooldownStatus(): Array<{ key: string; sentAgoMs: number }> {
  const now = Date.now();
  return Array.from(lastSent.entries()).map(([key, ts]) => ({ key, sentAgoMs: now - ts }));
}

// suppress unused import warning for sql helper if needed by downstream
void sql;
