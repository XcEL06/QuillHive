/**
 * Trust Score anti-farm patch (quick patch, 2026-12-27).
 *
 * Pure scoring helpers so worked examples are unit-testable without a DB.
 * The DB layer (trust.service.ts) feeds these ONLY eligible engagement:
 * actors other than the author whose account is not an AI user. Self and
 * AI engagement therefore contribute exactly zero, for human and AI
 * authors alike.
 *
 * Principles:
 * - Evidence shrinkage: ratios count at full strength only with volume,
 *   so one post / one interaction cannot score like a track record.
 * - Per-actor cap: one account can contribute at most ACTOR_CAP counted
 *   actions per engagement type, blunting reciprocal rings.
 * - Behaviour is evidence-scaled, never a free 100.
 * - Upward movement is capped (+2/day, +5/week); drops are uncapped.
 */

export const ACTOR_CAP = 3;
export const DAILY_GAIN_CAP = 2;
export const WEEKLY_GAIN_CAP = 5;
/** First-ever stored score is capped here so a backfill cannot mint status. */
export const INITIAL_SCORE_CAP = 30;

export function clampScore(value: unknown, min = 0, max = 100): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

function n(value: unknown): number {
  return Math.max(0, Number(value) || 0);
}

/** 0 at no evidence, approaching 1 as evidence grows past `k`. */
export function evidenceFactor(evidence: number, k: number): number {
  const e = n(evidence);
  return e <= 0 ? 0 : e / (e + k);
}

/** Counted contribution of per-actor action counts, capped per actor. */
export function cappedActorTotal(perActorCounts: number[]): number {
  return perActorCounts.reduce((sum, c) => sum + Math.min(n(c), ACTOR_CAP), 0);
}

export interface EngagementCounts {
  likes: number;
  comments: number;
  deepComments: number;
  saves: number;
  shares?: number;
  appreciations?: number;
  /** Distinct eligible actors who appreciated / engaged deeply. */
  distinctPeers?: number;
  posts: number;
}

export function computeCVS(c: EngagementCounts): number {
  const posts = Math.max(1, n(c.posts));
  const likes = n(c.likes), comments = n(c.comments), deep = n(c.deepComments), saves = n(c.saves);
  const impressions = likes + comments + saves;
  if (impressions <= 0) return 0;
  const retention = Math.min(1, (saves + deep) / posts / 5);
  const saveScore = Math.min(1, (saves / impressions) * 4);
  const depthScore = comments > 0 ? Math.min(1, deep / comments) : 0;
  const discussionScore = Math.min(1, (comments / impressions) * 2.5);
  const raw = (retention * 0.25 + saveScore * 0.25 + depthScore * 0.25 + discussionScore * 0.25) * 100;
  return clampScore(raw * evidenceFactor(impressions, 25));
}

export function computeBCS(input: {
  posts: number;
  activeDays: number;
  frequencyPenalty?: number;
  repeatPenalty?: number;
}): number {
  const posts = n(input.posts);
  if (posts <= 0) return 0;
  const evidence =
    Math.min(1, n(input.activeDays) / 14) * 0.6 +
    Math.min(1, posts / 20) * 0.4;
  return clampScore(100 * evidence - n(input.frequencyPenalty) - n(input.repeatPenalty));
}

export function computeCTS(c: EngagementCounts & { uniqueTypes: number }): number {
  const posts = n(c.posts);
  if (posts <= 0) return 0;
  const likes = n(c.likes), appreciations = n(c.appreciations);
  const appreciationScore =
    likes > 0 ? Math.min(1, (appreciations / likes) * 2) * evidenceFactor(likes, 20) : 0;
  const diversity =
    Math.min(1, (n(c.uniqueTypes) / posts) * 2) * evidenceFactor(posts, 10);
  // Peer signal is real now (was hardcoded 0, capping CTS at 70):
  // distinct eligible peers, saturating at 25.
  const peerSignal = Math.min(1, n(c.distinctPeers) / 25);
  return clampScore((appreciationScore * 0.4 + diversity * 0.3 + peerSignal * 0.3) * 100);
}

export function computeCIS(c: Omit<EngagementCounts, "posts"> & { ageHours?: number }): number {
  const likes = n(c.likes), comments = n(c.comments), deep = n(c.deepComments), shares = n(c.shares);
  const impressions = likes + comments + shares;
  if (impressions <= 0) return 0;
  const depth = Math.min(1, (comments * 2 + deep) / impressions);
  const longevity = Math.min(1, (likes + comments) / impressions) * (n(c.ageHours) > 24 ? 0.9 : 1);
  const spread = Math.min(1, (shares / impressions) * 3);
  const discussion = Math.min(1, (comments / impressions) * 2);
  const raw = (depth * 0.25 + longevity * 0.2 + spread * 0.25 + discussion * 0.3) * 100;
  return clampScore(raw * evidenceFactor(impressions, 5));
}

/** Average per-post CIS, shrunk by how many posts back it. */
export function computeAvgCIS(perPostCis: number[]): number {
  if (perPostCis.length === 0) return 0;
  const avg = perPostCis.reduce((s, v) => s + clampScore(v), 0) / perPostCis.length;
  return clampScore(avg * evidenceFactor(perPostCis.length, 3));
}

export function computeUTI(parts: { cvs: number; bcs: number; cts: number; avgCis: number }): number {
  return clampScore(
    clampScore(parts.cvs) * 0.35 +
    clampScore(parts.bcs) * 0.25 +
    clampScore(parts.cts) * 0.2 +
    clampScore(parts.avgCis) * 0.2,
  );
}

/**
 * Apply upward gain caps. `baseline24h`/`baseline7d` are the stored UTI
 * at (or before) the start of each window; null means no prior score.
 * Drops pass through uncapped. First-ever score is capped at
 * INITIAL_SCORE_CAP so patch/backfill alone cannot mint status.
 */
export function applyGainCaps(input: {
  rawUti: number;
  currentUti: number | null;
  baseline24h: number | null;
  baseline7d: number | null;
}): number {
  const raw = clampScore(input.rawUti);
  if (input.currentUti === null) return Math.min(raw, INITIAL_SCORE_CAP);
  const current = clampScore(input.currentUti);
  if (raw <= current) return raw;
  const dayBase = input.baseline24h === null ? current : clampScore(input.baseline24h);
  const weekBase = input.baseline7d === null ? current : clampScore(input.baseline7d);
  // A stale baseline must never drag a rising score below current.
  const allowed = Math.max(current, Math.min(dayBase + DAILY_GAIN_CAP, weekBase + WEEKLY_GAIN_CAP));
  return clampScore(Math.min(raw, allowed));
}
