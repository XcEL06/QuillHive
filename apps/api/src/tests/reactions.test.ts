import { describe, expect, it } from "vitest";
import {
  isReactionType,
  nextReactionAction,
  parseReactionType,
  summarizeReactionCounts,
} from "../features/posts/reactions";

describe("post reactions", () => {
  it("accepts the six reaction types and rejects anything else", () => {
    for (const type of ["like", "love", "celebrate", "support", "insightful", "funny", "wow", "sad", "angry"]) {
      expect(isReactionType(type)).toBe(true);
      expect(parseReactionType({ reactionType: type })).toEqual({ ok: true, reactionType: type });
    }
    expect(parseReactionType({ reactionType: "meh" }).ok).toBe(false);
    expect(parseReactionType({ reactionType: 42 }).ok).toBe(false);
    expect(parseReactionType({ reactionType: "" }).ok).toBe(false);
  });

  it("treats a missing type as a plain quick-tap toggle", () => {
    expect(parseReactionType(undefined)).toEqual({ ok: true, reactionType: undefined });
    expect(parseReactionType({})).toEqual({ ok: true, reactionType: undefined });
    expect(parseReactionType({ reactionType: null })).toEqual({ ok: true, reactionType: undefined });
  });

  it("quick tap creates a plain like, then toggles any reaction off", () => {
    expect(nextReactionAction(null, undefined)).toEqual({ action: "create", reactionType: "like" });
    expect(nextReactionAction("like", undefined)).toEqual({ action: "remove", reactionType: null });
    expect(nextReactionAction("love", undefined)).toEqual({ action: "remove", reactionType: null });
  });

  it("picking a type creates, switches in place, or untoggles the same type", () => {
    expect(nextReactionAction(null, "love")).toEqual({ action: "create", reactionType: "love" });
    // Switch updates the same record — count must not double.
    expect(nextReactionAction("like", "celebrate")).toEqual({ action: "switch", reactionType: "celebrate" });
    expect(nextReactionAction("funny", "funny")).toEqual({ action: "remove", reactionType: null });
  });

  it("summarizes grouped counts with legacy rows counting as likes", () => {
    expect(summarizeReactionCounts([
      { reactionType: "like", count: 3 },
      { reactionType: "love", count: 2 },
      { reactionType: null, count: 1 },
      { reactionType: "bogus", count: 4 },
    ])).toEqual({ like: 8, love: 2, celebrate: 0, support: 0, insightful: 0, funny: 0, wow: 0, sad: 0, angry: 0 });
    expect(summarizeReactionCounts([])).toEqual({
      like: 0, love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0, wow: 0, sad: 0, angry: 0,
    });
  });
});
