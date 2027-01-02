import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decideReferral,
  nextReferralMilestone,
  MAX_REWARDED_REFERRALS_LIFETIME,
  MAX_REWARDED_REFERRALS_PER_DAY,
  type ReferralDecisionInput,
} from "../features/rewards/referralPolicy";

const base: ReferralDecisionInput = {
  inviterId: 10,
  newUserId: 20,
  inviterDeleted: false,
  inviterBanned: false,
  inviterIsAi: false,
  sameNetwork: false,
  rewardsEnabled: true,
  creditedLast24h: 0,
  creditedLifetime: 0,
};

describe("referral policy", () => {
  it("credits a normal referral", () => {
    expect(decideReferral(base)).toEqual({
      status: "credited", attributed: true, rewardEligible: true, flagged: false,
    });
  });

  it("flags self-referral and never attributes it", () => {
    const decision = decideReferral({ ...base, newUserId: base.inviterId });
    expect(decision).toMatchObject({ status: "flagged_self", attributed: false, rewardEligible: false, flagged: true });
  });

  it("flags same-network signups for review without attribution or reward", () => {
    const decision = decideReferral({ ...base, sameNetwork: true });
    expect(decision).toMatchObject({ status: "flagged_same_network", attributed: false, rewardEligible: false, flagged: true });
  });

  it.each([
    ["deleted", { inviterDeleted: true }],
    ["banned", { inviterBanned: true }],
    ["AI account", { inviterIsAi: true }],
  ])("does not attribute referrals to a %s inviter", (_label, patch) => {
    expect(decideReferral({ ...base, ...patch })).toMatchObject({
      status: "inviter_unavailable", attributed: false, rewardEligible: false,
    });
  });

  it("attributes but does not reward while rewards are switched off", () => {
    expect(decideReferral({ ...base, rewardsEnabled: false })).toMatchObject({
      status: "rewards_disabled", attributed: true, rewardEligible: false,
    });
  });

  it("caps rewarded referrals per rolling day and per lifetime, still attributing", () => {
    expect(decideReferral({ ...base, creditedLast24h: MAX_REWARDED_REFERRALS_PER_DAY })).toMatchObject({
      status: "daily_cap", attributed: true, rewardEligible: false,
    });
    expect(decideReferral({ ...base, creditedLifetime: MAX_REWARDED_REFERRALS_LIFETIME })).toMatchObject({
      status: "lifetime_cap", attributed: true, rewardEligible: false,
    });
    // One below each cap still credits.
    expect(decideReferral({
      ...base,
      creditedLast24h: MAX_REWARDED_REFERRALS_PER_DAY - 1,
      creditedLifetime: MAX_REWARDED_REFERRALS_LIFETIME - 1,
    }).status).toBe("credited");
  });

  it("fraud checks win over caps and the rewards switch", () => {
    expect(decideReferral({
      ...base, sameNetwork: true, rewardsEnabled: false,
      creditedLifetime: MAX_REWARDED_REFERRALS_LIFETIME,
    }).status).toBe("flagged_same_network");
  });

  it("reports the next milestone", () => {
    expect(nextReferralMilestone(0)).toBe(1);
    expect(nextReferralMilestone(1)).toBe(3);
    expect(nextReferralMilestone(9)).toBe(10);
    expect(nextReferralMilestone(50)).toBeNull();
  });
});

describe("referral wiring", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("consumeInvite decides synchronously inside a per-inviter locked transaction", () => {
    const invites = read("src/features/invites/invites.routes.ts");
    expect(invites).toContain("decideReferral({");
    expect(invites).toContain("pg_advisory_xact_lock(742014");
    expect(invites).toContain("referralAttributionsTable");
    expect(invites).toContain("onConflictDoNothing({ target: referralAttributionsTable.referredUserId })");
    // referred_by is only written for attributed decisions.
    expect(invites).toContain("if (decision.attributed)");
    // The old fire-and-forget fraud check that still attributed is gone.
    expect(invites).not.toContain("Reward withheld pending review");
  });

  it("each user gets one reusable code and rewards expose counts/caps/status", () => {
    const rewardsService = read("src/features/rewards/rewards.service.ts");
    expect(rewardsService).toContain("pg_advisory_xact_lock(742013");
    const rewards = read("src/features/rewards/rewards.routes.ts");
    for (const field of ["counts", "caps", "nextMilestone", "rewardsEnabled", "status: row.status"]) {
      expect(rewards).toContain(field);
    }
  });
});
