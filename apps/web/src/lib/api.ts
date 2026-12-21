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

export async function getApiErrorMessage(
  response: Response,
  fallback = "Something went wrong. Please try again.",
): Promise<string> {
  if (response.status >= 500) return fallback;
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

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function getStoredRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setStoredRefreshToken(token: string): void {
  localStorage.setItem(REFRESH_TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

setAuthTokenGetter(getStoredToken);

// Access tokens live 15 minutes. Without refresh-on-401, every save made
// after that window fails with 401 while the UI still looks signed in
// (the reported "Settings saving is not working" bug). Refresh once
// (single-flight) and retry the original request with the new token.
let refreshInFlight: Promise<string | null> | null = null;

export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = getStoredRefreshToken();
    if (!refreshToken) return null;
    try {
      const res = await fetch(apiUrl("/api/auth/refresh"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        credentials: "include",
      });
      if (!res.ok) {
        if (res.status === 401) clearStoredToken();
        return null;
      }
      const data = await res.json() as { token?: string; refreshToken?: string };
      if (!data.token) return null;
      setStoredToken(data.token);
      if (data.refreshToken) setStoredRefreshToken(data.refreshToken);
      return data.token;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

setUnauthorizedHandler(refreshAccessToken);

function isAuthEndpoint(path: string): boolean {
  return /\/api\/auth\/(refresh|login|register|signup)/.test(path);
}

export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const attempt = (token: string | null) => {
    const headers = new Headers(options.headers);
    // Always send the freshest stored token: callers that captured a token
    // at render time would otherwise keep sending a stale/expired one.
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(apiUrl(path), { ...options, headers, credentials: options.credentials ?? "include" });
  };
  const response = await attempt(getStoredToken());
  if (response.status !== 401 || isAuthEndpoint(path) || !getStoredRefreshToken()) {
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
