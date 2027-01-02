import { describe, expect, it } from "vitest";
import {
  normalizeOrigin,
  normalizeRpId,
  passkeyConfig,
  passkeyOriginProblem,
  rpIdMatchesHostname,
} from "../features/auth/passkeyConfig";
import { totpEncryptionKeyStatus } from "../features/twofa/totpSecretCrypto";

describe("passkey RP ID and origin config", () => {
  it("derives RP ID and origin from APP_URL for quillhive.pages.dev", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://quillhive.pages.dev",
    } as NodeJS.ProcessEnv);
    expect(cfg.rpId).toBe("quillhive.pages.dev");
    expect(cfg.allowedOrigins).toEqual(["https://quillhive.pages.dev"]);
    expect(cfg.status).toBe("ok");
    expect(cfg.problems).toEqual([]);
  });

  it("falls back to the production origin instead of localhost when env is missing", () => {
    const cfg = passkeyConfig({ NODE_ENV: "production" } as NodeJS.ProcessEnv);
    expect(cfg.rpId).toBe("quillhive.pages.dev");
    expect(cfg.allowedOrigins).toEqual(["https://quillhive.pages.dev"]);
    expect(cfg.status).toBe("warning");
    expect(cfg.warnings.join(" ")).toContain("APP_URL is not set");
  });

  it("APP_URL wins over a stale PUBLIC_APP_URL alias", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://quillhive.pages.dev",
      PUBLIC_APP_URL: "https://old.example.com",
    } as NodeJS.ProcessEnv);
    expect(cfg.rpId).toBe("quillhive.pages.dev");
    expect(cfg.warnings.join(" ")).toContain("different origin than APP_URL");
  });

  it("corrects a PASSKEY_RP_ID pasted as a full URL", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://quillhive.pages.dev",
      PASSKEY_RP_ID: "https://quillhive.pages.dev/",
    } as NodeJS.ProcessEnv);
    expect(cfg.rpId).toBe("quillhive.pages.dev");
    expect(cfg.problems).toEqual([]);
    expect(cfg.warnings.join(" ")).toContain("bare hostname");
  });

  it("flags an RP ID that is not a suffix of the APP_URL origin", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://app.example.com",
      PASSKEY_RP_ID: "quillhive.pages.dev",
    } as NodeJS.ProcessEnv);
    expect(cfg.status).toBe("error");
    expect(cfg.problems.join(" ")).toContain("app.example.com");
    expect(cfg.problems.join(" ")).toContain("PASSKEY_RP_ID");
  });

  it("rejects a public suffix as RP ID", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://quillhive.pages.dev",
      PASSKEY_RP_ID: "pages.dev",
    } as NodeJS.ProcessEnv);
    expect(cfg.status).toBe("error");
    expect(cfg.problems.join(" ")).toContain("public suffix");
  });

  it("supports a custom domain with a parent-domain RP ID and extra origins", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://app.example.com",
      PASSKEY_RP_ID: "example.com",
      PASSKEY_ALLOWED_ORIGINS: "https://www.example.com, example.com",
    } as NodeJS.ProcessEnv);
    expect(cfg.rpId).toBe("example.com");
    expect(cfg.allowedOrigins).toContain("https://www.example.com");
    expect(cfg.allowedOrigins).toContain("https://example.com");
    expect(cfg.status).toBe("ok");
  });

  it("explains a request origin that can never complete a ceremony", () => {
    const cfg = passkeyConfig({
      NODE_ENV: "production",
      APP_URL: "https://quillhive.pages.dev",
    } as NodeJS.ProcessEnv);
    expect(passkeyOriginProblem(cfg, "https://quillhive.pages.dev")).toBeNull();
    expect(passkeyOriginProblem(cfg, undefined)).toBeNull();
    const wrongDomain = passkeyOriginProblem(cfg, "https://example.com");
    expect(wrongDomain).toContain("quillhive.pages.dev");
    expect(wrongDomain).toContain("APP_URL");
    const preview = passkeyOriginProblem(cfg, "https://abc123.quillhive.pages.dev");
    expect(preview).toContain("PASSKEY_ALLOWED_ORIGINS");
  });

  it("normalizes bare hostnames and rejects junk", () => {
    expect(normalizeRpId("QuillHive.Pages.Dev.")).toBe("quillhive.pages.dev");
    expect(normalizeRpId("quillhive.pages.dev:443")).toBe("quillhive.pages.dev");
    expect(normalizeRpId("not a host")).toBeNull();
    expect(normalizeRpId("")).toBeNull();
    expect(normalizeOrigin("quillhive.pages.dev")).toBe("https://quillhive.pages.dev");
    expect(normalizeOrigin("https://quillhive.pages.dev/settings")).toBe(
      "https://quillhive.pages.dev",
    );
    expect(normalizeOrigin("ftp://example.com")).toBeNull();
    expect(rpIdMatchesHostname("example.com", "app.example.com")).toBe(true);
    expect(rpIdMatchesHostname("example.com", "badexample.com")).toBe(false);
  });
});

describe("TOTP encryption key diagnostics", () => {
  it("reports a dedicated key without showing it", () => {
    const status = totpEncryptionKeyStatus({
      NODE_ENV: "production",
      TOTP_ENCRYPTION_KEY: "a".repeat(64),
    } as NodeJS.ProcessEnv);
    expect(status.configured).toBe(true);
    expect(status.source).toBe("TOTP_ENCRYPTION_KEY");
    expect(JSON.stringify(status)).not.toContain("a".repeat(64));
  });

  it("warns when the key is derived from JWT_SECRET", () => {
    const status = totpEncryptionKeyStatus({
      NODE_ENV: "production",
      JWT_SECRET: "x".repeat(40),
    } as NodeJS.ProcessEnv);
    expect(status.configured).toBe(true);
    expect(status.source).toBe("JWT_SECRET");
    expect(status.warnings.join(" ")).toContain("Rotating JWT_SECRET");
  });

  it("flags a missing or invalid key in production", () => {
    const missing = totpEncryptionKeyStatus({ NODE_ENV: "production" } as NodeJS.ProcessEnv);
    expect(missing.configured).toBe(false);
    expect(missing.problems.join(" ")).toContain("TOTP_ENCRYPTION_KEY");
    const invalid = totpEncryptionKeyStatus({
      NODE_ENV: "production",
      TOTP_ENCRYPTION_KEY: "short",
    } as NodeJS.ProcessEnv);
    expect(invalid.configured).toBe(false);
    expect(invalid.source).toBe("invalid");
  });
});
