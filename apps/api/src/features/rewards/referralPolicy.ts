/**
 * Referral attribution / reward policy (pure, unit-tested).
 *
 * Every user has ONE reusable referral code (invite_codes, enforced by the
 * partial unique index). A signup through that code is attributed to the
 * code owner exactly once (referral_attributions.referred_user_id is
 * unique, and users.referred_by is only set for accepted attributions).
 *
 * Anti-fraud rules, in order:
 *  - self-referral (your own code on your own new account) is flagged and
 *    never attributed or rewarded;
 *  - an inviter who is deleted, banned, or an AI-network account cannot
 *    collect referrals;
 *  - a signup from the same network fingerprint as the inviter (signup IP
 *    hash, or a recent login from that hash) is flagged for admin review
 *    and is neither attributed nor rewarded, shared households can be
 *    reviewed by an admin instead of silently farming rewards;
 *  - rewards are capped: at most MAX_REWARDED_REFERRALS_PER_DAY credited
 *    referrals in any rolling 24h, and MAX_REWARDED_REFERRALS_LIFETIME
 *    credited referrals ever (aligned with the 500-Coin referral cap at
 *    10 Coins per referral). Attributions past a cap still count as
 *    referrals; they just earn no further trust bonus.
 */

export const MAX_REWARDED_REFERRALS_PER_DAY = 10;
export const MAX_REWARDED_REFERRALS_LIFETIME = 50;
/** Trust-score bonus per credited referral (before trust-engine caps). */
export const REFERRAL_TRUST_BONUS = 1;

export type ReferralStatus =
  | "credited"
  | "rewards_disabled"
  | "daily_cap"
  | "lifetime_cap"
  | "flagged_self"
  | "flagged_same_network"
  | "inviter_unavailable";

export interface ReferralDecisionInput {
  inviterId: number;
  newUserId: number;
  inviterDeleted: boolean;
  inviterBanned: boolean;
  inviterIsAi: boolean;
  sameNetwork: boolean;
  rewardsEnabled: boolean;
  /** Credited referrals for this inviter in the last 24 hours. */
  creditedLast24h: number;
  /** Credited referrals for this inviter, all time. */
  creditedLifetime: number;
}

export interface ReferralDecision {
  status: ReferralStatus;
  /** Set users.referred_by and count the referral. */
  attributed: boolean;
  /** Award the trust bonus now. */
  rewardEligible: boolean;
  /** Needs an admin's eyes (fraud signals). */
  flagged: boolean;
}

export function decideReferral(input: ReferralDecisionInput): ReferralDecision {
  if (input.inviterId === input.newUserId) {
    return { status: "flagged_self", attributed: false, rewardEligible: false, flagged: true };
  }
  if (input.inviterDeleted || input.inviterBanned || input.inviterIsAi) {
    return { status: "inviter_unavailable", attributed: false, rewardEligible: false, flagged: false };
  }
  if (input.sameNetwork) {
    return { status: "flagged_same_network", attributed: false, rewardEligible: false, flagged: true };
  }
  if (!input.rewardsEnabled) {
    return { status: "rewards_disabled", attributed: true, rewardEligible: false, flagged: false };
  }
  if (input.creditedLifetime >= MAX_REWARDED_REFERRALS_LIFETIME) {
    return { status: "lifetime_cap", attributed: true, rewardEligible: false, flagged: false };
  }
  if (input.creditedLast24h >= MAX_REWARDED_REFERRALS_PER_DAY) {
    return { status: "daily_cap", attributed: true, rewardEligible: false, flagged: false };
  }
  return { status: "credited", attributed: true, rewardEligible: true, flagged: false };
}

export const REFERRAL_MILESTONES = [1, 3, 10, 25, 50] as const;

export function nextReferralMilestone(attributedCount: number): number | null {
  for (const milestone of REFERRAL_MILESTONES) {
    if (attributedCount < milestone) return milestone;
  }
  return null;
}
