/**
 * Payment-provider configuration summary for the admin health endpoint
 * and the public Promotions/Boost/Ads payment-status responses.
 * Pure env inspection: reports only booleans, test/live mode and the
 * NAMES of missing variables, never key values. Alias-aware (FLW_* and
 * FLUTTERWAVE_* are both accepted by the payment services, so health must
 * not report "unconfigured" for a working FLUTTERWAVE_*-only setup), and
 * blank values count as missing: a variable created empty in the Render
 * dashboard must not shadow a filled alias or look "set".
 */
import {
  firstEnvEntry,
  firstEnvValue,
  flutterwaveDiagnostics,
  type FlutterwaveConfigProblem,
} from "../features/payments/money.logic";
import {
  isStripeConfigured,
  type StripeWebhookKind,
} from "../features/boost/stripe.service";

export type PaymentMode = "test" | "live" | "unknown" | "unconfigured";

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

/** Per-endpoint secret, generic fallback, mirrors stripeWebhookSecret(). */
function stripeWebhookSecret(
  kind: StripeWebhookKind,
  env: NodeJS.ProcessEnv,
): string | undefined {
  return firstEnvValue(env, [STRIPE_FLOW_WEBHOOK_ENV[kind], "STRIPE_WEBHOOK_SECRET"]);
}


interface UrlDiagnostic {
  source: string | null;
  origin: string | null;
  problems: FlutterwaveConfigProblem[];
}

/**
 * APP_URL / API_URL checks. Origins are not secret, so the parsed
 * origin is reported; raw values (which could contain credentials)
 * never are. Boost/Ad checkout is inline with a JavaScript callback,
 * so APP_URL does not gate it; Workspace/Stripe return URLs and the
 * webhook URL registered in the Flutterwave dashboard do depend on
 * these being the real public origins.
 */
function urlDiagnostic(
  env: NodeJS.ProcessEnv,
  names: string[],
  label: string,
  missingMessage: string,
): UrlDiagnostic {
  const entry = firstEnvEntry(env, names);
  const problems: FlutterwaveConfigProblem[] = [];
  const code = label.toLowerCase().replace(/[^a-z]+/g, "_");
  if (!entry) {
    problems.push({
      code: `${code}_missing`, severity: "warning", env: names,
      message: missingMessage,
    });
    return { source: null, origin: null, problems };
  }
  let url: URL;
  try {
    url = new URL(entry.value);
  } catch {
    problems.push({
      code: `${code}_invalid`, severity: "warning", env: [entry.name],
      message: `${entry.name} is set but is not a valid URL. Set it to the full public origin, for example https://quillhive.pages.dev with no path.`,
      params: { envName: entry.name },
    });
    return { source: entry.name, origin: null, problems };
  }
  const production = env.NODE_ENV === "production";
  if (url.username || url.password) {
    problems.push({
      code: `${code}_has_credentials`, severity: "warning", env: [entry.name],
      message: `${entry.name} contains a username or password. Remove them, it must be a plain public origin.`,
      params: { envName: entry.name },
    });
  }
  if (production && url.protocol !== "https:") {
    problems.push({
      code: `${code}_not_https`, severity: "warning", env: [entry.name],
      message: `${entry.name} is not https in production. Payment return and webhook URLs must use the https public origin.`,
      params: { envName: entry.name },
    });
  }
  if (production && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
    problems.push({
      code: `${code}_localhost`, severity: "warning", env: [entry.name],
      message: `${entry.name} points at localhost in production, so payment return links would send buyers to their own device. Set it to the real public origin.`,
      params: { envName: entry.name },
    });
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    problems.push({
      code: `${code}_has_path`, severity: "warning", env: [entry.name],
      message: `${entry.name} includes a path or query. Set it to the origin only, with no path.`,
      params: { envName: entry.name },
    });
  }
  return { source: entry.name, origin: url.origin, problems };
}

export function paymentHealth(env: NodeJS.ProcessEnv = process.env) {
  const diag = flutterwaveDiagnostics(env);
  const appUrlDiag = urlDiagnostic(
    env,
    ["APP_URL", "PUBLIC_APP_URL", "FRONTEND_URL"],
    "APP_URL",
    "APP_URL is not set on the API service. Boost and Ad inline checkout still works, but Workspace and Stripe payment return links fall back to https://quillhive.pages.dev. Set APP_URL to the public web origin.",
  );
  const apiUrlDiag = urlDiagnostic(
    env,
    ["API_URL"],
    "API_URL",
    "API_URL is not set on the API service, so the exact Flutterwave webhook URL cannot be shown here. Set API_URL to the public API origin, then register API_URL plus /api/payments/webhook in Flutterwave dashboard Settings, Webhooks.",
  );
  const urlProblems = [...appUrlDiag.problems, ...apiUrlDiag.problems];
  // Legacy APP_URL aliases pointing somewhere else: different code
  // paths prefer different names, so disagreement breaks returns.
  const aliasOrigins = ["PUBLIC_APP_URL", "FRONTEND_URL"]
    .map((name) => ({ name, value: env[name]?.trim() }))
    .filter((a) => a.value)
    .map((a) => {
      try { return { name: a.name, origin: new URL(a.value!).origin }; }
      catch { return { name: a.name, origin: null }; }
    })
    .filter((a) => a.origin && appUrlDiag.origin && a.origin !== appUrlDiag.origin);
  if (aliasOrigins.length > 0) {
    urlProblems.push({
      code: "app_url_alias_mismatch", severity: "warning",
      env: aliasOrigins.map((a) => a.name),
      message: `${aliasOrigins.map((a) => a.name).join(", ")} point${aliasOrigins.length === 1 ? "s" : ""} at a different origin than APP_URL. Set them to the same value as APP_URL or delete them, payment return links read these names in different orders.`,
      params: { envNames: aliasOrigins.map((a) => a.name).join(", ") },
    });
  }
  const problems = [...diag.problems, ...urlProblems];
  const flutterwave = {
    configured: Boolean(
      diag.sources.publicKey && diag.sources.secretKey && diag.sources.encryptionKey,
    ),
    checkout_ready: diag.checkoutReady,
    workspace_ready: diag.workspaceReady,
    mode: diag.mode,
    public_mode: diag.publicMode,
    public_key_set: Boolean(diag.sources.publicKey),
    secret_key_set: Boolean(diag.sources.secretKey),
    encryption_key_set: Boolean(diag.sources.encryptionKey),
    // Without the dashboard secret hash every webhook is rejected, so
    // fulfilment would depend on the buyer returning to the site.
    webhook_hash_set: Boolean(diag.sources.webhookHash),
    webhook_url_path: "/api/payments/webhook",
    webhook_url: apiUrlDiag.origin ? `${apiUrlDiag.origin}/api/payments/webhook` : null,
    webhook_env: "FLW_WEBHOOK_SECRET",
    // Canonical names to add; the FLUTTERWAVE_* aliases are also accepted.
    missing_env: diag.workspaceMissingEnv,
    checkout_missing_env: diag.checkoutMissingEnv,
    workspace_missing_env: diag.workspaceMissingEnv,
    accepted_aliases: [
      "FLUTTERWAVE_PUBLIC_KEY",
      "FLUTTERWAVE_SECRET_KEY",
      "FLUTTERWAVE_ENCRYPTION_KEY",
      "FLUTTERWAVE_WEBHOOK_HASH / FLW_WEBHOOK_HASH / FLUTTERWAVE_WEBHOOK_SECRET (webhook hash)",
    ],
    // Which name supplied each value, and which set names are ignored.
    sources: diag.sources,
    shadowed_env: diag.shadowedEnv,
    precedence:
      "First non-blank wins: FLW_PUBLIC_KEY over FLUTTERWAVE_PUBLIC_KEY, FLW_SECRET_KEY over FLUTTERWAVE_SECRET_KEY, FLW_ENCRYPTION_KEY over FLUTTERWAVE_ENCRYPTION_KEY, FLW_WEBHOOK_SECRET over FLUTTERWAVE_WEBHOOK_HASH, FLW_WEBHOOK_HASH and FLUTTERWAVE_WEBHOOK_SECRET. Blank variables count as missing and never shadow a filled alias.",
    app_url: { source: appUrlDiag.source, origin: appUrlDiag.origin },
    api_url: { source: apiUrlDiag.source, origin: apiUrlDiag.origin },
    problems,
    warnings: problems.map((p) => p.message),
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
        ? [`Stripe publishable key is ${stripePubMode} but the secret key is ${stripeSecretMode}, use keys from the same mode.`]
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
        "Render dashboard → quillhive-api (the API web service) → Environment → Add Environment Variable, then redeploy/restart the API. Do not put secret keys on the Cloudflare Pages web service, the browser never needs them.",
      test_mode:
        "Set up test mode first: Flutterwave dashboard Test mode keys contain _TEST; Stripe test keys start sk_test_/pk_test_. Webhook signing secrets are also per-mode, so register the webhook endpoints in the same mode and copy each endpoint's secret. Test purchases move no real money. Only swap in live keys (no _TEST, sk_live_/pk_live_) plus live webhook secrets after a full test purchase succeeds.",
      flutterwave_webhook:
        "Flutterwave dashboard → Settings → Webhooks: one URL, <API origin>/api/payments/webhook, with a secret hash you invent; put that same hash in FLW_WEBHOOK_SECRET and enable retries. The secret hash is not one of the three API keys, adding only Public, Secret and Encryption keys leaves checkout disabled.",
      flutterwave_env:
        "Set on the Render API service, then redeploy: FLW_PUBLIC_KEY, FLW_SECRET_KEY, FLW_ENCRYPTION_KEY, FLW_WEBHOOK_SECRET, APP_URL (public web origin) and API_URL (public API origin). FLUTTERWAVE_PUBLIC_KEY, FLUTTERWAVE_SECRET_KEY and FLUTTERWAVE_ENCRYPTION_KEY are accepted aliases, but the FLW_ name wins when both are set.",
      stripe_webhooks:
        "Stripe dashboard → Webhooks: three endpoints, <API origin>/api/boost/stripe/webhook (STRIPE_BOOST_WEBHOOK_SECRET), <API origin>/api/ads/stripe/webhook (STRIPE_ADS_WEBHOOK_SECRET), <API origin>/api/payments/stripe/webhook (STRIPE_WORKSPACE_WEBHOOK_SECRET), event checkout.session.completed on each.",
    },
  };
}

/**
 * Public (non-admin) payment status for one checkout flow: whether each
 * provider can actually take a payment, in which mode, and the exact
 * Flutterwave configuration problems (env names and key prefixes only,
 * never values) so Promotions can say what is wrong instead of a bare
 * "not set up".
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
    // Exact diagnosis for the Promotions status card: problem codes,
    // human messages and missing env NAMES. Never values.
    diagnostics: {
      flutterwave: {
        problems: health.flutterwave.problems,
        missingEnv: health.flutterwave.checkout_missing_env,
        sources: health.flutterwave.sources,
        shadowedEnv: health.flutterwave.shadowed_env,
      },
    },
  };
}
