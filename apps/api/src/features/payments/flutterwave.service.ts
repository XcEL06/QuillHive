import { firstEnvValue, flutterwaveWebhookHashFromEnv, verifyFlutterwaveWebhookHash } from "./money.logic";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { logger } from "../../lib/logger";
import { fetchWithTimeout, withProviderCooldown } from "../../lib/resilience";

// Support both naming conventions - FLW_ (short) and FLUTTERWAVE_ (full).
// Read env dynamically (not at module load) so configuration state is
// always current and testable, matching the Stripe service.
const flwSecret = () =>
  firstEnvValue(process.env, ["FLW_SECRET_KEY", "FLUTTERWAVE_SECRET_KEY"]);
const flwPublic = () =>
  firstEnvValue(process.env, ["FLW_PUBLIC_KEY", "FLUTTERWAVE_PUBLIC_KEY"]);
const flwEnc = () =>
  firstEnvValue(process.env, ["FLW_ENCRYPTION_KEY", "FLUTTERWAVE_ENCRYPTION_KEY"]);

const BASE = "https://api.flutterwave.com/v3";

export type Currency = "USD" | "NGN" | "GHS" | "KES" | "ZAR" | "UGX" | "TZS" | "RWF" | "GBP" | "EUR";

export interface InitiatePaymentOpts {
  amount: number;
  currency: Currency;
  email: string;
  name: string;
  userId: number;
  txRef: string;
  redirectUrl: string;
  meta?: Record<string, string | number>;
  description?: string;
}

export interface VerifyResult {
  success: boolean;
  amount: number;
  currency: string;
  status: string;
  txRef: string;
  flwRef: string;
  customerId?: string;
  customerEmail?: string;
  customerName?: string;
  raw?: unknown;
}

function headers() {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${flwSecret()}`,
  };
}

export function isConfigured(): boolean {
  return !!(flwSecret() && flwPublic() && flwEnc());
}

/**
 * Checkout may only be offered when fulfilment can complete without the
 * buyer returning: keys AND the webhook secret hash. (Verification of an
 * already-paid transaction only needs isConfigured().)
 */
export function isCheckoutConfigured(): boolean {
  return isConfigured() && Boolean(flutterwaveWebhookHashFromEnv());
}

export async function initiatePayment(opts: InitiatePaymentOpts): Promise<{ link: string; txRef: string }> {
  if (!isConfigured()) throw new Error("flutterwave_not_configured");
  const body = {
    tx_ref: opts.txRef,
    amount: opts.amount,
    currency: opts.currency,
    redirect_url: opts.redirectUrl,
    customer: { email: opts.email, name: opts.name },
    meta: { user_id: opts.userId, ...(opts.meta ?? {}) },
    customizations: {
      title: "QuillHive",
      description: opts.description ?? "QuillHive Creator Platform",
      logo: `${getAppUrl()}/quillhive-icon.png`,
    },
  };

  const res = await withProviderCooldown("flutterwave", () =>
    fetchWithTimeout(`${BASE}/payments`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    }, 10_000),
  );
  if (!res.ok) {
    const err = await res.text();
    logger.error({ err, txRef: opts.txRef }, "flutterwave_initiate_failed");
    throw new Error(`flutterwave_initiate_failed_${res.status}`);
  }
  const json = (await res.json()) as { status: string; data?: { link: string } };
  if (json.status !== "success" || !json.data?.link) {
    throw new Error("flutterwave_no_link");
  }
  return { link: json.data.link, txRef: opts.txRef };
}

export async function verifyTransaction(transactionId: string): Promise<VerifyResult> {
  if (!isConfigured()) throw new Error("flutterwave_not_configured");
  const res = await withProviderCooldown("flutterwave", () =>
    fetchWithTimeout(`${BASE}/transactions/${transactionId}/verify`, {
      headers: headers(),
    }, 10_000),
  );
  if (!res.ok) throw new Error(`flutterwave_verify_failed_${res.status}`);
  const json = (await res.json()) as {
    status: string;
    data?: {
      status: string;
      amount: number;
      currency: string;
      tx_ref: string;
      flw_ref: string;
      customer?: { id?: string; email?: string; name?: string };
    };
  };
  const d = json.data;
  return {
    success: json.status === "success" && d?.status === "successful",
    amount: d?.amount ?? 0,
    currency: d?.currency ?? "",
    status: d?.status ?? "unknown",
    txRef: d?.tx_ref ?? "",
    flwRef: d?.flw_ref ?? "",
    customerEmail: d?.customer?.email,
    customerName: d?.customer?.name,
    raw: json,
  };
}

/**
 * Flutterwave's `verif-hash` header is the secret hash configured in the
 * Flutterwave dashboard, sent verbatim — it is not an HMAC of the body.
 * (The previous HMAC check could never pass, so webhooks never fulfilled.)
 * Set FLUTTERWAVE_WEBHOOK_HASH (or FLW_WEBHOOK_SECRET) to that hash.
 */
export function verifyWebhookSignature(_payload: string, signature: string): boolean {
  return verifyFlutterwaveWebhookHash(signature, flutterwaveWebhookHashFromEnv());
}
