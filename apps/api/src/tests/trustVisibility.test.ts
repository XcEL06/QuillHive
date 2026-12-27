import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getBlockedByUser: vi.fn(),
  getMutualBlockSet: vi.fn(),
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@workspace/db", () => ({
  db: { execute: mocks.execute },
}));
vi.mock("../features/safety/blocks.service", () => ({
  getBlockedByUser: mocks.getBlockedByUser,
  getMutualBlockSet: mocks.getMutualBlockSet,
}));

import {
  shapeTrustBadge,
  trustDisclosure,
  type TrustVisibilitySignals,
} from "../features/trust/trustVisibilityPolicy";
import { resolveTrustBadges } from "../features/trust/trustVisibility";

const OWNER = 10;
const FOLLOWER = 11;
const MUTUAL = 12;
const STRANGER = 13;
const BLOCKED = 14;
const MODERATOR = 15;
const ADMIN = 16;

function signals(overrides: Partial<TrustVisibilitySignals> = {}): TrustVisibilitySignals {
  return {
    viewerId: STRANGER,
    targetId: OWNER,
    viewerRole: "user",
    visibility: "public",
    displayMode: "score_level",
    profileVisibility: "public",
    viewerFollowsTarget: false,
    targetFollowsViewer: false,
    isBlocked: false,
    ...overrides,
  };
}

describe("trustDisclosure matrix", () => {
  it("defaults (public, score+level) are visible to everyone including anonymous", () => {
    expect(trustDisclosure(signals())).toBe("full");
    expect(trustDisclosure(signals({ viewerId: null, viewerRole: null }))).toBe("full");
  });

  it("owner always sees full, whatever the settings", () => {
    for (const visibility of ["public", "followers", "mutuals", "private"]) {
      for (const displayMode of ["score_level", "level_only", "hidden"]) {
        expect(
          trustDisclosure(signals({ viewerId: OWNER, visibility, displayMode, profileVisibility: "private" })),
        ).toBe("full");
      }
    }
  });

  it("platform staff always see full for moderation; group roles do not count", () => {
    for (const viewerRole of ["moderator", "admin", "super_admin"]) {
      expect(trustDisclosure(signals({ viewerId: MODERATOR, viewerRole, visibility: "private", displayMode: "hidden" }))).toBe("full");
    }
    expect(trustDisclosure(signals({ viewerRole: "group_admin", visibility: "private" }))).toBe("none");
  });

  it("followers-only: follower and mutual see it, stranger and anonymous do not", () => {
    const base = { visibility: "followers" };
    expect(trustDisclosure(signals({ ...base, viewerId: FOLLOWER, viewerFollowsTarget: true }))).toBe("full");
    expect(trustDisclosure(signals({ ...base, viewerId: MUTUAL, viewerFollowsTarget: true, targetFollowsViewer: true }))).toBe("full");
    expect(trustDisclosure(signals({ ...base, viewerId: STRANGER }))).toBe("none");
    expect(trustDisclosure(signals({ ...base, viewerId: null, viewerRole: null }))).toBe("none");
    // Being followed by the owner is not enough.
    expect(trustDisclosure(signals({ ...base, targetFollowsViewer: true }))).toBe("none");
  });

  it("mutuals-only requires both directions", () => {
    const base = { visibility: "mutuals" };
    expect(trustDisclosure(signals({ ...base, viewerId: MUTUAL, viewerFollowsTarget: true, targetFollowsViewer: true }))).toBe("full");
    expect(trustDisclosure(signals({ ...base, viewerId: FOLLOWER, viewerFollowsTarget: true }))).toBe("none");
    expect(trustDisclosure(signals({ ...base, targetFollowsViewer: true }))).toBe("none");
    expect(trustDisclosure(signals({ ...base, viewerId: null, viewerRole: null }))).toBe("none");
  });

  it("private hides from everyone except owner and staff", () => {
    expect(trustDisclosure(signals({ visibility: "private", viewerId: MUTUAL, viewerFollowsTarget: true, targetFollowsViewer: true }))).toBe("none");
    expect(trustDisclosure(signals({ visibility: "private", viewerId: null, viewerRole: null }))).toBe("none");
  });

  it("blocked users never see it, even when public or following", () => {
    expect(trustDisclosure(signals({ isBlocked: true }))).toBe("none");
    expect(trustDisclosure(signals({ isBlocked: true, viewerFollowsTarget: true, targetFollowsViewer: true }))).toBe("none");
  });

  it("display modes: level_only drops the number, hidden drops everything", () => {
    expect(trustDisclosure(signals({ displayMode: "level_only" }))).toBe("level");
    expect(trustDisclosure(signals({ displayMode: "hidden" }))).toBe("none");
    expect(trustDisclosure(signals({ displayMode: "hidden", visibility: "followers", viewerFollowsTarget: true }))).toBe("none");
  });

  it("private-account rules win over a public trust setting", () => {
    expect(trustDisclosure(signals({ profileVisibility: "private", viewerFollowsTarget: true, targetFollowsViewer: true }))).toBe("none");
    expect(trustDisclosure(signals({ profileVisibility: "followers" }))).toBe("none");
    expect(trustDisclosure(signals({ profileVisibility: "followers", viewerId: null, viewerRole: null }))).toBe("none");
    expect(trustDisclosure(signals({ profileVisibility: "followers", viewerFollowsTarget: true }))).toBe("full");
  });

  it("unknown stored values fall back to the public score+level default", () => {
    expect(trustDisclosure(signals({ visibility: "bogus", displayMode: "bogus" }))).toBe("full");
    expect(trustDisclosure(signals({ visibility: null, displayMode: undefined }))).toBe("full");
  });
});

describe("shapeTrustBadge", () => {
  const score = { uti: 62.4, creatorLevel: "established", tier: "normal" };

  it("full disclosure rounds the score and keeps level and tier", () => {
    expect(shapeTrustBadge("full", score)).toEqual({ uti: 62, creatorLevel: "established", tier: "normal", isAi: false });
  });

  it("level disclosure nulls score and tier (tier would leak a score band)", () => {
    expect(shapeTrustBadge("level", score)).toEqual({ uti: null, creatorLevel: "established", tier: null, isAi: false });
  });

  it("none disclosure is null, not a zeroed badge", () => {
    expect(shapeTrustBadge("none", score)).toBeNull();
  });

  it("missing score row defaults to New Voice 0; platform-trusted stays 100 Luminary when disclosed", () => {
    expect(shapeTrustBadge("full", null)).toEqual({ uti: 0, creatorLevel: "new_voice", tier: "restricted", isAi: false });
    expect(shapeTrustBadge("full", score, true)).toEqual({ uti: 100, creatorLevel: "luminary", tier: "trusted", isAi: false });
    expect(shapeTrustBadge("none", score, true)).toBeNull();
  });
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: OWNER,
    profileVisibility: "public",
    trustScoreVisibility: "public",
    trustScoreDisplay: "score_level",
    role: "user",
    isOfficialAccount: false,
    viewerRole: "user",
    viewerFollowsTarget: false,
    targetFollowsViewer: false,
    uti: 62,
    tier: "normal",
    creatorLevel: "established",
    ...overrides,
  };
}

describe("resolveTrustBadges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rows = [row()];
    mocks.execute.mockImplementation(async () => ({ rows: mocks.rows }));
    mocks.getBlockedByUser.mockResolvedValue([]);
    mocks.getMutualBlockSet.mockResolvedValue(new Set());
  });

  it("returns the badge for a public score to an anonymous viewer, with no block lookup", async () => {
    mocks.rows = [row({ viewerRole: null })];
    const badges = await resolveTrustBadges(null, [OWNER]);
    expect(badges.get(OWNER)).toEqual({ uti: 62, creatorLevel: "established", tier: "normal", isAi: false });
    expect(mocks.getBlockedByUser).not.toHaveBeenCalled();
    expect(mocks.getMutualBlockSet).not.toHaveBeenCalled();
  });

  it("private score is null in the payload for stranger, follower, mutual and anonymous", async () => {
    mocks.rows = [row({ trustScoreVisibility: "private", viewerFollowsTarget: true, targetFollowsViewer: true })];
    expect((await resolveTrustBadges(MUTUAL, [OWNER])).get(OWNER)).toBeNull();
    expect((await resolveTrustBadges(null, [OWNER])).get(OWNER)).toBeNull();
  });

  it("owner and staff still resolve a private/hidden score in full", async () => {
    mocks.rows = [row({ trustScoreVisibility: "private", trustScoreDisplay: "hidden" })];
    expect((await resolveTrustBadges(OWNER, [OWNER])).get(OWNER)?.uti).toBe(62);
    mocks.rows = [row({ trustScoreVisibility: "private", trustScoreDisplay: "hidden", viewerRole: "moderator" })];
    expect((await resolveTrustBadges(MODERATOR, [OWNER])).get(OWNER)?.uti).toBe(62);
    mocks.rows = [row({ trustScoreVisibility: "private", viewerRole: "admin" })];
    expect((await resolveTrustBadges(ADMIN, [OWNER])).get(OWNER)?.uti).toBe(62);
  });

  it("blocked viewer gets null even for a public score", async () => {
    mocks.getBlockedByUser.mockImplementation(async (id: number) => (id === OWNER ? [BLOCKED] : []));
    const badges = await resolveTrustBadges(BLOCKED, [OWNER]);
    expect(badges.get(OWNER)).toBeNull();
  });

  it("batch resolution applies per-target settings and one mutual-block lookup", async () => {
    const other = OWNER + 100;
    mocks.rows = [
      row(),
      row({ id: other, trustScoreVisibility: "followers", trustScoreDisplay: "level_only", viewerFollowsTarget: true, uti: 88, creatorLevel: "luminary", tier: "trusted" }),
    ];
    const badges = await resolveTrustBadges(FOLLOWER, [OWNER, other]);
    expect(badges.get(OWNER)?.uti).toBe(62);
    expect(badges.get(other)).toEqual({ uti: null, creatorLevel: "luminary", tier: null, isAi: false });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.getMutualBlockSet).toHaveBeenCalledTimes(1);
  });

  it("empty target list short-circuits without querying", async () => {
    const badges = await resolveTrustBadges(STRANGER, []);
    expect(badges.size).toBe(0);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
