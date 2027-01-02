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
  return firstEnvEntry(env, names)?.value;
}

/** Like firstEnvValue, but also reports WHICH name supplied the value. */
export function firstEnvEntry(
  env: Record<string, string | undefined>,
  names: readonly string[],
): { name: string; value: string } | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return { name, value };
  }
  return undefined;
}

/**
 * Flutterwave env names in precedence order (first non-blank wins).
 * Canonical set is FLW_* (what render.yaml and DEPLOY.md tell the owner
 * to set); FLUTTERWAVE_* spellings are accepted aliases. The webhook
 * hash canonical name FLW_WEBHOOK_SECRET wins over its aliases so a
 * stale alias cannot silently shadow the documented variable.
 */
export const FLUTTERWAVE_ENV = {
  publicKey: ["FLW_PUBLIC_KEY", "FLUTTERWAVE_PUBLIC_KEY"],
  secretKey: ["FLW_SECRET_KEY", "FLUTTERWAVE_SECRET_KEY"],
  encryptionKey: ["FLW_ENCRYPTION_KEY", "FLUTTERWAVE_ENCRYPTION_KEY"],
  webhookHash: [
    "FLW_WEBHOOK_SECRET",
    "FLUTTERWAVE_WEBHOOK_HASH",
    "FLW_WEBHOOK_HASH",
    "FLUTTERWAVE_WEBHOOK_SECRET",
  ],
} as const;

/**
 * A key pasted into a host dashboard with surrounding quotes
 * ("FLWPUBK-...") is a common setup mistake. Strip matching quotes
 * only when the inside is recognisably a Flutterwave key, so an
 * invented webhook hash that genuinely contains quotes is untouched.
 */
function unquoteKey(value: string): string {
  const match = value.match(/^(["'])(FLW(?:PUBK|SECK)(?:_TEST)?-[^"'\s]+)\1$/);
  return match ? match[2] : value;
}

export function flutterwavePublicKeyFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const entry = firstEnvEntry(env, FLUTTERWAVE_ENV.publicKey);
  return entry ? unquoteKey(entry.value) : undefined;
}

export function flutterwaveSecretKeyFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const entry = firstEnvEntry(env, FLUTTERWAVE_ENV.secretKey);
  return entry ? unquoteKey(entry.value) : undefined;
}

export function flutterwaveWebhookHashFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return firstEnvValue(env, FLUTTERWAVE_ENV.webhookHash);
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
 * would fail or silently convert currency, amounts are never converted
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
 * smallest unit, cents for USD/GBP/EUR, but whole units for zero-decimal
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

export type FlutterwaveKeyMode = "test" | "live" | "unknown" | "unconfigured";

export interface FlutterwaveConfigProblem {
  code: string;
  /** blocking = checkout must not be offered; warning = works, fix soon. */
  severity: "blocking" | "warning";
  /** Env names involved (names only, never values). */
  env: string[];
  message: string;
  params?: Record<string, string>;
}

export interface FlutterwaveDiagnostics {
  checkoutReady: boolean;
  workspaceReady: boolean;
  mode: FlutterwaveKeyMode;
  publicMode: FlutterwaveKeyMode;
  /** Which env name supplied each value, or null when missing. */
  sources: {
    publicKey: string | null;
    secretKey: string | null;
    encryptionKey: string | null;
    webhookHash: string | null;
  };
  /** Alias names that are set but ignored because a higher-precedence name wins. */
  shadowedEnv: string[];
  checkoutMissingEnv: string[];
  workspaceMissingEnv: string[];
  problems: FlutterwaveConfigProblem[];
}

function classifyFlwKey(
  value: string | undefined,
  kind: "public" | "secret",
): { mode: FlutterwaveKeyMode; problem: "missing" | "swapped" | "format" | null } {
  if (!value) return { mode: "unconfigured", problem: "missing" };
  const own = kind === "public" ? "FLWPUBK" : "FLWSECK";
  const other = kind === "public" ? "FLWSECK" : "FLWPUBK";
  if (value.startsWith(`${other}_TEST-`) || value.startsWith(`${other}-`)) {
    return { mode: value.includes("_TEST-") ? "test" : "live", problem: "swapped" };
  }
  if (value.startsWith(`${own}_TEST-`)) return { mode: "test", problem: null };
  if (value.startsWith(`${own}-`)) return { mode: "live", problem: null };
  return { mode: "unknown", problem: "format" };
}

function shadowedNames(
  env: Record<string, string | undefined>,
  names: readonly string[],
  winner: string | undefined,
): string[] {
  if (!winner) return [];
  return names.filter((name) => name !== winner && Boolean(env[name]?.trim()));
}

/**
 * Exact Flutterwave configuration diagnosis from env NAMES, key
 * prefixes and lengths only. Values never appear in the result, so it
 * is safe for admin health, the Promotions status card and checkout
 * error responses. This exists because "keys added but payment not
 * working" is almost always one of: webhook hash never set (it is not
 * one of the three dashboard API keys, it is invented in dashboard
 * Webhooks settings), test public key with live secret key (or the
 * reverse), public and secret keys pasted into each other's variable,
 * keys set on the web service instead of the API service, or a stale
 * alias shadowing the newly added keys.
 */
export function flutterwaveDiagnostics(
  env: Record<string, string | undefined> = process.env,
): FlutterwaveDiagnostics {
  const publicEntry = firstEnvEntry(env, FLUTTERWAVE_ENV.publicKey);
  const secretEntry = firstEnvEntry(env, FLUTTERWAVE_ENV.secretKey);
  const encryptionEntry = firstEnvEntry(env, FLUTTERWAVE_ENV.encryptionKey);
  const webhookEntry = firstEnvEntry(env, FLUTTERWAVE_ENV.webhookHash);
  const publicKey = publicEntry ? unquoteKey(publicEntry.value) : undefined;
  const secretKey = secretEntry ? unquoteKey(secretEntry.value) : undefined;
  const pub = classifyFlwKey(publicKey, "public");
  const sec = classifyFlwKey(secretKey, "secret");

  const problems: FlutterwaveConfigProblem[] = [];
  const add = (p: FlutterwaveConfigProblem) => problems.push(p);

  if (pub.problem === "missing") {
    add({
      code: "public_key_missing", severity: "blocking",
      env: [...FLUTTERWAVE_ENV.publicKey],
      message: "Flutterwave public key is missing. Set FLW_PUBLIC_KEY on the API service (alias FLUTTERWAVE_PUBLIC_KEY also works) to the Public Key from Flutterwave dashboard Settings, API Keys.",
    });
  } else if (pub.problem === "swapped") {
    add({
      code: "public_key_swapped", severity: "blocking",
      env: [publicEntry!.name],
      message: `${publicEntry!.name} contains a secret key (it starts FLWSECK). The public and secret keys look swapped: FLW_PUBLIC_KEY must hold the Public Key starting FLWPUBK.`,
      params: { envName: publicEntry!.name },
    });
  } else if (pub.problem === "format") {
    add({
      code: "public_key_format", severity: "blocking",
      env: [publicEntry!.name],
      message: `${publicEntry!.name} is set but does not look like a Flutterwave public key (expected FLWPUBK_TEST-... for test or FLWPUBK-... for live, no quotes or spaces). Copy the Public Key again from Flutterwave dashboard Settings, API Keys.`,
      params: { envName: publicEntry!.name },
    });
  }
  if (sec.problem === "missing") {
    add({
      code: "secret_key_missing", severity: "blocking",
      env: [...FLUTTERWAVE_ENV.secretKey],
      message: "Flutterwave secret key is missing. Set FLW_SECRET_KEY on the API service (alias FLUTTERWAVE_SECRET_KEY also works) to the Secret Key from Flutterwave dashboard Settings, API Keys. Never put it on the web service.",
    });
  } else if (sec.problem === "swapped") {
    add({
      code: "secret_key_swapped", severity: "blocking",
      env: [secretEntry!.name],
      message: `${secretEntry!.name} contains a public key (it starts FLWPUBK). The public and secret keys look swapped: FLW_SECRET_KEY must hold the Secret Key starting FLWSECK.`,
      params: { envName: secretEntry!.name },
    });
  } else if (sec.problem === "format") {
    add({
      code: "secret_key_format", severity: "blocking",
      env: [secretEntry!.name],
      message: `${secretEntry!.name} is set but does not look like a Flutterwave secret key (expected FLWSECK_TEST-... for test or FLWSECK-... for live, no quotes or spaces). Copy the Secret Key again from Flutterwave dashboard Settings, API Keys.`,
      params: { envName: secretEntry!.name },
    });
  }
  if (
    !pub.problem && !sec.problem &&
    pub.mode !== "unknown" && sec.mode !== "unknown" && pub.mode !== sec.mode
  ) {
    add({
      code: "key_mode_mismatch", severity: "blocking",
      env: [publicEntry!.name, secretEntry!.name],
      message: `Flutterwave public key is ${pub.mode} mode but the secret key is ${sec.mode} mode. Checkout will be rejected by Flutterwave. Copy both keys from the same mode in the dashboard (test keys contain _TEST, live keys do not).`,
      params: { publicMode: pub.mode, secretMode: sec.mode },
    });
  }
  if (!webhookEntry) {
    add({
      code: "webhook_secret_missing", severity: "blocking",
      env: [...FLUTTERWAVE_ENV.webhookHash],
      message: "Flutterwave webhook secret hash is missing, so checkout is disabled even though the API keys are set. It is not one of the dashboard API keys: in Flutterwave dashboard Settings, Webhooks, set the URL to the API origin plus /api/payments/webhook, invent a long random secret hash there, then set that same value as FLW_WEBHOOK_SECRET on the API service.",
    });
  } else {
    const hash = webhookEntry.value;
    if (/^FLW(PUBK|SECK)/.test(hash)) {
      add({
        code: "webhook_secret_looks_like_key", severity: "warning",
        env: [webhookEntry.name],
        message: `${webhookEntry.name} looks like a Flutterwave API key, not a webhook secret hash. It must equal the secret hash typed into Flutterwave dashboard Settings, Webhooks, or every webhook delivery will be rejected.`,
        params: { envName: webhookEntry.name },
      });
    } else if (hash.length < 8) {
      add({
        code: "webhook_secret_too_short", severity: "warning",
        env: [webhookEntry.name],
        message: `${webhookEntry.name} is very short. Use a long random secret hash, and put the identical value in Flutterwave dashboard Settings, Webhooks.`,
        params: { envName: webhookEntry.name },
      });
    }
    if (/^["'].*["']$/.test(hash)) {
      add({
        code: "webhook_secret_quoted", severity: "warning",
        env: [webhookEntry.name],
        message: `${webhookEntry.name} appears to be wrapped in quotes. Remove the quotes unless the dashboard secret hash itself contains them, the two values must match exactly.`,
        params: { envName: webhookEntry.name },
      });
    }
  }
  if (!encryptionEntry) {
    add({
      code: "encryption_key_missing", severity: "warning",
      env: [...FLUTTERWAVE_ENV.encryptionKey],
      message: "Flutterwave encryption key is missing. Boost and Ad checkout do not need it, but Workspace service checkout does. Set FLW_ENCRYPTION_KEY on the API service (alias FLUTTERWAVE_ENCRYPTION_KEY also works) to the Encryption Key from Flutterwave dashboard Settings, API Keys.",
    });
  } else {
    const enc = encryptionEntry.value;
    if (/^FLW(PUBK|SECK)/.test(enc)) {
      add({
        code: "encryption_key_looks_like_key", severity: "warning",
        env: [encryptionEntry.name],
        message: `${encryptionEntry.name} looks like a public or secret key, not the encryption key. Copy the separate Encryption Key from Flutterwave dashboard Settings, API Keys.`,
        params: { envName: encryptionEntry.name },
      });
    } else if (enc.length !== 24) {
      add({
        code: "encryption_key_length", severity: "warning",
        env: [encryptionEntry.name],
        message: `${encryptionEntry.name} is set but its length is unusual (Flutterwave encryption keys are usually 24 characters, this one is ${enc.length}). Check it was copied in full with no quotes or spaces. Boost and Ad checkout do not use it, Workspace service checkout does.`,
        params: { envName: encryptionEntry.name, length: String(enc.length) },
      });
    }
  }

  const shadowedEnv = [
    ...shadowedNames(env, FLUTTERWAVE_ENV.publicKey, publicEntry?.name),
    ...shadowedNames(env, FLUTTERWAVE_ENV.secretKey, secretEntry?.name),
    ...shadowedNames(env, FLUTTERWAVE_ENV.encryptionKey, encryptionEntry?.name),
    ...shadowedNames(env, FLUTTERWAVE_ENV.webhookHash, webhookEntry?.name),
  ];
  if (shadowedEnv.length > 0) {
    add({
      code: "alias_shadowed", severity: "warning",
      env: shadowedEnv,
      message: `These Flutterwave variables are also set but ignored because another name takes precedence: ${shadowedEnv.join(", ")}. Precedence is FLW_PUBLIC_KEY over FLUTTERWAVE_PUBLIC_KEY, FLW_SECRET_KEY over FLUTTERWAVE_SECRET_KEY, FLW_ENCRYPTION_KEY over FLUTTERWAVE_ENCRYPTION_KEY, and FLW_WEBHOOK_SECRET over the other webhook names. Delete the stale ones if you meant the new values to apply.`,
      params: { envNames: shadowedEnv.join(", ") },
    });
  }

  const checkoutMissingEnv = [
    ...(!publicEntry ? ["FLW_PUBLIC_KEY"] : []),
    ...(!secretEntry ? ["FLW_SECRET_KEY"] : []),
    ...(!webhookEntry ? ["FLW_WEBHOOK_SECRET"] : []),
  ];
  const workspaceMissingEnv = [
    ...checkoutMissingEnv,
    ...(!encryptionEntry ? ["FLW_ENCRYPTION_KEY"] : []),
  ];
  const blocking = problems.some((p) => p.severity === "blocking");
  return {
    checkoutReady: !blocking,
    workspaceReady: !blocking && Boolean(encryptionEntry),
    mode: sec.mode,
    publicMode: pub.mode,
    sources: {
      publicKey: publicEntry?.name ?? null,
      secretKey: secretEntry?.name ?? null,
      encryptionKey: encryptionEntry?.name ?? null,
      webhookHash: webhookEntry?.name ?? null,
    },
    shadowedEnv,
    checkoutMissingEnv,
    workspaceMissingEnv,
    problems,
  };
}

/**
 * Flutterwave is only honestly "configured" for a checkout when the whole
 * path works: public key (checkout), secret key (server verification)
 * and the webhook secret hash (fulfilment when the buyer never returns),
 * all in a recognisable format and the same test/live mode. Offering
 * checkout with only a public key, or with mismatched keys Flutterwave
 * will reject, takes money that can neither verify nor fulfil.
 */
export function flutterwaveCheckoutConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return flutterwaveDiagnostics(env).checkoutReady;
}

/** Human checkout-refusal message naming the exact blocking problem. */
export function flutterwaveNotConfiguredMessage(
  env: Record<string, string | undefined> = process.env,
  opts: { includeEncryption?: boolean } = {},
): string {
  const blocking = flutterwaveDiagnostics(env).problems.filter(
    (p) =>
      p.severity === "blocking" ||
      (opts.includeEncryption && p.code === "encryption_key_missing"),
  );
  if (blocking.length === 0) {
    return "Flutterwave payments are not set up on QuillHive yet, so checkout cannot start. You have not been charged.";
  }
  return `Flutterwave checkout cannot start: ${blocking.map((p) => p.message).join(" ")} You have not been charged.`;
}
