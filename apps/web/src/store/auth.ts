import { create } from "zustand";
import type { User } from "@workspace/api-client-react";
import { apiFetch, refreshSession, getLegacyRefreshToken, hasStoredSession, getStoredToken, clearStoredToken, setStoredToken, markSessionPresent } from "@/lib/api";

export type AuthUser = User & {
  role?: string;
  postsCount?: number;
  followingCount?: number;
  headline?: string | null;
  identityType?: string | null;
  sparksRailHidden?: boolean;
  /** Account copy of the Settings text-size choice (see lib/textSizePref). */
  textSize?: string;
};

/**
 * Auth resolution state for route guards:
 * - "unknown": bootstrap has not resolved yet; guards must wait, never redirect.
 * - "authenticated": session validated.
 * - "unauthenticated": no session, or the stored session was genuinely
 *   rejected (401/403 from /api/auth/me and refresh). Guards may redirect.
 * - "unavailable": credentials are stored but validation failed transiently
 *   (network, timeout, 429, 5xx). The session is kept; guards must not
 *   redirect to login, they offer a retry instead.
 */
export type AuthStatus = "unknown" | "authenticated" | "unauthenticated" | "unavailable";

interface AuthState {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isInitializing: boolean;
  status: AuthStatus;
  token: string | null;
  setAuth: (user: AuthUser, token: string) => void;
  setUser: (user: AuthUser | null) => void;
  setInitializing: (v: boolean) => void;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

// Bumped whenever auth state is set outside bootstrap (login, logout,
// setUser) so a slow in-flight bootstrap cannot overwrite the newer state,
// e.g. an OAuth completion landing while the initial /api/auth/me is pending
// must not be clobbered (or have its fresh tokens cleared) by that request.
let authGeneration = 0;

// Single-flight bootstrap: StrictMode double-effects and concurrent callers
// share one /api/auth/me (+ at most one refresh) instead of racing each
// other against the backend's rotating refresh tokens.
let refreshUserInFlight: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => {
  const applyAuthenticated = (user: AuthUser) => {
    set({
      user,
      isAuthenticated: true,
      isInitializing: false,
      status: "authenticated",
      token: getStoredToken(),
    });
  };

  const applyUnauthenticated = () => {
    // Logout must drop the realtime socket immediately; a stale socket
    // kept receiving the previous account's events until reload.
    void import("@/lib/socket").then(({ disconnectSocket }) => disconnectSocket()).catch(() => {});
    clearStoredToken();
    set({ user: null, token: null, isAuthenticated: false, isInitializing: false, status: "unauthenticated" });
  };

  const applyUnavailable = () => {
    // Keep stored credentials and any already-known user: this is a
    // transient failure, not a sign-out.
    const { user } = get();
    set({
      user,
      isAuthenticated: !!user,
      isInitializing: false,
      status: user ? "authenticated" : "unavailable",
      token: getStoredToken(),
    });
  };

  return {
    user: null,
    isAuthenticated: false,
    isInitializing: true,
    status: "unknown",
    token: getStoredToken(),

    setAuth: (user, token) => {
      authGeneration += 1;
      if (!user) {
        applyUnauthenticated();
        return;
      }
      setStoredToken(token);
      // The refresh cookie was set by the sign-in response; record the
      // hint so refresh is attempted even if this path skipped it.
      markSessionPresent();
      set({ user, token, isAuthenticated: true, isInitializing: false, status: "authenticated" });
    },

    setUser: (user) => {
      authGeneration += 1;
      if (!user) {
        set({ user: null, isAuthenticated: false, token: null, isInitializing: false, status: "unauthenticated" });
        return;
      }
      set({ user, isAuthenticated: true, token: getStoredToken(), isInitializing: false, status: "authenticated" });
    },

    setInitializing: (v) => set({ isInitializing: v }),

    logout: () => {
      authGeneration += 1;
      // Unsubscribe push while the session token is still valid so the
      // server-side delete is authenticated; local unsubscribe always runs.
      // Then destroy the server session: the refresh token lives in an
      // httpOnly cookie JS cannot delete, so only the API can revoke it
      // and clear the cookie. Local state clears regardless of the result.
      void import("@/hooks/usePushNotifications")
        .then((m) => m.unsubscribePushNotifications())
        .catch(() => undefined)
        .then(() => apiFetch("/api/auth/logout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          skipAuthRefresh: true,
        }))
        .catch(() => undefined)
        .finally(() => applyUnauthenticated());
    },

    refreshUser: () => {
      if (refreshUserInFlight) return refreshUserInFlight;
      const generation = authGeneration;
      const isCurrent = () => generation === authGeneration;

      const flight = (async () => {
        const storedSession = Boolean(getStoredToken() || hasStoredSession());
        if (!storedSession) {
          if (isCurrent()) {
            set({ user: null, isAuthenticated: false, token: null, isInitializing: false, status: "unauthenticated" });
          }
          return;
        }

        // Only blank the UI while the first resolution is pending; a
        // revalidation of an already-authenticated session keeps the user
        // on screen.
        if (!get().user) set({ isInitializing: true, status: "unknown" });

        try {
          // skipAuthRefresh: bootstrap drives refresh itself so it can tell
          // a genuinely invalid session apart from a transient refresh
          // failure. The refresh itself is the shared single flight in
          // lib/api, so concurrent apiFetch/customFetch 401s join it
          // instead of racing a second rotation.
          // One-time migration: a pre-cookie session still holds its
          // refresh token in localStorage. Rotate it into the httpOnly
          // cookie now instead of leaving it JS-readable until expiry.
          if (getLegacyRefreshToken()) {
            const migration = await refreshSession();
            if (!isCurrent()) return;
            if (migration.status === "invalid" || migration.status === "no-session") {
              if (isCurrent()) applyUnauthenticated();
              return;
            }
            if (migration.status === "transient") {
              if (isCurrent()) applyUnavailable();
              return;
            }
          }
          let res = await apiFetch("/api/auth/me", { skipAuthRefresh: true });
          if (!isCurrent()) return;

          if (res.status === 401 || res.status === 403) {
            if (!hasStoredSession()) {
              // Access token rejected and nothing to refresh with: the
              // session is genuinely over.
              if (isCurrent()) applyUnauthenticated();
              return;
            }
            const outcome = await refreshSession();
            if (!isCurrent()) return;
            if (outcome.status === "transient") {
              if (isCurrent()) applyUnavailable();
              return;
            }
            if (outcome.status !== "refreshed") {
              // Refresh token invalid/expired/revoked (or session cleared
              // in another tab): genuinely signed out.
              if (isCurrent()) applyUnauthenticated();
              return;
            }
            res = await apiFetch("/api/auth/me", { skipAuthRefresh: true });
            if (res.status === 401 || res.status === 403) {
              // Even a freshly refreshed token is rejected: genuinely over.
              if (isCurrent()) applyUnauthenticated();
              return;
            }
          }

          if (!res.ok) {
            // 404/429/5xx/... from the session endpoint is not proof the
            // session is invalid; keep credentials and let guards retry.
            if (isCurrent()) applyUnavailable();
            return;
          }

          const user = await res.json().catch(() => null) as AuthUser | null;
          if (!user) {
            if (isCurrent()) applyUnavailable();
            return;
          }
          if (isCurrent()) applyAuthenticated(user);
        } catch (error) {
          console.warn("[auth] Session check unavailable; keeping stored credentials for retry", error);
          if (isCurrent()) applyUnavailable();
        }
      })();

      refreshUserInFlight = flight;
      void flight.finally(() => {
        if (refreshUserInFlight === flight) refreshUserInFlight = null;
      });
      return flight;
    },
  };
});
