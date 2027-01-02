import { setAuthTokenGetter, setUnauthorizedHandler } from "@workspace/api-client-react";
import { humanizeErrorCode, humanizeErrorMessage } from "./apiErrors";

const configuredApiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
const apiOrigin = configuredApiUrl || (import.meta.env.PROD ? "https://quillhive.onrender.com" : "");

export const API_BASE_URL = apiOrigin
  .replace(/\/+$/, "")
  .replace(/\/api$/i, "");

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path) || !API_BASE_URL || !path.startsWith("/")) return path;
  return `${API_BASE_URL}${path}`;
}

export function getPostShareUrl(postId: number): string {
  const configuredAppUrl = (import.meta.env.VITE_APP_URL as string | undefined)?.trim().replace(/\/+$/, "");
  const appUrl = configuredAppUrl || (typeof window !== "undefined" ? window.location.origin : "http://localhost:5173");
  return `${appUrl}/post/${postId}`;
}

export async function copyTextToClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall back to document copy for browsers without clipboard permission.
  }

  const input = document.createElement("textarea");
  input.value = text;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.appendChild(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  if (!copied) throw new Error("Clipboard copy was not available");
}

/** Resolve URLs returned by the API, including local uploaded-file URLs. */
export function mediaUrl(path: string | null | undefined): string {
  if (!path) return "";
  return /^https?:\/\//i.test(path) ? path : apiUrl(path);
}

/**
 * Sized variant of an uploaded image so feeds/avatars do not download
 * multi-MB originals: Cloudinary URLs get a transform segment, local
 * /api/file/:id URLs get the server's ?w= WebP variant. Anything else
 * (external images, videos) is returned unchanged.
 */
export function mediaThumb(path: string | null | undefined, width: 400 | 800 | 1600): string {
  const url = mediaUrl(path);
  if (!url) return url;
  if (/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(url) && !/\/upload\/[a-z0-9_,]*w_\d/.test(url)) {
    return url.replace("/image/upload/", `/image/upload/w_${width},c_limit,f_auto,q_auto/`);
  }
  if (/\/api\/file\/\d+(\?|$)/.test(url) && !/[?&]w=/.test(url)) {
    return `${url}${url.includes("?") ? "&" : "?"}w=${width}`;
  }
  return url;
}

export async function getApiErrorMessage(
  response: Response,
  fallback = "Something went wrong. Please try again.",
): Promise<string> {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("json")) return fallback;
  try {
    const data = await response.clone().json() as {
      error?: string;
      message?: string;
      details?: Array<{ path?: string; message?: string }>;
    };
    const detail = Array.isArray(data.details)
      ? data.details.map((d) => d?.message).filter(Boolean).join("; ")
      : "";
    if (detail && data.error === "Invalid request input") return detail;
    // A human sentence wins over a raw code: several endpoints answer
    // { error: "polls_disabled", message: "Polls are temporarily
    // disabled." } and the code must never be what the user reads.
    const raw = data.message || data.error || detail;
    if (!raw) return fallback;
    return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(raw.trim())
      ? humanizeErrorCode(raw)
      : humanizeErrorMessage(raw, fallback);
  } catch {
    return fallback;
  }
}

export const TOKEN_KEY = "qh_token";
/**
 * Legacy key: the refresh token used to live in localStorage. It now lives
 * only in an httpOnly cookie set by the API (see apps/api refreshCookie),
 * so page JS can never read it. A legacy value found here is presented
 * exactly once to /api/auth/refresh (which rotates it into the cookie)
 * and then deleted; it is never written again.
 */
export const REFRESH_TOKEN_KEY = "qh_refresh_token";
/** Non-sensitive hint that an httpOnly refresh cookie should exist. */
export const SESSION_HINT_KEY = "qh_has_session";

// Storage can throw (private mode, disabled storage, quota). A throw here
// must never crash auth bootstrap or be mistaken for a logged-out session.
function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Session simply will not persist across reloads.
  }
}

function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing else we can do; in-memory state is cleared by callers.
  }
}

export function getStoredToken(): string | null {
  return storageGet(TOKEN_KEY);
}

export function setStoredToken(token: string): void {
  storageSet(TOKEN_KEY, token);
}

/** Legacy localStorage refresh token awaiting one-time cookie migration. */
export function getLegacyRefreshToken(): string | null {
  return storageGet(REFRESH_TOKEN_KEY);
}

/** Record that the API set the httpOnly refresh cookie (login/refresh). */
export function markSessionPresent(): void {
  storageSet(SESSION_HINT_KEY, "1");
  storageRemove(REFRESH_TOKEN_KEY);
}

/**
 * Whether a refresh is worth attempting: either the cookie hint is set or
 * a legacy token still needs migrating. The cookie itself is httpOnly and
 * cannot be inspected from JS.
 */
export function hasStoredSession(): boolean {
  // A stored access token is itself evidence of a session: some sign-in
  // paths stored the token without the cookie hint, and gating refresh
  // on the hint alone left those sessions unable to refresh, so pages
  // flashed a 401 error before bootstrap sorted it out. Attempting one
  // refresh with no cookie simply fails and clears the stale token.
  return storageGet(SESSION_HINT_KEY) === "1"
    || Boolean(getLegacyRefreshToken())
    || Boolean(getStoredToken());
}

/** Expiry (ms epoch) decoded from a JWT access token, or null. */
export function accessTokenExpiresAt(token: string | null): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
    const decoded = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof decoded.exp === "number" ? decoded.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** True when the stored access token is expired or about to expire. */
export function accessTokenNeedsRefresh(now = Date.now()): boolean {
  const expiresAt = accessTokenExpiresAt(getStoredToken());
  return expiresAt !== null && expiresAt <= now + 5_000;
}

export function clearStoredToken(): void {
  storageRemove(TOKEN_KEY);
  storageRemove(REFRESH_TOKEN_KEY);
  storageRemove(SESSION_HINT_KEY);
}

setAuthTokenGetter(getStoredToken);

// Access tokens live 15 minutes. Without refresh-on-401, every save made
// after that window fails with 401 while the UI still looks signed in
// (the reported "Settings saving is not working" bug). Refresh once
// (single-flight) and retry the original request with the new token.
//
// The refresh token itself is never in JS reach: it travels as an httpOnly
// cookie (credentials: "include"), set/rotated/cleared by the API. The
// backend rotates refresh tokens, so two tabs refreshing at once yield one
// success and one 401 for the loser, whose cookie jar has by then been
// updated with the winner's rotated cookie, so the loser retries once
// before giving up. A legacy localStorage refresh token (pre-cookie
// sessions) is presented in the body once to migrate it into the cookie.
export type RefreshOutcome =
  | { status: "refreshed"; token: string }
  | { status: "no-session" }
  | { status: "invalid" }
  | { status: "transient"; httpStatus?: number };

let refreshInFlight: Promise<RefreshOutcome> | null = null;

async function attemptRefresh(legacyRefreshToken: string | null): Promise<Response> {
  return fetch(apiUrl("/api/auth/refresh"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Empty body = cookie transport. A legacy token is sent only for the
    // one-time migration; the API rotates it into the httpOnly cookie and
    // does not return the new refresh token to browsers.
    body: JSON.stringify(legacyRefreshToken ? { refreshToken: legacyRefreshToken } : {}),
    credentials: "include",
  });
}

export function refreshSession(): Promise<RefreshOutcome> {
  if (refreshInFlight) return refreshInFlight;
  const flight = (async (): Promise<RefreshOutcome> => {
    if (!hasStoredSession()) return { status: "no-session" };
    const accessAtStart = getStoredToken();
    const legacyAtStart = getLegacyRefreshToken();
    // True when storage was changed by another tab (sign-in/out/rotation)
    // while this refresh was in flight; that newer state must win.
    const superseded = () => {
      const current = getStoredToken();
      if (current && current !== accessAtStart) return { status: "refreshed", token: current } as const;
      if (!current && !hasStoredSession()) return { status: "no-session" } as const;
      return null;
    };
    try {
      let res = await attemptRefresh(legacyAtStart);
      if ((res.status === 401 || res.status === 403) && !legacyAtStart) {
        // Possibly the cross-tab rotation race described above: the shared
        // cookie jar may already hold the winner's cookie. Retry once,
        // unless another tab signed out meanwhile (superseded), in which
        // case retrying would resurrect a session the user just ended.
        const raced = superseded();
        if (raced) return raced;
        // Give the winning tab a moment to land its rotated cookie/access
        // token before presenting the cookie again.
        await new Promise((resolve) => setTimeout(resolve, 150));
        const racedAfterWait = superseded();
        if (racedAfterWait) return racedAfterWait;
        res = await attemptRefresh(null);
      }
      if (!res.ok) {
        // 401/403: cookie session invalid, expired, or revoked.
        // 400: legacy value fails endpoint validation and can never
        // succeed. Everything else (429, 5xx, ...) is transient and must
        // not destroy the stored session.
        if (res.status === 401 || res.status === 403 || res.status === 400) {
          const raced = superseded();
          if (raced) return raced;
          clearStoredToken();
          return { status: "invalid" };
        }
        return { status: "transient", httpStatus: res.status };
      }
      const data = await res.json().catch(() => null) as { token?: string } | null;
      if (!data?.token) return { status: "transient", httpStatus: res.status };
      const raced = superseded();
      if (raced) return raced;
      setStoredToken(data.token);
      markSessionPresent();
      return { status: "refreshed", token: data.token };
    } catch {
      // Network failure / timeout / abort: transient, keep the session.
      return { status: "transient" };
    }
  })();
  refreshInFlight = flight;
  void flight.finally(() => {
    if (refreshInFlight === flight) refreshInFlight = null;
  });
  return flight;
}

/**
 * Migrate a refresh token received out-of-band (legacy OAuth token-in-URL
 * flow) into the httpOnly cookie without ever persisting it in storage:
 * presenting it to /refresh rotates it and the API sets the cookie.
 */
export async function adoptLegacyRefreshToken(refreshToken: string): Promise<boolean> {
  try {
    const res = await attemptRefresh(refreshToken);
    if (!res.ok) return false;
    const data = await res.json().catch(() => null) as { token?: string } | null;
    if (!data?.token) return false;
    setStoredToken(data.token);
    markSessionPresent();
    return true;
  } catch {
    return false;
  }
}

export async function refreshAccessToken(): Promise<string | null> {
  const outcome = await refreshSession();
  return outcome.status === "refreshed" ? outcome.token : null;
}

setUnauthorizedHandler(refreshAccessToken);

/**
 * Token getter for the generated client: refresh proactively when the
 * stored token is already expired, joining the same single flight as
 * apiFetch, instead of sending a doomed request, surfacing its 401 as
 * a page error, and only then refreshing and loading.
 */
export async function getFreshAuthToken(): Promise<string | null> {
  if (accessTokenNeedsRefresh() && hasStoredSession()) {
    await refreshAccessToken();
  }
  return getStoredToken();
}

setAuthTokenGetter(getFreshAuthToken);

function isAuthEndpoint(path: string): boolean {
  return /\/api\/auth\/(refresh|login|register|signup)/.test(path);
}

export type ApiFetchOptions = RequestInit & {
  /**
   * Do not refresh-and-retry on 401. Auth bootstrap uses this so it can
   * distinguish a genuinely invalid session from a transient refresh
   * failure (429/5xx/network) via refreshSession() instead of guessing
   * from a bare 401. Default behaviour for all other callers is unchanged.
   */
  skipAuthRefresh?: boolean;
};

export async function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { skipAuthRefresh, ...requestOptions } = options;
  const method = (requestOptions.method ?? "GET").toUpperCase();
  const attempt = (token: string | null) => {
    const headers = new Headers(requestOptions.headers);
    // Always send the freshest stored token: callers that captured a token
    // at render time would otherwise keep sending a stale/expired one.
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(apiUrl(path), { ...requestOptions, headers, credentials: requestOptions.credentials ?? "include" });
  };
  // Idempotent reads retry once on a transient gateway/network failure
  // (cold starts answer 502/503, then the very next request succeeds).
  // Without this, manual-fetch pages set their error state from the
  // first failure and only clear it when something refetches, which is
  // the "error shows, then the page loads" flash. Mutations never
  // auto-retry: they must fire exactly once.
  const attemptWithTransientRetry = async (token: string | null): Promise<Response> => {
    const idempotent = method === "GET" || method === "HEAD";
    try {
      const response = await attempt(token);
      if (!idempotent || ![502, 503, 504].includes(response.status)) return response;
      if (requestOptions.signal?.aborted) return response;
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (requestOptions.signal?.aborted) return response;
      return attempt(token);
    } catch (error) {
      if (!idempotent || requestOptions.signal?.aborted) throw error;
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (requestOptions.signal?.aborted) throw error;
      return attempt(token);
    }
  };

  // Refresh before sending when the token is already expired, joining
  // the shared single flight. Sending first guarantees a 401 round
  // trip, and any caller that reads that 401 before the refresh lands
  // shows a false error.
  let proactiveRefreshTried = false;
  if (!skipAuthRefresh && !isAuthEndpoint(path) && accessTokenNeedsRefresh() && hasStoredSession()) {
    proactiveRefreshTried = true;
    await refreshAccessToken();
  }

  const response = await attemptWithTransientRetry(getStoredToken());
  if (skipAuthRefresh || response.status !== 401 || isAuthEndpoint(path) || !hasStoredSession()) {
    return response;
  }
  if (proactiveRefreshTried) return response;
  const newToken = await refreshAccessToken();
  if (!newToken) return response;
  return attemptWithTransientRetry(newToken);
}

export async function apiRequest(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
): Promise<Response> {
  const res = await apiFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "include",
  });
  if (!res.ok && res.status >= 400) {
    const detail = await getApiErrorMessage(res);
    // Human message only; the status travels on the error object for
    // code that needs it, never as a "404: ..." prefix on screen.
    const err = new Error(detail);
    (err as any).status = res.status;
    throw err;
  }
  return res;
}
