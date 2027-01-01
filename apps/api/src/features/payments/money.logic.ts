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

/**
 * First non-blank value among alias names. A variable created empty in a
 * host dashboard (Render creates sync:false vars blank until filled) must
 * count as missing and must not shadow a filled alias via `??`.
 */
export function firstEnvValue(
  env: Record<string, string | undefined>,
  names: readonly string[],
): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

export function flutterwaveWebhookHashFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return firstEnvValue(env, [
    "FLUTTERWAVE_WEBHOOK_HASH",
    "FLW_WEBHOOK_HASH",
    "FLW_WEBHOOK_SECRET",
    "FLUTTERWAVE_WEBHOOK_SECRET",
  ]);
}

/**
 * Flutterwave allows ONE webhook URL per account (dashboard Settings >
 * Webhooks), so every charge event lands on the single canonical endpoint
 * POST /api/payments/webhook and is routed by tx_ref prefix to the owning
 * flow. Registering the boost/ads endpoints in the dashboard instead would
 * silently starve the other flows of webhooks (buyer-return verification
 * would still work, which is exactly why that misconfiguration hides).
 * Prefixes are minted at checkout: QH-SVC- (Workspace service),
 * qh-boost- (Boost), qh-ad- (Create Ad).
 */
export type FlutterwaveWebhookTarget = "service" | "boost" | "ads" | "unknown";

export function flutterwaveWebhookTarget(txRef: string | undefined): FlutterwaveWebhookTarget {
  if (!txRef) return "unknown";
  if (txRef.startsWith("QH-SVC-")) return "service";
  if (txRef.startsWith("qh-boost-")) return "boost";
  if (txRef.startsWith("qh-ad-")) return "ads";
  return "unknown";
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

// ── Payment providers (Flutterwave + Stripe parity) ─────────────────────────
export type PaymentProvider = "flutterwave" | "stripe";

/**
 * Workspace service currencies per provider. Flutterwave is the
 * Nigeria/Africa route (NGN and the other African currencies, plus
 * USD/GBP/EUR); Stripe is the international-card route and is only
 * offered for USD/GBP/EUR service prices. A listing priced in e.g. NGN
 * therefore honestly has no Stripe option instead of a checkout that
 * would fail or silently convert currency — amounts are never converted
 * between currencies anywhere in the payment paths.
 */
export const FLUTTERWAVE_SERVICE_CURRENCIES = [
  "USD", "NGN", "GHS", "KES", "ZAR", "UGX", "TZS", "RWF", "GBP", "EUR",
] as const;
export const STRIPE_SERVICE_CURRENCIES = ["USD", "GBP", "EUR"] as const;

export function providerSupportsServiceCurrency(
  provider: PaymentProvider,
  currency: string,
): boolean {
  const cur = currency.toUpperCase();
  return provider === "stripe"
    ? (STRIPE_SERVICE_CURRENCIES as readonly string[]).includes(cur)
    : (FLUTTERWAVE_SERVICE_CURRENCIES as readonly string[]).includes(cur);
}

export interface ServiceProviderOption {
  provider: PaymentProvider;
  available: boolean;
  /** Why not, when unavailable: not configured on the server, or the
   * listing currency is not one this provider is offered for. */
  reason: "not_configured" | "currency_not_supported" | null;
  currencies: readonly string[];
}

/** Provider options for one service checkout, for honest UI disabling. */
export function serviceProviderOptions(input: {
  flutterwaveConfigured: boolean;
  stripeConfigured: boolean;
  currency: string;
}): ServiceProviderOption[] {
  const make = (
    provider: PaymentProvider,
    configured: boolean,
    currencies: readonly string[],
  ): ServiceProviderOption => ({
    provider,
    currencies,
    available: configured && providerSupportsServiceCurrency(provider, input.currency),
    reason: !configured
      ? "not_configured"
      : !providerSupportsServiceCurrency(provider, input.currency)
        ? "currency_not_supported"
        : null,
  });
  return [
    make("flutterwave", input.flutterwaveConfigured, FLUTTERWAVE_SERVICE_CURRENCIES),
    make("stripe", input.stripeConfigured, STRIPE_SERVICE_CURRENCIES),
  ];
}

/**
 * Which provider a Workspace service transaction belongs to. No provider
 * column exists on creator_payment_transactions (and none is added here,
 * to avoid a migration-number collision with sibling slices): Stripe
 * checkouts mint tx_refs with a QH-SVC-STRIPE- prefix and record the
 * Stripe payment-intent/session id as transaction_id, Flutterwave
 * checkouts mint QH-SVC- refs and record numeric transaction ids.
 * Legacy rows (QH-SVC-, numeric id) are Flutterwave.
 */
export function servicePaymentProvider(
  txRef: string | null | undefined,
  transactionId?: string | null,
): PaymentProvider | "unknown" {
  if (txRef?.startsWith("QH-SVC-STRIPE-")) return "stripe";
  if (transactionId?.startsWith("pi_") || transactionId?.startsWith("cs_")) return "stripe";
  if (txRef?.startsWith("QH-SVC-")) return "flutterwave";
  return "unknown";
}

/**
 * Stripe minor units: amount_total / unit_amount are in the currency's
 * smallest unit — cents for USD/GBP/EUR, but whole units for zero-decimal
 * currencies (UGX, RWF, JPY, …). Flutterwave amounts are always major
 * units. Internal storage is major units (float) with cent-rounding via
 * toCents(); these helpers are the only Stripe conversion point so a
 * zero-decimal currency can never be charged 100× by mistake if the
 * Stripe currency list above ever grows.
 */
export const STRIPE_ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

export function stripeMinorUnits(amountMajor: number, currency: string): number {
  if (!Number.isFinite(amountMajor)) return NaN;
  return STRIPE_ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())
    ? Math.round(amountMajor)
    : toCents(amountMajor);
}

export function majorFromStripeMinor(minor: number, currency: string): number {
  if (!Number.isFinite(minor)) return NaN;
  return STRIPE_ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())
    ? minor
    : fromCents(minor);
}

/**
 * Flutterwave is only honestly "configured" for a checkout when the whole
 * path works: public key (checkout), secret key (server verification)
 * and the webhook secret hash (fulfilment when the buyer never returns).
 * Offering checkout with only a public key takes money that can neither
 * verify nor fulfil. Alias-aware (FLW_* / FLUTTERWAVE_*).
 */
export function flutterwaveCheckoutConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(
    firstEnvValue(env, ["FLW_PUBLIC_KEY", "FLUTTERWAVE_PUBLIC_KEY"]) &&
    firstEnvValue(env, ["FLW_SECRET_KEY", "FLUTTERWAVE_SECRET_KEY"]) &&
    flutterwaveWebhookHashFromEnv(env),
  );
}
