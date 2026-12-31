import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redisState = vi.hoisted(() => ({
  client: null as {
    get: ReturnType<typeof vi.fn>;
    setex: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
    keys: ReturnType<typeof vi.fn>;
  } | null,
}));

vi.mock("../lib/redis", () => ({ getRedis: () => redisState.client }));
vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("@workspace/db/schema", () => ({
  usersTable: {},
  postsTable: {},
  systemSettingsTable: { key: "key" },
}));
vi.mock("../lib/emailAlerts", () => ({ sendAlertEmail: vi.fn() }));

import {
  clampTracesSampleRate,
  resetSentryDedupeForTests,
  shouldSendSentryEvent,
  SENTRY_MAX_EVENTS_PER_WINDOW,
} from "../lib/sentry";
import { addJob, bullMqRedisUrl, bullMqRetryStrategy, getQueue, isBullMqConfigured } from "../lib/queue/queue";
import { getCacheMetrics, MAX_CACHE_VALUE_BYTES, setCache } from "../lib/cache";
import { cacheResponse } from "../lib/apiCache";
import { isScheduledJobRunning, runScheduledJob, SCHEDULING_BATCH_LIMITS } from "../features/scheduling/scheduledJobRunner";
import { DAILY_DIGEST_MIN_INTERVAL_MS, isDailyDigestDue } from "../lib/alertEngine";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Sentry sampling clamp + dedupe/cap", () => {
  beforeEach(() => resetSentryDedupeForTests());

  it("clamps traces sample rate into [0, 0.2]", () => {
    expect(clampTracesSampleRate(undefined)).toBe(0.05);
    expect(clampTracesSampleRate("")).toBe(0.05);
    expect(clampTracesSampleRate("not-a-number")).toBe(0.05);
    expect(clampTracesSampleRate("1")).toBe(0.2);
    expect(clampTracesSampleRate("100")).toBe(0.2);
    expect(clampTracesSampleRate("-1")).toBe(0);
    expect(clampTracesSampleRate("0.1")).toBe(0.1);
    expect(clampTracesSampleRate(0)).toBe(0);
  });

  it("sends the first occurrence and suppresses repeats in the window", () => {
    const event = { exception: { values: [{ type: "Error", value: "DB failed for user 123" }] } };
    const sameShape = { exception: { values: [{ type: "Error", value: "DB failed for user 456" }] } };
    const other = { exception: { values: [{ type: "Error", value: "Something else broke" }] } };
    const now = 1_000_000;
    expect(shouldSendSentryEvent(event, now)).toBe(true);
    expect(shouldSendSentryEvent(event, now + 60_000)).toBe(false);
    // Ids are normalized, so the same failure for another user dedupes too.
    expect(shouldSendSentryEvent(sameShape, now + 60_000)).toBe(false);
    expect(shouldSendSentryEvent(other, now + 60_000)).toBe(true);
    // After the window the same error may be reported again.
    expect(shouldSendSentryEvent(event, now + 5 * 60_000 + 1)).toBe(true);
  });

  it("caps total events per window", () => {
    const now = 2_000_000;
    for (let i = 0; i < SENTRY_MAX_EVENTS_PER_WINDOW; i += 1) {
      const event = { exception: { values: [{ type: "Error", value: `distinct failure ${"x".repeat(i + 1)}` }] } };
      expect(shouldSendSentryEvent(event, now)).toBe(true);
    }
    const extra = { exception: { values: [{ type: "Error", value: "one failure too many" }] } };
    expect(shouldSendSentryEvent(extra, now)).toBe(false);
  });
});

describe("BullMQ env guard", () => {
  it("is disabled without a raw redis:// URL", () => {
    expect(bullMqRedisUrl({})).toBeNull();
    expect(bullMqRedisUrl({ BULLMQ_REDIS_URL: "" })).toBeNull();
    expect(bullMqRedisUrl({ BULLMQ_REDIS_URL: "https://example.upstash.io" })).toBeNull();
    expect(isBullMqConfigured({})).toBe(false);
    expect(bullMqRedisUrl({ BULLMQ_REDIS_URL: "redis://localhost:6379" })).toBe("redis://localhost:6379");
    expect(bullMqRedisUrl({ BULLMQ_REDIS_URL: "rediss://example.com:6379" })).toBe("rediss://example.com:6379");
  });

  it("bounds reconnect attempts", () => {
    expect(bullMqRetryStrategy(1)).toBe(1_000);
    expect(bullMqRetryStrategy(100)).toBeNull();
  });

  it("getQueue/addJob are no-ops when unconfigured (no localhost fallback)", async () => {
    vi.stubEnv("BULLMQ_REDIS_URL", undefined);
    expect(getQueue()).toBeNull();
    await expect(addJob("expire_boosts", {})).resolves.toBeNull();
  });
});

describe("cache write size cap", () => {
  beforeEach(() => {
    redisState.client = {
      get: vi.fn().mockResolvedValue(null),
      setex: vi.fn().mockResolvedValue("OK"),
      del: vi.fn().mockResolvedValue(0),
      keys: vi.fn().mockResolvedValue([]),
    };
  });

  it("does not upload oversize values to Upstash", async () => {
    const before = getCacheMetrics();
    await setCache("big", { blob: "x".repeat(MAX_CACHE_VALUE_BYTES) }, 60);
    expect(redisState.client!.setex).not.toHaveBeenCalled();
    expect(getCacheMetrics().skippedOversize - before.skippedOversize).toBe(1);

    await setCache("small", { posts: [] }, 60);
    expect(redisState.client!.setex).toHaveBeenCalledOnce();
  });

  it("apiCache does not upload oversize responses", async () => {
    const middleware = cacheResponse(60);
    const run = async (body: unknown) => {
      const res: any = {
        statusCode: 200,
        setHeader: vi.fn(),
        send: vi.fn(),
        json: vi.fn((value: unknown) => value),
      };
      await middleware({ originalUrl: "/x" } as any, res, vi.fn());
      res.json(body);
    };
    await run({ blob: "x".repeat(MAX_CACHE_VALUE_BYTES) });
    expect(redisState.client!.setex).not.toHaveBeenCalled();
    await run({ ok: true });
    expect(redisState.client!.setex).toHaveBeenCalledOnce();
  });
});

describe("scheduled job overlap guard + batch limits", () => {
  it("coalesces overlapping runs of the same job", async () => {
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const job = async () => { runs += 1; await gate; return runs; };

    const first = runScheduledJob("overlap-test", job);
    const second = runScheduledJob("overlap-test", job);
    expect(isScheduledJobRunning("overlap-test")).toBe(true);
    release();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(1);
    expect(runs).toBe(1);
    expect(isScheduledJobRunning("overlap-test")).toBe(false);

    // After completion the job can run again.
    await expect(runScheduledJob("overlap-test", async () => 2)).resolves.toBe(2);
  });

  it("still runs different jobs concurrently", async () => {
    const order: string[] = [];
    const slow = runScheduledJob("job-a", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("a");
    });
    const fast = runScheduledJob("job-b", async () => { order.push("b"); });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["b", "a"]);
  });

  it("batch limits are finite and positive", () => {
    for (const limit of Object.values(SCHEDULING_BATCH_LIMITS)) {
      expect(Number.isFinite(limit)).toBe(true);
      expect(limit).toBeGreaterThan(0);
    }
  });
});

describe("daily digest boot guard", () => {
  it("is due only after the minimum interval", () => {
    const now = new Date("2026-12-31T12:00:00Z");
    expect(isDailyDigestDue(null, now)).toBe(true);
    expect(isDailyDigestDue(undefined, now)).toBe(true);
    expect(isDailyDigestDue("not-a-date", now)).toBe(true);
    // A restart 60s (or a few hours) after the last send must not resend.
    expect(isDailyDigestDue(new Date(now.getTime() - 60_000).toISOString(), now)).toBe(false);
    expect(isDailyDigestDue(new Date(now.getTime() - 12 * 60 * 60_000).toISOString(), now)).toBe(false);
    expect(isDailyDigestDue(new Date(now.getTime() - DAILY_DIGEST_MIN_INTERVAL_MS).toISOString(), now)).toBe(true);
  });
});

describe("AI network state blob persistence", () => {
  async function loadAi() {
    // @ts-expect-error plain .mjs plugin, no type declarations
    const mod = await import("../plugins/aiNetwork.mjs");
    return mod.__bandwidthTest;
  }

  it("uses a long resetting debounce with a max-wait ceiling", async () => {
    const { DbStore, AI_STATE_DEBOUNCE_MS, AI_STATE_MAX_WAIT_MS, AI_STATE_MAX_BYTES } = await loadAi();
    expect(AI_STATE_DEBOUNCE_MS).toBe(5 * 60_000);
    expect(AI_STATE_MAX_WAIT_MS).toBe(10 * 60_000);
    expect(AI_STATE_MAX_BYTES).toBe(512 * 1024);

    vi.useFakeTimers();
    const saved: string[] = [];
    const store = new DbStore(
      { load: async () => null, save: async (json: string) => { saved.push(json); } },
      { debounceMs: 1_000, maxWaitMs: 2_500 },
    );
    store.log("test", "first");
    await vi.advanceTimersByTimeAsync(900);
    store.log("test", "second"); // resets the debounce
    await vi.advanceTimersByTimeAsync(900);
    expect(saved).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(saved).toHaveLength(1);

    // Continuous changes cannot postpone past max-wait.
    for (let i = 0; i < 3; i += 1) {
      store.log("test", `busy ${i}`);
      await vi.advanceTimersByTimeAsync(900);
    }
    expect(saved.length).toBeGreaterThanOrEqual(2);
    expect(store.persistStats.writes).toBe(saved.length);
    expect(store.persistStats.bytesWritten).toBe(
      saved.reduce((sum, json) => sum + Buffer.byteLength(json, "utf8"), 0),
    );
  });

  it("hash-skips unchanged snapshots", async () => {
    const { DbStore } = await loadAi();
    const saved: string[] = [];
    const persist = {
      load: async () => saved[saved.length - 1] ?? null,
      save: async (json: string) => { saved.push(json); },
    };
    const store = await DbStore.open(persist, { debounceMs: 10, maxWaitMs: 20 });
    store.log("test", "hello");
    await store.flush();
    expect(saved).toHaveLength(1);
    await store.flush(); // nothing changed since the save
    expect(saved).toHaveLength(1);
    expect(store.persistStats.skippedUnchanged).toBe(1);

    // A fresh process loading the same blob does not rewrite it on a
    // no-op change burst.
    const reopened = await DbStore.open(persist, { debounceMs: 10, maxWaitMs: 20 });
    reopened.changed();
    await reopened.flush();
    expect(saved).toHaveLength(1);
    expect(reopened.persistStats.skippedUnchanged).toBe(1);
  });

  it("trims history to the hard size cap, preserving essential state", async () => {
    const { DbStore, AI_STATE_MAX_BYTES } = await loadAi();
    const saved: string[] = [];
    const store = new DbStore({
      load: async () => null,
      save: async (json: string) => { saved.push(json); },
    });
    const now = Date.now();
    const yesterday = now - 24 * 60 * 60_000;
    store.upsertAgent({ id: "agent_1", username: "bot", status: "active", permissions: {} });
    store.addApproval({ agentId: "agent_1", action: "post", text: "pending text", reasons: [] });
    for (let i = 0; i < 5_000; i += 1) {
      store.published.push({ agentId: "agent_1", kind: "quillhive_post", text: "x".repeat(500), at: yesterday - i });
    }
    store.publishedTotals.quillhive_post = 5_010;
    for (let i = 0; i < 10; i += 1) {
      store.published.push({ agentId: "agent_1", kind: "quillhive_post", text: "today", at: now - i });
    }
    for (let i = 0; i < 1_000; i += 1) store.activity.push({ at: new Date(now).toISOString(), kind: "k", detail: "y".repeat(500) });
    for (let i = 0; i < 20_000; i += 1) store.interactions.add(`key:${i}`);

    const before = Buffer.byteLength(JSON.stringify(store.snapshot()), "utf8");
    expect(before).toBeGreaterThan(AI_STATE_MAX_BYTES);

    await store.flush();
    expect(saved).toHaveLength(1);
    const bytes = Buffer.byteLength(saved[0], "utf8");
    expect(bytes).toBeLessThanOrEqual(AI_STATE_MAX_BYTES);
    expect(store.persistStats.lastBytes).toBe(bytes);
    expect(store.persistStats.lastInitialBytes).toBe(before);
    expect(store.persistStats.lastTrimmed).toBe(true);

    const restored = JSON.parse(saved[0]);
    expect(restored.agents).toHaveLength(1);
    expect(restored.approvals.filter((a: any) => a.status === "pending")).toHaveLength(1);
    expect(restored.publishedTotals.quillhive_post).toBe(5_010);
    // Today's entries survive trimming so daily caps still count them.
    expect(store.countToday("agent_1", now).posts).toBe(10);
  });

  it("persists retry caps/backoff across a snapshot restore", async () => {
    const { InMemoryStore } = await loadAi();
    const store = new InMemoryStore();
    const t0 = 1_000_000_000;
    expect(store.retryDue("dm:1", t0)).toBe(true);

    const first = store.noteRetryFailure("dm:1", { now: t0, maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 3_600_000 });
    expect(first.attempts).toBe(1);
    expect(first.nextAt).toBe(t0 + 60_000);
    expect(store.retryDue("dm:1", t0 + 30_000)).toBe(false);
    expect(store.retryDue("dm:1", t0 + 60_000)).toBe(true);

    const second = store.noteRetryFailure("dm:1", { now: t0 + 60_000, maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 3_600_000 });
    expect(second.nextAt).toBe(t0 + 60_000 + 120_000); // exponential backoff

    const third = store.noteRetryFailure("dm:1", { now: second.nextAt, maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 3_600_000 });
    expect(third.exhausted).toBe(true);
    expect(store.retryExhausted("dm:1")).toBe(true);
    expect(store.retryDue("dm:1", second.nextAt + 10 * 365 * 24 * 60 * 60_000)).toBe(false);

    // The budget survives serialization (restart does not reset it).
    const restored = new InMemoryStore();
    restored.restore(JSON.parse(JSON.stringify(store.snapshot())));
    expect(restored.retryExhausted("dm:1")).toBe(true);
    expect(restored.retryState["dm:1"].attempts).toBe(3);

    restored.clearRetry("dm:1");
    expect(restored.retryDue("dm:1", t0)).toBe(true);
  });
});
