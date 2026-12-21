import { describe, expect, it } from "vitest";
import { isFullyWatched, sortSparkGroups, sparkPlaybackSequence } from "./sparksOrdering";

function group(authorId: number, latest: string, viewed: boolean) {
  return {
    authorId,
    hasUnviewed: !viewed,
    sparks: [{ createdAt: latest, viewed }],
  };
}

describe("sortSparkGroups", () => {
  it("orders unviewed users by most recent Spark first", () => {
    const sorted = sortSparkGroups([
      group(1, "2026-12-21T08:00:00Z", false),
      group(2, "2026-12-21T09:00:00Z", false),
      group(3, "2026-12-21T07:00:00Z", false),
    ]);
    expect(sorted.map((g) => g.authorId)).toEqual([2, 1, 3]);
  });

  it("pushes fully watched users to the back, recency order within groups", () => {
    const sorted = sortSparkGroups([
      group(1, "2026-12-21T10:00:00Z", true),
      group(2, "2026-12-21T08:00:00Z", false),
      group(3, "2026-12-21T11:00:00Z", true),
      group(4, "2026-12-21T09:00:00Z", false),
    ]);
    expect(sorted.map((g) => g.authorId)).toEqual([4, 2, 3, 1]);
  });

  it("moves a just-watched user to the end immediately", () => {
    const groups = [
      group(1, "2026-12-21T10:00:00Z", false),
      group(2, "2026-12-21T09:00:00Z", false),
    ];
    expect(sortSparkGroups(groups, new Set([1])).map((g) => g.authorId)).toEqual([2, 1]);
  });

  it("uses the latest Spark in a group, not the first", () => {
    const multi = {
      authorId: 9,
      hasUnviewed: true,
      sparks: [
        { createdAt: "2026-12-21T06:00:00Z", viewed: true },
        { createdAt: "2026-12-21T12:00:00Z", viewed: false },
      ],
    };
    const sorted = sortSparkGroups([group(1, "2026-12-21T10:00:00Z", false), multi]);
    expect(sorted.map((g) => g.authorId)).toEqual([9, 1]);
    expect(isFullyWatched(multi)).toBe(false);
  });
});

describe("sparkPlaybackSequence", () => {
  it("advances through following users then wraps to earlier ones", () => {
    expect(sparkPlaybackSequence(["a", "b", "c", "d"], 2)).toEqual(["c", "d", "a", "b"]);
    expect(sparkPlaybackSequence(["a", "b"], 0)).toEqual(["a", "b"]);
    expect(sparkPlaybackSequence([], 0)).toEqual([]);
  });
});
