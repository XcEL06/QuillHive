/**
 * Workspace reviews — pure rules (no DB), unit-tested directly.
 *
 * A review is only ever about a verified, completed transaction between
 * two real people. AI accounts can neither write nor receive reviews
 * (they are labelled AI contributors, not human counterparties), nobody
 * reviews themselves, and each party gets exactly one review per
 * transaction. Reviews carry no money: they work identically whether
 * creator earnings are on or off.
 */
export const REVIEW_TRANSACTION_TYPES = [
  "application",
  "commission",
  "collaboration_room",
] as const;
export type ReviewTransactionType = (typeof REVIEW_TRANSACTION_TYPES)[number];

export const REVIEW_EDIT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const REVIEW_BODY_MAX = 2_000;
/** Positive-review threshold that feeds Trust verified outcomes. */
export const REVIEW_TRUST_MIN_STARS = 4;
/** Per-reviewer cap on trust-counted positive reviews (anti-farm). */
export const REVIEW_TRUST_PER_REVIEWER_CAP = 3;

export interface TransactionParties {
  /** The two human parties; order does not matter. */
  partyIds: [number, number];
  /** True only when the underlying work is completed. */
  completed: boolean;
  title: string;
}

export type ReviewEligibility =
  | { eligible: true; revieweeId: number }
  | {
      eligible: false;
      reason:
        | "not_completed"
        | "not_a_party"
        | "self_review"
        | "reviewer_is_ai"
        | "reviewee_is_ai"
        | "already_reviewed";
    };

export function checkReviewEligibility(input: {
  reviewerId: number;
  reviewerIsAi: boolean;
  revieweeIsAi: boolean;
  transaction: TransactionParties;
  alreadyReviewed: boolean;
}): ReviewEligibility {
  const { reviewerId, transaction } = input;
  if (!transaction.partyIds.includes(reviewerId)) {
    return { eligible: false, reason: "not_a_party" };
  }
  const revieweeId =
    transaction.partyIds[0] === reviewerId
      ? transaction.partyIds[1]
      : transaction.partyIds[0];
  if (revieweeId === reviewerId) return { eligible: false, reason: "self_review" };
  if (!transaction.completed) return { eligible: false, reason: "not_completed" };
  if (input.reviewerIsAi) return { eligible: false, reason: "reviewer_is_ai" };
  if (input.revieweeIsAi) return { eligible: false, reason: "reviewee_is_ai" };
  if (input.alreadyReviewed) return { eligible: false, reason: "already_reviewed" };
  return { eligible: true, revieweeId };
}

export function validateReviewInput(stars: unknown, body: unknown):
  | { ok: true; stars: number; body: string }
  | { ok: false; error: string } {
  if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return { ok: false, error: "stars must be a whole number from 1 to 5" };
  }
  if (body !== undefined && typeof body !== "string") {
    return { ok: false, error: "body must be text" };
  }
  const text = typeof body === "string" ? body.trim() : "";
  if (text.length > REVIEW_BODY_MAX) {
    return { ok: false, error: `Review text must be ${REVIEW_BODY_MAX} characters or fewer` };
  }
  return { ok: true, stars, body: text };
}

export function canEditReview(
  review: { reviewerId: number; status: string; createdAt: Date | string },
  userId: number,
  now: Date = new Date(),
): boolean {
  if (review.reviewerId !== userId || review.status !== "visible") return false;
  const created = new Date(review.createdAt).getTime();
  return Number.isFinite(created) && now.getTime() - created <= REVIEW_EDIT_WINDOW_MS;
}

export interface ReviewAggregate {
  average: number | null;
  count: number;
  /** Counts per star value, index 0 = 1 star … index 4 = 5 stars. */
  distribution: [number, number, number, number, number];
}

/** Aggregate over visible reviews only; hidden rows never count. */
export function aggregateReviews(
  rows: Array<{ stars: number; status: string }>,
): ReviewAggregate {
  const distribution: ReviewAggregate["distribution"] = [0, 0, 0, 0, 0];
  let sum = 0;
  let count = 0;
  for (const row of rows) {
    if (row.status !== "visible") continue;
    if (!Number.isInteger(row.stars) || row.stars < 1 || row.stars > 5) continue;
    distribution[row.stars - 1] += 1;
    sum += row.stars;
    count += 1;
  }
  return {
    average: count === 0 ? null : Math.round((sum / count) * 10) / 10,
    count,
    distribution,
  };
}

/**
 * How many of these reviews count toward Trust "verified outcomes".
 *
 * The completed job/commission itself already counts once for the
 * worker/creator side in trust.service (job_outcomes /
 * commission_outcomes), so a positive review must not double-count the
 * same transaction for that side. A >=4-star visible review therefore
 * adds an outcome only where the reviewed party is NOT already counted
 * for that transaction: the employer side of an application, the client
 * side of a commission, and either side of a completed collaboration
 * room (rooms are not counted anywhere else). Capped per reviewer so
 * one friendly counterparty cannot farm outcomes.
 */
export function trustCountedReviewOutcomes(
  rows: Array<{
    reviewerId: number;
    stars: number;
    status: string;
    /** True when this transaction already counted for the reviewee. */
    alreadyCountedForReviewee: boolean;
  }>,
): number {
  const perReviewer = new Map<number, number>();
  for (const row of rows) {
    if (row.status !== "visible") continue;
    if (row.stars < REVIEW_TRUST_MIN_STARS) continue;
    if (row.alreadyCountedForReviewee) continue;
    perReviewer.set(row.reviewerId, (perReviewer.get(row.reviewerId) ?? 0) + 1);
  }
  let total = 0;
  for (const c of perReviewer.values()) {
    total += Math.min(c, REVIEW_TRUST_PER_REVIEWER_CAP);
  }
  return total;
}
