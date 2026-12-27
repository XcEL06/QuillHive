import { createServer, type Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route-level Create Ad chain tests with mocked gateways and a fake
 * Drizzle chain (queued results per operation). No live payments.
 */
const state = vi.hoisted(() => ({
  select: [] as unknown[][],
  update: [] as unknown[][],
  insert: [] as unknown[][],
  setPayloads: [] as Record<string, unknown>[],
  insertPayloads: [] as Record<string, unknown>[],
  flags: { ads_enabled: true, creator_income_enabled: false } as Record<string, boolean>,
  flwVerify: vi.fn(),
  stripeSession: vi.fn(),
  stripeEvent: vi.fn(),
  blockedAdvertisers: [] as number[],
}));

vi.mock("@workspace/db", () => {
  const chain = (kind: "select" | "update" | "insert" | "delete") => {
    const self: Record<string, unknown> = {};
    const passthrough = [
      "from", "where", "innerJoin", "orderBy", "limit", "offset", "groupBy",
      "onConflictDoNothing",
    ];
    for (const method of passthrough) self[method] = () => self;
    self.set = (payload: Record<string, unknown>) => {
      state.setPayloads.push(payload);
      return self;
    };
    self.values = (payload: Record<string, unknown>) => {
      state.insertPayloads.push(payload);
      return self;
    };
    self.returning = async () => (kind === "delete" ? [] : state[kind].shift() ?? []);
    self.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
      Promise.resolve(kind === "delete" ? [] : state[kind].shift() ?? []).then(resolve, reject);
    return self;
  };
  const db = {
    select: () => chain("select"),
    update: () => chain("update"),
    insert: () => chain("insert"),
    delete: () => chain("delete"),
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb(db),
  };
  return { db };
});

vi.mock("../middleware/admin", () => {
  const setUser = (req: express.Request) => {
    (req as unknown as { currentUser: unknown }).currentUser = {
      id: Number(req.headers["x-user-id"] ?? 2),
      role: String(req.headers["x-role"] ?? "user"),
      isAi: req.headers["x-is-ai"] === "1",
    };
  };
  return {
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      setUser(req);
      next();
    },
    requirePermission: (_permission: string) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
      setUser(req);
      const role = String(req.headers["x-role"] ?? "user");
      if (role !== "admin" && role !== "super_admin") {
        return res.status(403).json({ error: "Admin only" });
      }
      next();
    },
  };
});

vi.mock("../features/boost/flutterwave.service", () => ({
  verifyTransaction: (...args: unknown[]) => state.flwVerify(...args),
  verifyWebhookSignature: (_body: string, signature: string) => signature === "good-hash",
  generateTxRef: (prefix: string) => `${prefix}-testref`,
}));

vi.mock("../features/boost/stripe.service", () => ({
  constructStripeEvent: (...args: unknown[]) => state.stripeEvent(...args),
  createAdCheckoutSession: vi.fn(async () => ({ id: "cs_new", url: "https://checkout.stripe.test/x" })),
  getStripePublishableKey: () => "pk_test",
  isStripeConfigured: () => true,
  retrieveCheckoutSession: (...args: unknown[]) => state.stripeSession(...args),
}));

vi.mock("../features/notifications/notification.service", () => ({
  notify: vi.fn(async () => {}),
}));

vi.mock("../features/safety/blocks.service", () => ({
  getMutualBlockSet: async () => new Set(state.blockedAdvertisers),
  isBlockedBetween: async (_viewerId: number, advertiserId: number) =>
    state.blockedAdvertisers.includes(advertiserId),
}));

vi.mock("../features/uploads/upload.ownership", () => ({
  assertOwnedMediaUrls: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../lib/featureFlags", () => ({
  isFeatureEnabled: async (key: string) => state.flags[key] ?? true,
}));

vi.mock("../middleware/featureFlag", () => ({
  requireFeatureFlag: (key: string) =>
    (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!state.flags[key]) return res.status(403).json({ error: "feature_disabled", feature: key });
      next();
    },
}));

import { adsRouter } from "../features/ads/ad.routes";
import { applyAdsEnabledToggle } from "../features/ads/ad.lifecycle";

const DAY = 86_400_000;
function campaign(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: 10,
    advertiserId: 1,
    headline: "My new book",
    body: "Read it",
    mediaUrl: null,
    destinationUrl: "https://example.com/book",
    callToAction: "Learn more",
    targeting: { countries: [], topics: [], audience: "everyone" },
    budgetCents: 2500,
    currency: "USD",
    durationDays: 7,
    impressionCap: 5000,
    impressions: 0,
    clicks: 0,
    status: "pending_payment",
    paymentGateway: null,
    stripeSessionId: null,
    flwTxRef: "qh-ad-1-10-ref",
    flwTransactionId: null,
    paidAmountCents: null,
    startsAt: null,
    endsAt: null,
    pausedAt: null,
    suspendedAt: null,
    refundCreditCents: 0,
    refundStatus: null,
    reviewedBy: null,
    reviewedAt: null,
    adminNote: null,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    ...overrides,
  };
}

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
    },
  }));
  app.use("/api/ads", adsRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no server address");
  base = `http://127.0.0.1:${address.port}/api/ads`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  state.select = [];
  state.update = [];
  state.insert = [];
  state.setPayloads = [];
  state.insertPayloads = [];
  state.blockedAdvertisers = [];
  state.flags = { ads_enabled: true, creator_income_enabled: false };
  state.flwVerify.mockReset();
  state.stripeSession.mockReset();
  state.stripeEvent.mockReset();
});

async function call(
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> };
}

const validAd = {
  headline: "My new book",
  body: "Read the first chapter free",
  destinationUrl: "https://example.com/book",
  budgetUsd: 25,
  durationDays: 7,
  targeting: { countries: ["Nigeria"], topics: ["fiction"], audience: "non_followers" },
};

describe("create ad + ads_enabled / earnings toggles", () => {
  it("creates a pending_payment campaign (earnings toggle off does not affect ads)", async () => {
    state.select.push([{ isBanned: false, isDeleted: false, isAi: false }], [{ pendingCount: 0 }]);
    state.insert.push([campaign()]);
    const res = await call("POST", "/", { body: validAd, headers: { "x-user-id": "1" } });
    expect(res.status).toBe(201);
    expect(res.json.campaign.status).toBe("pending_payment");
    expect(state.insertPayloads[0].targeting).toEqual({
      countries: ["ng"], topics: ["fiction"], audience: "non_followers",
    });
  });

  it("ads_enabled OFF blocks creation, payment init, feed and tracking cleanly", async () => {
    state.flags.ads_enabled = false;
    expect((await call("POST", "/", { body: validAd })).status).toBe(403);
    expect((await call("POST", "/10/flutterwave/init-payment")).status).toBe(403);
    expect((await call("POST", "/10/stripe/init-payment")).status).toBe(403);
    expect((await call("GET", "/feed")).status).toBe(403);
    expect((await call("POST", "/10/impression")).status).toBe(403);
    expect((await call("POST", "/10/click")).status).toBe(403);
  });

  it("rejects AI and banned advertisers", async () => {
    state.select.push([{ isBanned: false, isDeleted: false, isAi: true }]);
    expect((await call("POST", "/", { body: validAd })).status).toBe(403);
    state.select.push([{ isBanned: true, isDeleted: false, isAi: false }]);
    expect((await call("POST", "/", { body: validAd })).status).toBe(403);
  });
});

describe("Flutterwave verify-return + webhook", () => {
  const flwOk = (overrides: Record<string, unknown> = {}) => ({
    status: "successful", amount: 25, currency: "USD",
    txRef: "qh-ad-1-10-ref", transactionId: 555, flwRef: "FLW1", meta: {},
    ...overrides,
  });

  it("activates only after verified full USD payment", async () => {
    state.flwVerify.mockResolvedValue(flwOk());
    state.select.push([campaign()], [campaign({ status: "active", paidAmountCents: 2500 })]);
    state.update.push([{ id: 10 }]);
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=555",
      { headers: { "x-user-id": "1" } });
    expect(res.status).toBe(200);
    expect(res.json.outcome).toBe("activated");
    expect(state.setPayloads[0].status).toBe("active");
    expect(state.setPayloads[0].paidAmountCents).toBe(2500);
    expect(state.setPayloads[0].startsAt).toBeInstanceOf(Date);
  });

  it("cheap-currency payment matching the number does not activate", async () => {
    state.flwVerify.mockResolvedValue(flwOk({ currency: "NGN", amount: 2500 }));
    state.select.push([campaign()]);
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=555",
      { headers: { "x-user-id": "1" } });
    expect(res.status).toBe(402);
    expect(state.setPayloads).toEqual([]);
  });

  it("partial USD payment is recorded as refund credit, not kept silently", async () => {
    state.flwVerify.mockResolvedValue(flwOk({ amount: 10 }));
    state.select.push([campaign()]);
    state.insert.push([{ id: 1 }]); // payment_refund dedupe row
    state.update.push([]); // refund credit increment
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=555",
      { headers: { "x-user-id": "1" } });
    expect(res.status).toBe(402);
    expect(res.json.error).toMatch(/refund credit/);
    expect(state.insertPayloads[0].type).toBe("payment_refund");
  });

  it("same transaction again is idempotent without re-verifying", async () => {
    const paid = campaign({ status: "active", paidAmountCents: 2500, flwTransactionId: "555" });
    state.select.push([paid], [paid]);
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=555",
      { headers: { "x-user-id": "1" } });
    expect(res.status).toBe(200);
    expect(res.json.outcome).toBe("already_paid");
    expect(state.flwVerify).not.toHaveBeenCalled();
  });

  it("second different payment becomes a refund credit, no double activation", async () => {
    state.flwVerify.mockResolvedValue(flwOk({ transactionId: 999 }));
    state.select.push([campaign({ status: "active", paidAmountCents: 2500, flwTransactionId: "555" })],
      [campaign({ status: "active", paidAmountCents: 2500 })]);
    state.insert.push([{ id: 2 }]);
    state.update.push([]);
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=999",
      { headers: { "x-user-id": "1" } });
    expect(res.json.outcome).toBe("refund_credited");
    expect(state.setPayloads.some((p) => p.status === "active")).toBe(false);
  });

  it("payment landing after admin rejection is credited back in full", async () => {
    state.flwVerify.mockResolvedValue(flwOk());
    state.select.push([campaign({ status: "rejected" })], [campaign({ status: "rejected", paidAmountCents: 2500 })]);
    state.update.push([{ id: 10 }], []); // record payment, then credit
    state.insert.push([{ id: 3 }]);
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=555",
      { headers: { "x-user-id": "1" } });
    expect(res.json.outcome).toBe("refund_credited");
  });

  it("payment verified while ads_enabled is OFF suspends instead of burning paid time", async () => {
    state.flags.ads_enabled = false;
    state.flwVerify.mockResolvedValue(flwOk());
    state.select.push([campaign()], [campaign({ status: "suspended", paidAmountCents: 2500 })]);
    state.update.push([{ id: 10 }]);
    const res = await call("GET", "/10/flutterwave/verify?tx_ref=qh-ad-1-10-ref&transaction_id=555",
      { headers: { "x-user-id": "1" } });
    expect(res.json.outcome).toBe("suspended");
    expect(state.setPayloads[0].status).toBe("suspended");
    expect(state.setPayloads[0].startsAt).toBeNull();
    expect(state.setPayloads[0].endsAt).toBeNull();
  });

  it("webhook requires the verif-hash and activates on signed success", async () => {
    const bad = await call("POST", "/flutterwave/webhook", {
      body: { event: "charge.completed", data: { id: 555, status: "successful", tx_ref: "qh-ad-1-10-ref" } },
      headers: { "verif-hash": "wrong" },
    });
    expect(bad.status).toBe(400);

    state.flwVerify.mockResolvedValue(flwOk());
    state.select.push([campaign()]);
    state.update.push([{ id: 10 }]);
    const good = await call("POST", "/flutterwave/webhook", {
      body: { event: "charge.completed", data: { id: 555, status: "successful", tx_ref: "qh-ad-1-10-ref" } },
      headers: { "verif-hash": "good-hash" },
    });
    expect(good.status).toBe(200);
    expect(state.setPayloads[0].status).toBe("active");
  });
});

describe("Stripe verify-return + webhook", () => {
  const session = (overrides: Record<string, unknown> = {}) => ({
    id: "cs_1",
    payment_status: "paid",
    currency: "usd",
    amount_total: 2500,
    metadata: { kind: "ad_campaign", adCampaignId: "10", userId: "1" },
    ...overrides,
  });

  it("activates from a paid USD session bound to the campaign", async () => {
    state.stripeSession.mockResolvedValue(session());
    state.select.push([campaign()], [campaign({ status: "active", paidAmountCents: 2500 })]);
    state.update.push([{ id: 10 }]);
    const res = await call("GET", "/10/stripe/session/cs_1", { headers: { "x-user-id": "1" } });
    expect(res.status).toBe(200);
    expect(res.json.outcome).toBe("activated");
  });

  it("rejects wrong currency, missing currency, and foreign sessions", async () => {
    for (const overrides of [
      { currency: "ngn" },
      { currency: null },
      { metadata: { kind: "ad_campaign", adCampaignId: "10", userId: "999" } },
      { payment_status: "unpaid" },
    ]) {
      state.stripeSession.mockResolvedValue(session(overrides));
      state.select.push([campaign()]);
      const res = await call("GET", "/10/stripe/session/cs_1", { headers: { "x-user-id": "1" } });
      expect(res.status).toBe(402);
    }
    expect(state.setPayloads).toEqual([]);
  });

  it("webhook signature failure is 400; signed paid session activates", async () => {
    state.stripeEvent.mockImplementation(() => { throw new Error("bad sig"); });
    const bad = await call("POST", "/stripe/webhook", {
      body: {}, headers: { "stripe-signature": "bad" },
    });
    expect(bad.status).toBe(400);

    state.stripeEvent.mockReturnValue({
      type: "checkout.session.completed",
      data: { object: session() },
    });
    state.select.push([campaign()]);
    state.update.push([{ id: 10 }]);
    const good = await call("POST", "/stripe/webhook", {
      body: {}, headers: { "stripe-signature": "good" },
    });
    expect(good.status).toBe(200);
    expect(state.setPayloads[0].status).toBe("active");
  });

  it("webhook for another advertiser's campaign does not activate it", async () => {
    state.stripeEvent.mockReturnValue({
      type: "checkout.session.completed",
      data: { object: session({ metadata: { kind: "ad_campaign", adCampaignId: "10", userId: "999" } }) },
    });
    state.select.push([campaign()]);
    const res = await call("POST", "/stripe/webhook", {
      body: {}, headers: { "stripe-signature": "good" },
    });
    expect(res.status).toBe(200);
    expect(state.setPayloads).toEqual([]);
  });
});

describe("feed delivery eligibility", () => {
  function candidate(overrides: Record<string, unknown> = {}) {
    return {
      campaign: campaign({
        status: "active",
        startsAt: new Date(Date.now() - DAY),
        endsAt: new Date(Date.now() + 6 * DAY),
        ...overrides,
      }),
      advertiserUsername: "author",
      advertiserDisplayName: "Author",
      advertiserAvatarUrl: null,
    };
  }

  it("delivers only eligible ads, labeled Sponsored, matching profile country name", async () => {
    state.update.push([]); // completeExpiredAds
    state.select.push(
      [{ country: "Nigeria", lastKnownCountry: "NG" }], // viewer
      [{ slug: "fiction", name: "Fiction" }], // topics
      [], // follows
      [], // impressed today
      [
        candidate({ id: 11, targeting: { countries: ["us"], topics: [], audience: "everyone" } }),
        candidate({ id: 12, targeting: { countries: ["ng"], topics: ["fiction"], audience: "non_followers" } }),
        candidate({ id: 13, advertiserId: 2 }), // viewer's own ad
        candidate({ id: 14, targeting: { countries: [], topics: ["poetry"], audience: "everyone" } }),
      ],
    );
    const res = await call("GET", "/feed", { headers: { "x-user-id": "2" } });
    expect(res.status).toBe(200);
    expect(res.json.ads.map((ad: any) => ad.id)).toEqual([12]);
    expect(res.json.ads[0].sponsored).toBe(true);
  });

  it("blocked advertisers are excluded from delivery", async () => {
    state.blockedAdvertisers = [1];
    state.update.push([]);
    state.select.push(
      [{ country: null, lastKnownCountry: null }],
      [], [], [],
      [candidate({ id: 12, advertiserId: 1 }), candidate({ id: 15, advertiserId: 3 })],
    );
    const res = await call("GET", "/feed", { headers: { "x-user-id": "2" } });
    expect(res.json.ads.map((ad: any) => ad.id)).toEqual([15]);
    expect(res.json.ads[0].advertiser.isAi).toBe(false);
  });

  it("AI viewers receive no paid ads", async () => {
    const res = await call("GET", "/feed", { headers: { "x-user-id": "2", "x-is-ai": "1" } });
    expect(res.json.ads).toEqual([]);
  });

  it("ads already impressed today are not re-delivered", async () => {
    state.update.push([]);
    state.select.push(
      [{ country: null, lastKnownCountry: null }],
      [], [], [{ campaignId: 12 }],
      [candidate({ id: 12 }), candidate({ id: 15 })],
    );
    const res = await call("GET", "/feed", { headers: { "x-user-id": "2" } });
    expect(res.json.ads.map((ad: any) => ad.id)).toEqual([15]);
  });
});

describe("impression / click tracking dedupe + fraud resistance", () => {
  const activeAd = (overrides: Record<string, unknown> = {}) => campaign({
    status: "active",
    startsAt: new Date(Date.now() - DAY),
    endsAt: new Date(Date.now() + 6 * DAY),
    ...overrides,
  });

  it("counts an eligible impression once; dedupe insert conflict does not recount", async () => {
    state.select.push([activeAd()],
      [{ country: "Nigeria", lastKnownCountry: null }], [], []);
    state.insert.push([{ id: 1 }]);
    state.update.push([{ impressions: 1, impressionCap: 5000 }]);
    const first = await call("POST", "/10/impression", { headers: { "x-user-id": "2" } });
    expect(first.json.counted).toBe(true);

    state.select.push([activeAd()],
      [{ country: "Nigeria", lastKnownCountry: null }], [], []);
    state.insert.push([]); // dedupe conflict
    const second = await call("POST", "/10/impression", { headers: { "x-user-id": "2" } });
    expect(second.json.counted).toBe(false);
  });

  it("ineligible viewers (wrong country, advertiser, AI) never count", async () => {
    const targeted = activeAd({ targeting: { countries: ["us"], topics: [], audience: "everyone" } });
    state.select.push([targeted], [{ country: "Nigeria", lastKnownCountry: "NG" }], [], []);
    expect((await call("POST", "/10/impression", { headers: { "x-user-id": "2" } })).json.counted).toBe(false);

    state.select.push([activeAd()], [{ country: null, lastKnownCountry: null }], [], []);
    expect((await call("POST", "/10/impression", { headers: { "x-user-id": "1" } })).json.counted).toBe(false);

    expect((await call("POST", "/10/impression",
      { headers: { "x-user-id": "2", "x-is-ai": "1" } })).json.counted).toBe(false);
  });

  it("cap-reaching impression completes the campaign", async () => {
    state.select.push([activeAd({ impressions: 4999 })],
      [{ country: null, lastKnownCountry: null }], [], []);
    state.insert.push([{ id: 1 }]);
    state.update.push([{ impressions: 5000, impressionCap: 5000 }], [{ id: 10 }]);
    const res = await call("POST", "/10/impression", { headers: { "x-user-id": "2" } });
    expect(res.json.counted).toBe(true);
    expect(state.setPayloads.some((p) => p.status === "completed")).toBe(true);
  });

  it("click without a counted impression today does not count", async () => {
    state.select.push([activeAd()], []);
    const res = await call("POST", "/10/click", { headers: { "x-user-id": "2" } });
    expect(res.json.counted).toBe(false);
  });

  it("click after cap completion still counts with today's impression", async () => {
    state.select.push([activeAd({ status: "completed", impressions: 5000 })], [{ id: 7 }]);
    state.insert.push([{ id: 8 }]);
    state.update.push([{ id: 10 }]);
    const res = await call("POST", "/10/click", { headers: { "x-user-id": "2" } });
    expect(res.json.counted).toBe(true);
  });
});

describe("pause / resume / suspend timing", () => {
  it("resume while ads are OFF suspends with the pause-compensated end date", async () => {
    state.flags.ads_enabled = false;
    const pausedAt = new Date(Date.now() - 3 * DAY);
    const endsAt = new Date(Date.now() - 1 * DAY); // nominal end passed while paused
    const paused = campaign({
      status: "paused", paidAmountCents: 2500,
      startsAt: new Date(Date.now() - 8 * DAY), endsAt, pausedAt,
    });
    state.update.push([], [{ id: 10 }]); // completeExpired, resume update
    state.select.push([paused], [campaign({ status: "suspended" })], []);
    const res = await call("PATCH", "/10", { body: { action: "resume" }, headers: { "x-user-id": "1" } });
    expect(res.status).toBe(200);
    const set = state.setPayloads[1];
    expect(set.status).toBe("suspended");
    expect((set.endsAt as Date).getTime()).toBeGreaterThan(Date.now() + 1.9 * DAY);
  });

  it("pausing a suspended campaign preserves the original stop time", async () => {
    const suspendedAt = new Date(Date.now() - 2 * DAY);
    const suspended = campaign({
      status: "suspended", paidAmountCents: 2500, suspendedAt,
      startsAt: new Date(Date.now() - 4 * DAY), endsAt: new Date(Date.now() + 3 * DAY),
    });
    state.update.push([], [{ id: 10 }]);
    state.select.push([suspended], [campaign({ status: "paused" })], []);
    const res = await call("PATCH", "/10", { body: { action: "pause" }, headers: { "x-user-id": "1" } });
    expect(res.status).toBe(200);
    expect(state.setPayloads[1].status).toBe("paused");
    expect(state.setPayloads[1].pausedAt).toEqual(suspendedAt);
  });

  it("toggle OFF suspends active ads; toggle ON resumes with time added back", async () => {
    state.update.push([], [{ id: 10 }, { id: 11 }]); // completeExpired, suspend
    await applyAdsEnabledToggle(false);
    expect(state.setPayloads[1].status).toBe("suspended");
    expect(state.setPayloads[1].suspendedAt).toBeInstanceOf(Date);

    const now = Date.now();
    const neverStarted = campaign({ status: "suspended", paidAmountCents: 2500, suspendedAt: new Date(now - 5 * DAY) });
    const midFlight = campaign({
      id: 11, status: "suspended", paidAmountCents: 2500,
      startsAt: new Date(now - 9 * DAY), endsAt: new Date(now - 2 * DAY),
      suspendedAt: new Date(now - 5 * DAY),
    });
    state.setPayloads = [];
    state.select.push([neverStarted, midFlight]);
    state.update.push([{ id: 10 }], [{ id: 11 }]);
    await applyAdsEnabledToggle(true);
    expect(state.setPayloads[0].status).toBe("active");
    expect((state.setPayloads[0].endsAt as Date).getTime()).toBeGreaterThan(now + 6.9 * DAY);
    expect(state.setPayloads[1].status).toBe("active");
    // Nominal end was 2 days ago; 5 suspended days are added back.
    expect((state.setPayloads[1].endsAt as Date).getTime()).toBeGreaterThan(now + 2.9 * DAY);
  });
});

describe("admin reject + refund credit + stats", () => {
  it("rejecting a paused paid campaign credits unused time from the pause moment", async () => {
    const start = new Date(Date.now() - 30 * DAY);
    const paused = campaign({
      status: "paused", paidAmountCents: 2500,
      startsAt: start, endsAt: new Date(start.getTime() + 10 * DAY),
      pausedAt: new Date(start.getTime() + 2 * DAY),
    });
    state.update.push([], [{ id: 10 }]);
    state.select.push([paused]);
    const res = await call("POST", "/10/reject", {
      body: { adminNote: "policy" }, headers: { "x-user-id": "99", "x-role": "admin" },
    });
    expect(res.status).toBe(200);
    expect(res.json.refundCreditCents).toBe(2000); // 8/10 days unused
    expect(res.json.refundStatus).toBe("credit_owed");
  });

  it("non-admin cannot reject; admin can mark the credit paid", async () => {
    expect((await call("POST", "/10/reject", { body: {}, headers: { "x-user-id": "2" } })).status).toBe(403);
    state.select.push([campaign({ status: "rejected", refundCreditCents: 2000, refundStatus: "credit_owed" })]);
    state.update.push([{ id: 10 }]);
    const res = await call("PATCH", "/10/refund", {
      body: {}, headers: { "x-user-id": "99", "x-role": "admin" },
    });
    expect(res.status).toBe(200);
    expect(res.json.refundStatus).toBe("refunded");
    // Mark-paid is audit-logged in the same transaction.
    expect(state.insertPayloads).toContainEqual(expect.objectContaining({
      action: "ad_refund_paid", targetType: "ad_campaign", targetId: 10,
    }));
  });

  it("admin list honours limit/offset/status and returns totals (single handler)", async () => {
    state.update.push([]); // completeExpired
    state.select.push(
      [{ campaign: campaign({ status: "active" }), advertiserUsername: "ada", advertiserDisplayName: "Ada" }],
      [{ paidCents: 2500, refundOwedCents: 0, activeCount: 1, suspendedCount: 0 }],
      [], // event stats
    );
    const res = await call("GET", "/admin?status=active&limit=5&offset=0", {
      headers: { "x-user-id": "99", "x-role": "admin" },
    });
    expect(res.status).toBe(200);
    expect(res.json.limit).toBe(5);
    expect(res.json.totals.paidCents).toBe(2500);
    expect(res.json.campaigns[0].advertiserUsername).toBe("ada");

    const bad = await call("GET", "/admin?status=nope", {
      headers: { "x-user-id": "99", "x-role": "admin" },
    });
    expect(bad.status).toBe(400);
  });

  it("advertiser stats come from counted events with CTR", async () => {
    state.update.push([]); // completeExpired
    state.select.push(
      [campaign({ status: "active", impressions: 999, clicks: 999 })],
      [
        { campaignId: 10, type: "impression", total: 200 },
        { campaignId: 10, type: "click", total: 10 },
      ],
    );
    const res = await call("GET", "/my", { headers: { "x-user-id": "1" } });
    expect(res.json.campaigns[0].impressions).toBe(200);
    expect(res.json.campaigns[0].clicks).toBe(10);
    expect(res.json.campaigns[0].ctr).toBeCloseTo(0.05);
  });
});
