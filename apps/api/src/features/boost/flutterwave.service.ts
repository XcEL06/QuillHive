import crypto from "crypto";
import { fetchWithTimeout, withProviderCooldown } from "../../lib/resilience";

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
  const secretKey = process.env.FLW_SECRET_KEY ?? process.env.FLUTTERWAVE_SECRET_KEY;
  if (!secretKey) throw new Error("FLW_SECRET_KEY / FLUTTERWAVE_SECRET_KEY is not configured");

  const res = await withProviderCooldown("flutterwave", () =>
    fetchWithTimeout(`${FLW_BASE}/transactions/${transactionId}/verify`, {
      headers: { Authorization: `Bearer ${secretKey}` },
    }, 10_000),
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Flutterwave verify failed (${res.status}): ${body}`);
  }

  const json = (await res.json()) as {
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
  };

  if (json.status !== "success") throw new Error(`Flutterwave error: ${json.message}`);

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
  const secretHash =
    process.env.FLUTTERWAVE_WEBHOOK_HASH ??
    process.env.FLW_WEBHOOK_HASH ??
    process.env.FLW_WEBHOOK_SECRET ??
    process.env.FLUTTERWAVE_WEBHOOK_SECRET;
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
