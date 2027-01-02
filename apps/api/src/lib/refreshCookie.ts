import type { NextFunction, Request, Response } from "express";
import { isAllowedOrigin } from "./corsOrigins";

/**
 * Refresh-token transport for browsers: httpOnly cookie, never JS-readable.
 *
 * Previously the web app kept the 30-day refresh token in localStorage, so
 * any XSS could exfiltrate a long-lived credential. Now every auth response
 * that issues tokens (login, register-verify, magic link, OAuth exchange,
 * passkey, 2FA, refresh rotation) also sets the refresh token as an
 * httpOnly cookie scoped to /api/auth, and the token is stripped from the
 * JSON body for browser callers (requests carrying an Origin header), so
 * page JS, including injected JS, never sees it.
 *
 * Non-browser API clients (no Origin header) keep receiving `refreshToken`
 * in the body exactly as before, so existing integrations do not break.
 * They may also keep presenting it in the /refresh and /logout bodies.
 *
 * The web app (quillhive.pages.dev) and API (quillhive.onrender.com) are
 * cross-site, so in production the cookie must be SameSite=None + Secure
 * to be sent at all. SameSite=None means the cookie rides cross-site
 * POSTs, so cookie-sourced refresh/logout additionally require an Origin
 * header that is an allowed app origin (CSRF defence: a cross-site form
 * cannot forge Origin, and a fetch from a disallowed origin is rejected
 * here even though CORS would also block reading the response). The
 * cookie's /api/auth path scope means it is never sent to other API
 * routes, which keep using the Bearer access token only.
 *
 * In development the web dev server proxies /api same-site, so Lax without
 * Secure keeps http://localhost working (SameSite=None requires Secure,
 * which plain-http localhost cannot provide).
 */

export const REFRESH_COOKIE_NAME = "qh_refresh";
const REFRESH_COOKIE_PATH = "/api/auth";
const DEFAULT_REFRESH_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function cookieOptions(maxAgeMs?: number) {
  const production = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: production,
    sameSite: production ? ("none" as const) : ("lax" as const),
    path: REFRESH_COOKIE_PATH,
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function setRefreshCookie(res: Response, refreshToken: string, refreshExpiresInSeconds?: unknown): void {
  const seconds = typeof refreshExpiresInSeconds === "number" && refreshExpiresInSeconds > 0
    ? refreshExpiresInSeconds
    : DEFAULT_REFRESH_MAX_AGE_MS / 1000;
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, cookieOptions(seconds * 1000));
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions());
}

function readRefreshCookie(req: Request): string | null {
  const value = (req as Request & { cookies?: Record<string, unknown> }).cookies?.[REFRESH_COOKIE_NAME];
  return typeof value === "string" && value.length >= 20 ? value : null;
}

/** Cookie auth is ambient authority: only trust it from an allowed app origin. */
function cookieOriginAllowed(req: Request): boolean {
  const origin = req.headers.origin;
  return typeof origin === "string" && origin.length > 0 && isAllowedOrigin(origin);
}

type RefreshCookieRequest = Request & { refreshCookieSourced?: boolean };

/**
 * Mount after cookie + JSON body parsing, before the router. Handles:
 *  - POST /api/auth/refresh|logout with no body refreshToken: inject the
 *    cookie value (origin-checked) so existing controllers/validators run
 *    unchanged.
 *  - Any /api/auth/* JSON response carrying a refreshToken: set the
 *    httpOnly cookie and strip the token from the body for browsers.
 *  - Logout / logout-all success and cookie-sourced refresh rejection:
 *    clear the cookie so a dead session cannot be replayed.
 */
export function refreshCookieMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.startsWith("/api/auth/")) return next();

  const isRefresh = req.method === "POST" && req.path === "/api/auth/refresh";
  const isLogout = req.method === "POST" && req.path === "/api/auth/logout";
  const isLogoutAll = req.method === "POST" && req.path === "/api/auth/sessions/logout-all";

  if (isRefresh || isLogout) {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.refreshToken !== "string" || body.refreshToken.length === 0) {
      const cookieToken = readRefreshCookie(req);
      if (cookieToken) {
        if (!cookieOriginAllowed(req)) {
          if (isRefresh) {
            res.status(403).json({ error: "Invalid refresh token" });
            return;
          }
          // Logout with a disallowed origin: ignore the cookie (possible
          // CSRF) but still honour any Bearer-token logout in the handler.
        } else {
          req.body = { ...body, refreshToken: cookieToken };
          (req as RefreshCookieRequest).refreshCookieSourced = true;
        }
      }
    }
  }

  const originalJson = res.json.bind(res);
  res.json = ((payload: unknown) => {
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const body = payload as Record<string, unknown>;
      if (typeof body.refreshToken === "string" && body.refreshToken.length >= 20 && res.statusCode < 300) {
        setRefreshCookie(res, body.refreshToken, body.refreshExpiresIn);
        if (typeof req.headers.origin === "string" && req.headers.origin.length > 0) {
          // Browser caller: the refresh token exists only in the httpOnly
          // cookie from here on; JS (or XSS) never receives it.
          const { refreshToken: _stripped, ...rest } = body;
          return originalJson({ ...rest, refreshCookie: true });
        }
        return originalJson(payload);
      }
    }
    if (res.statusCode < 300 && (isLogout || isLogoutAll)) {
      clearRefreshCookie(res);
    } else if (
      isRefresh
      && (req as RefreshCookieRequest).refreshCookieSourced
      && (res.statusCode === 401 || res.statusCode === 403)
    ) {
      // The cookie session is genuinely dead; drop it so the browser stops
      // presenting it. Transient failures (429/5xx) keep the cookie.
      clearRefreshCookie(res);
    }
    return originalJson(payload);
  }) as Response["json"];

  return next();
}
