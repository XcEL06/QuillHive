import { describe, expect, it } from "vitest";
import { flutterwaveWebhookTarget } from "../features/payments/money.logic";
import {
  constructStripeEvent,
  isStripeConfigured,
  stripeWebhookSecret,
} from "../features/boost/stripe.service";
import { createHmac } from "node:crypto";
import { paymentHealth } from "../lib/paymentHealth";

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
