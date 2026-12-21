import type { AuthStatus } from "@/store/auth";

/**
 * Pure routing decisions for auth guards, kept separate from App.tsx so the
 * refresh/bootstrap behaviour is unit-testable without rendering the app.
 *
 * The core rule: a guard may only send the user to /login once auth state is
 * definitively "unauthenticated". While bootstrap is still resolving
 * ("unknown") it must wait, and when bootstrap failed transiently
 * ("unavailable" — network/429/5xx with credentials still stored) it must
 * offer a retry in place instead of bouncing a signed-in user to /login.
 */
export type AuthGuardAction = "wait" | "allow" | "unavailable" | "login";

export function authGuardAction(status: AuthStatus): AuthGuardAction {
  switch (status) {
    case "unknown":
      return "wait";
    case "authenticated":
      return "allow";
    case "unavailable":
      return "unavailable";
    case "unauthenticated":
      return "login";
  }
}

const AUTH_PATHS = ["/login", "/signup", "/register", "/auth/magic", "/auth/oauth-complete"];

/**
 * Validate a post-login return path. Only same-origin absolute paths are
 * accepted (no protocol-relative "//host", no backslash tricks, no bouncing
 * back to an auth page); anything else falls back to "/".
 */
export function sanitizeNextPath(next: string | null | undefined): string {
  if (!next) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  const pathname = next.split(/[?#]/, 1)[0];
  if (AUTH_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))) return "/";
  return next;
}

/** Login URL that preserves the deep link the user originally asked for. */
export function loginPathFor(returnPath: string): string {
  const next = sanitizeNextPath(returnPath);
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}

/** Where to go after a successful sign-in, honouring ?next= when present. */
export function postLoginPath(search: string): string {
  return sanitizeNextPath(new URLSearchParams(search).get("next"));
}
