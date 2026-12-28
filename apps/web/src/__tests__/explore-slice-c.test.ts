import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendPage,
  localDateTimeValue,
  parseScheduledLocal,
  validateComposer,
} from "@/lib/composerValidation";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const base = { contentHtml: "<p>hello</p>", tags: [] as string[] };

describe("composer validation symmetry", () => {
  it("applies title/tag/content limits to every path", () => {
    expect(validateComposer({ ...base, title: "x".repeat(181) })).toMatch(/180/);
    expect(validateComposer({ ...base, titleA: "x".repeat(181) })).toMatch(/180/);
    expect(validateComposer({ ...base, tags: Array(13).fill("a") })).toMatch(/12 tags/);
    expect(validateComposer({ ...base, tags: ["x".repeat(41)] })).toMatch(/12 tags/);
    expect(validateComposer({ ...base, contentHtml: "x".repeat(50_001) })).toMatch(/50,000/);
    expect(validateComposer(base)).toBeNull();
  });

  it("validates polls (question, count, duplicates)", () => {
    expect(validateComposer({ ...base, poll: { question: "Hi", options: ["a", "b"] } })).toMatch(/question/);
    expect(validateComposer({ ...base, poll: { question: "Pick one?", options: ["a"] } })).toMatch(/at least 2/);
    expect(validateComposer({ ...base, poll: { question: "Pick one?", options: ["Yes", "yes"] } })).toMatch(/unique/);
    expect(validateComposer({ ...base, poll: { question: "Pick one?", options: ["Yes", "No"] } })).toBeNull();
  });

  it("rejects past scheduling and parses local wall-clock", () => {
    const now = new Date("2026-12-28T12:00:00").getTime();
    expect(validateComposer({ ...base, scheduledLocal: "2026-12-28T11:00", now })).toMatch(/future/);
    expect(validateComposer({ ...base, scheduledLocal: "2026-12-28T13:00", now })).toBeNull();
    expect(validateComposer({ ...base, scheduledLocal: "not-a-date", now })).toMatch(/valid/);
    const parsed = parseScheduledLocal("2026-12-28T13:30");
    expect(parsed?.getHours()).toBe(13);
    expect(localDateTimeValue(new Date(2026, 11, 28, 9, 5))).toBe("2026-12-28T09:05");
  });

  it("dedupes appended pages", () => {
    const merged = appendPage([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }]);
    expect(merged.rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(merged.added).toBe(1);
  });
});

describe("slice C wiring", () => {
  it("explore: pagination, error-vs-empty, honest follow, anon prompt, AI labels", () => {
    const explore = read("src/pages/explore/Explore.tsx");
    expect(explore).toContain("Load more topics");
    expect(explore).toContain("LoadError");
    expect(explore).toContain("SignInPrompt");
    expect(explore).toContain("AiBadge");
    expect(explore).toContain("if (!res.ok) throw");
    expect(explore).toContain("apply(isFollowing)"); // rollback
    expect(explore).toContain("setRecommended(previousRecommended)");
  });

  it("search: topics tab, URL sync, short-query guard, null-safety, pagination", () => {
    const search = read("src/pages/search/Search.tsx");
    expect(search).toContain('value="topics"');
    expect(search).toContain("params.set('q'");
    expect(search).toContain("trimmed.length < 2");
    expect(search).toContain("(u.displayName || u.username || '?')");
    expect(search).toContain("(g.name || '?')[0]");
    expect(search).toContain("Load more posts");
    expect(search).toContain("Load more people");
    expect(search).not.toContain("u.displayName.substring");
    expect(search).not.toContain("groupsData?.groups.length");
  });

  it("trending: paginated, keeps posts on later-page error, viewer refetch", () => {
    const trending = read("src/pages/trending/Trending.tsx");
    expect(trending).toContain("page=${nextPage}");
    expect(trending).toContain("setLoadMoreError");
    expect(trending).toContain("user?.id");
  });

  it("profile: block/mute, about/media tabs, trust only when badge sent", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).toContain("/api/blocks/mute/");
    expect(profile).toContain("quillhive:author-blocked");
    expect(profile).toContain("value: 'about'");
    expect(profile).toContain("value: 'media'");
    expect(profile).toContain("!isMe && user.trustBadge");
    expect(profile).toContain("Sign in to follow");
  });

  it("post: reactions, attachments, comment pagination/report, share/bookmark kept", () => {
    const post = read("src/pages/post/PostDetail.tsx");
    expect(post).toContain("ReactionPicker");
    expect(post).toContain("AttachmentList");
    expect(post).toContain("Load more comments");
    expect(post).toContain('targetType="comment"');
    expect(post).toContain('targetType="post"');
    expect(post).toContain("ShareSheet");
    expect(post).toContain("button-bookmark-post");
  });

  it("composer: visibility, poll, mentions, schedule tz, draft burn caps", () => {
    const write = read("src/pages/write/Write.tsx");
    expect(write).toContain("VISIBILITY_OPTIONS");
    expect(write).toContain("pendingPollRef");
    expect(write).toContain("/api/mentions/search");
    expect(write).toContain("scheduleSummary");
    expect(write).toContain("lastDraftHashRef");
    expect(write).toContain("draftFailureToastedRef");
    expect(write).toContain("validateComposer");
  });
});
