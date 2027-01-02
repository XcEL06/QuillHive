import { ProviderUnavailableError } from "../../lib/resilience";

/**
 * Typed Flutterwave failures so checkout can tell the buyer (and the
 * owner) WHICH kind of failure happened instead of one vague error:
 * not configured here, rejected by Flutterwave (usually wrong or
 * mismatched keys), network/unavailable, or a malformed gateway reply.
 * Messages never contain key values or raw gateway response bodies.
 */
export type FlutterwaveErrorKind =
  | "not_configured"
  | "gateway_rejected"
  | "network"
  | "invalid_response";

export class FlutterwaveError extends Error {
  constructor(
    public kind: FlutterwaveErrorKind,
    message: string,
    public gatewayStatus?: number,
  ) {
    super(message);
    this.name = "FlutterwaveError";
  }
}

export function flutterwaveNotConfigured(detail: string): FlutterwaveError {
  return new FlutterwaveError("not_configured", detail);
}

/** Map a non-2xx Flutterwave HTTP response. Body is never forwarded. */
export function flutterwaveHttpError(status: number, action: string): FlutterwaveError {
  if (status === 401 || status === 403) {
    return new FlutterwaveError(
      "gateway_rejected",
      `Flutterwave rejected the API keys while trying to ${action} (HTTP ${status}). Check FLW_SECRET_KEY on the API service and that public and secret keys are from the same test or live mode, see Admin Monitoring Payments.`,
      status,
    );
  }
  if (status >= 500) {
    return new FlutterwaveError(
      "network",
      `Flutterwave is unavailable right now (HTTP ${status}) while trying to ${action}. Please try again shortly.`,
      status,
    );
  }
  return new FlutterwaveError(
    "gateway_rejected",
    `Flutterwave rejected the request to ${action} (HTTP ${status}).`,
    status,
  );
}

/** Wrap fetch-level failures (DNS, timeout, cooldown) as network errors. */
export function asFlutterwaveError(err: unknown, action: string): FlutterwaveError {
  if (err instanceof FlutterwaveError) return err;
  if (
    err instanceof ProviderUnavailableError ||
    (err instanceof Error &&
      (err.name === "AbortError" || err.name === "TimeoutError" || err instanceof TypeError))
  ) {
    return new FlutterwaveError(
      "network",
      `Could not reach Flutterwave to ${action}. Check the connection and try again.`,
    );
  }
  return new FlutterwaveError(
    "invalid_response",
    `Flutterwave returned an unexpected response while trying to ${action}.`,
  );
}

/**
 * HTTP status + human message for a checkout/verify response.
 * `charged` wording differs: before payment the buyer must hear they
 * were not charged; after payment they must hear not to pay again.
 */
export function flutterwaveErrorResponse(
  err: unknown,
  action: string,
  phase: "before_payment" | "after_payment",
): { status: number; code: string; message: string } {
  const flw = asFlutterwaveError(err, action);
  const tail =
    phase === "before_payment"
      ? " You have not been charged."
      : " If you were charged, do not pay again. Check again shortly or contact support.";
  const status =
    flw.kind === "not_configured" ? 503 : flw.kind === "network" ? 502 : 502;
  return {
    status,
    code: `flutterwave_${flw.kind}`,
    message: `${flw.message}${tail}`,
  };
}
