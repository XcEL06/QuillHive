/**
 * Small resilience primitives: bounded waits and provider cooldowns.
 *
 * External providers (payments, AI, bot checks) must never hang a request
 * or the process. Every outbound call gets a timeout; a provider that
 * keeps failing is skipped for a short cooldown so one dead dependency
 * cannot pile up sockets/retries (circuit-breaker-lite).
 */

export class ProviderUnavailableError extends Error {
  constructor(public provider: string) {
    super(`${provider}_unavailable`);
    this.name = "ProviderUnavailableError";
  }
}

/** Reject if `promise` does not settle within `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderUnavailableError(label)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** fetch() with a hard timeout signal merged into any caller signal. */
export function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  ms = 10_000,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(ms);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  return fetch(url, { ...init, signal });
}

type CooldownState = { failures: number; openUntil: number };

const cooldowns = new Map<string, CooldownState>();

export const COOLDOWN_FAILURE_THRESHOLD = 3;
export const COOLDOWN_MS = 60_000;

/**
 * Run `fn` unless `provider` has failed repeatedly in a row, in which
 * case fail fast with ProviderUnavailableError until the cooldown ends.
 * A single success resets the failure count.
 */
export async function withProviderCooldown<T>(
  provider: string,
  fn: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const state = cooldowns.get(provider);
  if (state && state.openUntil > now()) {
    throw new ProviderUnavailableError(provider);
  }
  try {
    const result = await fn();
    cooldowns.delete(provider);
    return result;
  } catch (err) {
    const failures = (state?.failures ?? 0) + 1;
    cooldowns.set(provider, {
      failures,
      openUntil: failures >= COOLDOWN_FAILURE_THRESHOLD ? now() + COOLDOWN_MS : 0,
    });
    throw err;
  }
}

/** Test/ops helper: forget all provider cooldown state. */
export function resetProviderCooldowns(): void {
  cooldowns.clear();
}

// ── Shutdown state ────────────────────────────────────────────────────────
// Set by the SIGTERM/SIGINT handler so the shallow health probe can tell
// load balancers/monitors "draining" (503) while in-flight work finishes.

let shuttingDown = false;

export function markShuttingDown(): void {
  shuttingDown = true;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}

/** Test helper. */
export function resetShutdownState(): void {
  shuttingDown = false;
}
