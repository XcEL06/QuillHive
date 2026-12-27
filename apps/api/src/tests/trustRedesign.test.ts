import { describe, expect, it } from "vitest";
import {
  applyDecay,
  computeTrust,
  gatedLevel,
  type TrustInputs,
} from "../features/trust/trustRedesign";
import { applyGainCaps } from "../features/trust/trustAntiFarm";

const base: TrustInputs = {
  verifiedOutcomes: 0,
  qualityInteractions: 0,
  activeWeeks: 0,
  activeWeeks90: 0,
  weekStreak: 0,
  activeDays90: 0,
  behaviorPenalty: 0,
  cvs: 0,
  avgCis: 0,
  appreciations: 0,
  likes: 0,
  distinctPeers: 0,
  endorsers: 0,
  establishedEndorsers: 0,
  groupRoles: 0,
  strikeSeverity: 0,
  emailVerified: false,
  profileCompleteness: 0,
  accountAgeDays: 0,
  twoFactorEnabled: false,
  onboardingComplete: false,
  idleDays: null,
};

const identityBasics = {
  emailVerified: true,
  profileCompleteness: 1,
  twoFactorEnabled: true,
  onboardingComplete: true,
};

describe("trust redesign worked examples", () => {
  it("new account scores near zero, New Voice", () => {
    const r = computeTrust(base);
    expect(r.score).toBeLessThan(2); // clean-record slice only
    expect(r.level).toBe("new_voice");
  });

  it("one post, zero engagement stays New Voice", () => {
    const r = computeTrust({
      ...base, activeWeeks: 1, activeWeeks90: 1, weekStreak: 1, activeDays90: 1,
      emailVerified: true, idleDays: 0,
    });
    expect(r.score).toBeLessThan(10);
    expect(r.level).toBe("new_voice");
  });

  it("consistent creator without Workspace work reaches Established via creator path", () => {
    const r = computeTrust({
      ...base, ...identityBasics,
      qualityInteractions: 255, activeWeeks: 12, activeWeeks90: 12,
      weekStreak: 8, activeDays90: 40, cvs: 70, avgCis: 44,
      appreciations: 80, likes: 300, distinctPeers: 40,
      endorsers: 6, establishedEndorsers: 2, accountAgeDays: 120, idleDays: 1,
    });
    expect(r.score).toBeGreaterThanOrEqual(55);
    expect(r.level).toBe("established");
  });

  it("exceptional creator can reach Featured without jobs, given 16 active weeks", () => {
    const r = computeTrust({
      ...base, ...identityBasics,
      qualityInteractions: 600, activeWeeks: 20, activeWeeks90: 13,
      weekStreak: 8, activeDays90: 60, cvs: 85, avgCis: 70,
      appreciations: 300, likes: 900, distinctPeers: 80,
      endorsers: 15, establishedEndorsers: 8, groupRoles: 1,
      accountAgeDays: 200, idleDays: 1,
    });
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(["featured", "luminary"]).toContain(r.level);
  });

  it("freelancer with 10 verified outcomes can reach Luminary with 26 active weeks", () => {
    const r = computeTrust({
      ...base, ...identityBasics,
      verifiedOutcomes: 10, qualityInteractions: 120,
      activeWeeks: 30, activeWeeks90: 13, weekStreak: 8, activeDays90: 50,
      cvs: 75, avgCis: 60, appreciations: 100, likes: 250, distinctPeers: 40,
      endorsers: 12, establishedEndorsers: 6, groupRoles: 1,
      accountAgeDays: 300, idleDays: 1,
    });
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r.level).toBe("luminary");
  });

  it("gates block score-only promotion: huge score, 1 active week = New Voice", () => {
    const inputs = {
      ...base, ...identityBasics,
      verifiedOutcomes: 20, qualityInteractions: 2000,
      activeWeeks: 1, activeWeeks90: 1, weekStreak: 1, activeDays90: 7,
      cvs: 100, avgCis: 100, appreciations: 500, likes: 500,
      distinctPeers: 100, endorsers: 30, establishedEndorsers: 20,
      accountAgeDays: 365, idleDays: 0,
    };
    const r = computeTrust(inputs);
    expect(r.score).toBeGreaterThanOrEqual(70); // Featured-level score
    expect(r.level).toBe("new_voice"); // gates block it
    expect(gatedLevel(95, inputs, r.components.identity)).toBe("new_voice");
    expect(r.nextActions.join(" ")).toMatch(/active week/);
  });

  it("inactivity decay: -1/week after 30 idle days, floored at band-5, no compounding", () => {
    expect(applyDecay(72, 30)).toBe(72);
    expect(applyDecay(72, 44)).toBe(70);
    expect(applyDecay(72, 365)).toBe(65); // Featured band floor 70-5
    expect(applyDecay(40, 365)).toBe(25); // Rising band floor 30-5
    expect(applyDecay(10, 365)).toBe(0); // New Voice band floor is 0
  });

  it("strike drops immediately and hard", () => {
    const clean = computeTrust({
      ...base, ...identityBasics, qualityInteractions: 255,
      activeWeeks: 12, activeWeeks90: 12, weekStreak: 8, activeDays90: 40,
      cvs: 70, avgCis: 44, appreciations: 80, likes: 300, distinctPeers: 40,
      accountAgeDays: 120, idleDays: 1,
    });
    const struck = computeTrust({
      ...base, ...identityBasics, qualityInteractions: 255,
      activeWeeks: 12, activeWeeks90: 12, weekStreak: 8, activeDays90: 40,
      cvs: 70, avgCis: 44, appreciations: 80, likes: 300, distinctPeers: 40,
      accountAgeDays: 120, idleDays: 1, strikeSeverity: 2,
    });
    expect(clean.score - struck.score).toBeGreaterThanOrEqual(10);
  });

  it("gain caps still apply on top of the redesign", () => {
    expect(applyGainCaps({ rawUti: 90, currentUti: 40, baseline24h: 40, baseline7d: 40 })).toBe(42);
    expect(applyGainCaps({ rawUti: 5, currentUti: 70, baseline24h: 70, baseline7d: 70 })).toBe(5);
  });

  it("components sum to the score (before strike/decay)", () => {
    const r = computeTrust({
      ...base, ...identityBasics, verifiedOutcomes: 3,
      activeWeeks: 16, activeWeeks90: 13, weekStreak: 8, activeDays90: 36,
      cvs: 60, avgCis: 50, appreciations: 50, likes: 100, distinctPeers: 25,
      endorsers: 10, accountAgeDays: 180, idleDays: 0,
    });
    const sum =
      r.components.verifiedOutcomes + r.components.consistency +
      r.components.contentQuality + r.components.communityTrust +
      r.components.identity;
    expect(Math.abs(sum - r.score)).toBeLessThan(0.01);
    expect(r.components.verifiedOutcomes).toBeLessThanOrEqual(35);
    expect(r.components.consistency).toBeLessThanOrEqual(20);
    expect(r.components.identity).toBeLessThanOrEqual(10);
  });
});
