import { describe, expect, it } from "vitest";
import {
  adEventDedupeKey,
  adRefundCreditCents,
  effectiveAdStatus,
  impressionCapForBudget,
  isAdClickCountable,
  isAdEligibleForViewer,
  normalizeCountry,
  paymentCoversBudget,
  unsuspendedAdWindow,
  validateCreateAd,
  type DeliverableAd,
  type ViewerContext,
} from "../features/ads/ad.logic";
import { resumedAdEndsAt } from "../features/payments/money.logic";

const validInput = {
  headline: "My new book is out",
  body: "A story about the sea. Read the first chapter free.",
  destinationUrl: "https://example.com/book",
  budgetUsd: 25,
  durationDays: 7,
  targeting: { countries: ["NG", "GB"], topics: ["Fiction"], audience: "non_followers" },
};

describe("validateCreateAd", () => {
  it("accepts a valid campaign and prices impressions server-side", () => {
    const result = validateCreateAd(validInput);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.budgetCents).toBe(2500);
      expect(result.value.impressionCap).toBe(5000);
      expect(result.value.targeting).toEqual({
        countries: ["ng", "gb"],
        topics: ["fiction"],
        audience: "non_followers",
      });
    }
  });

  it("rejects out-of-range budget/duration and bad URLs", () => {
    expect(validateCreateAd({ ...validInput, budgetUsd: 1 }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, budgetUsd: 9999 }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, durationDays: 0 }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, durationDays: 31 }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, destinationUrl: "javascript:alert(1)" }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, headline: "x" }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, targeting: { audience: "robots" } }).ok).toBe(false);
  });

  it("defaults targeting to everyone/everywhere", () => {
    const result = validateCreateAd({ ...validInput, targeting: undefined });
    expect(result.ok && result.value.targeting).toEqual({ countries: [], topics: [], audience: "everyone" });
  });
});

describe("impressionCapForBudget", () => {
  it("uses $5 CPM", () => {
    expect(impressionCapForBudget(500)).toBe(1000);
    expect(impressionCapForBudget(1500)).toBe(3000);
  });
});

describe("isAdEligibleForViewer", () => {
  const now = new Date("2026-12-21T00:00:00Z");
  const ad: DeliverableAd = {
    advertiserId: 1,
    status: "active",
    startsAt: new Date("2026-12-20T00:00:00Z"),
    endsAt: new Date("2026-12-27T00:00:00Z"),
    impressions: 10,
    impressionCap: 5000,
    targeting: { countries: ["ng"], topics: ["fiction"], audience: "non_followers" },
  };
  const viewer: ViewerContext = { userId: 2, country: "NG", topicSlugs: ["fiction"], followingIds: new Set() };

  it("matches country, topic and audience", () => {
    expect(isAdEligibleForViewer(ad, viewer, now)).toBe(true);
    expect(isAdEligibleForViewer(ad, { ...viewer, country: "US" }, now)).toBe(false);
    expect(isAdEligibleForViewer(ad, { ...viewer, topicSlugs: ["poetry"] }, now)).toBe(false);
    expect(isAdEligibleForViewer(ad, { ...viewer, followingIds: new Set([1]) }, now)).toBe(false);
  });

  it("never shows to advertiser, when paused/expired/exhausted", () => {
    expect(isAdEligibleForViewer(ad, { ...viewer, userId: 1 }, now)).toBe(false);
    expect(isAdEligibleForViewer({ ...ad, status: "paused" }, viewer, now)).toBe(false);
    expect(isAdEligibleForViewer({ ...ad, endsAt: new Date("2026-12-20T00:00:00Z") }, viewer, now)).toBe(false);
    expect(isAdEligibleForViewer({ ...ad, impressions: 5000 }, viewer, now)).toBe(false);
  });
});

describe("paymentCoversBudget", () => {
  it("requires USD and full amount", () => {
    expect(paymentCoversBudget(2500, "USD", 2500)).toBe(true);
    expect(paymentCoversBudget(2499, "USD", 2500)).toBe(false);
    expect(paymentCoversBudget(2500, "NGN", 2500)).toBe(false);
  });
});

describe("country normalization (profile name vs IP code)", () => {
  it("canonicalizes names, codes and aliases to ISO alpha-2", () => {
    expect(normalizeCountry("Nigeria")).toBe("ng");
    expect(normalizeCountry("NG")).toBe("ng");
    expect(normalizeCountry("United Kingdom")).toBe("gb");
    expect(normalizeCountry("UK")).toBe("gb");
    expect(normalizeCountry("United States")).toBe("us");
    expect(normalizeCountry("Germany")).toBe("de");
    expect(normalizeCountry("DD")).toBe("de");
    expect(normalizeCountry("South Korea")).toBe("kr");
    expect(normalizeCountry("")).toBeNull();
    expect(normalizeCountry(null)).toBeNull();
    expect(normalizeCountry("Nigeriaa")).toBeNull();
    expect(normalizeCountry("XX")).toBeNull();
  });

  it("stores targeting countries as codes and rejects unknown countries", () => {
    const byName = validateCreateAd({
      ...validInput,
      targeting: { countries: ["Nigeria", "United Kingdom"], topics: [], audience: "everyone" },
    });
    expect(byName.ok && byName.value.targeting.countries).toEqual(["ng", "gb"]);
    expect(validateCreateAd({
      ...validInput,
      targeting: { countries: ["Narnia"], topics: [], audience: "everyone" },
    }).ok).toBe(false);
  });
});

describe("validateCreateAd hardening", () => {
  it("rejects non-object targeting instead of silently ignoring it", () => {
    expect(validateCreateAd({ ...validInput, targeting: "ng" }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, targeting: ["ng"] }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, targeting: { countries: [""] } }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, targeting: { topics: [42] } }).ok).toBe(false);
  });

  it("rejects string/sub-cent budgets and string durations", () => {
    expect(validateCreateAd({ ...validInput, budgetUsd: "25" }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, budgetUsd: 25.005 }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, budgetUsd: 25.5 }).ok).toBe(true);
    expect(validateCreateAd({ ...validInput, durationDays: "7" }).ok).toBe(false);
    expect(validateCreateAd({ ...validInput, durationDays: 7.5 }).ok).toBe(false);
  });

  it("rejects credential/local/private destination URLs", () => {
    for (const destinationUrl of [
      "https://user:pass@example.com/",
      "http://localhost:3000/admin",
      "http://127.0.0.1/",
      "http://192.168.1.1/",
      "http://10.0.0.5/",
      "http://172.16.0.1/",
      "https://foo.local/",
      "data:text/html,hi",
    ]) {
      expect(validateCreateAd({ ...validInput, destinationUrl }).ok, destinationUrl).toBe(false);
    }
    expect(validateCreateAd({ ...validInput, destinationUrl: "https://example.com/x" }).ok).toBe(true);
  });

  it("normalizes topic spacing and rejects over-long CTA", () => {
    const result = validateCreateAd({
      ...validInput,
      targeting: { countries: [], topics: ["Non Fiction"], audience: "everyone" },
    });
    expect(result.ok && result.value.targeting.topics).toEqual(["non-fiction"]);
    expect(validateCreateAd({ ...validInput, callToAction: "x".repeat(31) }).ok).toBe(false);
  });
});

describe("delivery eligibility matrix", () => {
  const now = new Date("2026-12-21T12:00:00Z");
  const base: DeliverableAd = {
    advertiserId: 1,
    status: "active",
    startsAt: new Date("2026-12-20T00:00:00Z"),
    endsAt: new Date("2026-12-27T00:00:00Z"),
    impressions: 0,
    impressionCap: 1000,
    targeting: { countries: [], topics: [], audience: "everyone" },
  };
  const viewer: ViewerContext = { userId: 2, countries: [], topicSlugs: [], followingIds: new Set() };

  it("untargeted ad reaches everyone except the advertiser", () => {
    expect(isAdEligibleForViewer(base, viewer, now)).toBe(true);
    expect(isAdEligibleForViewer(base, { ...viewer, userId: 1 }, now)).toBe(false);
  });

  it("country targeting matches profile name OR IP code, empty does not shadow", () => {
    const ad = { ...base, targeting: { countries: ["ng"], topics: [], audience: "everyone" as const } };
    expect(isAdEligibleForViewer(ad, { ...viewer, countries: ["Nigeria", null] }, now)).toBe(true);
    expect(isAdEligibleForViewer(ad, { ...viewer, countries: ["", "NG"] }, now)).toBe(true);
    expect(isAdEligibleForViewer(ad, { ...viewer, countries: ["Ghana", "GH"] }, now)).toBe(false);
    expect(isAdEligibleForViewer(ad, { ...viewer, countries: [null, undefined] }, now)).toBe(false);
    // Legacy row stored as a full name still matches a code-only viewer.
    const legacy = { ...base, targeting: { countries: ["Nigeria"], topics: [], audience: "everyone" as const } };
    expect(isAdEligibleForViewer(legacy, { ...viewer, countries: [null, "NG"] }, now)).toBe(true);
  });

  it("topic and audience targeting are honored", () => {
    const topicAd = { ...base, targeting: { countries: [], topics: ["fiction"], audience: "everyone" as const } };
    expect(isAdEligibleForViewer(topicAd, { ...viewer, topicSlugs: ["Fiction"] }, now)).toBe(true);
    expect(isAdEligibleForViewer(topicAd, { ...viewer, topicSlugs: ["poetry"] }, now)).toBe(false);
    const followersAd = { ...base, targeting: { countries: [], topics: [], audience: "followers" as const } };
    expect(isAdEligibleForViewer(followersAd, { ...viewer, followingIds: new Set([1]) }, now)).toBe(true);
    expect(isAdEligibleForViewer(followersAd, viewer, now)).toBe(false);
    const nonFollowersAd = { ...base, targeting: { countries: [], topics: [], audience: "non_followers" as const } };
    expect(isAdEligibleForViewer(nonFollowersAd, viewer, now)).toBe(true);
    expect(isAdEligibleForViewer(nonFollowersAd, { ...viewer, followingIds: new Set([1]) }, now)).toBe(false);
  });

  it("cap, expiry, future start, paused/suspended/pending never deliver", () => {
    expect(isAdEligibleForViewer({ ...base, impressions: 1000 }, viewer, now)).toBe(false);
    expect(isAdEligibleForViewer({ ...base, impressions: 999 }, viewer, now)).toBe(true);
    expect(isAdEligibleForViewer({ ...base, endsAt: now }, viewer, now)).toBe(false);
    expect(isAdEligibleForViewer({ ...base, startsAt: new Date(now.getTime() + 1000) }, viewer, now)).toBe(false);
    expect(isAdEligibleForViewer({ ...base, startsAt: null, endsAt: null }, viewer, now)).toBe(false);
    for (const status of ["paused", "suspended", "pending_payment", "completed", "rejected", "expired"]) {
      expect(isAdEligibleForViewer({ ...base, status }, viewer, now), status).toBe(false);
    }
  });
});

describe("click counting and dedupe keys", () => {
  it("click requires a counted impression today and is never the advertiser", () => {
    const ad = { advertiserId: 1, status: "active" };
    expect(isAdClickCountable(ad, 2, true)).toBe(true);
    expect(isAdClickCountable(ad, 2, false)).toBe(false);
    expect(isAdClickCountable(ad, 1, true)).toBe(false);
  });

  it("click still counts after cap/expiry/pause/suspend, never after rejection", () => {
    for (const status of ["active", "paused", "suspended", "completed"]) {
      expect(isAdClickCountable({ advertiserId: 1, status }, 2, true), status).toBe(true);
    }
    for (const status of ["rejected", "pending_payment", "expired"]) {
      expect(isAdClickCountable({ advertiserId: 1, status }, 2, true), status).toBe(false);
    }
  });

  it("impressions dedupe per day, clicks per hour", () => {
    const t = new Date("2026-12-21T12:34:56Z");
    expect(adEventDedupeKey("impression", t)).toBe("2026-12-21");
    expect(adEventDedupeKey("click", t)).toBe("2026-12-21T12");
  });
});

describe("pause / suspend timing", () => {
  const day = 86_400_000;
  const start = new Date("2026-12-01T00:00:00Z");

  it("resume shifts the end by the full pause length", () => {
    const endsAt = new Date(start.getTime() + 7 * day);
    const pausedAt = new Date(start.getTime() + 2 * day);
    const resumedAt = new Date(start.getTime() + 12 * day);
    expect(resumedAdEndsAt(endsAt, pausedAt, resumedAt)?.getTime())
      .toBe(endsAt.getTime() + 10 * day);
  });

  it("unsuspend shifts the end by the suspended duration", () => {
    const window = unsuspendedAdWindow({
      startsAt: start,
      endsAt: new Date(start.getTime() + 7 * day),
      suspendedAt: new Date(start.getTime() + 2 * day),
      durationDays: 7,
    }, new Date(start.getTime() + 12 * day));
    expect(window.startsAt).toEqual(start);
    expect(window.endsAt.getTime()).toBe(start.getTime() + 17 * day);
  });

  it("campaign paid while ads were off starts its full window on unsuspend", () => {
    const now = new Date("2027-01-15T00:00:00Z");
    const window = unsuspendedAdWindow(
      { startsAt: null, endsAt: null, suspendedAt: start, durationDays: 7 }, now,
    );
    expect(window.startsAt).toEqual(now);
    expect(window.endsAt.getTime()).toBe(now.getTime() + 7 * day);
  });

  it("effective status completes expired/capped active ads only", () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const base = { endsAt: new Date("2026-12-20T00:00:00Z"), impressions: 0, impressionCap: 1000 };
    expect(effectiveAdStatus({ ...base, status: "active" }, now)).toBe("completed");
    expect(effectiveAdStatus({ ...base, status: "paused" }, now)).toBe("paused");
    expect(effectiveAdStatus({ ...base, status: "suspended" }, now)).toBe("suspended");
    expect(effectiveAdStatus(
      { status: "active", endsAt: new Date("2027-01-01T00:00:00Z"), impressions: 1000, impressionCap: 1000 },
      now,
    )).toBe("completed");
  });
});

describe("admin reject refund credit", () => {
  const day = 86_400_000;
  const start = new Date("2026-12-01T00:00:00Z");
  const base = {
    paidAmountCents: 2500,
    status: "active",
    startsAt: start,
    endsAt: new Date(start.getTime() + 10 * day),
    pausedAt: null,
    suspendedAt: null,
    impressions: 0,
    impressionCap: 5000,
  };

  it("unpaid campaign owes nothing; paid-but-never-started owes in full", () => {
    expect(adRefundCreditCents({ ...base, paidAmountCents: null })).toBe(0);
    expect(adRefundCreditCents({ ...base, startsAt: null, endsAt: null, status: "suspended" })).toBe(2500);
  });

  it("pro-rata on unused time when few impressions delivered", () => {
    // Day 5 of 10, no impressions: half the value unused.
    expect(adRefundCreditCents(base, new Date(start.getTime() + 5 * day))).toBe(1250);
    // After the window: nothing.
    expect(adRefundCreditCents(base, new Date(start.getTime() + 11 * day))).toBe(0);
  });

  it("delivered impressions reduce the credit (smaller of time/impressions unused)", () => {
    // Day 1 of 10 but 90% of impressions already delivered: 10% back.
    expect(adRefundCreditCents(
      { ...base, impressions: 4500 },
      new Date(start.getTime() + 1 * day),
    )).toBe(250);
  });

  it("paused/suspended time does not burn the refund clock", () => {
    // Paused on day 2, rejected on day 30: still 80% of time unused.
    expect(adRefundCreditCents(
      { ...base, status: "paused", pausedAt: new Date(start.getTime() + 2 * day) },
      new Date(start.getTime() + 30 * day),
    )).toBe(2000);
    expect(adRefundCreditCents(
      { ...base, status: "suspended", suspendedAt: new Date(start.getTime() + 2 * day) },
      new Date(start.getTime() + 30 * day),
    )).toBe(2000);
  });
});

describe("paymentCoversBudget hardening", () => {
  it("requires integer cents and exact USD currency", () => {
    expect(paymentCoversBudget(2500, "usd", 2500)).toBe(true);
    expect(paymentCoversBudget(2500.5, "USD", 2500)).toBe(false);
    expect(paymentCoversBudget(2500, "", 2500)).toBe(false);
    expect(paymentCoversBudget(3000, "USD", 2500)).toBe(true); // overpay: excess credited
  });
});
