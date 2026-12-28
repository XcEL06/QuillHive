/**
 * Payment-provider configuration summary for the admin health endpoint.
 * Pure env inspection: reports only booleans and test/live mode, never
 * key values. Alias-aware (FLW_* and FLUTTERWAVE_* are both accepted by
 * the payment services, so health must not report "unconfigured" for a
 * working FLUTTERWAVE_*-only setup, which it previously did).
 */
import { flutterwaveWebhookHashFromEnv } from "../features/payments/money.logic";
import { isStripeConfigured, stripeWebhookSecret } from "../features/boost/stripe.service";

export type PaymentMode = "test" | "live" | "unknown" | "unconfigured";

function flutterwaveMode(secretKey: string | undefined): PaymentMode {
  if (!secretKey) return "unconfigured";
  if (secretKey.includes("_TEST")) return "test";
  if (secretKey.startsWith("FLWSECK")) return "live";
  return "unknown";
}

function stripeMode(secretKey: string | undefined): PaymentMode {
  if (!secretKey) return "unconfigured";
  if (secretKey.startsWith("sk_test_") || secretKey.startsWith("rk_test_")) return "test";
  if (secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_")) return "live";
  return "unknown";
}

export function paymentHealth(env: NodeJS.ProcessEnv = process.env) {
  const flwPublic = env.FLW_PUBLIC_KEY ?? env.FLUTTERWAVE_PUBLIC_KEY;
  const flwSecret = env.FLW_SECRET_KEY ?? env.FLUTTERWAVE_SECRET_KEY;
  const flwEncryption = env.FLW_ENCRYPTION_KEY ?? env.FLUTTERWAVE_ENCRYPTION_KEY;
  const flwWebhookHash = flutterwaveWebhookHashFromEnv(env);
  const flutterwave = {
    configured: Boolean(flwPublic && flwSecret && flwEncryption),
    mode: flutterwaveMode(flwSecret),
    public_key_set: Boolean(flwPublic),
    secret_key_set: Boolean(flwSecret),
    encryption_key_set: Boolean(flwEncryption),
    // Without the dashboard secret hash every webhook is rejected, so
    // fulfilment would depend on the buyer returning to the site.
    webhook_hash_set: Boolean(flwWebhookHash),
    webhook_url_path: "/api/payments/webhook",
  };

  const stripeFlows = {
    boost: isStripeConfigured("boost", env),
    ads: isStripeConfigured("ads", env),
    workspace: isStripeConfigured("workspace", env),
  };
  const stripe = {
    // Full parity = all three flows (Boost, Ads, Workspace services).
    // Partial setups are reported per-flow below instead of being
    // hidden behind one boolean.
    configured: stripeFlows.boost && stripeFlows.ads && stripeFlows.workspace,
    flows: stripeFlows,
    mode: stripeMode(env.STRIPE_SECRET_KEY),
    secret_key_set: Boolean(env.STRIPE_SECRET_KEY),
    publishable_key_set: Boolean(env.STRIPE_PUBLISHABLE_KEY),
    // Stripe signs per endpoint: Boost, Ads and Workspace each need
    // their own secret (STRIPE_WEBHOOK_SECRET alone satisfies all three
    // fields as a fallback, which is only correct for a single
    // registered endpoint, e.g. `stripe listen` locally).
    boost_webhook_secret_set: Boolean(stripeWebhookSecret("boost", env)),
    ads_webhook_secret_set: Boolean(stripeWebhookSecret("ads", env)),
    workspace_webhook_secret_set: Boolean(stripeWebhookSecret("workspace", env)),
    per_endpoint_secrets_set: Boolean(
      env.STRIPE_BOOST_WEBHOOK_SECRET &&
        env.STRIPE_ADS_WEBHOOK_SECRET &&
        env.STRIPE_WORKSPACE_WEBHOOK_SECRET,
    ),
    webhook_url_paths: [
      "/api/boost/stripe/webhook",
      "/api/ads/stripe/webhook",
      "/api/payments/stripe/webhook",
    ],
  };

  return {
    // "ok" when at least one provider can take a payment end to end
    // (checkout + webhook). Neither configured is a valid free/pre-launch
    // state, reported as unconfigured rather than an error.
    status:
      (flutterwave.configured && flutterwave.webhook_hash_set) ||
      stripeFlows.boost ||
      stripeFlows.ads ||
      stripeFlows.workspace
        ? "ok"
        : "unconfigured",
    flutterwave,
    stripe,
  };
}
