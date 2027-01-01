/**
 * Payment-provider configuration summary for the admin health endpoint
 * and the public Promotions/Boost/Ads payment-status responses.
 * Pure env inspection: reports only booleans, test/live mode and the
 * NAMES of missing variables — never key values. Alias-aware (FLW_* and
 * FLUTTERWAVE_* are both accepted by the payment services, so health must
 * not report "unconfigured" for a working FLUTTERWAVE_*-only setup), and
 * blank values count as missing: a variable created empty in the Render
 * dashboard must not shadow a filled alias or look "set".
 */
import {
  firstEnvValue,
  flutterwaveWebhookHashFromEnv,
} from "../features/payments/money.logic";
import {
  isStripeConfigured,
  type StripeWebhookKind,
} from "../features/boost/stripe.service";

export type PaymentMode = "test" | "live" | "unknown" | "unconfigured";

function flutterwaveMode(secretKey: string | undefined): PaymentMode {
  if (!secretKey) return "unconfigured";
  if (secretKey.includes("_TEST")) return "test";
  if (secretKey.startsWith("FLWSECK")) return "live";
  return "unknown";
}

function flutterwavePublicMode(publicKey: string | undefined): PaymentMode {
  if (!publicKey) return "unconfigured";
  if (publicKey.includes("_TEST")) return "test";
  if (publicKey.startsWith("FLWPUBK")) return "live";
  return "unknown";
}

function stripeMode(secretKey: string | undefined): PaymentMode {
  if (!secretKey) return "unconfigured";
  if (secretKey.startsWith("sk_test_") || secretKey.startsWith("rk_test_")) return "test";
  if (secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_")) return "live";
  return "unknown";
}

function stripePublishableMode(key: string | undefined): PaymentMode {
  if (!key) return "unconfigured";
  if (key.startsWith("pk_test_")) return "test";
  if (key.startsWith("pk_live_")) return "live";
  return "unknown";
}

const STRIPE_FLOW_WEBHOOK_ENV: Record<StripeWebhookKind, string> = {
  boost: "STRIPE_BOOST_WEBHOOK_SECRET",
  ads: "STRIPE_ADS_WEBHOOK_SECRET",
  workspace: "STRIPE_WORKSPACE_WEBHOOK_SECRET",
};

/** Per-endpoint secret, generic fallback — mirrors stripeWebhookSecret(). */
function stripeWebhookSecret(
  kind: StripeWebhookKind,
  env: NodeJS.ProcessEnv,
): string | undefined {
  return firstEnvValue(env, [STRIPE_FLOW_WEBHOOK_ENV[kind], "STRIPE_WEBHOOK_SECRET"]);
}

export function paymentHealth(env: NodeJS.ProcessEnv = process.env) {
  const flwPublic = firstEnvValue(env, ["FLW_PUBLIC_KEY", "FLUTTERWAVE_PUBLIC_KEY"]);
  const flwSecret = firstEnvValue(env, ["FLW_SECRET_KEY", "FLUTTERWAVE_SECRET_KEY"]);
  const flwEncryption = firstEnvValue(env, ["FLW_ENCRYPTION_KEY", "FLUTTERWAVE_ENCRYPTION_KEY"]);
  const flwWebhookHash = flutterwaveWebhookHashFromEnv(env);
  const flwMode = flutterwaveMode(flwSecret);
  const flwPublicMode = flutterwavePublicMode(flwPublic);
  // Boost/Ads checkout needs public + secret + webhook hash. Workspace
  // service checkout additionally requires the encryption key (the
  // payments service refuses to initiate without it).
  const flwCheckoutMissing = [
    ...(!flwPublic ? ["FLW_PUBLIC_KEY"] : []),
    ...(!flwSecret ? ["FLW_SECRET_KEY"] : []),
    ...(!flwWebhookHash ? ["FLW_WEBHOOK_SECRET"] : []),
  ];
  const flwWorkspaceMissing = [
    ...flwCheckoutMissing,
    ...(!flwEncryption ? ["FLW_ENCRYPTION_KEY"] : []),
  ];
  const flutterwave = {
    configured: Boolean(flwPublic && flwSecret && flwEncryption),
    checkout_ready: flwCheckoutMissing.length === 0,
    workspace_ready: flwWorkspaceMissing.length === 0,
    mode: flwMode,
    public_key_set: Boolean(flwPublic),
    secret_key_set: Boolean(flwSecret),
    encryption_key_set: Boolean(flwEncryption),
    // Without the dashboard secret hash every webhook is rejected, so
    // fulfilment would depend on the buyer returning to the site.
    webhook_hash_set: Boolean(flwWebhookHash),
    webhook_url_path: "/api/payments/webhook",
    webhook_env: "FLW_WEBHOOK_SECRET",
    // Canonical names to add; the FLUTTERWAVE_* aliases are also accepted.
    missing_env: flwWorkspaceMissing,
    checkout_missing_env: flwCheckoutMissing,
    workspace_missing_env: flwWorkspaceMissing,
    accepted_aliases: [
      "FLUTTERWAVE_PUBLIC_KEY",
      "FLUTTERWAVE_SECRET_KEY",
      "FLUTTERWAVE_ENCRYPTION_KEY",
      "FLUTTERWAVE_WEBHOOK_HASH / FLW_WEBHOOK_HASH / FLUTTERWAVE_WEBHOOK_SECRET (webhook hash)",
    ],
    warnings: [
      ...(flwMode !== "unconfigured" && flwPublicMode !== "unconfigured" &&
      flwMode !== "unknown" && flwPublicMode !== "unknown" && flwMode !== flwPublicMode
        ? [`Flutterwave public key looks ${flwPublicMode} but the secret key looks ${flwMode} — use keys from the same mode.`]
        : []),
    ],
  };

  const stripeFlows = {
    boost: isStripeConfigured("boost", env),
    ads: isStripeConfigured("ads", env),
    workspace: isStripeConfigured("workspace", env),
  };
  const stripeSecret = firstEnvValue(env, ["STRIPE_SECRET_KEY"]);
  const stripePublishable = firstEnvValue(env, ["STRIPE_PUBLISHABLE_KEY"]);
  const stripeSecretMode = stripeMode(stripeSecret);
  const stripePubMode = stripePublishableMode(stripePublishable);
  const flowMissing = (kind: StripeWebhookKind): string[] => [
    ...(!stripeSecret ? ["STRIPE_SECRET_KEY"] : []),
    ...(!stripePublishable ? ["STRIPE_PUBLISHABLE_KEY"] : []),
    ...(!stripeWebhookSecret(kind, env) ? [STRIPE_FLOW_WEBHOOK_ENV[kind]] : []),
  ];
  const stripe = {
    // Full parity = all three flows (Boost, Ads, Workspace services).
    // Partial setups are reported per-flow below instead of being
    // hidden behind one boolean.
    configured: stripeFlows.boost && stripeFlows.ads && stripeFlows.workspace,
    flows: stripeFlows,
    mode: stripeSecretMode,
    secret_key_set: Boolean(stripeSecret),
    publishable_key_set: Boolean(stripePublishable),
    // Stripe signs per endpoint: Boost, Ads and Workspace each need
    // their own secret (STRIPE_WEBHOOK_SECRET alone satisfies all three
    // fields as a fallback, which is only correct for a single
    // registered endpoint, e.g. `stripe listen` locally).
    boost_webhook_secret_set: Boolean(stripeWebhookSecret("boost", env)),
    ads_webhook_secret_set: Boolean(stripeWebhookSecret("ads", env)),
    workspace_webhook_secret_set: Boolean(stripeWebhookSecret("workspace", env)),
    per_endpoint_secrets_set: Boolean(
      firstEnvValue(env, ["STRIPE_BOOST_WEBHOOK_SECRET"]) &&
        firstEnvValue(env, ["STRIPE_ADS_WEBHOOK_SECRET"]) &&
        firstEnvValue(env, ["STRIPE_WORKSPACE_WEBHOOK_SECRET"]),
    ),
    generic_webhook_secret_set: Boolean(firstEnvValue(env, ["STRIPE_WEBHOOK_SECRET"])),
    webhook_url_paths: [
      "/api/boost/stripe/webhook",
      "/api/ads/stripe/webhook",
      "/api/payments/stripe/webhook",
    ],
    webhook_env: [
      "STRIPE_BOOST_WEBHOOK_SECRET",
      "STRIPE_ADS_WEBHOOK_SECRET",
      "STRIPE_WORKSPACE_WEBHOOK_SECRET",
    ],
    // Everything still needed for all three flows. With only the generic
    // STRIPE_WEBHOOK_SECRET set the flows report ready, but the three
    // per-endpoint secrets are still listed: one generic secret can only
    // verify one registered endpoint's deliveries.
    missing_env: [
      ...(!stripeSecret ? ["STRIPE_SECRET_KEY"] : []),
      ...(!stripePublishable ? ["STRIPE_PUBLISHABLE_KEY"] : []),
      ...(Object.keys(STRIPE_FLOW_WEBHOOK_ENV) as StripeWebhookKind[])
        .filter((kind) => !firstEnvValue(env, [STRIPE_FLOW_WEBHOOK_ENV[kind]]))
        .map((kind) => STRIPE_FLOW_WEBHOOK_ENV[kind]),
    ],
    flow_missing_env: {
      boost: flowMissing("boost"),
      ads: flowMissing("ads"),
      workspace: flowMissing("workspace"),
    },
    warnings: [
      ...(stripeSecretMode !== "unconfigured" && stripePubMode !== "unconfigured" &&
      stripeSecretMode !== "unknown" && stripePubMode !== "unknown" &&
      stripeSecretMode !== stripePubMode
        ? [`Stripe publishable key is ${stripePubMode} but the secret key is ${stripeSecretMode} — use keys from the same mode.`]
        : []),
      ...(firstEnvValue(env, ["STRIPE_WEBHOOK_SECRET"]) &&
      !firstEnvValue(env, ["STRIPE_BOOST_WEBHOOK_SECRET"])
        ? ["Only the generic STRIPE_WEBHOOK_SECRET is set. It can verify just one Stripe endpoint; add STRIPE_BOOST_WEBHOOK_SECRET, STRIPE_ADS_WEBHOOK_SECRET and STRIPE_WORKSPACE_WEBHOOK_SECRET from each endpoint's own signing secret."]
        : []),
    ],
  };

  return {
    // "ok" when at least one provider can take a payment end to end
    // (checkout + webhook). Neither configured is a valid free/pre-launch
    // state, reported as unconfigured rather than an error.
    status:
      flutterwave.checkout_ready ||
      stripeFlows.boost ||
      stripeFlows.ads ||
      stripeFlows.workspace
        ? "ok"
        : "unconfigured",
    flutterwave,
    stripe,
    setup: {
      where:
        "Render dashboard → quillhive-api (the API web service) → Environment → Add Environment Variable, then redeploy/restart the API. Do not put secret keys on the Cloudflare Pages web service — the browser never needs them.",
      test_mode:
        "Set up test mode first: Flutterwave dashboard Test mode keys contain _TEST; Stripe test keys start sk_test_/pk_test_. Webhook signing secrets are also per-mode, so register the webhook endpoints in the same mode and copy each endpoint's secret. Test purchases move no real money. Only swap in live keys (no _TEST, sk_live_/pk_live_) plus live webhook secrets after a full test purchase succeeds.",
      flutterwave_webhook:
        "Flutterwave dashboard → Settings → Webhooks: one URL, <API origin>/api/payments/webhook, with a secret hash you invent; put that same hash in FLW_WEBHOOK_SECRET and enable retries.",
      stripe_webhooks:
        "Stripe dashboard → Webhooks: three endpoints — <API origin>/api/boost/stripe/webhook (STRIPE_BOOST_WEBHOOK_SECRET), <API origin>/api/ads/stripe/webhook (STRIPE_ADS_WEBHOOK_SECRET), <API origin>/api/payments/stripe/webhook (STRIPE_WORKSPACE_WEBHOOK_SECRET) — event checkout.session.completed on each.",
    },
  };
}

/**
 * Public (non-admin) payment status for one checkout flow: whether each
 * provider can actually take a payment, and in which mode. No variable
 * names or values — those belong to the admin health endpoint.
 */
export function publicPaymentStatus(
  flow: StripeWebhookKind,
  env: NodeJS.ProcessEnv = process.env,
) {
  const health = paymentHealth(env);
  return {
    flutterwave: health.flutterwave.checkout_ready,
    stripe: health.stripe.flows[flow],
    modes: {
      flutterwave: health.flutterwave.mode,
      stripe: health.stripe.mode,
    },
    anyConfigured: health.flutterwave.checkout_ready || health.stripe.flows[flow],
  };
}
