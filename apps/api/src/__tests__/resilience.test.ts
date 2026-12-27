import { describe, it, expect, beforeEach } from "vitest";
import {
  ProviderUnavailableError,
  fetchWithTimeout,
  isShuttingDown,
  markShuttingDown,
  resetProviderCooldowns,
  resetShutdownState,
  withProviderCooldown,
  withTimeout,
} from "../lib/resilience";
import { captureError, flushSentry, initSentry } from "../lib/sentry";

describe("resilience primitives", () => {
  beforeEach(() => {
    resetProviderCooldowns();
    resetShutdownState();
  });

  it("withTimeout rejects a hung provider call", async () => {
    await expect(withTimeout(new Promise(() => {}), 20, "demo")).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
  });

  it("withTimeout passes through fast results", async () => {
    await expect(withTimeout(Promise.resolve(42), 1_000, "demo")).resolves.toBe(42);
  });

  it("fetchWithTimeout aborts a hung request", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    try {
      await expect(fetchWithTimeout("https://example.invalid", {}, 20)).rejects.toThrow("aborted");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("provider cooldown fails fast after repeated failures, then recovers", async () => {
    let now = 1_000;
    const clock = () => now;
    const fail = () => Promise.reject(new Error("down"));
    for (let i = 0; i < 3; i++) {
      await expect(withProviderCooldown("demo", fail, clock)).rejects.toThrow("down");
    }
    // Cooldown open: fn is not even called.
    let called = false;
    await expect(
      withProviderCooldown("demo", () => { called = true; return Promise.resolve(1); }, clock),
    ).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(called).toBe(false);
    // After cooldown, provider is tried again and success resets state.
    now += 61_000;
    await expect(withProviderCooldown("demo", () => Promise.resolve(7), clock)).resolves.toBe(7);
    await expect(withProviderCooldown("demo", fail, clock)).rejects.toThrow("down");
  });

  it("shutdown state flips for the draining health probe", () => {
    expect(isShuttingDown()).toBe(false);
    markShuttingDown();
    expect(isShuttingDown()).toBe(true);
  });

  it("Sentry is a no-op without a DSN", async () => {
    const previous = process.env.SENTRY_DSN;
    delete process.env.SENTRY_DSN;
    try {
      await initSentry();
      expect(() => captureError(new Error("boom"))).not.toThrow();
      await expect(flushSentry(10)).resolves.toBe(true);
    } finally {
      if (previous !== undefined) process.env.SENTRY_DSN = previous;
    }
  });
});
