import { describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_REGISTRY,
  QUIET_HOURS_EXEMPT_TYPES,
  canonicalNotificationType,
  isInQuietHours,
  mergeNotificationPrefs,
  resolveNotificationPrefs,
} from "../features/notifications/notificationPrefs";
import {
  consumeRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from "../features/twofa/recoveryCodes";
import { verifyReauth } from "../features/profiles/reauth";
import { hashPassword } from "../lib/auth";
import { generateTotpSecret, totpCode } from "../features/twofa/totp";

const redisState = vi.hoisted(() => ({
  client: null as {
    get: () => Promise<unknown>;
    setex: () => Promise<unknown>;
    del: ReturnType<typeof vi.fn>;
    keys: ReturnType<typeof vi.fn>;
  } | null,
}));
vi.mock("../lib/redis", () => ({ getRedis: () => redisState.client }));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn() } }));

describe("settings notification registry", () => {
  it("has one row per type, including dedicated earnings/workspace/application types", () => {
    const keys = NOTIFICATION_REGISTRY.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [
      "message",
      "withdrawal_update",
      "workspace_update",
      "application_update",
      "trending",
      "official_notice",
      "digest",
    ]) {
      expect(keys).toContain(key);
    }
    expect(keys).not.toContain("trending_notif");
    expect(canonicalNotificationType("trending_notif")).toBe("trending");
    expect(
      NOTIFICATION_REGISTRY.filter((entry) => entry.earningsOnly).map((entry) => entry.key),
    ).toEqual(expect.arrayContaining([
      "commission_request",
      "commission_response",
      "skill_endorsement",
      "withdrawal_update",
      "opportunity_nudge",
    ]));
  });

  it("applies alias prefs and honest forced/unavailable channels in both states", () => {
    const merged = mergeNotificationPrefs({
      trending_notif: { inApp: false, push: false, email: false },
      message: { inApp: false, push: false, email: true },
      official_notice: { inApp: false, push: true, email: true },
      digest: { inApp: true, push: true, email: false },
    });
    expect(merged.trending).toEqual({ inApp: false, push: false, email: false });
    expect(merged.message).toEqual({ inApp: false, push: false, email: false });
    expect(merged.official_notice).toEqual({ inApp: true, push: true, email: true });
    expect(merged.digest).toEqual({ inApp: false, push: false, email: false });
    expect(resolveNotificationPrefs(null, "trending_notif")).toEqual(merged.trending && resolveNotificationPrefs(null, "trending"));
  });

  it("handles overnight quiet hours, timezone, disabled and identical windows", () => {
    const quiet = { enabled: true, start: "22:00", end: "07:00", timezone: "Africa/Lagos" };
    // 22:30 UTC is 23:30 in Lagos.
    expect(isInQuietHours(quiet, new Date("2026-12-27T22:30:00Z"))).toBe(true);
    // 10:00 UTC is 11:00 in Lagos.
    expect(isInQuietHours(quiet, new Date("2026-12-27T10:00:00Z"))).toBe(false);
    expect(isInQuietHours({ ...quiet, enabled: false }, new Date("2026-12-27T22:30:00Z"))).toBe(false);
    expect(isInQuietHours({ ...quiet, start: "07:00", end: "07:00" }, new Date("2026-12-27T22:30:00Z"))).toBe(false);
    expect(QUIET_HOURS_EXEMPT_TYPES.has("admin_action")).toBe(true);
    expect(QUIET_HOURS_EXEMPT_TYPES.has("official_notice")).toBe(true);
  });
});

describe("settings recovery codes and re-authentication", () => {
  it("stores only hashes and consumes each code once, ignoring formatting", () => {
    const { codes, hashes } = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(hashes).not.toContain(code);
    }
    expect(hashRecoveryCode(codes[0].toLowerCase())).toBe(hashes[0]);
    expect(normalizeRecoveryCode(codes[0].toLowerCase())).toBe(codes[0].replace(/-/g, ""));
    const remaining = consumeRecoveryCode(hashes, codes[0].toLowerCase().replace(/-/g, " "));
    expect(remaining).toHaveLength(9);
    expect(consumeRecoveryCode(remaining, codes[0])).toBeNull();
    expect(consumeRecoveryCode(hashes, "AAAA-AAAA-AAAA")).toBeNull();
  });

  it("accepts password, TOTP and recovery proof, and reports session-only honestly", () => {
    const passwordHash = hashPassword("correct horse battery staple");
    const secret = generateTotpSecret();
    const { codes, hashes } = generateRecoveryCodes(2);
    const user = {
      hasPassword: true,
      passwordHash,
      twoFactorEnabled: true,
      twoFactorSecret: secret,
      twoFactorRecoveryCodeHashes: hashes,
    };
    expect(verifyReauth(user, { currentPassword: "correct horse battery staple" }))
      .toEqual({ ok: true, method: "password" });
    const code = totpCode(secret, Math.floor(Date.now() / 30_000))!;
    expect(verifyReauth(user, { totpCode: code })).toEqual({ ok: true, method: "totp" });
    const recovery = verifyReauth(user, { recoveryCode: codes[0] });
    expect(recovery.ok && recovery.method).toBe("recovery_code");
    expect(recovery.ok && recovery.remainingRecoveryCodeHashes).toHaveLength(1);
    expect(verifyReauth(user, {})).toMatchObject({ ok: false, code: "reauth_required" });
    expect(verifyReauth(user, { currentPassword: "wrong" }))
      .toMatchObject({ ok: false, code: "reauth_failed" });
    expect(verifyReauth(
      { hasPassword: false, passwordHash, twoFactorEnabled: false, twoFactorSecret: null },
      {},
    )).toEqual({ ok: true, method: "session_only" });
  });
});

describe("settings cache invalidation", () => {
  it("clears in-process entries even when Redis is configured", async () => {
    const { deleteCache, deleteCachePattern } = await import("../lib/cache");
    const { memGet, memSet } = await import("../lib/memCache");
    redisState.client = {
      get: vi.fn().mockResolvedValue(null),
      setex: vi.fn().mockResolvedValue("OK"),
      del: vi.fn().mockResolvedValue(1),
      keys: vi.fn().mockResolvedValue(["feed:anon:1", "trending:today"]),
    };

    memSet("user:42", { id: 42 }, 60);
    await deleteCache("user:42");
    expect(memGet("user:42")).toBeNull();
    expect(redisState.client.del).toHaveBeenCalledWith("user:42");

    memSet("feed:anon:1", [1], 60);
    memSet("feed:viewer:42", [2], 60);
    memSet("other:key", [3], 60);
    await deleteCachePattern("feed:*");
    expect(memGet("feed:anon:1")).toBeNull();
    expect(memGet("feed:viewer:42")).toBeNull();
    expect(memGet("other:key")).toEqual([3]);
    expect(redisState.client.keys).toHaveBeenCalledWith("feed:*");
  });
});
