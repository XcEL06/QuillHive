import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFRESH_COOKIE_NAME, refreshCookieMiddleware } from "../lib/refreshCookie";

const REFRESH = "r".repeat(40);

function makeReqRes(overrides: {
  method?: string;
  path?: string;
  origin?: string;
  cookie?: string;
  body?: Record<string, unknown>;
} = {}) {
  const req: any = {
    method: overrides.method ?? "POST",
    path: overrides.path ?? "/api/auth/login",
    headers: overrides.origin ? { origin: overrides.origin } : {},
    cookies: overrides.cookie ? { [REFRESH_COOKIE_NAME]: overrides.cookie } : {},
    body: overrides.body ?? {},
  };
  const res: any = {
    statusCode: 200,
    cookie: vi.fn(),
    clearCookie: vi.fn(),
    status(code: number) { this.statusCode = code; return this; },
    json: vi.fn(function (this: any, payload: unknown) { return payload; }),
  };
  const next = vi.fn();
  return { req, res, next };
}

describe("refreshCookieMiddleware", () => {
  const prevEnv = process.env.NODE_ENV;
  beforeEach(() => { process.env.NODE_ENV = "production"; });
  afterEach(() => { process.env.NODE_ENV = prevEnv; });

  it("sets an httpOnly SameSite=None Secure cookie and strips refreshToken for browsers", () => {
    const { req, res, next } = makeReqRes({ origin: "https://quillhive.pages.dev" });
    refreshCookieMiddleware(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    const sent = res.json({ token: "access", refreshToken: REFRESH, refreshExpiresIn: 2592000, user: { id: 1 } });
    expect(res.cookie).toHaveBeenCalledWith(REFRESH_COOKIE_NAME, REFRESH, expect.objectContaining({
      httpOnly: true, secure: true, sameSite: "none", path: "/api/auth", maxAge: 2592000_000,
    }));
    expect(sent).not.toHaveProperty("refreshToken");
    expect(sent).toMatchObject({ token: "access", refreshCookie: true, user: { id: 1 } });
  });

  it("keeps refreshToken in the body for non-browser API clients (no Origin)", () => {
    const { req, res, next } = makeReqRes({});
    refreshCookieMiddleware(req, res, next);
    const sent = res.json({ token: "access", refreshToken: REFRESH });
    expect(sent.refreshToken).toBe(REFRESH);
    expect(res.cookie).toHaveBeenCalledOnce();
  });

  it("injects the cookie token into a body-less refresh from an allowed origin", () => {
    const { req, res, next } = makeReqRes({
      path: "/api/auth/refresh",
      origin: "https://quillhive.pages.dev",
      cookie: REFRESH,
    });
    refreshCookieMiddleware(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.body.refreshToken).toBe(REFRESH);
  });

  it("rejects cookie-sourced refresh from a disallowed origin (CSRF)", () => {
    const { req, res, next } = makeReqRes({
      path: "/api/auth/refresh",
      origin: "https://evil.example",
      cookie: REFRESH,
    });
    refreshCookieMiddleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(req.body.refreshToken).toBeUndefined();
  });

  it("does not let a disallowed-origin logout destroy the cookie session", () => {
    const { req, res, next } = makeReqRes({
      path: "/api/auth/logout",
      origin: "https://evil.example",
      cookie: REFRESH,
    });
    refreshCookieMiddleware(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.body.refreshToken).toBeUndefined();
  });

  it("clears the cookie on logout and on cookie-sourced refresh rejection, not on 429", () => {
    const logout = makeReqRes({ path: "/api/auth/logout", origin: "https://quillhive.pages.dev", cookie: REFRESH });
    refreshCookieMiddleware(logout.req, logout.res, logout.next);
    logout.res.json({ success: true });
    expect(logout.res.clearCookie).toHaveBeenCalledWith(REFRESH_COOKIE_NAME, expect.objectContaining({
      httpOnly: true, secure: true, sameSite: "none", path: "/api/auth",
    }));

    const rejected = makeReqRes({ path: "/api/auth/refresh", origin: "https://quillhive.pages.dev", cookie: REFRESH });
    refreshCookieMiddleware(rejected.req, rejected.res, rejected.next);
    rejected.res.statusCode = 401;
    rejected.res.json({ error: "Invalid refresh token" });
    expect(rejected.res.clearCookie).toHaveBeenCalledOnce();

    const transient = makeReqRes({ path: "/api/auth/refresh", origin: "https://quillhive.pages.dev", cookie: REFRESH });
    refreshCookieMiddleware(transient.req, transient.res, transient.next);
    transient.res.statusCode = 429;
    transient.res.json({ error: "Too many requests" });
    expect(transient.res.clearCookie).not.toHaveBeenCalled();
  });

  it("ignores non-auth routes entirely", () => {
    const { req, res, next } = makeReqRes({ path: "/api/posts", origin: "https://quillhive.pages.dev" });
    refreshCookieMiddleware(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    const sent = res.json({ refreshToken: REFRESH });
    expect(sent.refreshToken).toBe(REFRESH);
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
