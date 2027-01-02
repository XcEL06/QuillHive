import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sessionsTable, usersTable } from "@workspace/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { validateBody } from "../../middleware/validate";
import { rateLimit } from "../../middleware/rateLimit";
import { createAuthTokens, getSessionTokenHash } from "../../lib/auth";
import { getAccountBanStatus, temporaryRestrictionResponse } from "../../lib/accountRestriction";
import { generateTotpSecret, normalizeTotpCode, otpauthUrl, totpSecretReadable, verifyTotp } from "./totp";
import { encryptTotpSecret, encryptedTotpSecretForStorage } from "./totpSecretCrypto";
import { verifyTwoFactorLoginChallenge } from "./loginChallenge";
import { generateRecoveryCodes } from "./recoveryCodes";
import { verifyReauth } from "../profiles/reauth";

export const twofaRouter = Router();

const strictLimit = rateLimit({ windowMs: 60_000, max: 10, prefix: "twofa" });
const loginVerifyLimit = rateLimit({ windowMs: 60_000, max: 10, prefix: "twofa-login-verify" });

// Second step of login when 2FA is enabled. Primary auth (password,
// email code, magic link, OAuth exchange, passkey) returns HTTP 202
// { requiresTwoFactor: true, twoFactor: { challengeToken, expiresIn,
// methods: ["totp"] } } instead of tokens. Post the challengeToken and
// the 6-digit authenticator code here to receive the normal token pair
// plus the user object. Challenges expire in 5 minutes, allow at most 5
// wrong codes, and are single-use.
twofaRouter.post(
  "/login-verify",
  loginVerifyLimit,
  validateBody(z.object({
    challengeToken: z.string().min(20).max(2048),
    token: z.string().min(6).max(32).optional(),
    code: z.string().min(6).max(32).optional(),
    recoveryCode: z.string().min(8).max(32).optional(),
  }).refine((body) => Boolean(body.token ?? body.code ?? body.recoveryCode), { message: "token is required" })),
  async (req, res) => {
    const code = (req.body.token ?? req.body.code ?? req.body.recoveryCode) as string;
    const result = await verifyTwoFactorLoginChallenge(
      req.body.challengeToken,
      code,
      async (userId) => {
        const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
        return user ?? null;
      },
    );
    if (!result.ok) {
      if (result.error === "too_many_attempts") {
        return res.status(429).json({
          error: "Too many incorrect codes. Sign in again to request a new challenge.",
          code: "two_factor_too_many_attempts",
          attemptsRemaining: 0,
        });
      }
      if (result.error === "invalid_code") {
        return res.status(401).json({
          error: "That code did not match. Check your authenticator app and that your device time is set automatically, or use a recovery code.",
          code: "two_factor_invalid_code",
          attemptsRemaining: result.attemptsRemaining,
        });
      }
      if (result.error === "secret_unreadable") {
        return res.status(401).json({
          error: "Authenticator codes cannot be checked right now because the server encryption key changed. Use a recovery code, or contact an admin.",
          code: "two_factor_secret_unreadable",
          attemptsRemaining: result.attemptsRemaining,
        });
      }
      return res.status(401).json({
        error: "This sign-in challenge is invalid or expired. Sign in again.",
        code: "two_factor_invalid_challenge",
      });
    }

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, result.userId));
    if (!user || user.isDeleted) {
      return res.status(401).json({ error: "This sign-in challenge is no longer valid. Sign in again." });
    }
    if (result.remainingRecoveryCodeHashes || result.migratedTwoFactorSecret) {
      await db.update(usersTable)
        .set({
          ...(result.remainingRecoveryCodeHashes
            ? { twoFactorRecoveryCodeHashes: result.remainingRecoveryCodeHashes }
            : {}),
          // Migrate-on-use: rewrite a legacy plaintext TOTP secret encrypted.
          ...(result.migratedTwoFactorSecret
            ? { twoFactorSecret: result.migratedTwoFactorSecret }
            : {}),
        })
        .where(eq(usersTable.id, user.id));
    }
    const banStatus = getAccountBanStatus(user.isBanned, user.bannedUntil, user.banReason);
    if (banStatus.kind === "temporary") {
      return res.status(403).json(temporaryRestrictionResponse(banStatus.until, user.banReason));
    }
    if (banStatus.kind === "permanent") {
      return res.status(403).json({ error: "Account banned", reason: user.banReason });
    }

    const tokens = await createAuthTokens(user.id, {
      userAgent: (req.headers["user-agent"] || "").slice(0, 200),
    });
    const { getUserWithCounts } = await import("../profiles/profile.service");
    const userWithCounts = await getUserWithCounts(user.id, user.id);
    return res.json({ ...tokens, user: userWithCounts });
  },
);

twofaRouter.post("/setup", requireAuth, strictLimit, async (req: any, res) => {
  const [existing] = await db.select().from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!existing) return res.status(404).json({ error: "Account not found" });
  const reauth = verifyReauth(existing, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  if (existing.twoFactorEnabled) {
    return res.status(400).json({
      error: "Two-factor authentication is already enabled. Disable it before setting up a new secret.",
      code: "two_factor_already_enabled",
    });
  }
  const secret = generateTotpSecret();
  let encryptedSecret: string;
  try {
    encryptedSecret = encryptTotpSecret(secret);
  } catch {
    // No usable encryption key configured: fail with a human,
    // admin-actionable message instead of a raw 500. Never log or
    // return key material.
    return res.status(503).json({
      error: "Authenticator setup is unavailable because the server encryption key is not configured. An admin needs to set TOTP_ENCRYPTION_KEY (or a JWT_SECRET of at least 32 characters) on the API service, then redeploy.",
      code: "two_factor_setup_unavailable",
    });
  }
  await db.update(usersTable).set({
    // Encrypted at rest; the plaintext is returned once below for the
    // authenticator app and never stored. Starting setup again
    // replaces any pending secret, so an earlier QR code stops working.
    twoFactorSecret: encryptedSecret,
    ...(reauth.remainingRecoveryCodeHashes
      ? { twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes }
      : {}),
  }).where(eq(usersTable.id, req.currentUser.id));
  const account = req.currentUser.email || req.currentUser.username || `user-${req.currentUser.id}`;
  return res.json({
    secret,
    otpauthUrl: otpauthUrl(secret, account),
    message: "Add this secret to your authenticator app, then call /2fa/enable with a valid token to activate.",
  });
});

const totpTokenSchema = z.object({
  token: z.string().max(32).transform(normalizeTotpCode)
    .refine((value) => /^\d{6}$/.test(value), { message: "Enter the 6-digit code from your authenticator app." }),
});

twofaRouter.post("/enable", requireAuth, strictLimit, validateBody(totpTokenSchema), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorSecret) {
    return res.status(400).json({
      error: "Start authenticator setup first, then enter the code from your app.",
      code: "two_factor_setup_required",
    });
  }
  if (!totpSecretReadable(user.twoFactorSecret)) {
    return res.status(503).json({
      error: "Authenticator setup cannot be finished because the server encryption key changed. Start setup again to get a new QR code.",
      code: "two_factor_secret_unreadable",
    });
  }
  if (!verifyTotp(user.twoFactorSecret, req.body.token)) {
    return res.status(400).json({
      error: "That code did not match. Scan the newest QR code, check that your device time is set automatically, and enter the current 6-digit code.",
      code: "two_factor_invalid_code",
    });
  }
  const recovery = generateRecoveryCodes();
  const migratedSecret = encryptedTotpSecretForStorage(user.twoFactorSecret);
  await db.update(usersTable).set({
    ...(migratedSecret ? { twoFactorSecret: migratedSecret } : {}),
    twoFactorEnabled: true,
    twoFactorRecoveryCodeHashes: recovery.hashes,
    updatedAt: new Date(),
  }).where(eq(usersTable.id, req.currentUser.id));
  // Enabling 2FA must not leave pre-2FA sessions alive on other devices:
  // revoke every session except the one performing the enable.
  const auth = req.headers.authorization;
  const currentSessionHash = auth?.startsWith("Bearer ") ? getSessionTokenHash(auth.slice(7)) : null;
  if (currentSessionHash) {
    await db.delete(sessionsTable).where(and(
      eq(sessionsTable.userId, req.currentUser.id),
      ne(sessionsTable.tokenHash, currentSessionHash),
    ));
  } else {
    await db.delete(sessionsTable).where(eq(sessionsTable.userId, req.currentUser.id));
  }
  return res.json({
    ok: true,
    message: "Two-factor authentication enabled. Other signed-in sessions were signed out.",
    sessionsRevoked: true,
    // Shown once; only hashes are stored.
    recoveryCodes: recovery.codes,
  });
});

twofaRouter.post("/disable", requireAuth, strictLimit, validateBody(z.object({
  token: z.string().min(6).max(32).optional(),
  recoveryCode: z.string().min(8).max(32).optional(),
}).refine((body) => Boolean(body.token ?? body.recoveryCode), { message: "token is required" })), async (req: any, res) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) {
    return res.status(400).json({ error: "Two-factor authentication is not enabled.", code: "two_factor_not_enabled" });
  }
  // Disabling is itself the sensitive action: the TOTP/recovery code is
  // the re-authentication proof.
  const proof = req.body.token ?? req.body.recoveryCode;
  const reauth = verifyReauth(user, { totpCode: proof, recoveryCode: proof });
  if (!reauth.ok || reauth.method === "session_only" || reauth.method === "password") {
    return res.status(400).json({
      error: totpSecretReadable(user.twoFactorSecret)
        ? "That code did not match. Enter the current 6-digit authenticator code or a recovery code."
        : "Authenticator codes cannot be checked right now because the server encryption key changed. Use a recovery code, or contact an admin.",
      code: totpSecretReadable(user.twoFactorSecret)
        ? "two_factor_invalid_code"
        : "two_factor_secret_unreadable",
    });
  }
  await db.update(usersTable).set({
    twoFactorEnabled: false,
    twoFactorSecret: null,
    twoFactorRecoveryCodeHashes: null,
    updatedAt: new Date(),
  }).where(eq(usersTable.id, req.currentUser.id));
  const auth = req.headers.authorization;
  const currentSessionHash = auth?.startsWith("Bearer ") ? getSessionTokenHash(auth.slice(7)) : null;
  if (currentSessionHash) {
    await db.delete(sessionsTable).where(and(
      eq(sessionsTable.userId, req.currentUser.id),
      ne(sessionsTable.tokenHash, currentSessionHash),
    ));
  } else {
    await db.delete(sessionsTable).where(eq(sessionsTable.userId, req.currentUser.id));
  }
  return res.json({
    ok: true,
    message: "Two-factor authentication disabled. Other signed-in sessions were signed out.",
    sessionsRevoked: true,
  });
});

// Regenerate recovery codes (invalidates the old set). Requires
// re-authentication: password, TOTP, or a current recovery code.
twofaRouter.post("/recovery-codes", requireAuth, strictLimit, async (req: any, res) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) {
    return res.status(400).json({ error: "Two-factor authentication is not enabled.", code: "two_factor_not_enabled" });
  }
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  const recovery = generateRecoveryCodes();
  const migratedSecret = encryptedTotpSecretForStorage(user.twoFactorSecret);
  await db.update(usersTable)
    .set({
      twoFactorRecoveryCodeHashes: recovery.hashes,
      ...(migratedSecret ? { twoFactorSecret: migratedSecret } : {}),
      updatedAt: new Date(),
    })
    .where(eq(usersTable.id, req.currentUser.id));
  return res.json({ ok: true, recoveryCodes: recovery.codes });
});

twofaRouter.post("/verify", requireAuth, strictLimit, validateBody(totpTokenSchema), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret, twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) {
    return res.status(400).json({ error: "Two-factor authentication is not enabled.", code: "two_factor_not_enabled" });
  }
  const valid = verifyTotp(user.twoFactorSecret!, req.body.token);
  if (valid) {
    const migratedSecret = encryptedTotpSecretForStorage(user.twoFactorSecret);
    if (migratedSecret) {
      await db.update(usersTable)
        .set({ twoFactorSecret: migratedSecret })
        .where(eq(usersTable.id, req.currentUser.id));
    }
  }
  return res.json({ valid });
});

twofaRouter.get("/status", requireAuth, async (req: any, res) => {
  const [user] = await db.select({
    twoFactorEnabled: usersTable.twoFactorEnabled,
    twoFactorSecret: usersTable.twoFactorSecret,
    twoFactorRecoveryCodeHashes: usersTable.twoFactorRecoveryCodeHashes,
  }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  return res.json({
    enabled: user?.twoFactorEnabled ?? false,
    // A secret exists but enable never finished (for example the page
    // was reloaded after scanning). The UI must say setup is pending
    // and that starting again replaces the QR code.
    setupPending: Boolean(user?.twoFactorSecret) && !user?.twoFactorEnabled,
    // False only when a stored secret exists but cannot be decrypted
    // with the configured key; recovery codes still work then.
    secretReadable: user?.twoFactorSecret ? totpSecretReadable(user.twoFactorSecret) : true,
    recoveryCodesRemaining: Array.isArray(user?.twoFactorRecoveryCodeHashes)
      ? user.twoFactorRecoveryCodeHashes.length
      : 0,
  });
});
