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
import { generateTotpSecret, otpauthUrl, verifyTotp } from "./totp";
import { verifyTwoFactorLoginChallenge } from "./loginChallenge";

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
    token: z.string().regex(/^\d{6}$/).optional(),
    code: z.string().regex(/^\d{6}$/).optional(),
  }).refine((body) => Boolean(body.token ?? body.code), { message: "token is required" })),
  async (req, res) => {
    const code = (req.body.token ?? req.body.code) as string;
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
          error: "Invalid code",
          code: "two_factor_invalid_code",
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
  const [existing] = await db.select({ twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (existing?.twoFactorEnabled) {
    return res.status(400).json({ error: "2FA is already enabled. Disable it before setting up a new secret." });
  }
  const secret = generateTotpSecret();
  await db.update(usersTable).set({ twoFactorSecret: secret }).where(eq(usersTable.id, req.currentUser.id));
  const account = req.currentUser.email || req.currentUser.username || `user-${req.currentUser.id}`;
  return res.json({
    secret,
    otpauthUrl: otpauthUrl(secret, account),
    message: "Add this secret to your authenticator app, then call /2fa/enable with a valid token to activate.",
  });
});

twofaRouter.post("/enable", requireAuth, strictLimit, validateBody(z.object({ token: z.string().length(6) })), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorSecret) return res.status(400).json({ error: "Run /2fa/setup first" });
  if (!verifyTotp(user.twoFactorSecret, req.body.token)) return res.status(400).json({ error: "Invalid token" });
  await db.update(usersTable).set({ twoFactorEnabled: true, updatedAt: new Date() }).where(eq(usersTable.id, req.currentUser.id));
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
  return res.json({ ok: true, message: "Two-factor authentication enabled" });
});

twofaRouter.post("/disable", requireAuth, strictLimit, validateBody(z.object({ token: z.string().length(6) })), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret, twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) return res.status(400).json({ error: "2FA is not enabled" });
  if (!verifyTotp(user.twoFactorSecret!, req.body.token)) return res.status(400).json({ error: "Invalid token" });
  await db.update(usersTable).set({ twoFactorEnabled: false, twoFactorSecret: null, updatedAt: new Date() }).where(eq(usersTable.id, req.currentUser.id));
  return res.json({ ok: true, message: "Two-factor authentication disabled" });
});

twofaRouter.post("/verify", requireAuth, strictLimit, validateBody(z.object({ token: z.string().length(6) })), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret, twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) return res.status(400).json({ error: "2FA not enabled" });
  const valid = verifyTotp(user.twoFactorSecret!, req.body.token);
  return res.json({ valid });
});

twofaRouter.get("/status", requireAuth, async (req: any, res) => {
  const [user] = await db.select({ twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  return res.json({ enabled: user?.twoFactorEnabled ?? false });
});
