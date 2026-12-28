import { createServer, type Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Boost payment chain with mocked gateways (no live payments):
 * verify-return + webhook, duplicate callbacks, wrong amount/post/currency,
 * eligibility at checkout, pause/resume/cancel.
 */
const state = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  updates: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<Record<string, unknown>>,
  insertReturning: [{ id: 9 }] as unknown[],
  flwVerify: null as unknown,
  stripeEvent: null as unknown,
  stripeSession: null as unknown,
  boostEnabled: true,
}));

vi.mock("@workspace/db", () => {
  const selectBuilder = () => {
    const result = state.selectQueue.shift() ?? [];
    const builder: Record<string, unknown> = {};
    for (const method of ["from", "where", "orderBy", "leftJoin"]) {
      builder[method] = () => builder;
    }
    builder.limit = () => Promise.resolve(result);
    builder.then = (resolve: (value: unknown) => unknown) => resolve(result);
    return builder;
  };
  const db: Record<string, unknown> = {
    select: vi.fn(() => selectBuilder()),
    execute: vi.fn().mockResolvedValue({ rows: [] }),
    insert: vi.fn(() => ({
      values: (value: Record<string, unknown>) => {
        state.inserts.push(value);
        return {
          returning: () => Promise.resolve(state.insertReturning),
          then: (resolve: (value: unknown) => unknown) => resolve(undefined),
        };
      },
    })),
    update: vi.fn(() => ({
      set: (value: Record<string, unknown>) => {
        state.updates.push(value);
        return {
          where: () => ({
            returning: () => Promise.resolve([{ id: 9 }]),
            then: (resolve: (value: unknown) => unknown) => resolve(undefined),
          }),
        };
      },
    })),
  };
  db.transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(db));
  return { db };
});

vi.mock("@workspace/db/schema", () => {
  const table = (fields: string[]) =>
    Object.fromEntries(fields.map((f) => [f, f]));
  return {
    boostRequestsTable: table([
      "id", "userId", "postId", "plan", "durationHours", "reachMultiplier",
      "placementPriority", "targeting", "status", "adminNote", "reviewedBy",
      "reviewedAt", "boostStartsAt", "boostEndsAt", "stripeSessionId",
      "flwTxRef", "flwTransactionId", "paidAmountCents", "refundCreditCents",
      "refundStatus", "pausedAt", "paymentReference", "createdAt",
    ]),
    postsTable: table([
      "id", "authorId", "title", "type", "isPublished", "isDeleted",
      "isArchived", "distributionLimited", "moderationHiddenAt",
      "scheduledAt", "expiresAt", "groupId", "visibility",
    ]),
    adminLogsTable: table(["id", "adminId", "action", "targetType", "targetId", "details"]),
    usersTable: table([
      "id", "email", "displayName", "username", "profileVisibility",
      "showPostsToEveryone", "isBanned", "isDeleted",
    ]),
  };
});

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  desc: (arg: unknown) => ({ desc: arg }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  gt: (a: unknown, b: unknown) => ({ gt: [a, b] }),
  inArray: (a: unknown, b: unknown) => ({ inArray: [a, b] }),
  ne: (a: unknown, b: unknown) => ({ ne: [a, b] }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: strings, values }),
}));

vi.mock("../middleware/admin", () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { currentUser: unknown }).currentUser = { id: 7, role: "user" };
    next();
  },
  requirePermission: (_permission: string) => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { currentUser: unknown }).currentUser = { id: 1, role: "super_admin" };
    next();
  },
}));

vi.mock("../middleware/featureFlag", () => ({
  requireFeatureFlag: (key: string) => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (key === "boost_enabled" && !state.boostEnabled) {
      return res.status(403).json({ error: "feature_disabled", feature: key });
    }
    next();
  },
}));
vi.mock("../lib/featureFlags", () => ({
  isFeatureEnabled: async (key: string) => key !== "boost_enabled" || state.boostEnabled,
}));

vi.mock("../features/boost/flutterwave.service", () => ({
  verifyTransaction: vi.fn(async () => state.flwVerify),
  verifyWebhookSignature: vi.fn((_body: string, signature: string) => signature === "test-hash"),
  generateTxRef: vi.fn((prefix: string) => `${prefix}-testref`),
}));

vi.mock("../features/boost/stripe.service", () => ({
  constructStripeEvent: vi.fn(() => state.stripeEvent),
  createBoostCheckoutSession: vi.fn(async () => ({ id: "cs_test_1", url: "https://checkout.stripe.test/1" })),
  getStripePublishableKey: vi.fn(() => "pk_test"),
  isStripeConfigured: vi.fn(() => true),
  retrieveCheckoutSession: vi.fn(async () => state.stripeSession),
}));

vi.mock("../features/notifications/notification.service", () => ({ notify: vi.fn(async () => {}) }));
vi.mock("../features/email/email.service", () => ({ sendEmail: vi.fn(async () => {}) }));
vi.mock("../lib/cache", () => ({ deleteCachePattern: vi.fn(async () => {}) }));
vi.mock("../lib/memCache", () => ({ memDeletePattern: vi.fn() }));
vi.mock("../lib/appUrl", () => ({ appUrl: () => "https://quillhive.pages.dev" }));
vi.mock("../lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { boostRouter } from "../features/boost/boost.routes";

const eligiblePost = {
  id: 42, authorId: 7, title: "Post", type: "post", isPublished: true,
  isDeleted: false, isArchived: false, distributionLimited: false,
  moderationHiddenAt: null, scheduledAt: null, expiresAt: null,
  groupId: null, visibility: "public",
  authorProfileVisibility: "public", authorShowPostsToEveryone: true,
  authorIsBanned: false, authorIsDeleted: false,
};

function pendingBoost(overrides: Record<string, unknown> = {}) {
  return {
    id: 9, userId: 7, postId: 42, plan: "starter", durationHours: 48,
    reachMultiplier: 3.5, placementPriority: 10, status: "pending_payment",
    flwTxRef: "qh-boost-test", paidAmountCents: null, refundCreditCents: 0,
    refundStatus: null, paymentReference: null,
    boostStartsAt: null, boostEndsAt: null, pausedAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("boost payment chain (mocked gateways)", () => {
  let server: Server | undefined;
  let origin = "";

  beforeEach(async () => {
    state.selectQueue = [];
    state.updates = [];
    state.inserts = [];
    state.boostEnabled = true;
    state.flwVerify = {
      status: "successful", amount: 5, currency: "USD",
      txRef: "qh-boost-test", transactionId: 123, flwRef: "FLW-REF-1", meta: {},
    };
    // Full Flutterwave config: checkout is only offered when public +
    // secret + webhook hash are all set (honest availability).
    process.env.FLW_PUBLIC_KEY = "FLWPUBK-test";
    process.env.FLW_SECRET_KEY = "FLWSECK-test";
    process.env.FLW_WEBHOOK_SECRET = "test-webhook-hash";
    const app = express();
    app.use(express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }));
    app.use("/api/boost", boostRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server!.close((err) => (err ? reject(err) : resolve())));
    }
    server = undefined;
    vi.clearAllMocks();
  });

  it("Flutterwave verify-return activates the boost on the correct post", async () => {
    const row = pendingBoost();
    // lookup by tx_ref, then inside tx: row, post, other boosts
    state.selectQueue = [[row], [row], [eligiblePost], []];
    const res = await fetch(`${origin}/api/boost/verify-payment?tx_ref=qh-boost-test&transaction_id=123`);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; boostEndsAt: string };
    expect(body.ok).toBe(true);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      status: "approved", paidAmountCents: 500, paymentReference: "FLW-REF-1",
    });
    const ends = new Date(body.boostEndsAt).getTime();
    expect(ends - Date.now()).toBeGreaterThan(47 * 3_600_000);
    expect(ends - Date.now()).toBeLessThan(49 * 3_600_000);
  });

  it("re-boost stacks after the live window", async () => {
    const row = pendingBoost();
    const liveEnd = new Date(Date.now() + 24 * 3_600_000);
    state.selectQueue = [
      [row], [row], [eligiblePost],
      [{ status: "approved", boostStartsAt: new Date(Date.now() - 24 * 3_600_000), boostEndsAt: liveEnd }],
    ];
    const res = await fetch(`${origin}/api/boost/verify-payment?tx_ref=qh-boost-test&transaction_id=123`);
    const body = await res.json() as { boostStartsAt: string; boostEndsAt: string };
    expect(new Date(body.boostStartsAt).getTime()).toBe(liveEnd.getTime());
    expect(new Date(body.boostEndsAt).getTime()).toBe(liveEnd.getTime() + 48 * 3_600_000);
  });

  it("duplicate Flutterwave webhook does not double-extend", async () => {
    const row = pendingBoost({
      status: "approved", paidAmountCents: 500, paymentReference: "FLW-REF-1",
      boostStartsAt: new Date(), boostEndsAt: new Date(Date.now() + 48 * 3_600_000),
    });
    state.selectQueue = [[row], [row]];
    const res = await fetch(`${origin}/api/boost/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "verif-hash": "test-hash" },
      body: JSON.stringify({
        event: "charge.completed",
        data: { id: 123, status: "successful", amount: 5, tx_ref: "qh-boost-test" },
      }),
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(0);
  });

  it("wrong amount and wrong tx_ref never activate", async () => {
    const row = pendingBoost();
    state.flwVerify = { ...(state.flwVerify as object), amount: 1 };
    state.selectQueue = [[row], [row]];
    let res = await fetch(`${origin}/api/boost/verify-payment?tx_ref=qh-boost-test&transaction_id=123`);
    expect(res.status).toBe(402);
    expect(state.updates).toHaveLength(0);

    state.flwVerify = {
      status: "successful", amount: 5, currency: "USD",
      txRef: "qh-boost-other-post", transactionId: 124, flwRef: "FLW-REF-2", meta: {},
    };
    state.selectQueue = [[row]];
    res = await fetch(`${origin}/api/boost/verify-payment?tx_ref=qh-boost-test&transaction_id=124`);
    expect(res.status).toBe(402);
    expect(state.updates).toHaveLength(0);
  });

  it("Stripe webhook: wrong-post metadata and wrong currency never activate", async () => {
    const row = pendingBoost();
    const metadata = { boostRequestId: "9", postId: "999", userId: "7", plan: "starter" };
    state.stripeEvent = {
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_1", amount_received: 500, currency: "usd", metadata } },
    };
    state.selectQueue = [[row]];
    let res = await fetch(`${origin}/api/boost/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "sig" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(0);

    state.stripeEvent = {
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_1", amount_received: 50000, currency: "ngn",
          metadata: { ...metadata, postId: "42" },
        },
      },
    };
    state.selectQueue = [[row], [row]];
    res = await fetch(`${origin}/api/boost/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "sig" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(0);
  });

  it("Stripe checkout + payment-intent callbacks for one payment activate once", async () => {
    const row = pendingBoost();
    const metadata = { boostRequestId: "9", postId: "42", userId: "7", plan: "starter" };
    state.stripeEvent = {
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_1", payment_status: "paid", amount_total: 500, currency: "usd",
          payment_intent: "pi_1", metadata,
        },
      },
    };
    state.selectQueue = [[row], [row], [eligiblePost], []];
    let res = await fetch(`${origin}/api/boost/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "sig" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    const firstEnds = state.updates[0].boostEndsAt;

    // Same payment, second event type: row now carries the intent reference.
    const approved = pendingBoost({
      status: "approved", paidAmountCents: 500, paymentReference: "pi_1",
      boostStartsAt: state.updates[0].boostStartsAt, boostEndsAt: firstEnds,
    });
    state.stripeEvent = {
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_1", amount_received: 500, currency: "usd", metadata } },
    };
    state.selectQueue = [[approved], [approved]];
    res = await fetch(`${origin}/api/boost/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "sig" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(1);
  });

  it("checkout refuses ineligible posts and unsupported targeting before charging", async () => {
    state.selectQueue = [[{ ...eligiblePost, isPublished: false }]];
    let res = await fetch(`${origin}/api/boost/init-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postId: 42, plan: "starter" }),
    });
    expect(res.status).toBe(409);
    expect(state.inserts).toHaveLength(0);

    res = await fetch(`${origin}/api/boost/init-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postId: 42, plan: "starter", targeting: { country: "NG" } }),
    });
    expect(res.status).toBe(400);
    expect(state.inserts).toHaveLength(0);
  });

  it("payment for a post that became ineligible records a full refund credit", async () => {
    const row = pendingBoost();
    state.selectQueue = [[row], [row], [{ ...eligiblePost, distributionLimited: true }]];
    const res = await fetch(`${origin}/api/boost/verify-payment?tx_ref=qh-boost-test&transaction_id=123`);
    expect(res.status).toBe(402);
    const body = await res.json() as { refundCreditCents: number };
    expect(body.refundCreditCents).toBe(500);
    expect(state.updates[0]).toMatchObject({
      status: "rejected", refundCreditCents: 500, refundStatus: "credit_owed",
    });
  });

  it("owner can pause, resume without burning time, and cancel for a credit", async () => {
    const endsAt = new Date(Date.now() + 40 * 3_600_000);
    const live = pendingBoost({
      status: "approved", paidAmountCents: 500,
      boostStartsAt: new Date(Date.now() - 8 * 3_600_000), boostEndsAt: endsAt,
    });
    state.selectQueue = [[live]];
    let res = await fetch(`${origin}/api/boost/9/pause`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    expect(state.updates[0]).toMatchObject({ status: "paused" });

    const pausedAt = new Date(Date.now() - 10 * 3_600_000);
    const paused = pendingBoost({
      status: "paused", paidAmountCents: 500, pausedAt,
      boostStartsAt: new Date(Date.now() - 18 * 3_600_000), boostEndsAt: endsAt,
    });
    state.selectQueue = [[paused], [eligiblePost]];
    res = await fetch(`${origin}/api/boost/9/resume`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    const resumed = await res.json() as { boostEndsAt: string };
    expect(new Date(resumed.boostEndsAt).getTime() - endsAt.getTime())
      .toBeGreaterThan(9.9 * 3_600_000);

    state.selectQueue = [[live], []];
    res = await fetch(`${origin}/api/boost/9/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    const cancelled = await res.json() as { refundCreditCents: number };
    expect(cancelled.refundCreditCents).toBeGreaterThan(0);
    expect(cancelled.refundCreditCents).toBeLessThan(500);
  });

  it("boost_enabled OFF blocks new checkouts, ON lets them through", async () => {
    state.boostEnabled = false;
    for (const path of ["/api/boost/init-payment", "/api/boost/stripe/init-payment"]) {
      const res = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId: 42, plan: "starter" }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "feature_disabled", feature: "boost_enabled" });
    }
    expect(state.inserts).toHaveLength(0);
    const methods = await (await fetch(`${origin}/api/boost/payment-methods`)).json() as { boostEnabled: boolean };
    expect(methods.boostEnabled).toBe(false);

    state.boostEnabled = true;
    state.selectQueue = [[{ ...eligiblePost, isPublished: false }]];
    const res = await fetch(`${origin}/api/boost/init-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postId: 42, plan: "starter" }),
    });
    // Past the flag gate: fails on eligibility, not feature_disabled.
    expect(res.status).toBe(409);
  });

  it("admin marks an owed boost refund paid, audited; settled credit is 409", async () => {
    const owed = pendingBoost({ status: "rejected", paidAmountCents: 500, refundCreditCents: 320, refundStatus: "credit_owed" });
    state.selectQueue = [[owed]];
    let res = await fetch(`${origin}/api/boost/9/refund`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, refundCreditCents: 320, refundStatus: "refunded" });
    expect(state.updates[0]).toMatchObject({ refundStatus: "refunded" });
    expect(state.inserts).toContainEqual(expect.objectContaining({ action: "boost_refund_paid", targetType: "boost_request", targetId: 9 }));

    state.selectQueue = [[{ ...owed, refundStatus: "refunded" }]];
    res = await fetch(`${origin}/api/boost/9/refund`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    expect(res.status).toBe(409);
  });
});
