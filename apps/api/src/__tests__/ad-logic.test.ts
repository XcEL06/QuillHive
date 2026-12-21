import { describe, expect, it } from "vitest";
import {
  impressionCapForBudget,
  isAdEligibleForViewer,
  paymentCoversBudget,
  validateCreateAd,
  type DeliverableAd,
  type ViewerContext,
} from "../features/ads/ad.logic";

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
