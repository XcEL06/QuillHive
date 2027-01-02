import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
}));

// Regression: access tokens expire after 15 minutes and apiFetch never
// refreshed them, so every Settings save after that window failed 401.
describe("apiFetch token refresh", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    store.set("qh_token", "expired-token");
    store.set("qh_has_session", "1");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    vi.resetModules();
  });

  it("refreshes once on 401 and retries the save with the new token", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(url), auth: headers.get("Authorization") });
      if (String(url).includes("/api/auth/refresh")) {
        // Cookie transport: no refresh token in the body, ever.
        return new Response(JSON.stringify({ token: "fresh-token", refreshCookie: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (headers.get("Authorization") === "Bearer fresh-token") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    }));

    const { apiFetch } = await import("@/lib/api");
    // Caller passes a stale captured token explicitly, as Settings did.
    const res = await apiFetch("/api/users/me/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer expired-token" },
      body: JSON.stringify({ hireMeEnabled: true }),
    });

    expect(res.status).toBe(200);
    expect(store.get("qh_token")).toBe("fresh-token");
    expect(store.has("qh_refresh_token")).toBe(false);
    expect(store.get("qh_has_session")).toBe("1");
    const saveCalls = calls.filter((c) => c.url.includes("/api/users/me/settings"));
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[1].auth).toBe("Bearer fresh-token");
  });

  it("single-flights concurrent refreshes so the rotating refresh token is presented once", async () => {
    let refreshCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/api/auth/refresh")) {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(JSON.stringify({ token: "fresh-token", refreshCookie: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 401 });
    }));

    const { refreshAccessToken, refreshSession } = await import("@/lib/api");
    const [a, b, c] = await Promise.all([refreshAccessToken(), refreshAccessToken(), refreshSession()]);

    expect(refreshCalls).toBe(1);
    expect(a).toBe("fresh-token");
    expect(b).toBe("fresh-token");
    expect(c).toEqual({ status: "refreshed", token: "fresh-token" });
    expect(store.has("qh_refresh_token")).toBe(false);
  });

  it.each([429, 500, 503])("keeps stored tokens when refresh fails transiently with HTTP %i", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "transient", httpStatus: status });
    expect(store.get("qh_token")).toBe("expired-token");
    expect(store.get("qh_has_session")).toBe("1");
  });

  it("keeps stored tokens when refresh fails with a network error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Network unavailable"); }));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "transient" });
    expect(store.get("qh_has_session")).toBe("1");
  });

  it("clears stored tokens when refresh is genuinely rejected with 401", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "invalid" });
    expect(store.has("qh_token")).toBe(false);
    expect(store.has("qh_has_session")).toBe(false);
    expect(store.has("qh_refresh_token")).toBe(false);
  });

  it("does not wipe a fresher session stored by another tab when this tab loses the rotation race", async () => {
    // Backend rotation: the other tab refreshed first (rotating the shared
    // cookie) and stored its fresh access token; this tab gets 401.
    vi.stubGlobal("fetch", vi.fn(async () => {
      store.set("qh_token", "other-tab-token");
      return new Response(null, { status: 401 });
    }));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "refreshed", token: "other-tab-token" });
    expect(store.get("qh_token")).toBe("other-tab-token");
    expect(store.get("qh_has_session")).toBe("1");
  });

  it("retries once with the rotated cookie when the other tab has not stored its token yet", async () => {
    let refreshCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      refreshCalls += 1;
      if (refreshCalls === 1) return new Response(null, { status: 401 });
      return new Response(JSON.stringify({ token: "fresh-token", refreshCookie: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "refreshed", token: "fresh-token" });
    expect(refreshCalls).toBe(2);
    expect(store.get("qh_token")).toBe("fresh-token");
  });

  it("does not overwrite a sign-out that happened while refresh was in flight", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      store.delete("qh_token");
      store.delete("qh_has_session");
      return new Response(JSON.stringify({ token: "fresh-token", refreshCookie: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "no-session" });
    expect(store.has("qh_token")).toBe(false);
    expect(store.has("qh_has_session")).toBe(false);
  });

  it("migrates a legacy localStorage refresh token into the cookie exactly once", async () => {
    store.delete("qh_has_session");
    store.set("qh_refresh_token", "legacy-refresh-token");
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ token: "fresh-token", refreshCookie: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));
    const { refreshSession } = await import("@/lib/api");

    await expect(refreshSession()).resolves.toEqual({ status: "refreshed", token: "fresh-token" });
    expect(JSON.parse(bodies[0])).toEqual({ refreshToken: "legacy-refresh-token" });
    expect(store.has("qh_refresh_token")).toBe(false);
    expect(store.get("qh_has_session")).toBe("1");
  });

  it("does not loop refreshing auth endpoints", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const { apiFetch } = await import("@/lib/api");
    const res = await apiFetch("/api/auth/login", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
