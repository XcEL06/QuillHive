import { describe, expect, it } from "vitest";
import { flutterwaveWebhookTarget } from "../features/payments/money.logic";
import {
  constructStripeEvent,
  isStripeConfigured,
  stripeWebhookSecret,
} from "../features/boost/stripe.service";
import { createHmac } from "node:crypto";
import { paymentHealth, publicPaymentStatus } from "../lib/paymentHealth";
import {
  flutterwaveCheckoutConfigured,
  flutterwaveDiagnostics,
  flutterwaveNotConfiguredMessage,
  flutterwavePublicKeyFromEnv,
} from "../features/payments/money.logic";
import {
  asFlutterwaveError,
  flutterwaveErrorResponse,
  flutterwaveHttpError,
} from "../features/payments/flutterwaveError";

describe("flutterwaveWebhookTarget (single dashboard URL routing)", () => {
  it("routes each checkout prefix to its flow", () => {
    expect(flutterwaveWebhookTarget("QH-SVC-7-abc")).toBe("service");
    expect(flutterwaveWebhookTarget("qh-boost-7-9-abc")).toBe("boost");
    expect(flutterwaveWebhookTarget("qh-ad-7-3-abc")).toBe("ads");
  });
  it("ignores unknown or missing refs instead of guessing", () => {
    expect(flutterwaveWebhookTarget(undefined)).toBe("unknown");
    expect(flutterwaveWebhookTarget("")).toBe("unknown");
    expect(flutterwaveWebhookTarget("someone-elses-ref")).toBe("unknown");
    // Prefix must anchor at the start, not merely appear inside the ref.
    expect(flutterwaveWebhookTarget("x-qh-boost-1")).toBe("unknown");
  });
});

describe("Stripe per-endpoint webhook secrets", () => {
  const base = {
    STRIPE_SECRET_KEY: "sk_test_x",
    STRIPE_PUBLISHABLE_KEY: "pk_test_x",
  } as NodeJS.ProcessEnv;

  it("prefers the endpoint-specific secret over the generic fallback", () => {
    const env = {
      ...base,
      STRIPE_WEBHOOK_SECRET: "whsec_generic",
      STRIPE_BOOST_WEBHOOK_SECRET: "whsec_boost",
      STRIPE_ADS_WEBHOOK_SECRET: "whsec_ads",
    } as NodeJS.ProcessEnv;
    expect(stripeWebhookSecret("boost", env)).toBe("whsec_boost");
    expect(stripeWebhookSecret("ads", env)).toBe("whsec_ads");
    expect(isStripeConfigured("boost", env)).toBe(true);
    expect(isStripeConfigured("ads", env)).toBe(true);
  });

  it("falls back to the generic secret for a single-endpoint setup", () => {
    const env = { ...base, STRIPE_WEBHOOK_SECRET: "whsec_generic" } as NodeJS.ProcessEnv;
    expect(stripeWebhookSecret("boost", env)).toBe("whsec_generic");
    expect(stripeWebhookSecret("ads", env)).toBe("whsec_generic");
  });

  it("one endpoint configured does not claim the other is", () => {
    const env = {
      ...base,
      STRIPE_BOOST_WEBHOOK_SECRET: "whsec_boost",
    } as NodeJS.ProcessEnv;
    expect(isStripeConfigured("boost", env)).toBe(true);
    expect(isStripeConfigured("ads", env)).toBe(false);
  });
});

describe("paymentHealth", () => {
  it("reports unconfigured with no env and leaks no values", () => {
    const health = paymentHealth({} as NodeJS.ProcessEnv);
    expect(health.status).toBe("unconfigured");
    expect(health.flutterwave.mode).toBe("unconfigured");
    expect(health.stripe.mode).toBe("unconfigured");
  });

  it("accepts FLUTTERWAVE_* aliases and reports test mode", () => {
    const health = paymentHealth({
      FLUTTERWAVE_PUBLIC_KEY: "FLWPUBK_TEST-x",
      FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-x",
      FLUTTERWAVE_ENCRYPTION_KEY: "enc",
      FLW_WEBHOOK_SECRET: "hash",
    } as NodeJS.ProcessEnv);
    expect(health.status).toBe("ok");
    expect(health.flutterwave.configured).toBe(true);
    expect(health.flutterwave.mode).toBe("test");
    expect(health.flutterwave.webhook_hash_set).toBe(true);
    expect(JSON.stringify(health)).not.toContain("FLWSECK");
  });

  it("checkout keys without a webhook hash are not 'ok'", () => {
    const health = paymentHealth({
      FLW_PUBLIC_KEY: "FLWPUBK-x",
      FLW_SECRET_KEY: "FLWSECK-x",
      FLW_ENCRYPTION_KEY: "enc",
    } as NodeJS.ProcessEnv);
    expect(health.flutterwave.configured).toBe(true);
    expect(health.flutterwave.mode).toBe("live");
    expect(health.status).toBe("unconfigured");
  });

  it("reports Stripe live mode and per-endpoint secret state", () => {
    const health = paymentHealth({
      STRIPE_SECRET_KEY: "sk_live_x",
      STRIPE_PUBLISHABLE_KEY: "pk_live_x",
      STRIPE_BOOST_WEBHOOK_SECRET: "whsec_b",
      STRIPE_ADS_WEBHOOK_SECRET: "whsec_a",
      STRIPE_WORKSPACE_WEBHOOK_SECRET: "whsec_workspace",
    } as NodeJS.ProcessEnv);
    expect(health.status).toBe("ok");
    expect(health.stripe.mode).toBe("live");
    expect(health.stripe.configured).toBe(true);
    expect(health.stripe.flows).toEqual({ boost: true, ads: true, workspace: true });
    expect(health.stripe.per_endpoint_secrets_set).toBe(true);
    expect(JSON.stringify(health)).not.toContain("whsec_");
  });
});

describe("paymentHealth missing-variable guidance", () => {
  it("lists exact missing names and where to set them, with no values", () => {
    const health = paymentHealth({} as NodeJS.ProcessEnv);
    expect(health.flutterwave.missing_env).toEqual([
      "FLW_PUBLIC_KEY",
      "FLW_SECRET_KEY",
      "FLW_WEBHOOK_SECRET",
      "FLW_ENCRYPTION_KEY",
    ]);
    expect(health.flutterwave.checkout_missing_env).toEqual([
      "FLW_PUBLIC_KEY",
      "FLW_SECRET_KEY",
      "FLW_WEBHOOK_SECRET",
    ]);
    expect(health.stripe.missing_env).toEqual([
      "STRIPE_SECRET_KEY",
      "STRIPE_PUBLISHABLE_KEY",
      "STRIPE_BOOST_WEBHOOK_SECRET",
      "STRIPE_ADS_WEBHOOK_SECRET",
      "STRIPE_WORKSPACE_WEBHOOK_SECRET",
    ]);
    expect(health.stripe.flow_missing_env.boost).toContain("STRIPE_BOOST_WEBHOOK_SECRET");
    expect(health.setup.where).toContain("Render dashboard");
    expect(health.setup.where).toContain("Environment");
    expect(health.setup.test_mode).toContain("sk_test_");
    expect(health.setup.flutterwave_webhook).toContain("/api/payments/webhook");
    expect(health.setup.stripe_webhooks).toContain("STRIPE_WORKSPACE_WEBHOOK_SECRET");
  });

  it("blank variables count as missing and do not shadow filled aliases", () => {
    const env = {
      FLW_PUBLIC_KEY: "",
      FLUTTERWAVE_PUBLIC_KEY: "FLWPUBK_TEST-x",
      FLW_SECRET_KEY: "   ",
      FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-x",
      FLW_WEBHOOK_SECRET: "",
      FLUTTERWAVE_WEBHOOK_HASH: "hash",
      STRIPE_SECRET_KEY: "",
      STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      STRIPE_BOOST_WEBHOOK_SECRET: "",
      STRIPE_WEBHOOK_SECRET: "whsec_generic",
    } as NodeJS.ProcessEnv;
    const health = paymentHealth(env);
    expect(health.flutterwave.checkout_ready).toBe(true);
    expect(health.flutterwave.checkout_missing_env).toEqual([]);
    expect(flutterwaveCheckoutConfigured(env)).toBe(true);
    // Blank secret = Stripe not configured; blank specific webhook falls
    // back to the generic secret instead of shadowing it.
    expect(health.stripe.secret_key_set).toBe(false);
    expect(health.stripe.flows.boost).toBe(false);
    expect(stripeWebhookSecret("boost", env)).toBe("whsec_generic");
    expect(health.stripe.flow_missing_env.boost).toEqual(["STRIPE_SECRET_KEY"]);
  });

  it("warns on test/live key mismatch and generic-only Stripe webhook", () => {
    const health = paymentHealth({
      FLW_PUBLIC_KEY: "FLWPUBK_TEST-x",
      FLW_SECRET_KEY: "FLWSECK-x",
      STRIPE_SECRET_KEY: "sk_live_x",
      STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      STRIPE_WEBHOOK_SECRET: "whsec_generic",
    } as NodeJS.ProcessEnv);
    expect(health.flutterwave.warnings.join(" ")).toContain("same mode");
    expect(health.stripe.warnings.join(" ")).toContain("same mode");
    expect(health.stripe.warnings.join(" ")).toContain("STRIPE_BOOST_WEBHOOK_SECRET");
    // Generic secret makes flows ready but per-endpoint names stay listed.
    expect(health.stripe.flows.boost).toBe(true);
    expect(health.stripe.missing_env).toContain("STRIPE_ADS_WEBHOOK_SECRET");
  });

  it("public status exposes readiness, mode and exact problems, never values", () => {
    const status = publicPaymentStatus("boost", {
      FLW_PUBLIC_KEY: "FLWPUBK_TEST-fakefake",
      FLW_SECRET_KEY: "FLWSECK_TEST-fakefake",
      FLW_WEBHOOK_SECRET: "hashhash",
      APP_URL: "https://quillhive.pages.dev",
      API_URL: "https://api.example.test",
    } as NodeJS.ProcessEnv);
    expect(status.flutterwave).toBe(true);
    expect(status.stripe).toBe(false);
    expect(status.modes).toEqual({ flutterwave: "test", stripe: "unconfigured" });
    expect(status.anyConfigured).toBe(true);
    expect(status.diagnostics.flutterwave.missingEnv).toEqual([]);
    expect(status.diagnostics.flutterwave.sources.publicKey).toBe("FLW_PUBLIC_KEY");
    expect(JSON.stringify(status)).not.toContain("fakefake");
    expect(JSON.stringify(status)).not.toContain("hashhash");
  });
});

describe("flutterwaveDiagnostics (exact missing or wrong config)", () => {
  const live = {
    FLW_PUBLIC_KEY: "FLWPUBK-fakefake",
    FLW_SECRET_KEY: "FLWSECK-fakefake",
    FLW_ENCRYPTION_KEY: "123456789012345678901234",
    FLW_WEBHOOK_SECRET: "long-random-hash",
  };

  it("keys without the webhook hash name FLW_WEBHOOK_SECRET as the blocker", () => {
    const { FLW_WEBHOOK_SECRET: _omit, ...noWebhook } = live;
    const diag = flutterwaveDiagnostics(noWebhook);
    expect(diag.checkoutReady).toBe(false);
    expect(diag.checkoutMissingEnv).toEqual(["FLW_WEBHOOK_SECRET"]);
    const problem = diag.problems.find((p) => p.code === "webhook_secret_missing");
    expect(problem?.severity).toBe("blocking");
    expect(problem?.message).toContain("not one of the dashboard API keys");
    expect(flutterwaveNotConfiguredMessage(noWebhook)).toContain("FLW_WEBHOOK_SECRET");
    expect(flutterwaveNotConfiguredMessage(noWebhook)).toContain("not been charged");
  });

  it("test public with live secret (and reverse) is a blocking mismatch", () => {
    const diag = flutterwaveDiagnostics({
      ...live,
      FLW_PUBLIC_KEY: "FLWPUBK_TEST-fakefake",
    });
    expect(diag.checkoutReady).toBe(false);
    expect(diag.publicMode).toBe("test");
    expect(diag.mode).toBe("live");
    const problem = diag.problems.find((p) => p.code === "key_mode_mismatch");
    expect(problem?.params).toEqual({ publicMode: "test", secretMode: "live" });
    expect(flutterwaveCheckoutConfigured({ ...live, FLW_SECRET_KEY: "FLWSECK_TEST-fake" })).toBe(false);
  });

  it("swapped public and secret keys are named as swapped", () => {
    const diag = flutterwaveDiagnostics({
      ...live,
      FLW_PUBLIC_KEY: "FLWSECK-fakefake",
      FLW_SECRET_KEY: "FLWPUBK-fakefake",
    });
    expect(diag.checkoutReady).toBe(false);
    expect(diag.problems.map((p) => p.code)).toContain("public_key_swapped");
    expect(diag.problems.map((p) => p.code)).toContain("secret_key_swapped");
    expect(JSON.stringify(diag)).not.toContain("fakefake");
  });

  it("unrecognisable key format blocks checkout and says the expected prefix", () => {
    const diag = flutterwaveDiagnostics({ ...live, FLW_SECRET_KEY: "not-a-key" });
    expect(diag.checkoutReady).toBe(false);
    const problem = diag.problems.find((p) => p.code === "secret_key_format");
    expect(problem?.message).toContain("FLWSECK_TEST-");
    expect(problem?.message).not.toContain("not-a-key");
  });

  it("aliases work, FLW_ wins, and a set-but-ignored alias is reported", () => {
    const diag = flutterwaveDiagnostics({
      FLUTTERWAVE_PUBLIC_KEY: "FLWPUBK_TEST-fakefake",
      FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-fakefake",
      FLUTTERWAVE_WEBHOOK_HASH: "long-random-hash",
    });
    expect(diag.checkoutReady).toBe(true);
    expect(diag.sources.publicKey).toBe("FLUTTERWAVE_PUBLIC_KEY");
    expect(diag.sources.webhookHash).toBe("FLUTTERWAVE_WEBHOOK_HASH");

    const shadowed = flutterwaveDiagnostics({
      ...live,
      FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-oldvalue",
      FLUTTERWAVE_WEBHOOK_HASH: "oldvalue-hash",
    });
    expect(shadowed.sources.secretKey).toBe("FLW_SECRET_KEY");
    expect(shadowed.sources.webhookHash).toBe("FLW_WEBHOOK_SECRET");
    expect(shadowed.shadowedEnv).toContain("FLUTTERWAVE_SECRET_KEY");
    expect(shadowed.shadowedEnv).toContain("FLUTTERWAVE_WEBHOOK_HASH");
    expect(shadowed.problems.map((p) => p.code)).toContain("alias_shadowed");
    expect(JSON.stringify(shadowed)).not.toContain("oldvalue");
  });

  it("quoted keys are accepted after unquoting, blank aliases do not shadow", () => {
    const env = {
      FLW_PUBLIC_KEY: '"FLWPUBK_TEST-fakefake"',
      FLW_SECRET_KEY: "  ",
      FLUTTERWAVE_SECRET_KEY: "'FLWSECK_TEST-fakefake'",
      FLW_WEBHOOK_SECRET: "long-random-hash",
    };
    expect(flutterwavePublicKeyFromEnv(env)).toBe("FLWPUBK_TEST-fakefake");
    expect(flutterwaveDiagnostics(env).checkoutReady).toBe(true);
  });

  it("encryption key problems warn without blocking Boost or Ad checkout", () => {
    const missing = flutterwaveDiagnostics({ ...live, FLW_ENCRYPTION_KEY: undefined });
    expect(missing.checkoutReady).toBe(true);
    expect(missing.workspaceReady).toBe(false);
    expect(missing.workspaceMissingEnv).toEqual(["FLW_ENCRYPTION_KEY"]);

    const short = flutterwaveDiagnostics({ ...live, FLW_ENCRYPTION_KEY: "abc" });
    const length = short.problems.find((p) => p.code === "encryption_key_length");
    expect(length?.severity).toBe("warning");
    expect(length?.message).toContain("24 characters");
    expect(short.checkoutReady).toBe(true);

    const swapped = flutterwaveDiagnostics({ ...live, FLW_ENCRYPTION_KEY: "FLWSECK-fakefake" });
    expect(swapped.problems.map((p) => p.code)).toContain("encryption_key_looks_like_key");
  });

  it("webhook secret that looks like an API key warns", () => {
    const diag = flutterwaveDiagnostics({ ...live, FLW_WEBHOOK_SECRET: "FLWSECK-fakefake" });
    expect(diag.problems.map((p) => p.code)).toContain("webhook_secret_looks_like_key");
    expect(JSON.stringify(diag)).not.toContain("fakefake");
  });

  it("health reports sources, precedence, webhook URL and APP_URL problems", () => {
    const health = paymentHealth({
      ...live,
      NODE_ENV: "production",
      APP_URL: "http://localhost:5173/some/path",
      PUBLIC_APP_URL: "https://other.example.test",
      API_URL: "https://api.example.test",
    } as NodeJS.ProcessEnv);
    expect(health.flutterwave.checkout_ready).toBe(true);
    expect(health.flutterwave.webhook_url).toBe("https://api.example.test/api/payments/webhook");
    expect(health.flutterwave.sources.secretKey).toBe("FLW_SECRET_KEY");
    expect(health.flutterwave.precedence).toContain("FLW_SECRET_KEY over FLUTTERWAVE_SECRET_KEY");
    const codes = health.flutterwave.problems.map((p) => p.code);
    expect(codes).toContain("app_url_not_https");
    expect(codes).toContain("app_url_localhost");
    expect(codes).toContain("app_url_has_path");
    expect(codes).toContain("app_url_alias_mismatch");
    expect(health.setup.flutterwave_env).toContain("FLW_WEBHOOK_SECRET");
  });

  it("missing APP_URL and API_URL are warnings with exact names", () => {
    const health = paymentHealth({ ...live } as NodeJS.ProcessEnv);
    const codes = health.flutterwave.problems.map((p) => p.code);
    expect(codes).toContain("app_url_missing");
    expect(codes).toContain("api_url_missing");
    expect(health.flutterwave.webhook_url).toBeNull();
    expect(health.flutterwave.checkout_ready).toBe(true);
  });
});

describe("Flutterwave checkout error kinds", () => {
  it("distinguishes not configured, gateway rejected and network", () => {
    const rejected = flutterwaveErrorResponse(flutterwaveHttpError(401, "verify this payment"), "verify this payment", "after_payment");
    expect(rejected.code).toBe("flutterwave_gateway_rejected");
    expect(rejected.message).toContain("rejected the API keys");
    expect(rejected.message).toContain("do not pay again");

    const unavailable = flutterwaveErrorResponse(flutterwaveHttpError(503, "start checkout"), "start checkout", "before_payment");
    expect(unavailable.code).toBe("flutterwave_network");
    expect(unavailable.message).toContain("not been charged");

    const network = asFlutterwaveError(new TypeError("fetch failed"), "start checkout");
    expect(network.kind).toBe("network");

    const notConfigured = flutterwaveErrorResponse(
      new Error("boom"), "start checkout", "before_payment",
    );
    expect(notConfigured.code).toBe("flutterwave_invalid_response");
  });
});

describe("Stripe workspace webhook signature (real SDK verification)", () => {
  const payload = JSON.stringify({
    id: "evt_test",
    type: "checkout.session.completed",
    data: { object: { id: "cs_test", payment_status: "paid" } },
  });
  function sign(secret: string, body: string): string {
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    return `t=${t},v1=${v1}`;
  }
  it("accepts the workspace endpoint secret and rejects the boost secret", () => {
    const saved = { ...process.env };
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    process.env.STRIPE_BOOST_WEBHOOK_SECRET = "whsec_boost";
    process.env.STRIPE_WORKSPACE_WEBHOOK_SECRET = "whsec_workspace";
    delete process.env.STRIPE_WEBHOOK_SECRET;
    try {
      const event = constructStripeEvent(payload, sign("whsec_workspace", payload), "workspace");
      expect(event.type).toBe("checkout.session.completed");
      // A delivery signed for a different endpoint must never verify here.
      expect(() =>
        constructStripeEvent(payload, sign("whsec_boost", payload), "workspace"),
      ).toThrow();
      expect(() =>
        constructStripeEvent(payload, sign("whsec_workspace", payload + " "), "workspace"),
      ).toThrow();
    } finally {
      process.env = { ...saved };
    }
  });
});
