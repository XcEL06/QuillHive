/**
 * Pure money / marketplace logic. No DB or gateway calls, so every rule
 * here is unit-testable. All arithmetic is integer minor units (cents);
 * float amounts only ever enter through toCents(), which rounds away
 * float32 storage error (e.g. 19.99 stored as real -> 19.989999...).
 */
import { randomBytes, timingSafeEqual } from "crypto";

export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) return NaN;
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

/** Exact after cent-rounding: a float32 round-trip must not fail a payment. */
export function amountsMatch(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && toCents(a) === toCents(b);
}

/** Verified gateway payment must cover the expected amount in the expected currency. */
export function paymentCovers(
  verifiedAmount: number,
  verifiedCurrency: string,
  expectedCents: number,
  expectedCurrency: string,
): boolean {
  return (
    verifiedCurrency.toUpperCase() === expectedCurrency.toUpperCase() &&
    Number.isFinite(verifiedAmount) &&
    toCents(verifiedAmount) >= expectedCents
  );
}

/** 128 bits of entropy; the old 8-hex-char refs were collision/guess prone. */
export function generateTxRef(prefix: string): string {
  const clean = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "qh";
  return `${clean}-${randomBytes(16).toString("hex")}`;
}

/**
 * Flutterwave sends the dashboard-configured secret hash verbatim in the
 * `verif-hash` header. It is NOT an HMAC of the body (the old payments
 * service computed an HMAC with the secret key, which could never match).
 */
export function verifyFlutterwaveWebhookHash(
  signature: string | undefined,
  configuredHash: string | undefined,
): boolean {
  if (!signature || !configuredHash) return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(configuredHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function flutterwaveWebhookHashFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return (
    env.FLUTTERWAVE_WEBHOOK_HASH ??
    env.FLW_WEBHOOK_HASH ??
    env.FLW_WEBHOOK_SECRET ??
    env.FLUTTERWAVE_WEBHOOK_SECRET
  );
}

/**
 * Redirect targets after payment must stay on QuillHive origins.
 * Allowed: PUBLIC_APP_URL / APP_URL origins, the production Pages origin
 * and its preview subdomains, and localhost for development.
 */
export function isAllowedRedirectUrl(
  value: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") {
    return url.protocol === "http:" || url.protocol === "https:";
  }
  if (url.protocol !== "https:") return false;
  if (host === "quillhive.pages.dev" || host.endsWith(".quillhive.pages.dev")) return true;
  for (const key of ["PUBLIC_APP_URL", "APP_URL"]) {
    const configured = env[key];
    if (!configured) continue;
    try {
      if (new URL(configured).origin === url.origin) return true;
    } catch {
      // ignore malformed env
    }
  }
  return false;
}

/** Sum amounts per currency in cents; never add different currencies together. */
export function sumByCurrencyCents(
  rows: Array<{ amount: number; currency: string }>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const currency = (row.currency || "USD").toUpperCase();
    out[currency] = (out[currency] ?? 0) + toCents(row.amount);
  }
  return out;
}

// ── Commission state machine ────────────────────────────────────────────────
export type CommissionStatus =
  | "pending"
  | "counter_offered"
  | "accepted"
  | "declined"
  | "delivered"
  | "completed"
  | "cancelled"
  | "expired"
  | "payment_pending"
  | "payment_failed";

export type CommissionActor = "buyer" | "creator";

/**
 * Valid transitions. `actor` is who may perform the transition.
 * payment_pending -> accepted happens only through payment fulfilment,
 * never through a user action, so it is deliberately absent here.
 */
const COMMISSION_TRANSITIONS: Record<string, { to: CommissionStatus; actor: CommissionActor }[]> = {
  pending: [
    { to: "accepted", actor: "creator" },
    { to: "declined", actor: "creator" },
    { to: "counter_offered", actor: "creator" },
    { to: "cancelled", actor: "buyer" },
    { to: "expired", actor: "buyer" },
    { to: "expired", actor: "creator" },
  ],
  counter_offered: [
    { to: "accepted", actor: "buyer" },
    { to: "declined", actor: "buyer" },
    { to: "cancelled", actor: "buyer" },
    { to: "cancelled", actor: "creator" },
    { to: "expired", actor: "buyer" },
    { to: "expired", actor: "creator" },
  ],
  accepted: [
    { to: "delivered", actor: "creator" },
    { to: "cancelled", actor: "buyer" },
    { to: "cancelled", actor: "creator" },
  ],
  delivered: [
    { to: "completed", actor: "buyer" },
    { to: "accepted", actor: "buyer" }, // buyer requests revisions
  ],
};

export function canTransitionCommission(
  from: string,
  to: string,
  actor: CommissionActor,
): boolean {
  return (COMMISSION_TRANSITIONS[from] ?? []).some((t) => t.to === to && t.actor === actor);
}

export function isCommissionExpired(
  status: string,
  deadline: Date | null | undefined,
  now = new Date(),
): boolean {
  return (
    (status === "pending" || status === "counter_offered") &&
    !!deadline &&
    deadline.getTime() <= now.getTime()
  );
}

// ── Earnings / withdrawals ──────────────────────────────────────────────────
export const WITHDRAW_RESERVING_STATUSES = ["pending", "approved", "paid"] as const;

/**
 * Withdrawable balance in cents for one currency: released ("available")
 * earnings minus every withdraw request that reserves funds. Rejected
 * requests free their reservation. Pending (unreleased) earnings and
 * other currencies never count.
 */
export function withdrawableCents(
  earnings: Array<{ netAmount: number; currency: string; status: string }>,
  withdrawRequests: Array<{ amount: number; currency: string; status: string }>,
  currency: string,
): number {
  const cur = currency.toUpperCase();
  const released = earnings
    .filter((e) => e.status === "available" && e.currency.toUpperCase() === cur)
    .reduce((sum, e) => sum + toCents(e.netAmount), 0);
  const reserved = withdrawRequests
    .filter(
      (w) =>
        (WITHDRAW_RESERVING_STATUSES as readonly string[]).includes(w.status) &&
        w.currency.toUpperCase() === cur,
    )
    .reduce((sum, w) => sum + toCents(w.amount), 0);
  return released - reserved;
}

export type WithdrawStatus = "pending" | "approved" | "paid" | "rejected";
const WITHDRAW_TRANSITIONS: Record<string, WithdrawStatus[]> = {
  pending: ["approved", "rejected"],
  approved: ["paid", "rejected"],
};
export function canTransitionWithdraw(from: string, to: string): boolean {
  return (WITHDRAW_TRANSITIONS[from] ?? []).includes(to as WithdrawStatus);
}

// ── Boost / ad time accounting ──────────────────────────────────────────────
/** Re-boosting extends from the current end (or now, if already over). */
export function extendedBoostEndsAt(
  existingEndsAt: Date | null | undefined,
  durationHours: number,
  now = new Date(),
): Date {
  const base = existingEndsAt && existingEndsAt.getTime() > now.getTime() ? existingEndsAt : now;
  return new Date(base.getTime() + durationHours * 3_600_000);
}

/** Pausing an ad must not burn paid days: resume shifts the end by the pause. */
export function resumedAdEndsAt(
  endsAt: Date | null | undefined,
  pausedAt: Date | null | undefined,
  now = new Date(),
): Date | null {
  if (!endsAt) return null;
  if (!pausedAt) return endsAt;
  return new Date(endsAt.getTime() + Math.max(0, now.getTime() - pausedAt.getTime()));
}

/** Pro-rata refund credit (cents) for the unused remainder of a paid window. */
export function refundCreditCents(
  paidCents: number,
  startsAt: Date | null | undefined,
  endsAt: Date | null | undefined,
  now = new Date(),
): number {
  if (!paidCents || paidCents <= 0) return 0;
  if (!startsAt || !endsAt || endsAt.getTime() <= startsAt.getTime()) return paidCents;
  if (now.getTime() <= startsAt.getTime()) return paidCents;
  if (now.getTime() >= endsAt.getTime()) return 0;
  const remaining = (endsAt.getTime() - now.getTime()) / (endsAt.getTime() - startsAt.getTime());
  return Math.round(paidCents * remaining);
}

// ── Collaboration split ─────────────────────────────────────────────────────
/** A non-empty split must total 100% (within rounding tolerance). */
export function isValidSplit(split: Record<string, number> | null | undefined): boolean {
  if (!split) return true;
  const values = Object.values(split);
  if (values.length === 0) return true;
  if (values.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)) {
    return false;
  }
  return Math.abs(values.reduce((a, b) => a + b, 0) - 100) <= 0.01;
}

// ── Jobs / applications ─────────────────────────────────────────────────────
export function isPublicJob(
  job: {
    isActive: boolean;
    isApproved: boolean;
    moderationStatus: string;
    expiresAt: Date | null;
    createdAt: Date;
  },
  now = new Date(),
  lifetimeMs = 30 * 24 * 60 * 60_000,
): boolean {
  if (!job.isActive || !job.isApproved || job.moderationStatus !== "published") return false;
  const expiry = job.expiresAt ?? new Date(job.createdAt.getTime() + lifetimeMs);
  return expiry.getTime() > now.getTime();
}

/** Re-applying is allowed after rejection/cancellation, never after acceptance. */
export function canReapply(existingStatus: string | null | undefined): boolean {
  return existingStatus == null || existingStatus === "rejected" || existingStatus === "cancelled";
}

/** Rate comparison only within the same currency; never compare across. */
export function rateWithinBudget(
  ratePerHour: number | null | undefined,
  rateCurrency: string | null | undefined,
  maxRate: number,
  maxRateCurrency: string,
): boolean {
  if (ratePerHour == null) return false;
  return (rateCurrency ?? "USD").toUpperCase() === maxRateCurrency.toUpperCase() && ratePerHour <= maxRate;
}

// ── Ad delivery fairness ────────────────────────────────────────────────────
/**
 * Least-delivered (by share of impression cap used) first, oldest first on
 * ties, so older campaigns are not starved by a newest-first window.
 */
export function orderAdsForDelivery<
  T extends { impressions: number; impressionCap: number; createdAt: Date },
>(ads: T[]): T[] {
  return [...ads].sort((a, b) => {
    const ratioA = a.impressionCap > 0 ? a.impressions / a.impressionCap : 1;
    const ratioB = b.impressionCap > 0 ? b.impressions / b.impressionCap : 1;
    if (ratioA !== ratioB) return ratioA - ratioB;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
}

// ── Cron ────────────────────────────────────────────────────────────────────
export function isJobDue(lastRunAt: Date | null | undefined, intervalMs: number, now = new Date()): boolean {
  if (!lastRunAt) return true;
  return now.getTime() - lastRunAt.getTime() >= intervalMs;
}
