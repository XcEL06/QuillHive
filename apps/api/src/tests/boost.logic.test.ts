import { describe, expect, it } from "vitest";
import {
  boostIneligibilityReason,
  boostMetadataMatches,
  computeBoostWindow,
  decideBoostPayment,
  isBoostActive,
  mergeBoostedCandidates,
  resumedBoostEndsAt,
  strongestBoostByPost,
  summarizeBoostSpend,
} from "../features/boost/boost.logic";
import { calculateRankingScore } from "../features/posts/ranking.service";

const now = new Date("2026-12-21T00:00:00Z");
const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);
const post = { content: "A sufficiently substantial post for ranking." };

describe("paid boost changes feed ordering for that specific post", () => {
  it("injects an actively boosted older post into the newest-first candidate window", () => {
    const candidates = Array.from({ length: 200 }, (_, i) => ({ id: 1000 - i }));
    const boostedOldPost = { id: 42 };
    const merged = mergeBoostedCandidates(candidates, [boostedOldPost]);
    expect(merged.map((p) => p.id)).toContain(42);
    expect(merged).toHaveLength(201);
    // Already-present boosted posts are not duplicated.
    expect(mergeBoostedCandidates(candidates, [{ id: 1000 }])).toHaveLength(200);
  });

  it("ranks the boosted post above an otherwise identical unboosted post", () => {
    const active = strongestBoostByPost([
      { postId: 42, status: "approved", boostStartsAt: hours(-1), boostEndsAt: hours(47), reachMultiplier: 3.5, placementPriority: 10 },
      { postId: 43, status: "approved", boostStartsAt: hours(-1), boostEndsAt: hours(47), reachMultiplier: 3.5, placementPriority: 30 },
      { postId: 42, status: "approved", boostStartsAt: hours(-1), boostEndsAt: hours(47), reachMultiplier: 3.5, placementPriority: 30 },
    ], now);
    // Strongest boost wins per post, regardless of row order.
    expect(active.get(42)?.placementPriority).toBe(30);

    const base = { author: {}, post, ageHours: 100, engagementScore: 5 };
    const boostedScore = calculateRankingScore({ ...base, activeBoost: active.get(42) });
    const unboostedScore = calculateRankingScore({ ...base, activeBoost: active.get(999) ?? null });
    expect(boostedScore).toBeGreaterThan(unboostedScore);
  });

  it("expiry (and pause/queue) removes the ranking effect", () => {
    const rows = [
      { postId: 1, status: "approved", boostStartsAt: hours(-50), boostEndsAt: hours(-2), reachMultiplier: 3.5, placementPriority: 30 },
      { postId: 2, status: "paused", boostStartsAt: hours(-1), boostEndsAt: hours(47), reachMultiplier: 3.5, placementPriority: 30 },
      { postId: 3, status: "approved", boostStartsAt: hours(24), boostEndsAt: hours(72), reachMultiplier: 3.5, placementPriority: 30 },
      { postId: 4, status: "approved", boostStartsAt: hours(-1), boostEndsAt: null, reachMultiplier: 3.5, placementPriority: 30 },
    ];
    const active = strongestBoostByPost(rows, now);
    expect(active.size).toBe(0);
    for (const row of rows) expect(isBoostActive(row, now)).toBe(false);
  });
});

describe("payment decisions", () => {
  const base = { status: "pending_payment", plan: "starter", amountCents: 500, currency: "USD", reference: "ref-1" };

  it("activates on a covering payment in the right currency", () => {
    expect(decideBoostPayment(base)).toBe("activate");
    expect(decideBoostPayment({ ...base, amountCents: 600 })).toBe("activate");
  });

  it("wrong amount or wrong currency never activates", () => {
    expect(decideBoostPayment({ ...base, amountCents: 499 })).toBe("reject");
    expect(decideBoostPayment({ ...base, amountCents: 50000, currency: "NGN" })).toBe("reject");
    expect(decideBoostPayment({ ...base, plan: "nope" })).toBe("reject");
  });

  it("duplicate callback with the same reference is an idempotent no-op", () => {
    expect(decideBoostPayment({ ...base, status: "approved", processedReference: "ref-1" }))
      .toBe("already_processed");
    // A distinct second payment delivers more time instead of vanishing.
    expect(decideBoostPayment({ ...base, status: "approved", processedReference: "ref-0" }))
      .toBe("activate");
    // Paid after rejection: refund credit, not silent retention.
    expect(decideBoostPayment({ ...base, status: "rejected" })).toBe("refund_credit");
  });

  it("gateway metadata must name the exact boost, post, buyer and plan", () => {
    const metadata = { boostRequestId: "9", postId: "42", userId: "7", plan: "starter" };
    const expected = { boostRequestId: 9, postId: 42, userId: 7, plan: "starter" };
    expect(boostMetadataMatches(metadata, expected)).toBe(true);
    expect(boostMetadataMatches({ ...metadata, postId: "43" }, expected)).toBe(false);
    expect(boostMetadataMatches({ ...metadata, userId: "8" }, expected)).toBe(false);
    expect(boostMetadataMatches({ ...metadata, plan: "growth" }, expected)).toBe(false);
    expect(boostMetadataMatches(undefined, expected)).toBe(false);
  });
});

describe("boost window accounting", () => {
  it("re-boost stacks after the live window instead of overlapping it", () => {
    const window = computeBoostWindow({
      others: [{ status: "approved", boostStartsAt: hours(-24), boostEndsAt: hours(24) }],
      durationHours: 48,
      now,
    });
    expect(window.boostStartsAt.toISOString()).toBe(hours(24).toISOString());
    expect(window.boostEndsAt.toISOString()).toBe(hours(72).toISOString());
  });

  it("first boost starts now; paused resume does not burn paid time", () => {
    const window = computeBoostWindow({ others: [], durationHours: 48, now });
    expect(window.boostStartsAt).toEqual(now);
    expect(window.boostEndsAt).toEqual(hours(48));
    expect(resumedBoostEndsAt(hours(40), hours(-10), now)).toEqual(hours(50));
  });
});

describe("eligibility", () => {
  const eligible = {
    type: "post", isPublished: true, isDeleted: false, isArchived: false,
    distributionLimited: false, moderationHiddenAt: null, scheduledAt: null,
    expiresAt: null, groupId: null, visibility: "public",
  };
  const author = { profileVisibility: "public", showPostsToEveryone: true, isBanned: false, isDeleted: false };

  it("allows a published public post by a public author", () => {
    expect(boostIneligibilityReason(eligible, author, now)).toBeNull();
  });

  it("refuses posts the feed can never surface", () => {
    expect(boostIneligibilityReason({ ...eligible, isPublished: false }, author, now)).toMatch(/Publish/);
    expect(boostIneligibilityReason({ ...eligible, type: "spark" }, author, now)).toMatch(/Sparks/);
    expect(boostIneligibilityReason({ ...eligible, scheduledAt: hours(5) }, author, now)).toMatch(/scheduled/);
    expect(boostIneligibilityReason({ ...eligible, distributionLimited: true }, author, now)).toMatch(/distribution/);
    expect(boostIneligibilityReason({ ...eligible, groupId: 3 }, author, now)).toMatch(/Group/);
    expect(boostIneligibilityReason(eligible, { ...author, profileVisibility: "private" }, now)).toMatch(/public/);
  });
});

describe("spend summary", () => {
  it("counts paid boosts after expiry/revoke, net of refund credits", () => {
    const summary = summarizeBoostSpend([
      { plan: "starter", status: "expired", paidAmountCents: 500, refundCreditCents: 0, createdAt: hours(-100), reviewedAt: hours(-100), boostStartsAt: hours(-100), boostEndsAt: hours(-52) },
      { plan: "growth", status: "rejected", paidAmountCents: 1500, refundCreditCents: 750, createdAt: hours(-10), reviewedAt: hours(-10), boostStartsAt: hours(-10), boostEndsAt: hours(158) },
      { plan: "starter", status: "approved", paidAmountCents: 500, refundCreditCents: 0, createdAt: hours(-1), reviewedAt: hours(-1), boostStartsAt: hours(-1), boostEndsAt: hours(47) },
      { plan: "starter", status: "approved", paidAmountCents: 500, refundCreditCents: 0, createdAt: hours(-1), reviewedAt: hours(-1), boostStartsAt: hours(47), boostEndsAt: hours(95) },
      { plan: "spotlight", status: "pending_payment", paidAmountCents: null, refundCreditCents: 0, createdAt: now },
    ], now);
    expect(summary.totalSpendCents).toBe(500 + 750 + 500 + 500);
    // Queued extension is not counted as a second live campaign.
    expect(summary.activeCampaigns).toBe(1);
  });
});
