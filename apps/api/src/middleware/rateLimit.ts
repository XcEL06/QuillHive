import type { RequestHandler } from "express";
import { getRedis } from "../lib/redis";
import { logger } from "../lib/logger";
import { getClientIp } from "../lib/clientIp";


// In-memory fallback when Redis is unavailable
const memBuckets = new Map<string, { count: number; resetAt: number }>();

// Client IP comes from getClientIp (Express req.ip with trust proxy = 1
// in production). x-forwarded-for is never read directly: it is
// attacker-controlled whenever the app is reached without exactly that
// proxy hop, which made every IP-keyed limit spoofable.

let limiterSeq = 0;

export function rateLimit(
  options: { windowMs?: number; max?: number; prefix?: string } = {}
): RequestHandler {
  const windowMs = options.windowMs ?? 60_000;
  const baseMax = options.max ?? 300;
  // In dev / preview, apply 10× headroom to avoid false positives from HMR,
  // React StrictMode double-renders, and Replit's shared proxy IPs.
  const max = process.env.NODE_ENV !== "production" ? baseMax * 10 : baseMax;
  // Each limiter gets its own bucket namespace. Previously every limiter
  // shared one counter per IP, so the strict 2FA (10/min) and auth
  // (30/15min) limits tripped after normal browsing and Settings saves
  // (change-password, resend-verification, 2FA) returned 429.
  const prefix = options.prefix ?? `rl${++limiterSeq}`;

  return async (req, res, next) => {
    // Skip health checks and CORS preflight
    if (
      req.method === "OPTIONS" ||
      req.path === "/api/healthz" ||
      req.path === "/healthz"
    ) {
      return next();
    }

    const ip = getClientIp(req);
    const windowSec = Math.ceil(windowMs / 1000);
    const redis = getRedis();

    if (redis) {
      try {
        const key = `${prefix}:${ip}`;
        // Atomic increment first (the previous get-then-incr raced under
        // concurrency); set expiry only on the first request in the
        // window so the window does not slide forever under load.
        const count = await redis.incr(key);
        if (count === 1) await redis.expire(key, windowSec);
        res.setHeader("X-RateLimit-Limit", String(max));
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - count)));
        if (count > max) {
          res.setHeader("Retry-After", String(windowSec));
          return res.status(429).json({
            error: "Too many requests. Please slow down.",
            retryAfter: windowSec,
          });
        }
        return next();
      } catch (err) {
        logger.warn({ err }, "Redis rate-limit error - falling back to memory");
      }
    }

    // ── In-memory fallback ───────────────────────────────────────────────────
    const now = Date.now();
    if (memBuckets.size > 10_000) {
      for (const [bucketKey, bucket] of memBuckets) {
        if (now > bucket.resetAt) memBuckets.delete(bucketKey);
      }
    }
    const key = `${prefix}:${ip}`;
    const bucket = memBuckets.get(key);

    if (!bucket || now > bucket.resetAt) {
      memBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (bucket.count >= max) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader("Retry-After", String(retryAfter));
      res.setHeader("X-RateLimit-Limit", String(max));
      res.setHeader("X-RateLimit-Remaining", "0");
      res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
      return res.status(429).json({
        error: "Too many requests. Please slow down.",
        retryAfter,
      });
    }

    bucket.count++;
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(max - bucket.count));
    return next();
  };
}
