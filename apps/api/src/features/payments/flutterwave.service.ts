import {
  firstEnvValue,
  flutterwaveDiagnostics,
  flutterwaveNotConfiguredMessage,
  flutterwavePublicKeyFromEnv,
  flutterwaveSecretKeyFromEnv,
  flutterwaveWebhookHashFromEnv,
  verifyFlutterwaveWebhookHash,
} from "./money.logic";
import {
  asFlutterwaveError,
  flutterwaveHttpError,
  flutterwaveNotConfigured,
  FlutterwaveError,
} from "./flutterwaveError";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { logger } from "../../lib/logger";
import { fetchWithTimeout, withProviderCooldown } from "../../lib/resilience";

// Support both naming conventions - FLW_ (short) and FLUTTERWAVE_ (full).
// Read env dynamically (not at module load) so configuration state is
// always current and testable, matching the Stripe service.
const flwSecret = () => flutterwaveSecretKeyFromEnv();
const flwPublic = () => flutterwavePublicKeyFromEnv();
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

/** Verification only calls the API with the secret key. It must not
 * fail just because the encryption key (unused by verify) is missing. */
export function isVerifyConfigured(): boolean {
  return Boolean(flwSecret());
}

/**
 * Checkout may only be offered when fulfilment can complete without the
 * buyer returning: keys AND the webhook secret hash. (Verification of an
 * already-paid transaction only needs isConfigured().)
 */
export function isCheckoutConfigured(): boolean {
  // Workspace checkout needs the encryption key too, plus recognisable
  // same-mode keys and the webhook hash (see flutterwaveDiagnostics).
  return flutterwaveDiagnostics().workspaceReady;
}

export async function initiatePayment(opts: InitiatePaymentOpts): Promise<{ link: string; txRef: string }> {
  if (!isCheckoutConfigured()) {
    throw flutterwaveNotConfigured(flutterwaveNotConfiguredMessage(process.env, { includeEncryption: true }));
  }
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

  let res: Response;
  try {
    res = await withProviderCooldown("flutterwave", () =>
      fetchWithTimeout(`${BASE}/payments`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body),
      }, 10_000),
    );
  } catch (err) {
    throw asFlutterwaveError(err, "start checkout");
  }
  if (!res.ok) {
    logger.error({ status: res.status, txRef: opts.txRef }, "flutterwave_initiate_failed");
    throw flutterwaveHttpError(res.status, "start checkout");
  }
  const json = (await res.json().catch(() => null)) as { status: string; data?: { link: string } } | null;
  if (!json || json.status !== "success" || !json.data?.link) {
    throw new FlutterwaveError(
      "gateway_rejected",
      "Flutterwave did not return a checkout link. Check the keys and test or live mode in Admin Monitoring Payments.",
    );
  }
  return { link: json.data.link, txRef: opts.txRef };
}

export async function verifyTransaction(transactionId: string): Promise<VerifyResult> {
  if (!isVerifyConfigured()) {
    throw flutterwaveNotConfigured(
      "Flutterwave secret key is missing on the API service. Set FLW_SECRET_KEY (alias FLUTTERWAVE_SECRET_KEY also works), see Admin Monitoring Payments.",
    );
  }
  let res: Response;
  try {
    res = await withProviderCooldown("flutterwave", () =>
      fetchWithTimeout(`${BASE}/transactions/${transactionId}/verify`, {
        headers: headers(),
      }, 10_000),
    );
  } catch (err) {
    throw asFlutterwaveError(err, "verify this payment");
  }
  if (!res.ok) {
    logger.warn({ status: res.status }, "flutterwave_verify_http_error");
    throw flutterwaveHttpError(res.status, "verify this payment");
  }
  const json = (await res.json().catch(() => null)) as {
    status: string;
    data?: {
      status: string;
      amount: number;
      currency: string;
      tx_ref: string;
      flw_ref: string;
      customer?: { id?: string; email?: string; name?: string };
    };
  } | null;
  if (!json) {
    throw new FlutterwaveError(
      "invalid_response",
      "Flutterwave returned an unexpected response while trying to verify this payment.",
    );
  }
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
 * Flutterwave dashboard, sent verbatim, it is not an HMAC of the body.
 * (The previous HMAC check could never pass, so webhooks never fulfilled.)
 * Set FLUTTERWAVE_WEBHOOK_HASH (or FLW_WEBHOOK_SECRET) to that hash.
 */
export function verifyWebhookSignature(_payload: string, signature: string): boolean {
  return verifyFlutterwaveWebhookHash(signature, flutterwaveWebhookHashFromEnv());
}
