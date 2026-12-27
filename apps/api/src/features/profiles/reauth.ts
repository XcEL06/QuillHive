import { verifyPassword } from "../../lib/auth";
import { verifyTotp } from "../twofa/totp";
import { consumeRecoveryCode } from "../twofa/recoveryCodes";

/**
 * Re-authentication for sensitive Settings actions (unlinking a login
 * method, changing email, deleting/deactivating, regenerating recovery
 * codes): a stolen session alone must not be enough.
 *
 * Accepted proofs, in order: current password (when the account has
 * one), a TOTP code, or a single-use recovery code (when 2FA is on).
 * Accounts with neither a password nor 2FA (OAuth-only) have nothing
 * stronger than the session to check; the caller should disclose that
 * and steer the user to set a password / enable 2FA.
 */
export interface ReauthUser {
  hasPassword?: boolean | null;
  passwordHash: string;
  twoFactorEnabled?: boolean | null;
  twoFactorSecret?: string | null;
  twoFactorRecoveryCodeHashes?: string[] | null;
}

export interface ReauthProof {
  currentPassword?: unknown;
  totpCode?: unknown;
  recoveryCode?: unknown;
}

export type ReauthResult =
  | { ok: true; method: "password" | "totp" | "recovery_code" | "session_only"; remainingRecoveryCodeHashes?: string[] }
  | { ok: false; error: string; code: "reauth_required" | "reauth_failed" };

export function reauthAvailable(user: ReauthUser): boolean {
  return user.hasPassword !== false || Boolean(user.twoFactorEnabled && user.twoFactorSecret);
}

export function verifyReauth(user: ReauthUser, proof: ReauthProof | undefined): ReauthResult {
  const password = typeof proof?.currentPassword === "string" ? proof.currentPassword : "";
  const totpCode = typeof proof?.totpCode === "string" ? proof.totpCode.trim() : "";
  const recoveryCode = typeof proof?.recoveryCode === "string" ? proof.recoveryCode.trim() : "";

  if (password && user.hasPassword !== false && verifyPassword(password, user.passwordHash)) {
    return { ok: true, method: "password" };
  }
  if (totpCode && user.twoFactorEnabled && user.twoFactorSecret && verifyTotp(user.twoFactorSecret, totpCode)) {
    return { ok: true, method: "totp" };
  }
  if (recoveryCode && user.twoFactorEnabled) {
    const remaining = consumeRecoveryCode(user.twoFactorRecoveryCodeHashes, recoveryCode);
    if (remaining) return { ok: true, method: "recovery_code", remainingRecoveryCodeHashes: remaining };
  }

  if (!reauthAvailable(user)) return { ok: true, method: "session_only" };
  if (!password && !totpCode && !recoveryCode) {
    return {
      ok: false,
      code: "reauth_required",
      error: user.hasPassword !== false
        ? "Enter your current password (or an authenticator/recovery code) to confirm this change."
        : "Enter an authenticator or recovery code to confirm this change.",
    };
  }
  return { ok: false, code: "reauth_failed", error: "That confirmation did not match. Check it and try again." };
}
