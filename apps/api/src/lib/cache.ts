import { getRedis } from "./redis";
import { memGet, memSet, memDelete, memDeletePattern } from "./memCache";
import { logger } from "./logger";

/**
 * Hard cap on a single cached value, for BOTH backends. The in-process
 * fallback already skipped values over 256 KiB, but Upstash writes were
 * uncapped: one huge feed/trending payload was re-uploaded to Redis on
 * every TTL expiry, burning bandwidth and command quota. Oversize values
 * are simply not cached (the caller still returns them to the client).
 */
export const MAX_CACHE_VALUE_BYTES = 262_144;

const cacheMetrics = {
  hits: 0,
  misses: 0,
  redisUnavailable: 0,
  readErrors: 0,
  writeErrors: 0,
  deleteErrors: 0,
  skippedOversize: 0,
};

export function getCacheMetrics() {
  const lookups = cacheMetrics.hits + cacheMetrics.misses;
  return {
    ...cacheMetrics,
    hitRate: lookups === 0 ? 0 : Number((cacheMetrics.hits / lookups).toFixed(4)),
  };
}

export async function getCache<T>(key: string): Promise<T | null> {
  const client = getRedis();
  if (!client) {
    // No Redis configured (free tier): fall back to the bounded
    // in-process cache instead of hitting the database on every
    // request. Same TTLs, same keys; single-instance only.
    cacheMetrics.redisUnavailable++;
    const hit = memGet<T>(key);
    if (hit !== null) cacheMetrics.hits++; else cacheMetrics.misses++;
    return hit;
  }
  try {
    const raw = await client.get(key);
    if (raw === null || raw === undefined) {
      cacheMetrics.misses++;
      return null;
    }
    // Upstash REST client may auto-deserialize JSON, returning a plain object.
    // Only call JSON.parse if it's actually a string.
    if (typeof raw === "string") {
      const value = JSON.parse(raw) as T;
      cacheMetrics.hits++;
      return value;
    }
    cacheMetrics.hits++;
    return raw as T;
  } catch (err) {
    cacheMetrics.readErrors++;
    cacheMetrics.misses++;
    logger.warn({ err, key }, "Cache get failed");
    return null;
  }
}

export async function setCache(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? "";
  } catch {
    return; // unserializable values simply are not cached
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_CACHE_VALUE_BYTES) {
    cacheMetrics.skippedOversize++;
    return;
  }
  const client = getRedis();
  if (!client) {
    cacheMetrics.redisUnavailable++;
    memSet(key, value, ttlSeconds);
    return;
  }
  try {
    await client.setex(key, ttlSeconds, serialized);
  } catch (err) {
    cacheMetrics.writeErrors++;
    logger.warn({ err, key }, "Cache set failed");
  }
}

export async function deleteCache(key: string): Promise<void> {
  // Both backends, always: trending/user payloads are also written to
  // the in-process cache directly (memSet), so deleting only the
  // configured backend left the other serving stale copies — e.g. a
  // profile made private kept appearing in mem-cached trending.
  memDelete(key);
  const client = getRedis();
  if (!client) {
    cacheMetrics.redisUnavailable++;
    return;
  }
  try {
    await client.del(key);
  } catch (err) {
    cacheMetrics.deleteErrors++;
    logger.warn({ err, key }, "Cache delete failed");
  }
}

export async function deleteCachePattern(pattern: string): Promise<void> {
  memDeletePattern(pattern);
  const client = getRedis();
  if (!client) {
    cacheMetrics.redisUnavailable++;
    return;
  }
  try {
    const keys = await client.keys(pattern);
    if (keys.length > 0) {
      await client.del(...keys);
    }
  } catch (err) {
    cacheMetrics.deleteErrors++;
    logger.warn({ err, pattern }, "Cache pattern delete failed");
  }
}
