import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateReviews,
  canEditReview,
  checkReviewEligibility,
  trustCountedReviewOutcomes,
  validateReviewInput,
} from "../features/reviews/review.logic";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const completed = { partyIds: [1, 2] as [number, number], completed: true, title: "Job" };
const base = {
  reviewerId: 1,
  reviewerIsAi: false,
  revieweeIsAi: false,
  transaction: completed,
  alreadyReviewed: false,
};

describe("workspace reviews eligibility", () => {
  it("allows either party of completed work to review the other", () => {
    expect(checkReviewEligibility(base)).toEqual({ eligible: true, revieweeId: 2 });
    expect(checkReviewEligibility({ ...base, reviewerId: 2 })).toEqual({
      eligible: true,
      revieweeId: 1,
    });
  });

  it("rejects incomplete work and non-parties", () => {
    expect(
      checkReviewEligibility({ ...base, transaction: { ...completed, completed: false } }),
    ).toEqual({ eligible: false, reason: "not_completed" });
    expect(checkReviewEligibility({ ...base, reviewerId: 3 })).toEqual({
      eligible: false,
      reason: "not_a_party",
    });
  });

  it("rejects self-review, AI reviewer and AI reviewee", () => {
    expect(
      checkReviewEligibility({
        ...base,
        transaction: { partyIds: [1, 1], completed: true, title: "Solo" },
      }),
    ).toEqual({ eligible: false, reason: "self_review" });
    expect(checkReviewEligibility({ ...base, reviewerIsAi: true })).toEqual({
      eligible: false,
      reason: "reviewer_is_ai",
    });
    expect(checkReviewEligibility({ ...base, revieweeIsAi: true })).toEqual({
      eligible: false,
      reason: "reviewee_is_ai",
    });
  });

  it("rejects a second review of the same transaction by the same party", () => {
    expect(checkReviewEligibility({ ...base, alreadyReviewed: true })).toEqual({
      eligible: false,
      reason: "already_reviewed",
    });
    const migration = readFileSync(
      join(process.cwd(), "../../packages/utils/db/drizzle/0080_reviews.sql"),
      "utf8",
    );
    expect(migration).toContain("workspace_reviews_one_per_party_unique");
    expect(migration).toContain('("reviewer_id", "transaction_type", "transaction_id")');
    expect(migration.toLowerCase()).not.toMatch(/^\s*(drop|delete|truncate)\b/m);
  });

  it("validates stars 1-5 and body length", () => {
    expect(validateReviewInput(5, " Great ")).toEqual({ ok: true, stars: 5, body: "Great" });
    expect(validateReviewInput(0, "").ok).toBe(false);
    expect(validateReviewInput(6, "").ok).toBe(false);
    expect(validateReviewInput(4.5, "").ok).toBe(false);
    expect(validateReviewInput(4, "x".repeat(2001)).ok).toBe(false);
  });

  it("edit window is 14 days, author-only, and closes when hidden", () => {
    const review = { reviewerId: 1, status: "visible", createdAt: new Date("2026-12-01T00:00:00Z") };
    expect(canEditReview(review, 1, new Date("2026-12-14T00:00:00Z"))).toBe(true);
    expect(canEditReview(review, 1, new Date("2026-12-16T00:00:00Z"))).toBe(false);
    expect(canEditReview(review, 2, new Date("2026-12-02T00:00:00Z"))).toBe(false);
    expect(canEditReview({ ...review, status: "hidden" }, 1, new Date("2026-12-02T00:00:00Z"))).toBe(false);
  });
});

describe("workspace reviews aggregate + moderation", () => {
  it("aggregate counts visible reviews only, with distribution", () => {
    const agg = aggregateReviews([
      { stars: 5, status: "visible" },
      { stars: 4, status: "visible" },
      { stars: 1, status: "hidden" },
    ]);
    expect(agg).toEqual({ average: 4.5, count: 2, distribution: [0, 0, 0, 1, 1] });
    expect(aggregateReviews([])).toEqual({
      average: null,
      count: 0,
      distribution: [0, 0, 0, 0, 0],
    });
  });

  it("admin hide is a soft status change that resolves reports", () => {
    const service = read("src/features/reviews/review.service.ts");
    expect(service).toContain('status: "hidden"');
    expect(service).toContain('targetType: "workspace_review"');
    expect(service).not.toContain("delete(workspaceReviewsTable)");
    const routes = read("src/features/reviews/review.routes.ts");
    expect(routes).toContain('"/admin/reported", requireAdmin');
    expect(routes).toContain("requireAdmin");
    // No earnings gate anywhere on the review surface.
    expect(routes).not.toContain("requireCreatorIncomeEnabled");
    expect(service).not.toContain("creator_income_enabled");
  });
});

describe("workspace reviews trust + notification wiring", () => {
  it("positive reviews count once, capped per reviewer, never double-counted", () => {
    const rows = [
      // Employer-side positive reviews from reviewer 9: capped at 3.
      ...Array.from({ length: 5 }, () => ({
        reviewerId: 9, stars: 5, status: "visible", alreadyCountedForReviewee: false,
      })),
      // Worker side already counted via the completed job itself.
      { reviewerId: 8, stars: 5, status: "visible", alreadyCountedForReviewee: true },
      // Low / hidden reviews never count.
      { reviewerId: 7, stars: 3, status: "visible", alreadyCountedForReviewee: false },
      { reviewerId: 6, stars: 5, status: "hidden", alreadyCountedForReviewee: false },
    ];
    expect(trustCountedReviewOutcomes(rows)).toBe(3);
  });

  it("trust SQL mirrors the rule and excludes AI reviewers", () => {
    const trust = read("src/features/trust/trust.service.ts");
    expect(trust).toContain("review_outcomes AS");
    expect(trust).toContain("wr.stars >= 4");
    expect(trust).toContain("u.is_ai = false");
    expect(trust).toContain("SUM(LEAST(c, 3))");
  });

  it("reviewed user is notified through the prefs-aware notify()", () => {
    const service = read("src/features/reviews/review.service.ts");
    expect(service).toContain('type: "workspace_review"');
    const prefs = read("src/features/notifications/notificationPrefs.ts");
    expect(prefs).toContain('{ key: "workspace_review"');
    // Reviews are not earnings-only, so the toggle shows while earnings are off.
    const line = prefs.split("\n").find((l) => l.includes('"workspace_review"')) ?? "";
    expect(line).not.toContain("earningsOnly");
  });

  it("eligibility resolves all three verified transaction kinds", () => {
    const service = read("src/features/reviews/review.service.ts");
    expect(service).toContain('row.status === "completed"');
    expect(service).toContain("commissionRequestsTable");
    expect(service).toContain("collaborationRoomsTable");
    expect(service).toContain("opportunityApplicationsTable");
  });
});
