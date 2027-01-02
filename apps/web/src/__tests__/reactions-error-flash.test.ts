import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
  setBaseUrl: vi.fn(),
}));

import {
  REACTION_TYPES,
  optimisticReaction,
  optimisticReactionCounts,
} from "@/components/post/reactions";
import {
  MESSAGE_REACTIONS,
  summarizeMessageReactions,
  toggleMessageReactionRows,
} from "@/pages/messages/messageReactions";
import { shouldShowQueryError, shouldShowQueryLoading } from "@/lib/queryState";

const src = (rel: string) => readFileSync(join(process.cwd(), "src", rel), "utf8");

describe("post, comment, spark and gallery reaction types", () => {
  it("every picker type creates, switches and removes with matching counts", () => {
    for (const type of REACTION_TYPES) {
      expect(optimisticReaction(null, 2, type)).toEqual({ reaction: type, count: 3 });
      expect(optimisticReactionCounts({ like: 2 }, null, type))
        .toEqual(type === "like" ? { like: 3 } : { like: 2, [type]: 1 });
      expect(optimisticReaction(type, 3, type)).toEqual({ reaction: null, count: 2 });
      expect(optimisticReactionCounts({ [type]: 1, like: 2 }, type, type))
        .toEqual(type === "like" ? { like: 1 } : { [type]: 0, like: 2 });
      const other = type === "like" ? "love" : "like";
      expect(optimisticReaction(other, 3, type)).toEqual({ reaction: type, count: 3 });
      expect(optimisticReactionCounts({ [other]: 1 }, other, type))
        .toEqual({ [other]: 0, [type]: 1 });
    }
    expect(optimisticReactionCounts(null, null, "wow")).toBeNull();
  });

  it("every surface wires the picker, typed request and rollback", () => {
    const surfaces: Array<[string, string]> = [
      ["components/post/PostCard.tsx", "handleReact"],
      ["pages/post/PostDetail.tsx", "handleReact"],
      ["pages/post/PostDetail.tsx", "handleLike"],
      ["components/sparks/StoryViewer.tsx", "toggleLike"],
      ["pages/gallery/Gallery.tsx", "toggleLike"],
    ];
    for (const [file, handler] of surfaces) {
      const page = src(file);
      expect(page, file).toContain("<ReactionPicker");
      expect(page, file).toContain("useHoldToOpenPicker");
      expect(page, file).toContain(handler);
      expect(page, file).toContain("reactionType: requested");
      expect(page, file).toContain("optimisticReactionCounts");
    }
    // Comment endpoint accepts the same typed body as posts.
    expect(src("pages/post/PostDetail.tsx")).toContain("/api/comments/${comment.id}/like");
    // Picker fits a small phone instead of clipping the last types.
    expect(src("components/post/ReactionPicker.tsx")).toContain("max-w-[calc(100vw-1rem)]");
    expect(src("components/post/ReactionPicker.tsx")).toContain("flex-wrap");
  });
});

describe("message reaction kinds", () => {
  it("all six kinds toggle independently and summarize per kind", () => {
    let rows: Array<{ userId: number; reaction: string }> = [];
    for (const entry of MESSAGE_REACTIONS) {
      rows = toggleMessageReactionRows(rows, 7, entry.kind);
    }
    expect(rows).toHaveLength(6);
    expect(summarizeMessageReactions(rows).map((r) => r.kind))
      .toEqual(["heart", "like", "laugh", "wow", "sad", "thanks"]);
    // Picking a held kind removes only that kind; another user is untouched.
    rows = toggleMessageReactionRows([...rows, { userId: 9, reaction: "heart" }], 7, "heart");
    expect(rows.filter((r) => r.reaction === "heart")).toEqual([{ userId: 9, reaction: "heart" }]);
    expect(rows).toHaveLength(6);
  });

  it("messages page offers every kind and restores rows on failure", () => {
    const page = src("pages/messages/Messages.tsx");
    expect(page).toContain("MESSAGE_REACTIONS.map");
    expect(page).toContain("toggleMessageReactionRows");
    expect(page).toContain("reactions: previous");
    expect(page).toContain("summarizeMessageReactions(msg.reactions)");
  });
});

describe("error flash guards", () => {
  it("never shows a query error while a refetch is running or data exists", () => {
    expect(shouldShowQueryError({ isError: true, isFetching: true })).toBe(false);
    expect(shouldShowQueryError({ isError: true, isLoading: true })).toBe(false);
    expect(shouldShowQueryError({ isError: true, hasData: true })).toBe(false);
    expect(shouldShowQueryError({ isError: true })).toBe(true);
    expect(shouldShowQueryError({ isError: false, isFetching: true })).toBe(false);
    expect(shouldShowQueryLoading({ isFetching: true, hasData: false })).toBe(true);
    expect(shouldShowQueryLoading({ isFetching: true, hasData: true })).toBe(false);
  });

  it("worst pages gate errors on fetching and feature routes wait for flags", () => {
    for (const file of [
      "pages/explore/Explore.tsx",
      "pages/gallery/Gallery.tsx",
      "pages/groups/Groups.tsx",
      "pages/profile/Profile.tsx",
      "pages/post/PostDetail.tsx",
      "pages/notifications/Notifications.tsx",
      "pages/messages/Messages.tsx",
      "pages/chains/ChainView.tsx",
      "pages/workspace/JobsPanel.tsx",
      "pages/search/Search.tsx",
    ]) {
      expect(src(file), file).toContain("shouldShowQueryError");
    }
    expect(src("App.tsx")).toContain("useFeatureFlagState");
    expect(src("App.tsx")).toContain("if (!loaded) return <PageLoader />");
  });
});

describe("apiFetch refresh queue and transient retry", () => {
  const store = new Map<string, string>();
  const jwt = (expSeconds: number) => {
    const encode = (value: unknown) => btoa(JSON.stringify(value))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `${encode({ alg: "none" })}.${encode({ exp: expSeconds })}.sig`;
  };

  beforeEach(() => {
    store.clear();
    store.set("qh_has_session", "1");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    vi.resetModules();
  });

  it("refreshes an expired token before sending, never surfacing the 401", async () => {
    store.set("qh_token", jwt(Math.floor(Date.now() / 1000) - 60));
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).includes("/api/auth/refresh")) {
        return new Response(JSON.stringify({ token: "fresh-token" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      const auth = new Headers(init?.headers).get("Authorization");
      return auth === "Bearer fresh-token"
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    }));
    const { apiFetch } = await import("@/lib/api");
    const res = await apiFetch("/api/posts");
    expect(res.status).toBe(200);
    // Refresh first, then exactly one data request with the fresh token.
    expect(calls[0]).toContain("/api/auth/refresh");
    expect(calls.filter((c) => c.includes("/api/posts"))).toHaveLength(1);
  });

  it("concurrent callers join one refresh flight", async () => {
    store.set("qh_token", jwt(Math.floor(Date.now() / 1000) - 60));
    let refreshCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/api/auth/refresh")) {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(JSON.stringify({ token: "fresh-token" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const { apiFetch } = await import("@/lib/api");
    const results = await Promise.all([
      apiFetch("/api/posts"), apiFetch("/api/groups"), apiFetch("/api/notifications"),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(refreshCalls).toBe(1);
  });

  it("retries a transient gateway failure once for reads, never for mutations", async () => {
    store.set("qh_token", jwt(Math.floor(Date.now() / 1000) + 3600));
    let getCalls = 0;
    let postCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        postCalls += 1;
        return new Response(null, { status: 503 });
      }
      getCalls += 1;
      return getCalls === 1
        ? new Response(null, { status: 502 })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const { apiFetch } = await import("@/lib/api");
    await expect(apiFetch("/api/feed")).resolves.toMatchObject({ status: 200 });
    expect(getCalls).toBe(2);
    await expect(apiFetch("/api/posts/1/like", { method: "POST", body: "{}" }))
      .resolves.toMatchObject({ status: 503 });
    expect(postCalls).toBe(1);
  });

  it("a stored token without the session hint can still refresh", async () => {
    store.delete("qh_has_session");
    store.set("qh_token", jwt(Math.floor(Date.now() / 1000) - 60));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/api/auth/refresh")) {
        return new Response(JSON.stringify({ token: "fresh-token" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const { apiFetch, hasStoredSession } = await import("@/lib/api");
    expect(hasStoredSession()).toBe(true);
    await expect(apiFetch("/api/posts")).resolves.toMatchObject({ status: 200 });
    expect(store.get("qh_token")).toBe("fresh-token");
  });
});
