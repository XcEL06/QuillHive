import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("@workspace/db/schema", () => ({
  postsTable: {},
  commentsTable: {},
  likesTable: {},
  savedPostsTable: {},
  postSharesTable: {},
  appreciationsTable: {},
  userTrustScoresTable: {},
  trustScoreHistoryTable: {},
  behaviorEventsTable: {},
  usersTable: {},
}));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { getCreatorLevel, getLevelProgress } from "../features/trust/trust.service";

describe("creator levels (unchanged thresholds)", () => {
  it.each([
    [0, "new_voice"],
    [29.9, "new_voice"],
    [30, "rising"],
    [54.9, "rising"],
    [55, "established"],
    [69.9, "established"],
    [70, "featured"],
    [84.9, "featured"],
    [85, "luminary"],
    [100, "luminary"],
  ])("UTI %s is %s", (uti, level) => {
    expect(getCreatorLevel(uti)).toBe(level);
  });
});

describe("getLevelProgress", () => {
  it("reports points to the next level and band progress", () => {
    const progress = getLevelProgress(62);
    expect(progress.level).toBe("established");
    expect(progress.nextLevel).toBe("featured");
    expect(progress.nextLevelMin).toBe(70);
    expect(progress.pointsToNextLevel).toBe(8);
    expect(progress.progressPercent).toBe(47); // (62-55)/(70-55)
  });

  it("new voice progresses toward Rising at 30", () => {
    const progress = getLevelProgress(0);
    expect(progress.level).toBe("new_voice");
    expect(progress.nextLevel).toBe("rising");
    expect(progress.pointsToNextLevel).toBe(30);
    expect(progress.progressPercent).toBe(0);
  });

  it("luminary is the top level", () => {
    const progress = getLevelProgress(91);
    expect(progress.level).toBe("luminary");
    expect(progress.nextLevel).toBeNull();
    expect(progress.pointsToNextLevel).toBe(0);
    expect(progress.progressPercent).toBe(100);
  });

  it("clamps out-of-range scores", () => {
    expect(getLevelProgress(-5).level).toBe("new_voice");
    expect(getLevelProgress(500).level).toBe("luminary");
  });
});
