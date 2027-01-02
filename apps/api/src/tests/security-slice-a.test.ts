import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// seed.ts / lib/auth import the DB at module load; the helpers under
// test are pure.
vi.mock("@workspace/db", () => ({ db: {} }));

import { exposeDevTokens } from "../lib/devTokens";
import { hashPassword } from "../lib/auth";
import { resolveSuperAdminSeedConfig, superAdminSeedAction } from "../scripts/seed";
import { canStaffReadPost } from "../features/admin/admin.logic";
import { generateTotpSecret, totpCode, verifyTotp } from "../features/twofa/totp";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  encryptedTotpSecretForStorage,
  isEncryptedTotpSecret,
} from "../features/twofa/totpSecretCrypto";

function source(...parts: string[]): string {
  return readFileSync(join(process.cwd(), "src", ...parts), "utf8");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("dev token exposure gate", () => {
  it("only exposes tokens when NODE_ENV is exactly development", () => {
    expect(exposeDevTokens({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(true);
    for (const value of ["production", "staging", "test", "Development", ""]) {
      expect(exposeDevTokens({ NODE_ENV: value } as NodeJS.ProcessEnv), value).toBe(false);
    }
    expect(exposeDevTokens({} as NodeJS.ProcessEnv)).toBe(false);
  });

  it("reset/magic/verify token paths use the exact-development gate and never log links", () => {
    for (const file of [
      source("features", "auth", "magicLink.routes.ts"),
      source("features", "profiles", "auth-recovery.controller.ts"),
      source("features", "profiles", "profile.controller.ts"),
    ]) {
      expect(file).toContain("exposeDevTokens()");
      expect(file).not.toContain('NODE_ENV !== "production"');
    }
    // Passkey localhost origins use the same exact-development gate,
    // now centralised in passkeyConfig.
    const passkeyConfig = source("features", "auth", "passkeyConfig.ts");
    expect(passkeyConfig).toContain('allowLocalhostOrigin: env.NODE_ENV === "development"');
    expect(passkeyConfig).not.toContain('NODE_ENV !== "production"');
    expect(source("features", "auth", "passkey.routes.ts")).toContain("passkeyConfig()");
    const magic = source("features", "auth", "magicLink.routes.ts");
    expect(magic).not.toContain("devLink generated for");
    const recovery = source("features", "profiles", "auth-recovery.controller.ts");
    expect(recovery).not.toContain("[DEV] Password reset link");
  });
});

describe("seed super-admin identity", () => {
  const password = "correct horse battery staple";

  it("has no hard-coded identity: password alone configures nobody", () => {
    expect(resolveSuperAdminSeedConfig({ CAREEREVIVE_ADMIN_PASSWORD: password } as NodeJS.ProcessEnv)).toBeNull();
    expect(resolveSuperAdminSeedConfig({ SUPER_ADMIN_PASSWORD: password } as NodeJS.ProcessEnv)).toBeNull();
    expect(source("scripts", "seed.ts")).not.toContain("careerevive@gmail.com");
  });

  it("requires a valid email and a 16+ character password", () => {
    expect(resolveSuperAdminSeedConfig({
      SUPER_ADMIN_EMAIL: "not-an-email",
      SUPER_ADMIN_PASSWORD: password,
    } as NodeJS.ProcessEnv)).toBeNull();
    expect(resolveSuperAdminSeedConfig({
      SUPER_ADMIN_EMAIL: "owner@example.com",
      SUPER_ADMIN_PASSWORD: "short",
    } as NodeJS.ProcessEnv)).toBeNull();
  });

  it("derives/sanitises the username and accepts the legacy password env name", () => {
    const config = resolveSuperAdminSeedConfig({
      SUPER_ADMIN_EMAIL: "Owner.Name+tag@Example.com",
      CAREEREVIVE_ADMIN_PASSWORD: password,
    } as NodeJS.ProcessEnv);
    expect(config).toMatchObject({ email: "owner.name+tag@example.com", username: "owner_name_tag" });
    const named = resolveSuperAdminSeedConfig({
      SUPER_ADMIN_EMAIL: "owner@example.com",
      SUPER_ADMIN_USERNAME: "TheOwner",
      SUPER_ADMIN_PASSWORD: password,
    } as NodeJS.ProcessEnv);
    expect(named?.username).toBe("theowner");
  });

  it("promotes an existing account only when the env password matches its own hash", () => {
    const config = resolveSuperAdminSeedConfig({
      SUPER_ADMIN_EMAIL: "owner@example.com",
      SUPER_ADMIN_PASSWORD: password,
    } as NodeJS.ProcessEnv)!;
    // Attacker registered the configured email first with their password.
    expect(superAdminSeedAction(
      { role: "user", passwordHash: hashPassword("attacker-password-123") },
      config,
    )).toBe("skip");
    // Owner's account: env password is the account password.
    expect(superAdminSeedAction(
      { role: "user", passwordHash: hashPassword(password) },
      config,
    )).toBe("promote");
    // Already super admin: untouched even if passwords differ.
    expect(superAdminSeedAction(
      { role: "super_admin", passwordHash: hashPassword("something-else-123") },
      config,
    )).toBe("skip");
    // OAuth-only account has no password to match.
    expect(superAdminSeedAction(
      { role: "user", passwordHash: "", hasPassword: false },
      config,
    )).toBe("skip");
    expect(superAdminSeedAction(null, config)).toBe("create");
  });
});

describe("passkey registration + data export re-authentication", () => {
  it("passkey registration-options is POST and both steps verify reauth", () => {
    const passkey = source("features", "auth", "passkey.routes.ts");
    expect(passkey).toContain('passkeyRouter.post("/registration-options"');
    expect(passkey).not.toContain('passkeyRouter.get("/registration-options"');
    const options = passkey.slice(passkey.indexOf('"/registration-options"'), passkey.indexOf('"/register"'));
    expect(options).toContain("verifyReauth(user, req.body ?? {})");
    const register = passkey.slice(passkey.indexOf('"/register"'), passkey.indexOf('"/authentication-options"'));
    expect(register).toContain("verifyReauth(user, req.body ?? {})");
    // Reauth is checked before the challenge is consumed.
    expect(register.indexOf("verifyReauth")).toBeLessThan(register.indexOf("challenges.delete"));
  });

  it("export is POST-only with reauth fields and the controller verifies proof", () => {
    const routes = source("features", "profiles", "profile.routes.ts");
    expect(routes).toContain('authRouter.post("/me/export"');
    expect(routes).not.toContain('authRouter.get("/me/export"');
    const controller = source("features", "profiles", "auth-recovery.controller.ts");
    const handler = controller.slice(controller.indexOf("export const exportMyData"), controller.indexOf("export const deleteMyAccount"));
    expect(handler).toContain("verifyReauth(user, req.body ?? {})");
    expect(handler.indexOf("verifyReauth")).toBeLessThan(handler.indexOf("postsTable"));
  });
});

describe("moderator private/draft over-read", () => {
  const published = { isPublished: true, isDeleted: false, visibility: "public" };

  it("moderators read published non-private posts only", () => {
    expect(canStaffReadPost("moderator", published)).toBe(true);
    expect(canStaffReadPost("moderator", { ...published, visibility: "followers" })).toBe(true);
    expect(canStaffReadPost("moderator", { ...published, visibility: "private" })).toBe(false);
    expect(canStaffReadPost("moderator", { ...published, isPublished: false })).toBe(false);
    expect(canStaffReadPost("moderator", { ...published, isDeleted: true })).toBe(false);
    expect(canStaffReadPost("moderator", { ...published, groupPrivacy: "private" })).toBe(false);
    expect(canStaffReadPost("moderator", { ...published, groupType: "secret" })).toBe(false);
  });

  it("admins and super admins keep full inspection; plain users get nothing", () => {
    const draftPrivate = { isPublished: false, isDeleted: true, visibility: "private", groupPrivacy: "private" };
    expect(canStaffReadPost("admin", draftPrivate)).toBe(true);
    expect(canStaffReadPost("super_admin", draftPrivate)).toBe(true);
    expect(canStaffReadPost("user", published)).toBe(false);
  });

  it("admin routes filter/redact for moderators in list, detail, inspect, user views and reports", () => {
    const admin = source("routes", "admin.ts");
    expect(admin).toContain("canStaffReadPost((req as any).currentUser.role, post)");
    expect(admin).toContain("canStaffReadPost(viewer.role, post)");
    expect(admin).toContain("canStaffReadPost(viewerRole, p)");
    expect(admin).toContain("contentRedacted: true");
    // SQL-level filtering so search/list cannot oracle draft/private titles.
    expect(admin.match(/ne\(postsTable\.visibility, "private"\)/g)?.length).toBeGreaterThanOrEqual(3);
    const trust = source("features", "trust", "trust.routes.ts");
    expect(trust).toContain("canStaffReadPost(viewerRole, post)");
  });
});

describe("TOTP secret encryption at rest", () => {
  const env = { TOTP_ENCRYPTION_KEY: "a".repeat(64), NODE_ENV: "production" } as NodeJS.ProcessEnv;

  it("encrypts with AES-GCM format and round-trips; ciphertext hides the secret", () => {
    const secret = generateTotpSecret();
    const stored = encryptTotpSecret(secret, env);
    expect(isEncryptedTotpSecret(stored)).toBe(true);
    expect(stored).not.toContain(secret);
    expect(decryptTotpSecret(stored, env)).toBe(secret);
    // Random IV: same secret encrypts differently each time.
    expect(encryptTotpSecret(secret, env)).not.toBe(stored);
    // Already-encrypted input is not double-encrypted.
    expect(encryptTotpSecret(stored, env)).toBe(stored);
  });

  it("rejects tampered ciphertext and wrong keys", () => {
    const secret = generateTotpSecret();
    const stored = encryptTotpSecret(secret, env);
    const parts = stored.split(":");
    const flipped = Buffer.from(parts[3], "base64url");
    flipped[0] ^= 1;
    const tampered = [...parts.slice(0, 3), flipped.toString("base64url")].join(":");
    expect(() => decryptTotpSecret(tampered, env)).toThrow();
    expect(() => decryptTotpSecret(stored, { TOTP_ENCRYPTION_KEY: "b".repeat(64) } as NodeJS.ProcessEnv)).toThrow();
  });

  it("legacy plaintext passes through and migrates on use", () => {
    const secret = generateTotpSecret();
    expect(decryptTotpSecret(secret, env)).toBe(secret);
    const migrated = encryptedTotpSecretForStorage(secret, env);
    expect(migrated).not.toBeNull();
    expect(decryptTotpSecret(migrated!, env)).toBe(secret);
    expect(encryptedTotpSecretForStorage(migrated, env)).toBeNull();
    expect(encryptedTotpSecretForStorage(null, env)).toBeNull();
  });

  it("falls back to a JWT-derived key; dedicated key takes precedence", () => {
    const secret = generateTotpSecret();
    const jwtOnly = { JWT_SECRET: "j".repeat(48), NODE_ENV: "production" } as NodeJS.ProcessEnv;
    const stored = encryptTotpSecret(secret, jwtOnly);
    expect(decryptTotpSecret(stored, jwtOnly)).toBe(secret);
    // A dedicated key, once set, is the key: JWT-only env cannot read it.
    const dedicated = encryptTotpSecret(secret, { ...jwtOnly, TOTP_ENCRYPTION_KEY: "c".repeat(64) } as NodeJS.ProcessEnv);
    expect(() => decryptTotpSecret(dedicated, jwtOnly)).toThrow();
  });

  it("fails closed in production with no key, but legacy plaintext still verifies", () => {
    const secret = generateTotpSecret();
    const bare = { NODE_ENV: "production" } as NodeJS.ProcessEnv;
    expect(() => encryptTotpSecret(secret, bare)).toThrow(/TOTP_ENCRYPTION_KEY/);
    expect(encryptedTotpSecretForStorage(secret, bare)).toBeNull();
    expect(decryptTotpSecret(secret, bare)).toBe(secret);
    expect(() => encryptTotpSecret(secret, { TOTP_ENCRYPTION_KEY: "too-short" } as NodeJS.ProcessEnv))
      .toThrow(/TOTP_ENCRYPTION_KEY/);
  });

  it("verifyTotp accepts encrypted and legacy plaintext secrets alike", () => {
    vi.stubEnv("TOTP_ENCRYPTION_KEY", "d".repeat(64));
    const secret = generateTotpSecret();
    const now = Date.now();
    const code = totpCode(secret, Math.floor(now / 1000 / 30))!;
    expect(verifyTotp(secret, code, now)).toBe(true);
    expect(verifyTotp(encryptTotpSecret(secret), code, now)).toBe(true);
    expect(verifyTotp("enc:v1:not:valid:atall", code, now)).toBe(false);
  });

  it("setup stores encrypted; login/enable/verify migrate legacy rows", () => {
    const routes = source("features", "twofa", "twofa.routes.ts");
    expect(routes).toContain("encryptedSecret = encryptTotpSecret(secret)");
    expect(routes).toContain("twoFactorSecret: encryptedSecret");
    expect(routes).toContain("encryptedTotpSecretForStorage");
    const challenge = source("features", "twofa", "loginChallenge.ts");
    expect(challenge).toContain("migratedTwoFactorSecret");
  });
});

describe("database TLS verification", () => {
  it("app pool and migrator use the shared verified-TLS resolver, never rejectUnauthorized:false", () => {
    const dbIndex = readFileSync(join(process.cwd(), "..", "..", "packages", "utils", "db", "src", "index.ts"), "utf8");
    const migrate = readFileSync(join(process.cwd(), "..", "..", "packages", "utils", "db", "scripts", "migrate.mjs"), "utf8");
    for (const file of [dbIndex, migrate]) {
      expect(file).toContain("resolveDatabaseConnection");
      expect(file).not.toContain("ssl: { rejectUnauthorized: false }");
    }
  });
});
