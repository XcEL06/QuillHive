import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flutterwaveCheckoutConfigured,
  majorFromStripeMinor,
  providerSupportsServiceCurrency,
  servicePaymentProvider,
  serviceProviderOptions,
  stripeMinorUnits,
} from "../features/payments/money.logic";
import { paymentHealth } from "../lib/paymentHealth";

/**
 * Stripe parity: Workspace services were Flutterwave-only. These tests
 * pin provider/currency routing, minor-unit conversion (incl.
 * zero-decimal), honest unconfigured reporting, and, with the Stripe
 * SDK mocked, that Boost/Ad/Workspace checkout sessions all carry the
 * metadata + idempotency their webhooks need. No live payments.
 */
const stripeState = vi.hoisted(() => ({
  create: vi.fn(async (params: Record<string, unknown>, opts?: unknown) => ({
    id: "cs_test_123",
    url: "https://checkout.stripe.test/session",
    params,
    opts,
  })),
}));

vi.mock("stripe", () => ({
  default: class MockStripe {
    checkout = { sessions: { create: stripeState.create, retrieve: vi.fn() } };
    paymentIntents = { retrieve: vi.fn() };
    webhooks = { constructEvent: vi.fn() };
  },
}));

import {
  createAdCheckoutSession,
  createBoostCheckoutSession,
  createServiceCheckoutSession,
  isStripeConfigured,
  stripeWebhookSecret,
} from "../features/boost/stripe.service";

describe("provider / currency routing", () => {
  it("Flutterwave takes Nigeria/Africa + international; Stripe USD/GBP/EUR only", () => {
    for (const cur of ["NGN", "GHS", "KES", "ZAR", "UGX", "TZS", "RWF", "USD", "GBP", "EUR"]) {
      expect(providerSupportsServiceCurrency("flutterwave", cur)).toBe(true);
    }
    for (const cur of ["USD", "GBP", "EUR"]) {
      expect(providerSupportsServiceCurrency("stripe", cur)).toBe(true);
    }
    for (const cur of ["NGN", "GHS", "KES", "ZAR", "UGX", "TZS", "RWF"]) {
      expect(providerSupportsServiceCurrency("stripe", cur)).toBe(false);
    }
  });

  it("options explain unavailability instead of offering a dead checkout", () => {
    const ngn = serviceProviderOptions({
      flutterwaveConfigured: true, stripeConfigured: true, currency: "NGN",
    });
    expect(ngn).toEqual([
      expect.objectContaining({ provider: "flutterwave", available: true, reason: null }),
      expect.objectContaining({ provider: "stripe", available: false, reason: "currency_not_supported" }),
    ]);
    const none = serviceProviderOptions({
      flutterwaveConfigured: false, stripeConfigured: false, currency: "USD",
    });
    expect(none.every((o) => !o.available && o.reason === "not_configured")).toBe(true);
    const stripeOnly = serviceProviderOptions({
      flutterwaveConfigured: false, stripeConfigured: true, currency: "EUR",
    });
    expect(stripeOnly[1].available).toBe(true);
  });

  it("derives the provider from the transaction reference", () => {
    expect(servicePaymentProvider("QH-SVC-STRIPE-7-abc")).toBe("stripe");
    expect(servicePaymentProvider("QH-SVC-7-abc", "pi_123")).toBe("stripe");
    expect(servicePaymentProvider("QH-SVC-7-abc", "123456")).toBe("flutterwave");
    expect(servicePaymentProvider("QH-SVC-7-abc")).toBe("flutterwave");
    expect(servicePaymentProvider("something-else")).toBe("unknown");
    expect(servicePaymentProvider(null, null)).toBe("unknown");
  });
});

describe("Stripe minor units", () => {
  it("two-decimal currencies use cents, zero-decimal use whole units", () => {
    expect(stripeMinorUnits(19.99, "USD")).toBe(1999);
    expect(stripeMinorUnits(10, "GBP")).toBe(1000);
    expect(stripeMinorUnits(50000, "UGX")).toBe(50000);
    expect(stripeMinorUnits(2500, "RWF")).toBe(2500);
    expect(majorFromStripeMinor(1999, "USD")).toBe(19.99);
    expect(majorFromStripeMinor(50000, "UGX")).toBe(50000);
    // Round-trip never multiplies/divides by 100 silently.
    for (const [amount, cur] of [[42.5, "EUR"], [7000, "JPY"]] as const) {
      expect(majorFromStripeMinor(stripeMinorUnits(amount, cur), cur)).toBe(amount);
    }
  });
});

describe("honest configured checks", () => {
  it("Flutterwave checkout needs public + secret + webhook hash (aliases ok)", () => {
    expect(flutterwaveCheckoutConfigured({ FLW_PUBLIC_KEY: "FLWPUBK_TEST-fake" })).toBe(false);
    expect(flutterwaveCheckoutConfigured({
      FLW_PUBLIC_KEY: "FLWPUBK_TEST-fake", FLW_SECRET_KEY: "FLWSECK_TEST-fake",
    })).toBe(false); // no webhook hash: money could not fulfil unattended
    expect(flutterwaveCheckoutConfigured({
      FLW_PUBLIC_KEY: "FLWPUBK_TEST-fake", FLW_SECRET_KEY: "FLWSECK_TEST-fake", FLW_WEBHOOK_SECRET: "hash",
    })).toBe(true);
    expect(flutterwaveCheckoutConfigured({
      FLUTTERWAVE_PUBLIC_KEY: "FLWPUBK_TEST-fake",
      FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-fake",
      FLUTTERWAVE_WEBHOOK_HASH: "hash",
    })).toBe(true);
  });

  it("Stripe workspace flow needs its own webhook secret", () => {
    const base = {
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      STRIPE_BOOST_WEBHOOK_SECRET: "whsec_boost",
      STRIPE_ADS_WEBHOOK_SECRET: "whsec_ads",
    } as NodeJS.ProcessEnv;
    expect(isStripeConfigured("boost", base)).toBe(true);
    expect(isStripeConfigured("workspace", base)).toBe(false);
    const full = { ...base, STRIPE_WORKSPACE_WEBHOOK_SECRET: "whsec_ws" } as NodeJS.ProcessEnv;
    expect(stripeWebhookSecret("workspace", full)).toBe("whsec_ws");
    expect(isStripeConfigured("workspace", full)).toBe(true);
    // Generic fallback still works for single-endpoint local testing.
    const generic = {
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      STRIPE_WEBHOOK_SECRET: "whsec_generic",
    } as NodeJS.ProcessEnv;
    expect(stripeWebhookSecret("workspace", generic)).toBe("whsec_generic");
  });

  it("health reports per-flow Stripe state and all three webhook paths", () => {
    const partial = paymentHealth({
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      STRIPE_BOOST_WEBHOOK_SECRET: "whsec_boost",
      STRIPE_ADS_WEBHOOK_SECRET: "whsec_ads",
    } as NodeJS.ProcessEnv);
    expect(partial.stripe.flows).toEqual({ boost: true, ads: true, workspace: false });
    expect(partial.stripe.configured).toBe(false); // not full parity yet
    expect(partial.stripe.workspace_webhook_secret_set).toBe(false);
    expect(partial.stripe.per_endpoint_secrets_set).toBe(false);
    expect(partial.stripe.webhook_url_paths).toContain("/api/payments/stripe/webhook");
    expect(partial.status).toBe("ok"); // boost/ads can still take payment

    const full = paymentHealth({
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      STRIPE_BOOST_WEBHOOK_SECRET: "whsec_boost",
      STRIPE_ADS_WEBHOOK_SECRET: "whsec_ads",
      STRIPE_WORKSPACE_WEBHOOK_SECRET: "whsec_ws",
    } as NodeJS.ProcessEnv);
    expect(full.stripe.configured).toBe(true);
    expect(full.stripe.per_endpoint_secrets_set).toBe(true);
    expect(JSON.stringify(full)).not.toContain("whsec_");
  });
});

describe("Stripe checkout sessions (SDK mocked)", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    stripeState.create.mockClear();
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    process.env.STRIPE_PUBLISHABLE_KEY = "pk_test_x";
    process.env.STRIPE_BOOST_WEBHOOK_SECRET = "whsec_boost";
    process.env.STRIPE_ADS_WEBHOOK_SECRET = "whsec_ads";
    process.env.STRIPE_WORKSPACE_WEBHOOK_SECRET = "whsec_ws";
    delete process.env.STRIPE_WEBHOOK_SECRET;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("workspace service session carries tx_ref metadata + idempotency key", async () => {
    await createServiceCheckoutSession({
      amountMajor: 25.5,
      currency: "EUR",
      txRef: "QH-SVC-STRIPE-7-abc",
      buyerId: 7,
      creatorId: 9,
      serviceListingId: 3,
      commissionRequestId: 11,
      title: "Logo design",
      customerEmail: "buyer@example.com",
      successUrl: "https://quillhive.pages.dev/payments/complete?stripe_session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://quillhive.pages.dev/payments/complete?payment_cancelled=1",
    });
    const [params, opts] = stripeState.create.mock.calls[0] as [Record<string, any>, Record<string, unknown>];
    expect(params.mode).toBe("payment");
    expect(params.client_reference_id).toBe("QH-SVC-STRIPE-7-abc");
    expect(params.metadata).toMatchObject({
      kind: "service_purchase", txRef: "QH-SVC-STRIPE-7-abc", buyerId: "7",
    });
    expect(params.payment_intent_data.metadata).toEqual(params.metadata);
    expect(params.line_items[0].price_data.currency).toBe("eur");
    expect(params.line_items[0].price_data.unit_amount).toBe(2550);
    expect(opts).toEqual({ idempotencyKey: "QH-SVC-STRIPE-7-abc" });
    // No Connect destination charge: payout stays manual, never faked.
    expect(params.payment_intent_data.transfer_data).toBeUndefined();
    expect(params.payment_intent_data.on_behalf_of).toBeUndefined();
  });

  it("workspace checkout refuses when the workspace webhook secret is missing", async () => {
    delete process.env.STRIPE_WORKSPACE_WEBHOOK_SECRET;
    await expect(createServiceCheckoutSession({
      amountMajor: 10, currency: "USD", txRef: "QH-SVC-STRIPE-7-x",
      buyerId: 7, creatorId: 9, serviceListingId: 3, commissionRequestId: 11,
      title: "Logo", customerEmail: "b@example.com",
      successUrl: "https://example.com/ok", cancelUrl: "https://example.com/no",
    })).rejects.toThrow("stripe_not_configured");
    expect(stripeState.create).not.toHaveBeenCalled();
  });

  it("boost and ad sessions keep their metadata (parity with workspace)", async () => {
    await createBoostCheckoutSession({
      amountUsd: 5, plan: "starter", planLabel: "Starter", durationHours: 24,
      postId: 1, userId: 7, boostRequestId: 42,
      customerEmail: "b@example.com", customerName: "Buyer",
      successUrl: "https://example.com/ok", cancelUrl: "https://example.com/no",
    });
    const [boostParams, boostOpts] = stripeState.create.mock.calls[0] as [Record<string, any>, Record<string, unknown>];
    expect(boostParams.metadata).toMatchObject({ boostRequestId: "42", postId: "1", userId: "7" });
    expect(boostParams.line_items[0].price_data.unit_amount).toBe(500);
    expect(boostOpts).toEqual({ idempotencyKey: "qh-boost-checkout-42" });

    await createAdCheckoutSession({
      amountUsd: 25, adCampaignId: 8, userId: 7, headline: "Hello",
      durationDays: 7, customerEmail: "b@example.com",
      successUrl: "https://example.com/ok", cancelUrl: "https://example.com/no",
    });
    const [adParams] = stripeState.create.mock.calls[1] as [Record<string, any>];
    expect(adParams.metadata).toMatchObject({ adCampaignId: "8", kind: "ad_campaign" });
    expect(adParams.line_items[0].price_data.unit_amount).toBe(2500);
  });
});
