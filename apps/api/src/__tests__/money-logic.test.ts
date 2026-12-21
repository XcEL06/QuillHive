import { describe, expect, it } from "vitest";
import {
  amountsMatch,
  canReapply,
  canTransitionCommission,
  canTransitionWithdraw,
  extendedBoostEndsAt,
  generateTxRef,
  isAllowedRedirectUrl,
  isCommissionExpired,
  isJobDue,
  isPublicJob,
  isValidSplit,
  orderAdsForDelivery,
  paymentCovers,
  rateWithinBudget,
  refundCreditCents,
  resumedAdEndsAt,
  sumByCurrencyCents,
  toCents,
  verifyFlutterwaveWebhookHash,
  withdrawableCents,
} from "../features/payments/money.logic";
import { verifyWebhookSignature } from "../features/payments/flutterwave.service";

describe("integer cents money handling", () => {
  it("float32-stored 19.99 verifies against a 19.99 charge", () => {
    const float32 = Math.fround(19.99); // 19.989999771118164
    expect(float32).not.toBe(19.99);
    expect(toCents(float32)).toBe(1999);
    expect(amountsMatch(float32, 19.99)).toBe(true);
    expect(amountsMatch(19.98, 19.99)).toBe(false);
  });

  it("payment must cover amount AND currency (ad cheap-currency attack)", () => {
    expect(paymentCovers(25, "USD", 2500, "USD")).toBe(true);
    expect(paymentCovers(25, "NGN", 2500, "USD")).toBe(false);
    expect(paymentCovers(24.99, "USD", 2500, "USD")).toBe(false);
    expect(paymentCovers(5000, "NGN", 500000, "NGN")).toBe(true);
  });

  it("sums per currency, never across currencies", () => {
    expect(sumByCurrencyCents([
      { amount: 10, currency: "USD" },
      { amount: 5.5, currency: "usd" },
      { amount: 1000, currency: "NGN" },
    ])).toEqual({ USD: 1550, NGN: 100000 });
  });

  it("tx refs carry 128 bits of entropy and do not repeat", () => {
    const refs = new Set(Array.from({ length: 200 }, () => generateTxRef("QH-SVC-1")));
    expect(refs.size).toBe(200);
    for (const ref of refs) expect(ref).toMatch(/^QH-SVC-1-[0-9a-f]{32}$/);
  });
});

describe("Flutterwave webhook hash", () => {
  it("verif-hash is the dashboard secret hash verbatim, not an HMAC", () => {
    expect(verifyFlutterwaveWebhookHash("my-secret-hash", "my-secret-hash")).toBe(true);
    expect(verifyFlutterwaveWebhookHash("wrong", "my-secret-hash")).toBe(false);
    expect(verifyFlutterwaveWebhookHash(undefined, "my-secret-hash")).toBe(false);
    expect(verifyFlutterwaveWebhookHash("my-secret-hash", undefined)).toBe(false);
  });

  it("payments service uses the configured webhook hash env", () => {
    const previous = process.env.FLUTTERWAVE_WEBHOOK_HASH;
    process.env.FLUTTERWAVE_WEBHOOK_HASH = "dashboard-hash";
    try {
      expect(verifyWebhookSignature('{"event":"charge.completed"}', "dashboard-hash")).toBe(true);
      expect(verifyWebhookSignature('{"event":"charge.completed"}', "anything-else")).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.FLUTTERWAVE_WEBHOOK_HASH;
      else process.env.FLUTTERWAVE_WEBHOOK_HASH = previous;
    }
  });
});

describe("redirect allowlist (no open redirect)", () => {
  const env = { PUBLIC_APP_URL: "https://quillhive.pages.dev" };
  it("allows QuillHive origins and localhost", () => {
    expect(isAllowedRedirectUrl("https://quillhive.pages.dev/payments/complete", env)).toBe(true);
    expect(isAllowedRedirectUrl("https://preview.quillhive.pages.dev/payments/complete", env)).toBe(true);
    expect(isAllowedRedirectUrl("http://localhost:5173/payments/complete", env)).toBe(true);
  });
  it("rejects external, lookalike and credentialed URLs", () => {
    expect(isAllowedRedirectUrl("https://evil.example/phish", env)).toBe(false);
    expect(isAllowedRedirectUrl("https://quillhive.pages.dev.evil.example/", env)).toBe(false);
    expect(isAllowedRedirectUrl("https://user:pass@quillhive.pages.dev/", env)).toBe(false);
    expect(isAllowedRedirectUrl("javascript:alert(1)", env)).toBe(false);
    expect(isAllowedRedirectUrl("http://quillhive.pages.dev/", env)).toBe(false);
  });
});

describe("commission state machine", () => {
  it("allows the full happy path with the right actors", () => {
    expect(canTransitionCommission("pending", "counter_offered", "creator")).toBe(true);
    expect(canTransitionCommission("counter_offered", "accepted", "buyer")).toBe(true);
    expect(canTransitionCommission("accepted", "delivered", "creator")).toBe(true);
    expect(canTransitionCommission("delivered", "completed", "buyer")).toBe(true);
    expect(canTransitionCommission("delivered", "accepted", "buyer")).toBe(true); // revisions
  });
  it("rejects invalid transitions and wrong actors", () => {
    expect(canTransitionCommission("pending", "completed", "buyer")).toBe(false);
    expect(canTransitionCommission("pending", "accepted", "buyer")).toBe(false);
    expect(canTransitionCommission("completed", "cancelled", "buyer")).toBe(false);
    expect(canTransitionCommission("declined", "accepted", "creator")).toBe(false);
    expect(canTransitionCommission("payment_pending", "accepted", "creator")).toBe(false);
    expect(canTransitionCommission("accepted", "completed", "creator")).toBe(false);
  });
  it("expiry only for unanswered commissions past deadline", () => {
    const past = new Date(Date.now() - 1000);
    expect(isCommissionExpired("pending", past)).toBe(true);
    expect(isCommissionExpired("accepted", past)).toBe(false);
    expect(isCommissionExpired("pending", null)).toBe(false);
  });
});

describe("earnings release and withdrawals", () => {
  const earnings = [
    { netAmount: 100, currency: "USD", status: "available" },
    { netAmount: 50, currency: "USD", status: "pending" },
    { netAmount: 1000, currency: "NGN", status: "available" },
  ];
  it("only released earnings in the same currency are withdrawable", () => {
    expect(withdrawableCents(earnings, [], "USD")).toBe(10000);
    expect(withdrawableCents(earnings, [], "NGN")).toBe(100000);
    expect(withdrawableCents(earnings, [], "EUR")).toBe(0);
  });
  it("pending/approved/paid requests reserve; rejected frees", () => {
    const requests = [
      { amount: 30, currency: "USD", status: "pending" },
      { amount: 20, currency: "USD", status: "rejected" },
      { amount: 10, currency: "USD", status: "paid" },
    ];
    expect(withdrawableCents(earnings, requests, "USD")).toBe(6000);
  });
  it("withdraw transitions are guarded", () => {
    expect(canTransitionWithdraw("pending", "approved")).toBe(true);
    expect(canTransitionWithdraw("approved", "paid")).toBe(true);
    expect(canTransitionWithdraw("pending", "paid")).toBe(false);
    expect(canTransitionWithdraw("paid", "rejected")).toBe(false);
    expect(canTransitionWithdraw("rejected", "approved")).toBe(false);
  });
});

describe("boost/ad time accounting", () => {
  const now = new Date("2026-12-21T00:00:00Z");
  it("re-boost extends from the current end instead of resetting", () => {
    const existing = new Date("2026-12-23T00:00:00Z");
    expect(extendedBoostEndsAt(existing, 48, now).toISOString()).toBe("2026-12-25T00:00:00.000Z");
    expect(extendedBoostEndsAt(new Date("2026-12-20T00:00:00Z"), 48, now).toISOString())
      .toBe("2026-12-23T00:00:00.000Z");
  });
  it("ad pause does not burn paid days", () => {
    const endsAt = new Date("2026-12-28T00:00:00Z");
    const pausedAt = new Date("2026-12-22T00:00:00Z");
    const resumed = resumedAdEndsAt(endsAt, pausedAt, new Date("2026-12-25T00:00:00Z"));
    expect(resumed?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });
  it("refund credit is pro-rata for unused time", () => {
    const start = new Date("2026-12-21T00:00:00Z");
    const end = new Date("2026-12-28T00:00:00Z");
    expect(refundCreditCents(7000, start, end, new Date("2026-12-24T12:00:00Z"))).toBe(3500);
    expect(refundCreditCents(7000, start, end, start)).toBe(7000);
    expect(refundCreditCents(7000, start, end, end)).toBe(0);
    expect(refundCreditCents(0, start, end, start)).toBe(0);
  });
});

describe("workspace visibility and applications", () => {
  const base = {
    isActive: true, isApproved: true, moderationStatus: "published",
    expiresAt: new Date(Date.now() + 86400000), createdAt: new Date(),
  };
  it("only active approved published unexpired jobs are public", () => {
    expect(isPublicJob(base)).toBe(true);
    expect(isPublicJob({ ...base, isActive: false })).toBe(false);
    expect(isPublicJob({ ...base, moderationStatus: "under_review" })).toBe(false);
    expect(isPublicJob({ ...base, expiresAt: new Date(Date.now() - 1000) })).toBe(false);
  });
  it("re-apply after rejection/cancel, never after accept", () => {
    expect(canReapply(null)).toBe(true);
    expect(canReapply("rejected")).toBe(true);
    expect(canReapply("cancelled")).toBe(true);
    expect(canReapply("accepted")).toBe(false);
    expect(canReapply("completed")).toBe(false);
    expect(canReapply("pending")).toBe(false);
  });
  it("rate comparison is same-currency only", () => {
    expect(rateWithinBudget(20, "USD", 25, "USD")).toBe(true);
    expect(rateWithinBudget(20, "NGN", 25, "USD")).toBe(false);
    expect(rateWithinBudget(null, "USD", 25, "USD")).toBe(false);
  });
  it("split must sum to 100", () => {
    expect(isValidSplit({ A: 50, B: 50 })).toBe(true);
    expect(isValidSplit({ A: 60, B: 30 })).toBe(false);
    expect(isValidSplit({})).toBe(true);
    expect(isValidSplit({ A: 120 })).toBe(false);
  });
});

describe("ad delivery fairness and cron claims", () => {
  it("least-delivered share first, oldest wins ties", () => {
    const ads = [
      { id: 1, impressions: 900, impressionCap: 1000, createdAt: new Date("2026-12-01") },
      { id: 2, impressions: 10, impressionCap: 1000, createdAt: new Date("2026-12-20") },
      { id: 3, impressions: 10, impressionCap: 1000, createdAt: new Date("2026-12-10") },
    ];
    expect(orderAdsForDelivery(ads).map((a) => a.id)).toEqual([3, 2, 1]);
  });
  it("interval jobs are due only after the interval", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    expect(isJobDue(null, 86400000, now)).toBe(true);
    expect(isJobDue(new Date("2026-12-21T00:00:00Z"), 86400000, now)).toBe(false);
    expect(isJobDue(new Date("2026-12-20T00:00:00Z"), 86400000, now)).toBe(true);
  });
});
