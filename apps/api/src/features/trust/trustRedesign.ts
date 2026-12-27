/**
 * Trust Score full redesign (2026-12-27).
 *
 * Pure scoring so every worked example is unit-testable without a DB.
 * The DB layer feeds ONLY eligible engagement (non-self, non-AI actors,
 * per-actor capped — see trustAntiFarm.ts). All tunable numbers live in
 * TRUST_CONFIG below; Emmanuel can change the game by editing this one
 * object (weights must keep summing to 100).
 *
 * Components (points of 100):
 * - Verified outcomes 35: completed Workspace jobs / delivered
 *   commissions with real (non-AI) counterparties. Creators who never
 *   take Workspace work can earn up to CREATOR_PROOF_CAP of these points
 *   from quality interactions instead, so nobody is forced into jobs.
 * - Consistency 20: showing up week after week over 90 days.
 * - Content quality 20: saves/depth/discussion from real people,
 *   evidence-shrunk (anti-farm shrinkage kept).
 * - Community trust 15: appreciations, distinct peers, skill
 *   endorsements (extra weight from Established+ endorsers), group
 *   responsibility, clean record.
 * - Identity 10: verified email, complete profile, account age, 2FA.
 *
 * Levels need score AND gates (active weeks + proof). Status is
 * maintained, not owned: inactivity decay after 30 idle days, strikes
 * drop immediately, upward movement stays capped (+2/day, +5/week in
 * trustAntiFarm.applyGainCaps).
 */
import { clampScore, evidenceFactor } from "./trustAntiFarm";

export const TRUST_CONFIG = {
  weights: {
    verifiedOutcomes: 35,
    consistency: 20,
    contentQuality: 20,
    communityTrust: 15,
    identity: 10,
  },
  /** Max outcome points earnable via creator proof instead of jobs. */
  creatorProofCap: 28,
  /** Quality interactions at which creator proof reaches half its cap. */
  creatorProofHalfAt: 200,
  /** Completed outcomes at which outcome score reaches ~63% of 35. */
  outcomeScale: 4,
  decay: { idleDaysBeforeDecay: 30, pointsPerWeek: 1, floorBelowLevelMin: 5 },
  strikePenaltyPerSeverity: 5,
  strikePenaltyCap: 30,
  levels: [
    { level: "new_voice", min: 0, activeWeeks: 0 },
    { level: "rising", min: 30, activeWeeks: 2 },
    { level: "established", min: 55, activeWeeks: 8, outcomes: 1, qualityInteractions: 25 },
    { level: "featured", min: 70, activeWeeks: 16, outcomes: 3, qualityInteractions: 100 },
    { level: "luminary", min: 85, activeWeeks: 26, outcomes: 10, qualityInteractions: 500, identityMin: 6 },
  ],
} as const;

export type TrustLevel = (typeof TRUST_CONFIG.levels)[number]["level"];

function n(v: unknown): number {
  return Math.max(0, Number(v) || 0);
}

export interface TrustInputs {
  /** Completed jobs/commissions with distinct real counterparties (per-counterparty capped in SQL). */
  verifiedOutcomes: number;
  /** Eligible deep comments + saves + appreciations (capped per actor). */
  qualityInteractions: number;
  /** Distinct ISO weeks with a post or comment, lifetime. */
  activeWeeks: number;
  /** Distinct active weeks in the last 90 days (max ~13). */
  activeWeeks90: number;
  /** Consecutive active weeks ending this or last week. */
  weekStreak: number;
  /** Distinct active days in the last 90 days. */
  activeDays90: number;
  /** Spam/duplicate penalty points (0-100 scale, from BCS inputs). */
  behaviorPenalty?: number;
  /** Anti-farm content scores 0-100. */
  cvs: number;
  avgCis: number;
  appreciations: number;
  likes: number;
  distinctPeers: number;
  /** Distinct non-AI skill endorsers; establishedEndorsers = subset at Established+. */
  endorsers: number;
  establishedEndorsers: number;
  /** Groups where user holds owner/admin/moderator role (active). */
  groupRoles: number;
  /** Sum of active moderation strike severities. */
  strikeSeverity: number;
  emailVerified: boolean;
  /** 0-1 fraction of avatar/bio/headline/location-or-website present. */
  profileCompleteness: number;
  accountAgeDays: number;
  twoFactorEnabled: boolean;
  onboardingComplete: boolean;
  /** Days since last post/comment; null = never active. */
  idleDays: number | null;
}

export interface TrustComponents {
  verifiedOutcomes: number;
  consistency: number;
  contentQuality: number;
  communityTrust: number;
  identity: number;
}

export function computeVerifiedOutcomes(i: TrustInputs): number {
  const w = TRUST_CONFIG.weights.verifiedOutcomes;
  const outcomeScore = w * (1 - Math.exp(-n(i.verifiedOutcomes) / TRUST_CONFIG.outcomeScale));
  const qi = n(i.qualityInteractions);
  const creatorProof =
    TRUST_CONFIG.creatorProofCap * (qi / (qi + TRUST_CONFIG.creatorProofHalfAt));
  return Math.min(w, Math.max(outcomeScore, creatorProof));
}

export function computeConsistency(i: TrustInputs): number {
  const w = TRUST_CONFIG.weights.consistency;
  const weeks = Math.min(1, n(i.activeWeeks90) / 13) * 0.4;
  const streak = Math.min(1, n(i.weekStreak) / 8) * 0.3;
  const cadence = Math.min(1, n(i.activeDays90) / 36) * 0.3;
  const raw = w * (weeks + streak + cadence);
  const penalty = (n(i.behaviorPenalty) / 100) * w;
  return Math.max(0, raw - penalty);
}

export function computeContentQuality(i: TrustInputs): number {
  const w = TRUST_CONFIG.weights.contentQuality;
  return w * (0.6 * clampScore(i.cvs) + 0.4 * clampScore(i.avgCis)) / 100;
}

export function computeCommunityTrust(i: TrustInputs): number {
  const w = TRUST_CONFIG.weights.communityTrust;
  const appreciation =
    n(i.likes) > 0
      ? Math.min(1, (n(i.appreciations) / n(i.likes)) * 2) * evidenceFactor(i.likes, 20)
      : 0;
  const peers = Math.min(1, n(i.distinctPeers) / 25);
  const endorsements = Math.min(
    1,
    (n(i.endorsers) + n(i.establishedEndorsers)) / 15,
  );
  const roles = Math.min(1, n(i.groupRoles) / 2);
  const cleanRecord = n(i.strikeSeverity) > 0 ? 0 : 1;
  const frac =
    appreciation * 0.3 + peers * 0.3 + endorsements * 0.2 + roles * 0.1 + cleanRecord * 0.1;
  return w * frac;
}

export function computeIdentity(i: TrustInputs): number {
  const w = TRUST_CONFIG.weights.identity;
  const email = i.emailVerified ? 3 : 0;
  const profile = Math.min(1, Math.max(0, Number(i.profileCompleteness) || 0)) * 3;
  const age = Math.min(1, n(i.accountAgeDays) / 180) * 2;
  const twoFactor = i.twoFactorEnabled ? 1 : 0;
  const onboarding = i.onboardingComplete ? 1 : 0;
  return Math.min(w, email + profile + age + twoFactor + onboarding);
}

export function computeComponents(i: TrustInputs): TrustComponents {
  return {
    verifiedOutcomes: computeVerifiedOutcomes(i),
    consistency: computeConsistency(i),
    contentQuality: computeContentQuality(i),
    communityTrust: computeCommunityTrust(i),
    identity: computeIdentity(i),
  };
}

/** Level whose score threshold the score meets, ignoring gates. */
export function scoreOnlyLevel(score: number): TrustLevel {
  let level: TrustLevel = "new_voice";
  for (const entry of TRUST_CONFIG.levels) {
    if (score >= entry.min) level = entry.level;
  }
  return level;
}

export interface GateStatus {
  level: TrustLevel;
  min: number;
  scoreMet: boolean;
  activeWeeks: { have: number; need: number; met: boolean };
  proof: { outcomesHave: number; outcomesNeed: number; qualityHave: number; qualityNeed: number; met: boolean } | null;
  identity: { have: number; need: number; met: boolean } | null;
  met: boolean;
}

export function gateStatus(score: number, i: TrustInputs, identityPoints: number): GateStatus[] {
  return TRUST_CONFIG.levels.map((entry) => {
    const e = entry as {
      level: TrustLevel; min: number; activeWeeks: number;
      outcomes?: number; qualityInteractions?: number; identityMin?: number;
    };
    const proof = e.outcomes !== undefined
      ? {
          outcomesHave: n(i.verifiedOutcomes),
          outcomesNeed: e.outcomes,
          qualityHave: n(i.qualityInteractions),
          qualityNeed: e.qualityInteractions ?? 0,
          met: n(i.verifiedOutcomes) >= e.outcomes ||
            n(i.qualityInteractions) >= (e.qualityInteractions ?? Infinity),
        }
      : null;
    const identity = e.identityMin !== undefined
      ? { have: identityPoints, need: e.identityMin, met: identityPoints >= e.identityMin }
      : null;
    const scoreMet = score >= e.min;
    const weeksMet = n(i.activeWeeks) >= e.activeWeeks;
    return {
      level: e.level,
      min: e.min,
      scoreMet,
      activeWeeks: { have: n(i.activeWeeks), need: e.activeWeeks, met: weeksMet },
      proof,
      identity,
      met: scoreMet && weeksMet && (proof?.met ?? true) && (identity?.met ?? true),
    };
  });
}

/** Highest level whose score AND gates are both met. */
export function gatedLevel(score: number, i: TrustInputs, identityPoints: number): TrustLevel {
  let level: TrustLevel = "new_voice";
  for (const gate of gateStatus(score, i, identityPoints)) {
    if (gate.met) level = gate.level;
  }
  return level;
}

/**
 * Inactivity decay: -1/week after 30 idle days, never below
 * (current score-band level threshold - 5). Computed from the raw
 * score each recompute, so it never compounds.
 */
export function applyDecay(score: number, idleDays: number | null): number {
  if (idleDays === null || idleDays <= TRUST_CONFIG.decay.idleDaysBeforeDecay) {
    return clampScore(score);
  }
  const weeks = Math.floor(
    (idleDays - TRUST_CONFIG.decay.idleDaysBeforeDecay) / 7,
  );
  if (weeks <= 0) return clampScore(score);
  const bandMin =
    TRUST_CONFIG.levels.find((l) => l.level === scoreOnlyLevel(score))?.min ?? 0;
  const floor = Math.max(0, bandMin - TRUST_CONFIG.decay.floorBelowLevelMin);
  return clampScore(Math.max(floor, score - weeks * TRUST_CONFIG.decay.pointsPerWeek));
}

export interface TrustResult {
  /** Final score before gain caps (decay + strike penalty applied). */
  score: number;
  components: TrustComponents;
  level: TrustLevel;
  gates: GateStatus[];
  strikePenalty: number;
  decayApplied: number;
  /** Plain-language next actions for the owner view. */
  nextActions: string[];
}

const LEVEL_LABELS: Record<string, string> = {
  new_voice: "New Voice",
  rising: "Rising Creator",
  established: "Established Creator",
  featured: "Featured Creator",
  luminary: "Luminary",
};

export function computeTrust(i: TrustInputs): TrustResult {
  const components = computeComponents(i);
  const componentTotal =
    components.verifiedOutcomes + components.consistency +
    components.contentQuality + components.communityTrust + components.identity;
  const strikePenalty = Math.min(
    TRUST_CONFIG.strikePenaltyCap,
    n(i.strikeSeverity) * TRUST_CONFIG.strikePenaltyPerSeverity,
  );
  const afterStrikes = clampScore(componentTotal - strikePenalty);
  const score = applyDecay(afterStrikes, i.idleDays);
  const level = gatedLevel(score, i, components.identity);
  const gates = gateStatus(score, i, components.identity);

  const nextActions = nextActionsFor(score, i, components.identity, strikePenalty);
  return {
    score,
    components,
    level,
    gates,
    strikePenalty,
    decayApplied: Math.max(0, afterStrikes - score),
    nextActions,
  };
}

/** Plain-language next actions at a given (possibly capped) score. */
export function nextActionsFor(
  score: number,
  i: TrustInputs,
  identityPoints: number,
  strikePenalty = 0,
): string[] {
  const gates = gateStatus(score, i, identityPoints);
  const nextActions: string[] = [];
  const nextGate = gates.find((g) => !g.met);
  if (nextGate) {
    const label = LEVEL_LABELS[nextGate.level] ?? nextGate.level;
    if (!nextGate.scoreMet) {
      nextActions.push(
        `Earn ${Math.ceil(nextGate.min - score)} more Trust points to reach ${label}.`,
      );
    }
    if (!nextGate.activeWeeks.met) {
      nextActions.push(
        `Stay active for ${nextGate.activeWeeks.need - nextGate.activeWeeks.have} more week(s) — ${label} needs ${nextGate.activeWeeks.need} active weeks.`,
      );
    }
    if (nextGate.proof && !nextGate.proof.met) {
      nextActions.push(
        `Prove it: complete ${nextGate.proof.outcomesNeed} Workspace job(s)/commission(s), or earn ${nextGate.proof.qualityNeed} quality interactions (deep comments, saves, appreciations from real people).`,
      );
    }
    if (nextGate.identity && !nextGate.identity.met) {
      nextActions.push(
        "Strengthen your identity basics: verify your email, complete your profile, and turn on two-factor authentication.",
      );
    }
  }
  if (strikePenalty > 0) {
    nextActions.push("An active moderation strike is holding your score down. It lifts when the strike expires.");
  }
  if (i.idleDays !== null && i.idleDays > TRUST_CONFIG.decay.idleDaysBeforeDecay) {
    nextActions.push("You have been inactive for over 30 days, so your score is slowly decaying. Post or comment to stop it.");
  }

  return nextActions;
}

