import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

vi.mock("@workspace/db", () => ({ db: {} }));

import { applyFeedDiversity, boostCapForLimit } from "../features/posts/feedDiversity";
import { truncateCardContent, CARD_CONTENT_LIMIT } from "../features/posts/cardPayload";
import {
  accessiblePostCondition,
  interactablePostCondition,
  savedPostCondition,
} from "../features/posts/postVisibility";
import {
  hasDuplicateOptionIds,
  hasDuplicateOptionLabels,
  pollResultsVisible,
} from "../features/polls/pollLogic";
import { peopleDiscoveryCondition, shapeDiscoveredPerson } from "../features/profiles/peopleDiscovery";
import { parseSavedSort } from "../features/posts/savedPosts";

const dialect = new PgDialect();
const item = (id: number, authorId: number, isOfficialPost = false) => ({ id, authorId, isOfficialPost });

describe("feed diversity hard boost cap", () => {
  it("caps boosted posts at 15% and drops overflow instead of refilling", () => {
    const ranked = [
      ...Array.from({ length: 10 }, (_, i) => item(i + 1, 100 + i)),
      ...Array.from({ length: 5 }, (_, i) => item(50 + i, 200 + i)),
    ];
    const boosted = new Set(ranked.slice(0, 10).map((p) => p.id));
    const page = applyFeedDiversity(ranked, 20, boosted);
    expect(boostCapForLimit(20)).toBe(3);
    expect(page.filter((p) => boosted.has(p.id))).toHaveLength(3);
    // Organic supply is short: page stays short rather than filling
    // with boosted overflow.
    expect(page).toHaveLength(8);
  });

  it("soft author cap orders the page but still fills it", () => {
    const ranked = [item(1, 7), item(2, 7), item(3, 7), item(4, 8), item(5, 9)];
    const page = applyFeedDiversity(ranked, 5, new Set());
    expect(page.map((p) => p.id)).toEqual([1, 2, 4, 5, 3]);
  });
});

describe("card truncation", () => {
  it("truncates long bodies and flags it, leaving short posts untouched", () => {
    const long = truncateCardContent({ content: "word ".repeat(1000), excerpt: null });
    expect(long.contentTruncated).toBe(true);
    expect(long.content.length).toBeLessThanOrEqual(CARD_CONTENT_LIMIT + 1);
    expect(long.excerpt.length).toBeGreaterThan(0);
    const short = truncateCardContent({ content: "hello" });
    expect(short).toMatchObject({ content: "hello", contentTruncated: false });
  });
});

describe("accessible-post gates", () => {
  it("interactable requires published and not moderation-hidden on top of accessible", () => {
    const query = dialect.sqlToQuery(interactablePostCondition(42));
    expect(query.sql).toContain("is_published");
    expect(query.sql).toContain("moderation_hidden_at");
    expect(query.sql).toContain("is_banned");
    expect(query.sql).toContain("is_deleted");
  });

  it("saved condition is accessible plus published", () => {
    const saved = dialect.sqlToQuery(savedPostCondition(42));
    const accessible = dialect.sqlToQuery(accessiblePostCondition(42));
    expect(saved.sql.length).toBeGreaterThan(accessible.sql.length);
    expect(saved.sql).toContain("is_published");
  });

  it("saved sort parsing falls back to recently_saved", () => {
    expect(parseSavedSort("most_liked")).toBe("most_liked");
    expect(parseSavedSort("bogus")).toBe("recently_saved");
    expect(parseSavedSort(undefined)).toBe("recently_saved");
  });
});

describe("poll logic", () => {
  it("rejects duplicate option ids and labels", () => {
    expect(hasDuplicateOptionIds([1, 2, 2])).toBe(true);
    expect(hasDuplicateOptionIds([1, 2])).toBe(false);
    expect(hasDuplicateOptionLabels(["Yes", " yes "])).toBe(true);
    expect(hasDuplicateOptionLabels(["Yes", "No"])).toBe(false);
  });

  it("hides results until vote/author/close when the flag is off", () => {
    const base = { showResultsBeforeVoting: false, myVotes: [], isAuthor: false, isClosed: false };
    expect(pollResultsVisible(base)).toBe(false);
    expect(pollResultsVisible({ ...base, myVotes: [1] })).toBe(true);
    expect(pollResultsVisible({ ...base, isAuthor: true })).toBe(true);
    expect(pollResultsVisible({ ...base, isClosed: true })).toBe(true);
    expect(pollResultsVisible({ ...base, showResultsBeforeVoting: true })).toBe(true);
  });
});

describe("people discovery", () => {
  it("shared condition excludes deleted/banned/opted-out/blocked and private profiles", () => {
    const query = dialect.sqlToQuery(peopleDiscoveryCondition(42, [7, 8]));
    expect(query.sql).toContain("is_deleted");
    expect(query.sql).toContain("is_banned");
    expect(query.sql).toContain("show_in_search");
    expect(query.sql).toContain("profile_visibility");
    expect(query.params).toContain(7);
    expect(query.params).toContain(8);
    expect(query.params).not.toContain("private");
  });

  it("anonymous discovery is public-only with no follow exception", () => {
    const query = dialect.sqlToQuery(peopleDiscoveryCondition(null));
    expect(query.sql).not.toContain("discovery_follow");
    expect(query.params).toContain("public");
  });

  it("shapes contact fields by showEmail/showLocation", () => {
    const row = {
      id: 9, email: "a@example.com", showEmail: false,
      location: "Lagos", country: "Nigeria", showLocation: false,
    };
    const shaped = shapeDiscoveredPerson(row, 42) as Record<string, unknown>;
    expect(shaped.email).toBeUndefined();
    expect(shaped.location).toBeNull();
    expect(shaped.country).toBeNull();
    expect(shaped.showEmail).toBeUndefined();
    const shown = shapeDiscoveredPerson({ ...row, showEmail: true, showLocation: true }, 42) as Record<string, unknown>;
    expect(shown.email).toBe("a@example.com");
    expect(shown.location).toBe("Lagos");
    const owner = shapeDiscoveredPerson(row, 9) as Record<string, unknown>;
    expect(owner.email).toBe("a@example.com");
  });
});
