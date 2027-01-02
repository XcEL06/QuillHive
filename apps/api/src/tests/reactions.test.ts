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
    // Switch updates the same record, count must not double.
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

describe("reaction persistence coverage", () => {
  it("migration 0089 allows every picker type on posts and comments", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(
      join(process.cwd(), "..", "..", "packages", "utils", "db", "drizzle", "0089_reaction_types_complete.sql"),
      "utf8",
    );
    // Regression: 0052 only allowed six types, so Wow, Sad and Angry
    // failed at the database and the UI rolled the reaction back.
    for (const type of ["like", "love", "celebrate", "support", "insightful", "funny", "wow", "sad", "angry"]) {
      expect(sql).toContain(`'${type}'`);
    }
    expect(sql).toContain('"likes_reaction_type_check"');
    expect(sql).toContain('"comment_likes_reaction_type_check"');
    expect(sql).toContain('"comment_likes_comment_user_unique"');
  });

  it("every type creates, switches and removes on post and comment alike", () => {
    for (const type of ["like", "love", "celebrate", "support", "insightful", "funny", "wow", "sad", "angry"] as const) {
      expect(nextReactionAction(null, type)).toEqual({ action: "create", reactionType: type });
      expect(nextReactionAction(type, type)).toEqual({ action: "remove", reactionType: null });
      const other = type === "like" ? "love" : "like";
      expect(nextReactionAction(other, type)).toEqual({ action: "switch", reactionType: type });
    }
  });

  it("message reactions accept all six kinds and reject the rest", async () => {
    const { MESSAGE_REACTIONS, validateMessageReaction } = await import(
      "../features/messaging/messaging.logic"
    );
    expect([...MESSAGE_REACTIONS]).toEqual(["heart", "like", "laugh", "wow", "sad", "thanks"]);
    for (const kind of MESSAGE_REACTIONS) {
      expect(validateMessageReaction(kind)).toBe(kind);
    }
    expect(validateMessageReaction("angry")).toBeNull();
    expect(validateMessageReaction(undefined)).toBeNull();
  });
});
