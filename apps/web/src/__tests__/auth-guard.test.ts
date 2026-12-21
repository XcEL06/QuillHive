import { describe, expect, it, vi } from "vitest";

// auth-redirect only needs the AuthStatus type from the store; mock the
// store module so importing it does not pull in the API client.
vi.mock("@/store/auth", () => ({ useAuthStore: vi.fn() }));

import { authGuardAction, loginPathFor, postLoginPath, sanitizeNextPath } from "@/lib/auth-redirect";

// Regression: AuthGuard redirected to /login whenever isAuthenticated was
// false, including during bootstrap on page refresh (child effects run
// before AppRoot's bootstrap effect), bouncing signed-in users to login.
describe("auth guard decisions", () => {
  it("waits while auth is unknown instead of redirecting", () => {
    expect(authGuardAction("unknown")).toBe("wait");
  });

  it("does not redirect to login when bootstrap failed transiently", () => {
    expect(authGuardAction("unavailable")).toBe("unavailable");
  });

  it("only redirects once definitively unauthenticated", () => {
    expect(authGuardAction("unauthenticated")).toBe("login");
    expect(authGuardAction("authenticated")).toBe("allow");
  });
});

describe("deep-link return path", () => {
  it("preserves the originally requested path through login", () => {
    const login = loginPathFor("/settings?tab=security");
    expect(login).toBe("/login?next=%2Fsettings%3Ftab%3Dsecurity");
    expect(postLoginPath(login.slice(login.indexOf("?")))).toBe("/settings?tab=security");
  });

  it("does not add a next param for the home page", () => {
    expect(loginPathFor("/")).toBe("/login");
    expect(postLoginPath("")).toBe("/");
  });

  it("rejects open-redirect and auth-page return paths", () => {
    expect(sanitizeNextPath("//evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("https://evil.example")).toBe("/");
    expect(sanitizeNextPath("/\\evil.example")).toBe("/");
    expect(sanitizeNextPath("/login?next=/settings")).toBe("/");
    expect(sanitizeNextPath(null)).toBe("/");
    expect(sanitizeNextPath("/messages/42")).toBe("/messages/42");
  });
});
