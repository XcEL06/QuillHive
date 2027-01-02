import {
  createTwoFactorChallengeToken,
  verifyTwoFactorChallengeToken,
  TWO_FACTOR_CHALLENGE_TTL_SECONDS,
} from "../../lib/auth";
import { totpSecretReadable, verifyTotp } from "./totp";
import { encryptedTotpSecretForStorage } from "./totpSecretCrypto";
import { consumeRecoveryCode } from "./recoveryCodes";

// Second-factor gate for every primary login path (password, email-code,
// magic link, OAuth exchange, passkey). When the account has TOTP 2FA
// enabled the caller must return `twoFactorChallengeBody(user)` with HTTP
// 202 instead of auth tokens; the client then posts the challenge token
// plus a TOTP code to POST /api/auth/2fa/login-verify.
//
// Attempt limiting: each challenge token (by jti) allows at most
// MAX_ATTEMPTS wrong codes and is single-use. The registry is in-memory,
// so on a multi-instance deployment an attacker could in principle spread
// guesses across instances; the endpoint is additionally IP rate-limited
// and challenges expire in 5 minutes. Moving this registry to the DB is
// the follow-up if the API ever scales past one instance.

export const TWO_FACTOR_MAX_ATTEMPTS = 5;

interface ChallengeState {
  attempts: number;
  consumed: boolean;
  expiresAt: number;
}

const challenges = new Map<string, ChallengeState>();

function prune(now = Date.now()): void {
  for (const [jti, state] of challenges) {
    if (state.expiresAt <= now) challenges.delete(jti);
  }
}

export interface TwoFactorUser {
  id: number;
  authVersion: number;
  twoFactorEnabled: boolean;
  twoFactorSecret: string | null;
  twoFactorRecoveryCodeHashes?: string[] | null;
}

export function twoFactorRequired(user: Pick<TwoFactorUser, "twoFactorEnabled" | "twoFactorSecret">): boolean {
  // Enabled without a secret is a corrupt state; treating it as required
  // would lock the user out forever, so only gate when a secret exists.
  // (Setup/enable always write the secret before flipping the flag.)
  return user.twoFactorEnabled === true && Boolean(user.twoFactorSecret);
}

export function twoFactorChallengeBody(user: Pick<TwoFactorUser, "id" | "authVersion">) {
  const challengeToken = createTwoFactorChallengeToken(user.id, user.authVersion);
  const payload = verifyTwoFactorChallengeToken(challengeToken);
  if (payload) {
    prune();
    challenges.set(payload.jti, {
      attempts: 0,
      consumed: false,
      expiresAt: Date.now() + TWO_FACTOR_CHALLENGE_TTL_SECONDS * 1000,
    });
  }
  return {
    requiresTwoFactor: true as const,
    twoFactor: {
      challengeToken,
      expiresIn: TWO_FACTOR_CHALLENGE_TTL_SECONDS,
      methods: ["totp", "recovery_code"] as const,
    },
    message: "Enter the 6-digit code from your authenticator app (or a recovery code) to finish signing in.",
  };
}

export type TwoFactorVerifyResult =
  | {
      ok: true;
      userId: number;
      authVersion: number;
      remainingRecoveryCodeHashes?: string[];
      /** Encrypted rewrite of a legacy plaintext secret; caller persists it. */
      migratedTwoFactorSecret?: string;
    }
  | { ok: false; error: "invalid_challenge" | "invalid_code" | "too_many_attempts" | "secret_unreadable"; attemptsRemaining?: number };

/**
 * Verify a TOTP code against a login challenge. `loadUser` fetches the
 * account fresh so ban/deletion/authVersion changes since primary auth
 * are honoured by the caller after this returns ok.
 */
export async function verifyTwoFactorLoginChallenge(
  challengeToken: string,
  code: string,
  loadUser: (userId: number) => Promise<TwoFactorUser | null>,
  nowMs = Date.now(),
): Promise<TwoFactorVerifyResult> {
  const payload = verifyTwoFactorChallengeToken(challengeToken);
  if (!payload) return { ok: false, error: "invalid_challenge" };

  prune(nowMs);
  let state = challenges.get(payload.jti);
  if (!state) {
    // Challenge was issued by another instance (or before a restart).
    // The token itself is HMAC-signed and short-lived, so accept it with
    // a fresh attempt budget rather than locking the user out.
    state = {
      attempts: 0,
      consumed: false,
      expiresAt: nowMs + TWO_FACTOR_CHALLENGE_TTL_SECONDS * 1000,
    };
    challenges.set(payload.jti, state);
  }
  if (state.consumed) return { ok: false, error: "invalid_challenge" };
  if (state.attempts >= TWO_FACTOR_MAX_ATTEMPTS) {
    return { ok: false, error: "too_many_attempts", attemptsRemaining: 0 };
  }

  const user = await loadUser(payload.userId);
  if (!user || !twoFactorRequired(user) || user.authVersion !== payload.authVersion) {
    return { ok: false, error: "invalid_challenge" };
  }

  const remainingRecoveryCodeHashes = consumeRecoveryCode(user.twoFactorRecoveryCodeHashes, code);
  if (!verifyTotp(user.twoFactorSecret!, code, nowMs) && !remainingRecoveryCodeHashes) {
    state.attempts += 1;
    const attemptsRemaining = Math.max(0, TWO_FACTOR_MAX_ATTEMPTS - state.attempts);
    // A secret that no longer decrypts (encryption key rotated) can
    // never match; say so instead of blaming the code. Recovery codes
    // are checked above and still work in that state.
    const secretUnreadable = !totpSecretReadable(user.twoFactorSecret);
    return {
      ok: false,
      error: attemptsRemaining === 0
        ? "too_many_attempts"
        : secretUnreadable
          ? "secret_unreadable"
          : "invalid_code",
      attemptsRemaining,
    };
  }

  state.consumed = true;
  const migratedTwoFactorSecret = encryptedTotpSecretForStorage(user.twoFactorSecret);
  return {
    ok: true,
    userId: user.id,
    authVersion: user.authVersion,
    ...(migratedTwoFactorSecret ? { migratedTwoFactorSecret } : {}),
    // Caller persists this to consume the recovery code exactly once.
    ...(remainingRecoveryCodeHashes ? { remainingRecoveryCodeHashes } : {}),
  };
}

/** Test hook: clear the in-memory challenge registry. */
export function __resetTwoFactorChallengesForTests(): void {
  challenges.clear();
}
