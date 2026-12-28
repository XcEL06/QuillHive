import { createHash } from "node:crypto";
import { getRedis } from "./redis";
import { logger } from "./logger";

/**
 * Server-side login failure lockout, keyed by client IP + account email.
 *
 * The counter lives in Redis when configured so the lockout is real
 * across API instances/restarts; the in-memory map is only a fallback
 * for deployments without Redis (single instance). The key is a hash so
 * raw emails/IPs are not stored in Redis.
 *
 * The lockout must be checked BEFORE password verification: counting
 * failures only after the fact lets an attacker keep guessing (and a
 * correct guess after the limit would still succeed).
 */
export const LOGIN_FAILURE_LIMIT = 12;
export const LOGIN_FAILURE_WINDOW_MS = 10 * 60_000;

const memBuckets = new Map<string, { count: number; resetAt: number }>();

function lockoutKey(ip: string, email: string): string {
  const normalizedEmail = (email || "unknown").trim().toLowerCase();
  const digest = createHash("sha256").update(`${ip}:${normalizedEmail}`).digest("hex");
  return `login-fail:${digest}`;
}

function memCount(key: string): number {
  const entry = memBuckets.get(key);
  if (!entry || Date.now() > entry.resetAt) return 0;
  return entry.count;
}

function memRecord(key: string): number {
  const now = Date.now();
  if (memBuckets.size > 10_000) {
    for (const [bucketKey, bucket] of memBuckets) {
      if (now > bucket.resetAt) memBuckets.delete(bucketKey);
    }
  }
  const entry = memBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    memBuckets.set(key, { count: 1, resetAt: now + LOGIN_FAILURE_WINDOW_MS });
    return 1;
  }
  entry.count++;
  return entry.count;
}

/** Current failure count in the window (0 when none/expired). */
export async function getLoginFailureCount(ip: string, email: string): Promise<number> {
  const key = lockoutKey(ip, email);
  const redis = getRedis();
  if (redis) {
    try {
      const raw = await redis.get(key);
      const count = raw == null ? 0 : Number.parseInt(String(raw), 10);
      return Number.isFinite(count) ? count : 0;
    } catch (err) {
      logger.warn({ err }, "Redis login-lockout read failed - falling back to memory");
    }
  }
  return memCount(key);
}

export async function isLoginLockedOut(ip: string, email: string): Promise<boolean> {
  return (await getLoginFailureCount(ip, email)) >= LOGIN_FAILURE_LIMIT;
}

/** Record one failed attempt; returns the new count in the window. */
export async function recordLoginFailure(ip: string, email: string): Promise<number> {
  const key = lockoutKey(ip, email);
  const redis = getRedis();
  if (redis) {
    try {
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, Math.ceil(LOGIN_FAILURE_WINDOW_MS / 1000));
      return count;
    } catch (err) {
      logger.warn({ err }, "Redis login-lockout write failed - falling back to memory");
    }
  }
  return memRecord(key);
}

/** Clear the counter after a successful primary authentication. */
export async function clearLoginFailures(ip: string, email: string): Promise<void> {
  const key = lockoutKey(ip, email);
  memBuckets.delete(key);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.del(key);
    } catch (err) {
      logger.warn({ err }, "Redis login-lockout clear failed");
    }
  }
}
