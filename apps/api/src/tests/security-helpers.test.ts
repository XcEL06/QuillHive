import { afterEach, describe, expect, it, vi } from "vitest";
import { escapeHtmlAttr, escapeHtmlText, jsonForScript, safeHttpUrl } from "../lib/htmlEscape";
import { assertPublicHttpUrl, isPrivateAddress, SsrfBlockedError } from "../lib/ssrf";
import { isAllowedOrigin } from "../lib/corsOrigins";
import { getClientIp } from "../lib/clientIp";
import { parseApiKeyScopes, requireApiKeyScope } from "../features/distribution/publicApi.routes";
import { sanitizeUserForViewer } from "../features/profiles/profile.service";
import { newFollowerEmailHtml, tipReceivedEmailHtml } from "../features/email/email.templates";

describe("HTML escaping (OG/embed/email XSS)", () => {
  it("escapes attribute breakouts", () => {
    expect(escapeHtmlAttr('"><script>alert(1)</script>')).toBe(
      "&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
    );
    expect(escapeHtmlAttr("a'b&c")).toBe("a&#39;b&amp;c");
  });

  it("escapes text nodes", () => {
    expect(escapeHtmlText("<img src=x onerror=alert(1)>")).toBe(
      "&lt;img src=x onerror=alert(1)&gt;",
    );
  });

  it("jsonForScript cannot break out of a script element", () => {
    const out = jsonForScript({ name: "</script><script>alert(1)</script>\u2028\u2029" });
    expect(out).not.toContain("</script>");
    expect(out).not.toContain("\u2028");
    expect(out).not.toContain("\u2029");
    expect(JSON.parse(out).name).toContain("</script>");
  });

  it("safeHttpUrl only allows http(s)", () => {
    expect(safeHttpUrl("https://example.com/a.png")).toBe("https://example.com/a.png");
    expect(safeHttpUrl("javascript:alert(1)")).toBe("");
    expect(safeHttpUrl("data:text/html,<script>")).toBe("");
    expect(safeHttpUrl("//evil.example/x")).toBe("");
    expect(safeHttpUrl(null, "https://fallback.example")).toBe("https://fallback.example");
  });

  it("email templates escape user-controlled names and messages", () => {
    const html = newFollowerEmailHtml({
      recipientName: "<b>Ann</b>",
      followerDisplayName: '"><svg onload=alert(1)>',
      followerUsername: "evil",
      profileUrl: "https://quillhive.pages.dev/u/evil",
    });
    expect(html).not.toContain("<svg onload");
    expect(html).toContain("&lt;svg");
    const tip = tipReceivedEmailHtml({
      recipientName: "Ann",
      tipper: "<script>alert(1)</script>",
      amountCents: 500,
      message: "</div><script>alert(2)</script>",
      dashboardUrl: "https://quillhive.pages.dev/dashboard",
    });
    expect(tip).not.toContain("<script>alert");
  });
});

describe("SSRF guard", () => {
  it("classifies private/loopback/link-local/reserved addresses", () => {
    for (const ip of [
      "127.0.0.1", "10.0.0.5", "172.16.1.1", "172.31.255.255", "192.168.1.1",
      "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
      "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1",
      "::ffff:10.0.0.1", "not-an-ip",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("rejects non-http schemes, credentials, odd ports, and private literals", async () => {
    await expect(assertPublicHttpUrl("file:///etc/passwd")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("gopher://example.com")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("https://user:pass@example.com/hook")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("https://example.com:8443/hook")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("http://127.0.0.1/admin")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("http://169.254.169.254/latest/meta-data/")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("http://[::1]/admin")).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicHttpUrl("http://localhost:5000/admin")).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it("rejects hostnames resolving to any private address (DNS rebinding shape)", async () => {
    const lookupFn = async () => [{ address: "93.184.216.34" }, { address: "10.0.0.7" }];
    await expect(assertPublicHttpUrl("https://hooks.example.com/x", lookupFn))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it("accepts public URLs", async () => {
    const lookupFn = async () => [{ address: "93.184.216.34" }];
    const url = await assertPublicHttpUrl("https://hooks.example.com/x?y=1", lookupFn);
    expect(url.hostname).toBe("hooks.example.com");
  });
});

describe("CORS origin policy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("trusts the production origin but not preview subdomains by default", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CORS_ALLOWED_ORIGINS", "");
    expect(isAllowedOrigin("https://quillhive.pages.dev")).toBe(true);
    expect(isAllowedOrigin("https://feature-branch.quillhive.pages.dev")).toBe(false);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(isAllowedOrigin(undefined)).toBe(true);
  });

  it("trusts exact origins listed in CORS_ALLOWED_ORIGINS", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CORS_ALLOWED_ORIGINS", "https://preview.example.com, https://staging.example.com");
    expect(isAllowedOrigin("https://preview.example.com")).toBe(true);
    expect(isAllowedOrigin("https://other.example.com")).toBe(false);
  });

  it("allows localhost only outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(isAllowedOrigin("http://localhost:5173")).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    expect(isAllowedOrigin("http://localhost:5173")).toBe(false);
  });
});

describe("client IP", () => {
  it("uses Express req.ip and never the raw x-forwarded-for header", () => {
    const req = {
      ip: "203.0.113.9",
      headers: { "x-forwarded-for": "1.2.3.4" },
      socket: { remoteAddress: "10.0.0.1" },
    } as never;
    expect(getClientIp(req)).toBe("203.0.113.9");
  });
});

describe("API key scopes", () => {
  function runGate(scopes: string[], required: "posts:read" | "users:read") {
    const req = { apiKey: { scopes } } as never;
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    const next = vi.fn();
    requireApiKeyScope(required)(req, res as never, next as never);
    return { res, next };
  }

  it("parses stored scopes defensively", () => {
    expect(parseApiKeyScopes('["posts:read"]')).toEqual(["posts:read"]);
    expect(parseApiKeyScopes("not json")).toEqual([]);
    expect(parseApiKeyScopes(null)).toEqual([]);
    expect(parseApiKeyScopes('{"a":1}')).toEqual([]);
  });

  it("enforces explicit scopes", () => {
    expect(runGate(["posts:read"], "posts:read").next).toHaveBeenCalledOnce();
    const denied = runGate(["posts:read"], "users:read");
    expect(denied.next).not.toHaveBeenCalled();
    expect(denied.res.status).toHaveBeenCalledWith(403);
    expect(runGate(["*"], "users:read").next).toHaveBeenCalledOnce();
  });

  it("keeps legacy empty-scope keys readable (documented compatibility)", () => {
    expect(runGate([], "posts:read").next).toHaveBeenCalledOnce();
  });
});

describe("profile sanitization", () => {
  const user = {
    id: 7,
    username: "ann",
    displayName: "Ann",
    email: "ann@example.com",
    showEmail: false,
    website: "https://ann.example",
    showWebsite: true,
    location: "Lagos",
    showLocation: false,
    passwordHash: "secret",
    twoFactorSecret: "totp-secret",
    twoFactorEnabled: true,
    authVersion: 5,
    role: "admin",
    isBanned: true,
    banReason: "spam",
    notificationPrefs: { email: true },
    locationRiskScore: 88,
    visibilityPenalty: 0.5,
    dateOfBirth: "1990-01-01",
  };

  it("strips secrets and private fields for other viewers", () => {
    const safe = sanitizeUserForViewer({ ...user }, 99) as Record<string, unknown>;
    for (const field of [
      "passwordHash", "twoFactorSecret", "twoFactorEnabled", "authVersion",
      "role", "isBanned", "banReason", "notificationPrefs",
      "locationRiskScore", "visibilityPenalty", "dateOfBirth", "email",
    ]) {
      expect(safe[field], field).toBeUndefined();
    }
    expect(safe.location ?? null).toBeNull();
    expect(safe.username).toBe("ann");
    expect(safe.website).toBe("https://ann.example");
  });

  it("honors showEmail for other viewers", () => {
    const safe = sanitizeUserForViewer({ ...user, showEmail: true }, 99) as Record<string, unknown>;
    expect(safe.email).toBe("ann@example.com");
  });

  it("owner keeps settings fields but never secrets", () => {
    const safe = sanitizeUserForViewer({ ...user }, 7) as Record<string, unknown>;
    expect(safe.email).toBe("ann@example.com");
    expect(safe.dateOfBirth).toBe("1990-01-01");
    expect(safe.passwordHash).toBeUndefined();
    expect(safe.twoFactorSecret).toBeUndefined();
  });
});
