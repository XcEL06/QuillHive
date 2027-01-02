import crypto from "crypto";
import { fetchWithTimeout, withProviderCooldown } from "../../lib/resilience";
import { logger } from "../../lib/logger";
import {
  flutterwaveSecretKeyFromEnv,
  flutterwaveWebhookHashFromEnv,
} from "../payments/money.logic";
import {
  asFlutterwaveError,
  flutterwaveHttpError,
  flutterwaveNotConfigured,
  FlutterwaveError,
} from "../payments/flutterwaveError";

const FLW_BASE = "https://api.flutterwave.com/v3";

export interface FlwVerifyResult {
  status: "successful" | "failed" | "pending";
  amount: number;
  currency: string;
  txRef: string;
  transactionId: number;
  flwRef: string;
  meta: Record<string, string>;
}

export async function verifyTransaction(transactionId: string | number): Promise<FlwVerifyResult> {
  const secretKey = flutterwaveSecretKeyFromEnv();
  if (!secretKey) {
    throw flutterwaveNotConfigured(
      "Flutterwave secret key is missing on the API service. Set FLW_SECRET_KEY (alias FLUTTERWAVE_SECRET_KEY also works), see Admin Monitoring Payments.",
    );
  }

  let res: Response;
  try {
    res = await withProviderCooldown("flutterwave", () =>
      fetchWithTimeout(`${FLW_BASE}/transactions/${transactionId}/verify`, {
        headers: { Authorization: `Bearer ${secretKey}` },
      }, 10_000),
    );
  } catch (err) {
    throw asFlutterwaveError(err, "verify this payment");
  }

  if (!res.ok) {
    // Status only in logs and errors: the raw body is never forwarded
    // to the buyer (it previously leaked into the verify response).
    logger.warn({ status: res.status }, "flutterwave_verify_http_error");
    throw flutterwaveHttpError(res.status, "verify this payment");
  }

  const json = (await res.json().catch(() => null)) as {
    status: string;
    message: string;
    data: {
      id: number;
      status: string;
      amount: number;
      currency: string;
      tx_ref: string;
      flw_ref?: string;
      meta?: Record<string, string>;
    };
  } | null;

  if (!json || json.status !== "success" || !json.data) {
    throw new FlutterwaveError(
      "gateway_rejected",
      "Flutterwave could not verify this transaction. It may belong to a different Flutterwave account or mode (test versus live) than the configured keys.",
    );
  }

  const d = json.data;
  return {
    status: d.status as FlwVerifyResult["status"],
    amount: d.amount,
    currency: d.currency,
    txRef: d.tx_ref,
    transactionId: d.id,
    flwRef: d.flw_ref ?? String(d.id),
    meta: d.meta ?? {},
  };
}

export function verifyWebhookSignature(_rawBody: string, signature: string): boolean {
  // verif-hash is the dashboard secret hash verbatim, not an HMAC.
  const secretHash = flutterwaveWebhookHashFromEnv();
  if (!secretHash) return false;
  const signatureBuffer = Buffer.from(signature);
  const secretBuffer = Buffer.from(secretHash);
  if (signatureBuffer.length !== secretBuffer.length) return false;
  return crypto.timingSafeEqual(signatureBuffer, secretBuffer);
}

export function generateTxRef(prefix: string): string {
  // 128 bits of entropy (was 32-bit + timestamp: collision/guess prone).
  return `${prefix}-${crypto.randomBytes(16).toString("hex")}`;
}
