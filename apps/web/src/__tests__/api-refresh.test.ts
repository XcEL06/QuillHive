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
    store.set("qh_refresh_token", "refresh-token");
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
        return new Response(JSON.stringify({ token: "fresh-token", refreshToken: "refresh-2" }), {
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
    expect(store.get("qh_refresh_token")).toBe("refresh-2");
    const saveCalls = calls.filter((c) => c.url.includes("/api/users/me/settings"));
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[1].auth).toBe("Bearer fresh-token");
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
