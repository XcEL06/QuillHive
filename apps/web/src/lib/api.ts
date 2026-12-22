import { setAuthTokenGetter, setUnauthorizedHandler } from "@workspace/api-client-react";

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
    return data.error || data.message || detail || fallback;
  } catch {
    return fallback;
  }
}

export const TOKEN_KEY = "qh_token";
export const REFRESH_TOKEN_KEY = "qh_refresh_token";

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

export function getStoredRefreshToken(): string | null {
  return storageGet(REFRESH_TOKEN_KEY);
}

export function setStoredRefreshToken(token: string): void {
  storageSet(REFRESH_TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  storageRemove(TOKEN_KEY);
  storageRemove(REFRESH_TOKEN_KEY);
}

setAuthTokenGetter(getStoredToken);

// Access tokens live 15 minutes. Without refresh-on-401, every save made
// after that window fails with 401 while the UI still looks signed in
// (the reported "Settings saving is not working" bug). Refresh once
// (single-flight) and retry the original request with the new token.
//
// The backend rotates refresh tokens: a successful refresh deletes the old
// session row, so presenting the same refresh token twice yields one success
// and one 401. Every refresh path (apiFetch, customFetch via the unauthorized
// handler, and auth bootstrap) must therefore share this single flight, and
// a 401 must only clear storage if the stored refresh token is still the one
// that was rejected — another tab may have won the rotation and already
// stored a fresh pair, which the loser must not wipe.
export type RefreshOutcome =
  | { status: "refreshed"; token: string }
  | { status: "no-session" }
  | { status: "invalid" }
  | { status: "transient"; httpStatus?: number };

let refreshInFlight: Promise<RefreshOutcome> | null = null;

export function refreshSession(): Promise<RefreshOutcome> {
  if (refreshInFlight) return refreshInFlight;
  const flight = (async (): Promise<RefreshOutcome> => {
    const refreshToken = getStoredRefreshToken();
    if (!refreshToken) return { status: "no-session" };
    try {
      const res = await fetch(apiUrl("/api/auth/refresh"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        credentials: "include",
      });
      if (!res.ok) {
        // 401/403: token invalid, expired, revoked, or already rotated.
        // 400: stored value fails endpoint validation (e.g. truncated) and
        // can never succeed. Everything else (429, 5xx, ...) is transient
        // and must not destroy the stored session.
        if (res.status === 401 || res.status === 403 || res.status === 400) {
          if (getStoredRefreshToken() === refreshToken) {
            clearStoredToken();
            return { status: "invalid" };
          }
          // Storage changed while we were in flight: another tab rotated
          // (or the user signed in/out). Adopt whatever is stored now
          // instead of clearing it.
          const currentToken = getStoredToken();
          return currentToken && getStoredRefreshToken()
            ? { status: "refreshed", token: currentToken }
            : { status: "no-session" };
        }
        return { status: "transient", httpStatus: res.status };
      }
      const data = await res.json().catch(() => null) as { token?: string; refreshToken?: string } | null;
      if (!data?.token) return { status: "transient", httpStatus: res.status };
      if (getStoredRefreshToken() !== refreshToken) {
        // Signed out or signed in as someone else while refreshing; do not
        // overwrite the newer stored session with this older one.
        const currentToken = getStoredToken();
        return currentToken && getStoredRefreshToken()
          ? { status: "refreshed", token: currentToken }
          : { status: "no-session" };
      }
      setStoredToken(data.token);
      if (data.refreshToken) setStoredRefreshToken(data.refreshToken);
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

export async function refreshAccessToken(): Promise<string | null> {
  const outcome = await refreshSession();
  return outcome.status === "refreshed" ? outcome.token : null;
}

setUnauthorizedHandler(refreshAccessToken);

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
  const attempt = (token: string | null) => {
    const headers = new Headers(requestOptions.headers);
    // Always send the freshest stored token: callers that captured a token
    // at render time would otherwise keep sending a stale/expired one.
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(apiUrl(path), { ...requestOptions, headers, credentials: requestOptions.credentials ?? "include" });
  };
  const response = await attempt(getStoredToken());
  if (skipAuthRefresh || response.status !== 401 || isAuthEndpoint(path) || !getStoredRefreshToken()) {
    return response;
  }
  const newToken = await refreshAccessToken();
  if (!newToken) return response;
  return attempt(newToken);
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
    const err = new Error(`${res.status}: ${detail}`);
    (err as any).status = res.status;
    throw err;
  }
  return res;
}
