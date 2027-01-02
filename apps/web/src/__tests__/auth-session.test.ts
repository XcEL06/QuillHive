import { beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refreshSession: vi.fn(),
  clearStoredToken: vi.fn(),
  hasStoredSession: vi.fn((): boolean => true),
  getLegacyRefreshToken: vi.fn((): string | null => null),
  getStoredToken: vi.fn((): string | null => "access-token"),
  setStoredToken: vi.fn(),
  markSessionPresent: vi.fn(),
}));

vi.mock("@/lib/api", () => authMocks);

import { useAuthStore } from "@/store/auth";

const userResponse = () =>
  new Response(JSON.stringify({ id: 1, username: "writer" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("auth session persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.getStoredToken.mockReturnValue("access-token");
    authMocks.hasStoredSession.mockReturnValue(true);
    authMocks.getLegacyRefreshToken.mockReturnValue(null);
    useAuthStore.setState({
      user: null,
      isAuthenticated: false,
      isInitializing: true,
      status: "unknown",
      token: "access-token",
    });
  });

  it("keeps stored credentials and reports unavailable when session validation is temporarily unavailable", async () => {
    authMocks.apiFetch.mockRejectedValue(new TypeError("Network unavailable"));

    await useAuthStore.getState().refreshUser();

    expect(authMocks.clearStoredToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      isInitializing: false,
      status: "unavailable",
      token: "access-token",
    });
  });

  it.each([429, 500, 502, 503])(
    "treats HTTP %i from the session endpoint as transient, not logged out",
    async (status) => {
      authMocks.apiFetch.mockResolvedValue(new Response(null, { status }));

      await useAuthStore.getState().refreshUser();

      expect(authMocks.clearStoredToken).not.toHaveBeenCalled();
      expect(useAuthStore.getState().status).toBe("unavailable");
    },
  );

  it("treats a transient refresh failure (429/5xx/network) as unavailable, keeping the session", async () => {
    authMocks.apiFetch.mockResolvedValue(new Response(null, { status: 401 }));
    authMocks.refreshSession.mockResolvedValue({ status: "transient", httpStatus: 429 });

    await useAuthStore.getState().refreshUser();

    expect(authMocks.clearStoredToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({ status: "unavailable", token: "access-token" });
  });

  it("clears credentials when the access token is rejected and no refresh session exists", async () => {
    authMocks.hasStoredSession.mockReturnValue(false);
    authMocks.apiFetch.mockResolvedValue(new Response(null, { status: 401 }));

    await useAuthStore.getState().refreshUser();

    expect(authMocks.refreshSession).not.toHaveBeenCalled();
    expect(authMocks.clearStoredToken).toHaveBeenCalledOnce();
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      status: "unauthenticated",
      token: null,
    });
  });

  it("clears credentials only when refresh genuinely fails with an auth error", async () => {
    authMocks.apiFetch.mockResolvedValue(new Response(null, { status: 401 }));
    authMocks.refreshSession.mockResolvedValue({ status: "invalid" });

    await useAuthStore.getState().refreshUser();

    expect(authMocks.clearStoredToken).toHaveBeenCalledOnce();
    expect(useAuthStore.getState()).toMatchObject({ status: "unauthenticated", token: null });
  });

  it("recovers an expired access token via refresh and re-checks the session", async () => {
    authMocks.apiFetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(userResponse());
    authMocks.refreshSession.mockResolvedValue({ status: "refreshed", token: "fresh-token" });

    await useAuthStore.getState().refreshUser();

    expect(authMocks.apiFetch).toHaveBeenCalledTimes(2);
    expect(authMocks.clearStoredToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", isAuthenticated: true });
    expect(useAuthStore.getState().user).toMatchObject({ username: "writer" });
  });

  it("recovers when only the refresh cookie exists (access token missing)", async () => {
    authMocks.getStoredToken.mockReturnValueOnce(null).mockReturnValue("fresh-token");
    authMocks.apiFetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(userResponse());
    authMocks.refreshSession.mockResolvedValue({ status: "refreshed", token: "fresh-token" });

    await useAuthStore.getState().refreshUser();

    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", token: "fresh-token" });
  });

  it("reports unauthenticated without a network call when nothing is stored", async () => {
    authMocks.getStoredToken.mockReturnValue(null);
    authMocks.hasStoredSession.mockReturnValue(false);

    await useAuthStore.getState().refreshUser();

    expect(authMocks.apiFetch).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
  });

  it("stays unknown while bootstrap is slow and single-flights concurrent callers", async () => {
    let resolveMe!: (res: Response) => void;
    authMocks.apiFetch.mockReturnValue(new Promise<Response>((resolve) => { resolveMe = resolve; }));

    const first = useAuthStore.getState().refreshUser();
    const second = useAuthStore.getState().refreshUser();

    // Guard-visible state while the request is in flight: still resolving,
    // so a guard must wait rather than redirect to login.
    expect(useAuthStore.getState()).toMatchObject({ status: "unknown", isInitializing: true });
    expect(authMocks.apiFetch).toHaveBeenCalledOnce();

    resolveMe(userResponse());
    await Promise.all([first, second]);

    expect(authMocks.apiFetch).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().status).toBe("authenticated");
  });

  it("does not let a stale bootstrap clobber a login that landed meanwhile", async () => {
    let resolveMe!: (res: Response) => void;
    authMocks.apiFetch.mockReturnValue(new Promise<Response>((resolve) => { resolveMe = resolve; }));

    const bootstrap = useAuthStore.getState().refreshUser();
    useAuthStore.getState().setAuth({ id: 2, username: "fresh-login" } as never, "new-token");
    resolveMe(new Response(null, { status: 401 }));
    await bootstrap;

    expect(authMocks.clearStoredToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", token: "new-token" });
    expect(useAuthStore.getState().user).toMatchObject({ username: "fresh-login" });
  });

  it("keeps an already-authenticated user signed in when revalidation fails transiently", async () => {
    useAuthStore.setState({
      user: { id: 1, username: "writer" } as never,
      isAuthenticated: true,
      isInitializing: false,
      status: "authenticated",
    });
    authMocks.apiFetch.mockRejectedValue(new TypeError("Network unavailable"));

    await useAuthStore.getState().refreshUser();

    expect(authMocks.clearStoredToken).not.toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", isAuthenticated: true });
    expect(useAuthStore.getState().user).toMatchObject({ username: "writer" });
  });
});
