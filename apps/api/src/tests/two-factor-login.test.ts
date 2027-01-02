import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetTwoFactorChallengesForTests,
  twoFactorChallengeBody,
  twoFactorRequired,
  verifyTwoFactorLoginChallenge,
  type TwoFactorUser,
} from "../features/twofa/loginChallenge";
import { generateTotpSecret, totpCode } from "../features/twofa/totp";
import { decryptTotpSecret, isEncryptedTotpSecret } from "../features/twofa/totpSecretCrypto";

function currentCode(secret: string): string {
  return totpCode(secret, Math.floor(Date.now() / 30_000))!;
}
function wrongCode(secret: string): string {
  const valid = currentCode(secret);
  return valid === "000000" ? "000001" : "000000";
}

describe("2FA login challenge", () => {
  let secret: string;
  let user: TwoFactorUser;
  const loadUser = async () => user;

  beforeEach(() => {
    __resetTwoFactorChallengesForTests();
    secret = generateTotpSecret();
    user = { id: 42, authVersion: 3, twoFactorEnabled: true, twoFactorSecret: secret };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("requires 2FA only when enabled with a secret", () => {
    expect(twoFactorRequired({ twoFactorEnabled: true, twoFactorSecret: "abc" })).toBe(true);
    expect(twoFactorRequired({ twoFactorEnabled: false, twoFactorSecret: "abc" })).toBe(false);
    expect(twoFactorRequired({ twoFactorEnabled: true, twoFactorSecret: null })).toBe(false);
  });

  it("issues a challenge body containing no session tokens", () => {
    const body = twoFactorChallengeBody(user);
    expect(body.requiresTwoFactor).toBe(true);
    expect(body.twoFactor.methods).toEqual(["totp", "recovery_code"]);
    expect(body.twoFactor.expiresIn).toBe(300);
    expect(body).not.toHaveProperty("token");
    expect(body).not.toHaveProperty("refreshToken");
  });

  it("accepts the correct TOTP code exactly once (no replay)", async () => {
    const { twoFactor } = twoFactorChallengeBody(user);
    const code = currentCode(secret);
    const first = await verifyTwoFactorLoginChallenge(twoFactor.challengeToken, code, loadUser);
    // The fixture secret is legacy plaintext, so a successful login
    // also returns its encrypted rewrite for the caller to persist
    // (migrate-on-use); it must decrypt back to the same secret.
    expect(first).toMatchObject({ ok: true, userId: 42, authVersion: 3 });
    if (!first.ok) throw new Error("expected login challenge to succeed");
    expect(isEncryptedTotpSecret(first.migratedTwoFactorSecret)).toBe(true);
    expect(decryptTotpSecret(first.migratedTwoFactorSecret!)).toBe(secret);

    const replay = await verifyTwoFactorLoginChallenge(twoFactor.challengeToken, code, loadUser);
    expect(replay).toEqual({ ok: false, error: "invalid_challenge" });
  });

  it("counts wrong codes and locks the challenge after 5 attempts", async () => {
    const { twoFactor } = twoFactorChallengeBody(user);
    const bad = wrongCode(secret);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await verifyTwoFactorLoginChallenge(twoFactor.challengeToken, bad, loadUser);
      expect(result).toEqual({
        ok: false,
        error: "invalid_code",
        attemptsRemaining: 5 - attempt,
      });
    }
    const fifth = await verifyTwoFactorLoginChallenge(twoFactor.challengeToken, bad, loadUser);
    expect(fifth).toEqual({ ok: false, error: "too_many_attempts", attemptsRemaining: 0 });
    // Even the correct code is refused after lockout.
    const after = await verifyTwoFactorLoginChallenge(
      twoFactor.challengeToken,
      currentCode(secret),
      loadUser,
    );
    expect(after.ok).toBe(false);
  });

  it("rejects expired and malformed challenge tokens", async () => {
    const { twoFactor } = twoFactorChallengeBody(user);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    const expired = await verifyTwoFactorLoginChallenge(
      twoFactor.challengeToken,
      currentCode(secret),
      loadUser,
    );
    expect(expired).toEqual({ ok: false, error: "invalid_challenge" });
    vi.useRealTimers();

    const malformed = await verifyTwoFactorLoginChallenge("not-a-token", "123456", loadUser);
    expect(malformed).toEqual({ ok: false, error: "invalid_challenge" });
  });

  it("rejects the challenge when the account auth version changed (password reset)", async () => {
    const { twoFactor } = twoFactorChallengeBody(user);
    user = { ...user, authVersion: 4 };
    const result = await verifyTwoFactorLoginChallenge(
      twoFactor.challengeToken,
      currentCode(secret),
      loadUser,
    );
    expect(result).toEqual({ ok: false, error: "invalid_challenge" });
  });

  it("rejects when 2FA was disabled or the user vanished mid-challenge", async () => {
    const { twoFactor } = twoFactorChallengeBody(user);
    user = { ...user, twoFactorEnabled: false };
    expect(
      await verifyTwoFactorLoginChallenge(twoFactor.challengeToken, currentCode(secret), loadUser),
    ).toEqual({ ok: false, error: "invalid_challenge" });
    expect(
      await verifyTwoFactorLoginChallenge(twoFactor.challengeToken, currentCode(secret), async () => null),
    ).toEqual({ ok: false, error: "invalid_challenge" });
  });
});
