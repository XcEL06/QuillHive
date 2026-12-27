import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("@workspace/db/schema", () => ({
  postsTable: {},
  userTrustScoresTable: {},
  trustScoreHistoryTable: {},
  behaviorEventsTable: {},
  usersTable: {},
}));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn() } }));
import {
  ACTOR_CAP,
  applyGainCaps,
  cappedActorTotal,
  computeAvgCIS,
  computeBCS,
  computeCIS,
  computeCTS,
  computeCVS,
  computeUTI,
  type EngagementCounts,
} from "../features/trust/trustAntiFarm";
import { getCreatorLevel } from "../features/trust/trust.service";

/**
 * Worked examples for the anti-farm patch. Counts here are ELIGIBLE
 * engagement only — the DB layer excludes self and AI actors before
 * counting, so a self-comment or AI ring arrives as all zeros.
 */
function utiFor(c: EngagementCounts & { uniqueTypes: number; activeDays: number; perPostCis: number[] }) {
  return computeUTI({
    cvs: computeCVS(c),
    bcs: computeBCS({ posts: c.posts, activeDays: c.activeDays }),
    cts: computeCTS(c),
    avgCis: computeAvgCIS(c.perPostCis),
  });
}

const zero: EngagementCounts & { uniqueTypes: number; activeDays: number; perPostCis: number[] } = {
  posts: 0, uniqueTypes: 0, activeDays: 0, perPostCis: [],
  likes: 0, comments: 0, deepComments: 0, saves: 0, shares: 0, appreciations: 0, distinctPeers: 0,
};

describe("trust anti-farm worked examples", () => {
  it("brand-new account scores 0 New Voice", () => {
    const uti = utiFor(zero);
    expect(uti).toBe(0);
    expect(getCreatorLevel(uti)).toBe("new_voice");
  });

  it("one post, zero engagement: single digits (was 31 Rising)", () => {
    const uti = utiFor({ ...zero, posts: 1, uniqueTypes: 1, activeDays: 1, perPostCis: [0] });
    expect(uti).toBeGreaterThan(0);
    expect(uti).toBeLessThan(10);
    expect(getCreatorLevel(uti)).toBe("new_voice");
  });

  it("self deep-comment farm arrives as zero eligible engagement: no jump", () => {
    // Self/AI actors are filtered in SQL; the scorer sees the same as
    // one post with no engagement.
    const farmed = utiFor({ ...zero, posts: 1, uniqueTypes: 1, activeDays: 1, perPostCis: [0] });
    expect(farmed).toBeLessThan(10);
    expect(getCreatorLevel(farmed)).toBe("new_voice");
  });

  it("per-actor cap blunts a reciprocal ring", () => {
    // Two ring accounts liking 50 posts each count as 3 + 3, not 100.
    expect(cappedActorTotal([50, 50])).toBe(ACTOR_CAP * 2);
    // Many distinct genuine actors are unaffected.
    expect(cappedActorTotal(Array(50).fill(1))).toBe(50);
  });

  it("genuine consistent creator reaches Established", () => {
    const perPost = Array(20).fill(computeCIS({
      likes: 15, comments: 7.5, deepComments: 3.75, saves: 0, shares: 2.5, ageHours: 48,
    }));
    const uti = utiFor({
      posts: 30, uniqueTypes: 3, activeDays: 20, perPostCis: perPost,
      likes: 300, comments: 150, deepComments: 75, saves: 100,
      shares: 50, appreciations: 80, distinctPeers: 40,
    });
    expect(uti).toBeGreaterThanOrEqual(55);
    expect(uti).toBeLessThan(85);
    expect(["established", "featured"]).toContain(getCreatorLevel(uti));
  });

  it("exceptional creator can reach Luminary (reachable, rare)", () => {
    const perPost = Array(20).fill(computeCIS({
      likes: 100, comments: 80, deepComments: 70, saves: 0, shares: 60, ageHours: 72,
    }));
    const uti = utiFor({
      posts: 60, uniqueTypes: 5, activeDays: 40, perPostCis: perPost,
      likes: 2000, comments: 1600, deepComments: 1400, saves: 1200,
      shares: 900, appreciations: 1600, distinctPeers: 300,
    });
    expect(uti).toBeGreaterThanOrEqual(85);
    expect(getCreatorLevel(uti)).toBe("luminary");
  });

  it("behaviour is evidence-scaled, not a free 100", () => {
    expect(computeBCS({ posts: 1, activeDays: 1 })).toBeLessThan(10);
    expect(computeBCS({ posts: 20, activeDays: 14 })).toBe(100);
    expect(computeBCS({ posts: 0, activeDays: 0 })).toBe(0);
    // Spam penalties still bite.
    expect(computeBCS({ posts: 20, activeDays: 14, frequencyPenalty: 32 })).toBe(68);
  });
});

describe("gain caps", () => {
  it("first-ever score is capped at 30 (no backfill minting)", () => {
    expect(applyGainCaps({ rawUti: 90, currentUti: null, baseline24h: null, baseline7d: null })).toBe(30);
    expect(applyGainCaps({ rawUti: 4, currentUti: null, baseline24h: null, baseline7d: null })).toBe(4);
  });

  it("upward movement capped +2/day even with a huge raw jump", () => {
    expect(applyGainCaps({ rawUti: 80, currentUti: 40, baseline24h: 40, baseline7d: 40 })).toBe(42);
  });

  it("weekly cap +5 binds across days", () => {
    // Gained 4 this week already (36 -> 40); only +1 more allowed today.
    expect(applyGainCaps({ rawUti: 80, currentUti: 40, baseline24h: 39, baseline7d: 36 })).toBe(41);
  });

  it("simulated week: max +5 total from 40", () => {
    let current = 40;
    const weekBase = 40;
    for (let day = 0; day < 7; day++) {
      const dayBase = current;
      current = applyGainCaps({ rawUti: 95, currentUti: current, baseline24h: dayBase, baseline7d: weekBase });
    }
    expect(current).toBe(45);
  });

  it("drops are uncapped", () => {
    expect(applyGainCaps({ rawUti: 5, currentUti: 70, baseline24h: 70, baseline7d: 70 })).toBe(5);
  });

  it("no history yet (pre-patch row): cap from current score", () => {
    expect(applyGainCaps({ rawUti: 80, currentUti: 31, baseline24h: null, baseline7d: null })).toBe(33);
  });
});
