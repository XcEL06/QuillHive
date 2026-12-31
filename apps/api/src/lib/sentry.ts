import * as Sentry from "@sentry/node";
import type { Express, ErrorRequestHandler } from "express";

type CaptureContext = Parameters<typeof Sentry.captureException>[1];
type MessageContext = Exclude<NonNullable<Parameters<typeof Sentry.captureMessage>[1]>, string>;

let initialized = false;

/** Hard ceiling for trace sampling, whatever the environment asks for. */
export const MAX_TRACES_SAMPLE_RATE = 0.2;
const DEFAULT_TRACES_SAMPLE_RATE = 0.05;

/**
 * Clamp SENTRY_TRACES_SAMPLE_RATE into [0, 0.2]. An unclamped env value
 * (e.g. "1" or "100") previously sampled every transaction and burned the
 * Sentry quota / egress; a non-numeric value falls back to the default.
 */
export function clampTracesSampleRate(raw: string | number | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_TRACES_SAMPLE_RATE;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_TRACES_SAMPLE_RATE;
  return Math.min(MAX_TRACES_SAMPLE_RATE, Math.max(0, value));
}

// ─── Event dedupe + volume cap ──────────────────────────────────────────────
// Errors were captured at 100% with no dedupe: a single repeating failure
// (a job retrying every minute, a DB outage) could send thousands of
// identical events. beforeSend now (a) suppresses the same fingerprint
// more than once per window and (b) caps total events per window. The
// first occurrence always goes through, so nothing is hidden entirely.
export const SENTRY_DEDUPE_WINDOW_MS = 5 * 60_000;
export const SENTRY_MAX_EVENTS_PER_WINDOW = 30;

const lastSentByFingerprint = new Map<string, number>();
let windowStartedAt = 0;
let sentInWindow = 0;

function normalizeForFingerprint(text: string): string {
  // Collapse ids/numbers so "user 123 failed" and "user 456 failed" dedupe.
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\d+/g, "<n>")
    .slice(0, 300);
}

export function sentryEventFingerprint(event: {
  exception?: { values?: Array<{ type?: string; value?: string }> };
  message?: string | { formatted?: string };
  transaction?: string;
}): string {
  const first = event.exception?.values?.[0];
  const message = typeof event.message === "string" ? event.message : event.message?.formatted;
  return [
    first?.type ?? "",
    normalizeForFingerprint(first?.value ?? message ?? ""),
    event.transaction ?? "",
  ].join("|");
}

/**
 * Decide whether an event may be sent at `now`. Exported for tests; the
 * state is module-level because beforeSend has no other home for it.
 */
export function shouldSendSentryEvent(
  event: Parameters<typeof sentryEventFingerprint>[0],
  now = Date.now(),
): boolean {
  if (now - windowStartedAt >= SENTRY_DEDUPE_WINDOW_MS) {
    windowStartedAt = now;
    sentInWindow = 0;
    // Prune stale fingerprints so the map stays bounded.
    for (const [key, at] of lastSentByFingerprint) {
      if (now - at >= SENTRY_DEDUPE_WINDOW_MS) lastSentByFingerprint.delete(key);
    }
  }
  if (sentInWindow >= SENTRY_MAX_EVENTS_PER_WINDOW) return false;
  const fingerprint = sentryEventFingerprint(event);
  const last = lastSentByFingerprint.get(fingerprint);
  if (last !== undefined && now - last < SENTRY_DEDUPE_WINDOW_MS) return false;
  lastSentByFingerprint.set(fingerprint, now);
  sentInWindow += 1;
  return true;
}

/** Test-only: clear dedupe/cap state between cases. */
export function resetSentryDedupeForTests(): void {
  lastSentByFingerprint.clear();
  windowStartedAt = 0;
  sentInWindow = 0;
}

// The same Error object was often captured twice: once by the pino logger
// hook (every error-level log) and once by an explicit captureError call
// for the same failure. Remember recently captured error objects so the
// second capture of the identical object is dropped, whichever runs first.
const recentlyCaptured = new WeakMap<object, number>();

function alreadyCaptured(error: unknown, now = Date.now()): boolean {
  if (!error || (typeof error !== "object" && typeof error !== "function")) return false;
  const last = recentlyCaptured.get(error as object);
  if (last !== undefined && now - last < SENTRY_DEDUPE_WINDOW_MS) return true;
  recentlyCaptured.set(error as object, now);
  return false;
}

export async function initSentry(): Promise<void> {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn || initialized) return;

  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development",
    tracesSampleRate: clampTracesSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE),
    release:
      process.env.SENTRY_RELEASE ||
      process.env.RENDER_GIT_COMMIT ||
      process.env.RAILWAY_GIT_COMMIT_SHA ||
      undefined,
    beforeSend(event) {
      if (event.request) {
        delete event.request.cookies;
        delete event.request.headers;
        delete event.request.data;
      }
      return shouldSendSentryEvent(event) ? event : null;
    },
  });
  initialized = true;
}

export function captureError(error: unknown, context?: CaptureContext): void {
  if (!initialized) return;
  if (alreadyCaptured(error)) return;
  try {
    Sentry.captureException(error, context);
  } catch {
    // Error reporting must never change the request or job outcome.
  }
}

export function captureMessage(message: string, context?: MessageContext): void {
  if (!initialized) return;
  try {
    Sentry.captureMessage(message, { level: "error", ...(context ?? {}) });
  } catch {
    // Error reporting must never change the request or job outcome.
  }
}

export function flushSentry(timeout = 2_000): Promise<boolean> {
  return initialized ? Sentry.flush(timeout) : Promise.resolve(true);
}

export function attachErrorHandler(app: Express): void {
  const handler: ErrorRequestHandler = (error, req, res, next) => {
    captureError(error, { extra: { url: req.url, method: req.method } });
    if (res.headersSent) return next(error);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(handler);
}
