/**
 * Pure Boost rules: plans, eligibility, payment binding, active-window
 * accounting and spend summaries. No DB or gateway calls, so every rule
 * that decides whether paid money actually boosts a post is unit-testable.
 */
import { paymentCovers, toCents } from "../payments/money.logic";

export const BOOST_PLANS = {
  starter:   { label: "Starter Boost",  durationHours: 48,  amountUsd: 5,  reachMultiplier: 3.5, placementPriority: 10 },
  growth:    { label: "Growth Boost",   durationHours: 168, amountUsd: 15, reachMultiplier: 3.5, placementPriority: 20 },
  spotlight: { label: "Spotlight",      durationHours: 360, amountUsd: 30, reachMultiplier: 3.5, placementPriority: 30 },
} as const;
export type PlanKey = keyof typeof BOOST_PLANS;

export interface BoostWindowRow {
  status: string;
  boostStartsAt?: Date | string | null;
  boostEndsAt?: Date | string | null;
  pausedAt?: Date | string | null;
  reachMultiplier?: number | null;
  placementPriority?: number | null;
}

const asDate = (v: Date | string | null | undefined): Date | null =>
  v == null ? null : v instanceof Date ? v : new Date(v);

/**
 * A boost only boosts inside its paid window. A null end is NOT infinite:
 * legacy approved rows without an end were boosting forever in some
 * surfaces and never in others.
 */
export function isBoostActive(row: BoostWindowRow, now = new Date()): boolean {
  if (row.status !== "approved") return false;
  const starts = asDate(row.boostStartsAt);
  const ends = asDate(row.boostEndsAt);
  if (!ends || ends.getTime() <= now.getTime()) return false;
  return !starts || starts.getTime() <= now.getTime();
}

/** Strongest active boost per post (placement first, then reach). */
export function strongestBoostByPost<T extends BoostWindowRow & { postId: number }>(
  rows: T[],
  now = new Date(),
): Map<number, T> {
  const byPost = new Map<number, T>();
  for (const row of rows) {
    if (!isBoostActive(row, now)) continue;
    const current = byPost.get(row.postId);
    if (
      !current ||
      Number(row.placementPriority ?? 0) > Number(current.placementPriority ?? 0) ||
      (Number(row.placementPriority ?? 0) === Number(current.placementPriority ?? 0) &&
        Number(row.reachMultiplier ?? 1) > Number(current.reachMultiplier ?? 1))
    ) {
      byPost.set(row.postId, row);
    }
  }
  return byPost;
}

/**
 * Merge actively-boosted posts into a newest-first candidate window.
 * Without this, boosting any post older than the newest candidate window
 * (200 posts for the home feed) paid for a ranking multiplier that was
 * never applied, because the post was never a candidate.
 */
export function mergeBoostedCandidates<T extends { id: number }>(
  candidates: T[],
  boosted: T[],
): T[] {
  const seen = new Set(candidates.map((p) => p.id));
  return [...candidates, ...boosted.filter((p) => !seen.has(p.id))];
}

// ── Eligibility ──────────────────────────────────────────────────────────────
export interface BoostablePost {
  type?: string | null;
  isPublished?: boolean | null;
  isDeleted?: boolean | null;
  isArchived?: boolean | null;
  distributionLimited?: boolean | null;
  moderationHiddenAt?: Date | string | null;
  scheduledAt?: Date | string | null;
  expiresAt?: Date | string | null;
  groupId?: number | null;
  visibility?: string | null;
}
export interface BoostableAuthor {
  profileVisibility?: string | null;
  showPostsToEveryone?: boolean | null;
  isBanned?: boolean | null;
  isDeleted?: boolean | null;
}

/**
 * Returns a user-facing reason the post cannot be boosted, or null.
 * Selling a boost for a draft / Spark / scheduled / private-audience post
 * takes money for reach the ranking surfaces can never deliver.
 */
export function boostIneligibilityReason(
  post: BoostablePost,
  author?: BoostableAuthor | null,
  now = new Date(),
): string | null {
  if (post.isDeleted) return "This post has been deleted and cannot be boosted";
  if (!post.isPublished) return "Publish this post before boosting it";
  if (post.isArchived) return "Unarchive this post before boosting it";
  if (post.type === "spark") return "Sparks cannot be boosted; boost a regular post instead";
  if (post.type === "job") return "Workspace listings cannot be boosted as posts";
  if (post.distributionLimited) return "This post has distribution limited and cannot be boosted";
  if (post.moderationHiddenAt) return "This post is hidden by moderation and cannot be boosted";
  const scheduledAt = asDate(post.scheduledAt);
  if (scheduledAt && scheduledAt.getTime() > now.getTime()) {
    return "This post is scheduled; boost it once it is live";
  }
  const expiresAt = asDate(post.expiresAt);
  if (expiresAt && expiresAt.getTime() <= now.getTime()) return "This post has expired and cannot be boosted";
  if (post.groupId != null) return "Group posts cannot be boosted into the public feed";
  if (post.visibility && post.visibility !== "public") {
    return "Only public posts can be boosted";
  }
  if (author?.isBanned || author?.isDeleted) return "This account cannot boost posts";
  if (author && (author.profileVisibility !== "public" || author.showPostsToEveryone === false)) {
    return "Make your profile and posts public before boosting, so the boost can reach new readers";
  }
  return null;
}

// ── Payment binding ──────────────────────────────────────────────────────────
/** Gateway metadata must name exactly this boost, post, buyer and plan. */
export function boostMetadataMatches(
  metadata: Record<string, string | undefined> | null | undefined,
  expected: { boostRequestId: number; postId: number; userId: number; plan: string },
): boolean {
  if (!metadata) return false;
  return (
    metadata.boostRequestId === String(expected.boostRequestId) &&
    metadata.postId === String(expected.postId) &&
    metadata.userId === String(expected.userId) &&
    metadata.plan === expected.plan
  );
}

export type BoostPaymentDecision =
  | "activate"          // first (or additional distinct) payment: deliver time
  | "already_processed" // same gateway reference seen before: idempotent no-op
  | "refund_credit"     // paid, but this row can no longer deliver (rejected)
  | "reject";           // amount/currency/plan does not cover the boost

export function decideBoostPayment(input: {
  status: string;
  plan: string;
  amountCents: number;
  currency: string;
  reference: string;
  processedReference?: string | null;
}): BoostPaymentDecision {
  const planInfo = BOOST_PLANS[input.plan as PlanKey];
  if (!planInfo) return "reject";
  if (!paymentCovers(input.amountCents / 100, input.currency, toCents(planInfo.amountUsd), "USD")) {
    return "reject";
  }
  if (input.processedReference && input.processedReference === input.reference) {
    return "already_processed";
  }
  if (input.status === "rejected") return "refund_credit";
  if (["pending_payment", "pending", "approved", "paused", "expired"].includes(input.status)) {
    return "activate";
  }
  return "reject";
}

// ── Window accounting ────────────────────────────────────────────────────────
/**
 * Window for a newly paid boost. Re-boosting stacks after the latest
 * active/queued window instead of overlapping it (overlap would burn two
 * payments for one window). A paused boost's remaining time is projected
 * from now, so a queued extension starts when the paused time runs out.
 */
export function computeBoostWindow(input: {
  self?: BoostWindowRow | null;
  others?: BoostWindowRow[];
  durationHours: number;
  now?: Date;
}): { boostStartsAt: Date; boostEndsAt: Date } {
  const now = input.now ?? new Date();
  const durationMs = input.durationHours * 3_600_000;
  const self = input.self ?? null;

  if (self?.status === "paused") {
    const ends = asDate(self.boostEndsAt) ?? now;
    return {
      boostStartsAt: asDate(self.boostStartsAt) ?? now,
      boostEndsAt: new Date(Math.max(ends.getTime(), now.getTime()) + durationMs),
    };
  }

  let base = now.getTime();
  const consider = (row: BoostWindowRow) => {
    const ends = asDate(row.boostEndsAt);
    if (!ends) return;
    if (row.status === "approved" && ends.getTime() > base) base = ends.getTime();
    if (row.status === "paused") {
      const pausedAt = asDate(row.pausedAt) ?? now;
      const projected = now.getTime() + Math.max(0, ends.getTime() - pausedAt.getTime());
      if (projected > base) base = projected;
    }
  };
  if (self) consider(self);
  for (const row of input.others ?? []) consider(row);

  const selfLive = !!self && isBoostActive(self, now);
  return {
    boostStartsAt: selfLive ? (asDate(self.boostStartsAt) ?? now) : new Date(base),
    boostEndsAt: new Date(base + durationMs),
  };
}

/** Resume shifts the end by exactly the paused duration: no paid time burns. */
export function resumedBoostEndsAt(
  endsAt: Date | string | null | undefined,
  pausedAt: Date | string | null | undefined,
  now = new Date(),
): Date | null {
  const ends = asDate(endsAt);
  const paused = asDate(pausedAt);
  if (!ends) return null;
  if (!paused) return ends;
  return new Date(ends.getTime() + Math.max(0, now.getTime() - paused.getTime()));
}

// ── Spend summary ────────────────────────────────────────────────────────────
export interface BoostSpendRow extends BoostWindowRow {
  plan: string;
  paidAmountCents?: number | null;
  refundCreditCents?: number | null;
  createdAt: Date | string;
  reviewedAt?: Date | string | null;
}

/**
 * Spend is every payment actually made, net of refund credits, whatever
 * the campaign's current status. Counting only currently-approved rows
 * made a user's spend (and platform revenue) vanish when a boost expired
 * or was revoked.
 */
export function summarizeBoostSpend(rows: BoostSpendRow[], now = new Date()) {
  const paid = rows.filter((r) => (r.paidAmountCents ?? 0) > 0);
  const net = (r: BoostSpendRow) => (r.paidAmountCents ?? 0) - (r.refundCreditCents ?? 0);
  const totalSpendCents = paid.reduce((sum, r) => sum + net(r), 0);
  const activeCampaigns = rows.filter((r) => isBoostActive(r, now)).length;

  const trendMap = new Map<string, number>();
  const typeMap = new Map<string, number>();
  for (const row of paid) {
    const paidAt = asDate(row.reviewedAt) ?? asDate(row.createdAt) ?? now;
    const date = paidAt.toISOString().slice(0, 10);
    trendMap.set(date, (trendMap.get(date) ?? 0) + net(row));
    typeMap.set(row.plan, (typeMap.get(row.plan) ?? 0) + net(row));
  }
  return {
    totalSpendCents,
    activeCampaigns,
    spendingTrend: [...trendMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, amountCents]) => ({ date, amountCents })),
    spendByType: [...typeMap.entries()].map(([type, amountCents]) => ({ type, amountCents })),
  };
}
