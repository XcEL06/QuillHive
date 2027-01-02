import { createServer, type Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route-level Workspace service payment tests with mocked gateways and
 * a fake Drizzle chain. Pins Stripe parity: provider choice at
 * checkout, honest refusal for unconfigured / wrong-currency provider,
 * Stripe webhook fulfilment + signature failure, and idempotent
 * duplicate handling (fulfilServicePayment itself is mocked here; its
 * exactly-once claim is covered by the shared fulfilment design).
 */
const state = vi.hoisted(() => ({
  select: [] as unknown[][],
  insert: [] as unknown[][],
  insertPayloads: [] as Record<string, unknown>[],
  flwConfigured: true,
  stripeConfigured: true,
  flwInitiate: vi.fn(async () => ({ link: "https://flutterwave.test/pay", txRef: "x" })),
  stripeCreate: vi.fn(async () => ({ id: "cs_1", url: "https://checkout.stripe.test/pay" })),
  stripeEvent: vi.fn(),
  stripeSession: vi.fn(),
  fulfil: vi.fn(async () => ({ ok: true, status: "paid" })),
  flwVerify: vi.fn(async () => ({
    success: true, amount: 5000, currency: "NGN", status: "successful",
    txRef: "QH-SVC-7-abc", flwRef: "flw_1",
  })),
}));

vi.mock("@workspace/db", () => {
  const chain = (kind: "select" | "update" | "insert") => {
    const self: Record<string, unknown> = {};
    for (const m of ["from", "where", "leftJoin", "orderBy", "limit", "offset"]) {
      self[m] = () => self;
    }
    self.set = () => self;
    self.values = (payload: Record<string, unknown>) => {
      state.insertPayloads.push(payload);
      return self;
    };
    self.returning = async () => state[kind].shift() ?? [];
    self.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
      Promise.resolve(state[kind].shift() ?? []).then(resolve, reject);
    return self;
  };
  const db = {
    select: () => chain("select"),
    update: () => chain("update" as never),
    insert: () => chain("insert"),
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb(db),
  };
  return { db };
});

vi.mock("../middleware/admin", () => {
  const setUser = (req: express.Request) => {
    (req as unknown as { currentUser: unknown }).currentUser = {
      id: Number(req.headers["x-user-id"] ?? 7),
      role: String(req.headers["x-role"] ?? "user"),
    };
  };
  return {
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      setUser(req); next();
    },
    requirePermission: () => (req: express.Request, res: express.Response, next: express.NextFunction) => {
      setUser(req);
      if (String(req.headers["x-role"] ?? "user") !== "admin") {
        return res.status(403).json({ error: "Admin only" });
      }
      next();
    },
  };
});

vi.mock("../middleware/creatorIncome", () => ({
  requireCreatorIncomeEnabled: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

vi.mock("../features/payments/flutterwave.service", () => ({
  initiatePayment: (...args: unknown[]) => state.flwInitiate(...(args as [])),
  verifyTransaction: (...args: unknown[]) => state.flwVerify(...(args as [])),
  verifyWebhookSignature: (_b: string, sig: string) => sig === "good-hash",
  isConfigured: () => state.flwConfigured,
  isVerifyConfigured: () => state.flwConfigured,
  isCheckoutConfigured: () => state.flwConfigured,
}));

vi.mock("../features/boost/stripe.service", () => ({
  constructStripeEvent: (...args: unknown[]) => state.stripeEvent(...args),
  createServiceCheckoutSession: (...args: unknown[]) => state.stripeCreate(...(args as [])),
  isStripeConfigured: () => state.stripeConfigured,
  retrieveCheckoutSession: (...args: unknown[]) => state.stripeSession(...args),
  retrievePaymentIntent: vi.fn(),
}));

vi.mock("../features/boost/boost.routes", () => ({
  handleBoostFlutterwaveWebhook: (_req: express.Request, res: express.Response) => res.json({ received: true }),
}));
vi.mock("../features/ads/ad.routes", () => ({
  handleAdsFlutterwaveWebhook: (_req: express.Request, res: express.Response) => res.json({ received: true }),
}));
vi.mock("../features/payments/serviceFulfilment", () => ({
  fulfilServicePayment: (...args: unknown[]) => state.fulfil(...(args as [])),
  getCreatorBalances: vi.fn(async () => []),
}));
vi.mock("../features/notifications/notification.service", () => ({
  notify: vi.fn(async () => {}),
}));
vi.mock("../lib/featureFlags", () => ({
  isFeatureEnabled: vi.fn(async () => true),
}));

describe("Workspace service payments: provider parity", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const { paymentRouter } = await import("../features/payments/payment.routes");
    const app = express();
    app.use(express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }));
    app.use("/api/payments", paymentRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no test server");
    base = `http://127.0.0.1:${address.port}/api/payments`;
  }, 60_000);

  afterAll(async () => {
    if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    state.select = [];
    state.insert = [];
    state.insertPayloads = [];
    state.flwConfigured = true;
    state.stripeConfigured = true;
    state.flwInitiate.mockClear();
    state.stripeCreate.mockClear();
    state.fulfil.mockClear();
    state.fulfil.mockResolvedValue({ ok: true, status: "paid" });
    state.flwVerify.mockClear();
    state.flwVerify.mockResolvedValue({
      success: true, amount: 5000, currency: "NGN", status: "successful",
      txRef: "QH-SVC-7-abc", flwRef: "flw_1",
    });
  });

  const listing = (currency: string) => ({
    id: 3, creatorId: 9, title: "Logo design", isActive: true,
    pricingModel: "fixed", priceFrom: 25, currency,
  });
  const queueCheckout = (currency: string) => {
    state.select = [
      [listing(currency)],
      [{ email: "buyer@example.com", displayName: "Buyer" }],
      [{ id: 11 }], // existing pending commission reused
    ];
    state.insert = [[]]; // transaction row insert (no returning)
  };
  const initiate = (body: Record<string, unknown>) => fetch(`${base}/service/initiate`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-id": "7" },
    body: JSON.stringify({
      serviceListingId: 3,
      redirectUrl: "https://quillhive.pages.dev/payments/complete",
      ...body,
    }),
  });

  it("status reports both providers honestly", async () => {
    state.stripeConfigured = false;
    const res = await fetch(`${base}/status`);
    const data = await res.json();
    expect(data.providers.flutterwave.configured).toBe(true);
    expect(data.providers.stripe.configured).toBe(false);
    expect(data.providers.stripe.currencies).toEqual(["USD", "GBP", "EUR"]);
    expect(data.automatedPayouts).toBe(false);
    expect(data.gateway).toBe("flutterwave");
  });

  it("buyer can choose Stripe for a USD service", async () => {
    queueCheckout("USD");
    const res = await initiate({ provider: "stripe" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.provider).toBe("stripe");
    expect(data.link).toContain("checkout.stripe.test");
    expect(data.txRef).toMatch(/^QH-SVC-STRIPE-7-/);
    expect(state.stripeCreate).toHaveBeenCalledOnce();
    expect(state.flwInitiate).not.toHaveBeenCalled();
    const sessionOpts = (state.stripeCreate.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(sessionOpts.currency).toBe("USD");
    expect(sessionOpts.amountMajor).toBe(25);
    expect(String(sessionOpts.successUrl)).toContain("stripe_session_id={CHECKOUT_SESSION_ID}");
  });

  it("Stripe is refused for an NGN service (no silent conversion/switch)", async () => {
    state.select = [[listing("NGN")]];
    const res = await initiate({ provider: "stripe" });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("payment_provider_currency_not_supported");
    expect(state.stripeCreate).not.toHaveBeenCalled();
    expect(state.flwInitiate).not.toHaveBeenCalled();
  });

  it("unconfigured chosen provider is refused; no-choice falls back", async () => {
    state.stripeConfigured = false;
    state.select = [[listing("USD")]];
    const refused = await initiate({ provider: "stripe" });
    expect(refused.status).toBe(503);
    expect((await refused.json()).error).toBe("payment_provider_not_configured");

    // No explicit choice with Flutterwave down but Stripe up -> Stripe.
    state.stripeConfigured = true;
    state.flwConfigured = false;
    queueCheckout("USD");
    const fallback = await initiate({});
    expect(fallback.status).toBe(200);
    expect((await fallback.json()).provider).toBe("stripe");
  });

  it("neither provider configured -> 503, no payable reference created", async () => {
    state.flwConfigured = false;
    state.stripeConfigured = false;
    state.select = [[listing("USD")]];
    const res = await initiate({});
    expect(res.status).toBe(503);
    expect(state.insertPayloads).toHaveLength(0);
  });

  it("Stripe webhook fulfils a paid service session exactly via fulfilment", async () => {
    state.stripeEvent.mockReturnValue({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_1",
          payment_status: "paid",
          payment_intent: "pi_1",
          amount_total: 2500,
          currency: "usd",
          metadata: { kind: "service_purchase", txRef: "QH-SVC-STRIPE-7-abc", buyerId: "7" },
        },
      },
    });
    const res = await fetch(`${base}/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=x" },
      body: JSON.stringify({ type: "checkout.session.completed" }),
    });
    expect(res.status).toBe(200);
    expect(state.fulfil).toHaveBeenCalledWith({
      txRef: "QH-SVC-STRIPE-7-abc",
      transactionId: "pi_1",
      amount: 25,
      currency: "USD",
    });
  });

  it("Stripe webhook rejects a bad signature and ignores foreign metadata", async () => {
    state.stripeEvent.mockImplementation(() => { throw new Error("bad sig"); });
    const bad = await fetch(`${base}/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=bad" },
      body: JSON.stringify({}),
    });
    expect(bad.status).toBe(400);
    expect(state.fulfil).not.toHaveBeenCalled();

    state.stripeEvent.mockReturnValue({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_2", payment_status: "paid", payment_intent: "pi_2",
          amount_total: 500, currency: "usd",
          metadata: { kind: "ad_campaign", adCampaignId: "8" },
        },
      },
    });
    const foreign = await fetch(`${base}/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=x" },
      body: JSON.stringify({}),
    });
    expect(foreign.status).toBe(200);
    expect(state.fulfil).not.toHaveBeenCalled();
  });

  it("duplicate Stripe payment surfaces refund_owed, not a second fulfilment", async () => {
    state.fulfil.mockResolvedValue({ ok: true, status: "refund_owed" });
    state.stripeEvent.mockReturnValue({
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_dup", amount_received: 2500, currency: "usd",
          metadata: { kind: "service_purchase", txRef: "QH-SVC-STRIPE-7-dup", buyerId: "7" },
        },
      },
    });
    const res = await fetch(`${base}/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=x" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("refund_owed");
  });

  const flwWebhook = () => fetch(`${base}/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "verif-hash": "good-hash" },
    body: JSON.stringify({
      event: "charge.completed",
      data: { id: 4242, status: "successful", amount: 1, currency: "USD", tx_ref: "QH-SVC-7-abc" },
    }),
  });

  it("Flutterwave service webhook fulfils only from gateway-verified amounts", async () => {
    const res = await flwWebhook();
    expect(res.status).toBe(200);
    // Payload said 1 USD; fulfilment must use the verified 5000 NGN.
    expect(state.fulfil).toHaveBeenCalledWith({
      txRef: "QH-SVC-7-abc", transactionId: "4242", amount: 5000, currency: "NGN",
    });
  });

  it("Flutterwave service webhook rejects instead of trusting the payload when the gateway is unconfigured", async () => {
    state.flwConfigured = false;
    const res = await flwWebhook();
    expect(res.status).toBe(503);
    expect(state.flwVerify).not.toHaveBeenCalled();
    expect(state.fulfil).not.toHaveBeenCalled();
  });
});
