import { Router, type Request, type Response } from "express";
import { randomBytes } from "crypto";
import { z } from "zod";
import { db } from "@workspace/db";
import { oauthAccountsTable, passkeysTable, usersTable } from "@workspace/db/schema";
import { eq, and, desc } from "drizzle-orm";
import { getViewerId } from "../../lib/auth-types";
import { getUserAccountBanStatus, temporaryRestrictionResponse } from "../../lib/accountRestriction";
import { createAuthTokens } from "../../lib/auth";
import { rateLimit } from "../../middleware/rateLimit";
import { validateBody } from "../../middleware/validate";
import { logger } from "../../lib/logger";
import {
  verifyAuthentication,
  verifyRegistration,
  WebAuthnError,
} from "./webauthn";
import { twoFactorChallengeBody, twoFactorRequired } from "../twofa/loginChallenge";
import { verifyReauth } from "../profiles/reauth";
import { exposeDevTokens } from "../../lib/devTokens";

// Passkey registration/authentication with real WebAuthn verification
// (see ./webauthn.ts). The previous implementation issued full auth
// tokens for anyone who knew a credentialId.
//
// API contract (web integration):
//   POST /api/auth/passkey/registration-options        (auth + reauth)
//        { currentPassword? | totpCode? | recoveryCode? }
//        -> { challengeId, publicKeyOptions }  (challenge is base64url;
//           convert to ArrayBuffer, user.id likewise)
//   POST /api/auth/passkey/register                    (auth + reauth)
//        { challengeId, credentialId, attestationObject, clientDataJSON,
//          transports?, deviceName?, currentPassword? | totpCode? |
//          recoveryCode? }   -- all binary fields base64url
//        Adding a passkey adds a permanent sign-in method, so a stolen
//        session alone must not be enough: both steps require the same
//        re-authentication proof as removing a passkey.
//        -> 201 { ok, passkey }
//   GET  /api/auth/passkey/authentication-options
//        -> { challengeId, publicKeyOptions }
//   POST /api/auth/passkey/authenticate
//        { challengeId, credentialId, authenticatorData, clientDataJSON,
//          signature, userHandle? }     -- all binary fields base64url
//        -> 200 { ok, userId, token, refreshToken, ... }
//        -> 202 { requiresTwoFactor: true, twoFactor: { challengeToken,
//                 expiresIn, methods: ["totp"] } } when 2FA is enabled;
//                 finish via POST /api/auth/2fa/login-verify.
//        -> 409 { error: "passkey_reregister_required" } for credentials
//                 registered before verification existed.

export const passkeyRouter = Router();

const passkeyAuthLimit = rateLimit({ windowMs: 15 * 60_000, max: 30, prefix: "passkey-auth" });
const passkeyRegisterLimit = rateLimit({ windowMs: 15 * 60_000, max: 30, prefix: "passkey-register" });

const challenges = new Map<string, { challenge: string; expiresAt: number; userId?: number; type: "register" | "authenticate" }>();

function newChallenge(userId: number | undefined, type: "register" | "authenticate") {
  const now = Date.now();
  for (const [id, entry] of challenges) {
    if (entry.expiresAt <= now) challenges.delete(id);
  }
  const challenge = randomBytes(32).toString("base64url");
  const id = randomBytes(16).toString("base64url");
  challenges.set(id, { challenge, expiresAt: now + 5 * 60_000, userId, type });
  return { id, challenge };
}

function rpId(): string {
  if (process.env.PASSKEY_RP_ID) return process.env.PASSKEY_RP_ID;
  const appUrl = process.env.PUBLIC_APP_URL || process.env.APP_URL;
  if (appUrl) {
    try { return new URL(appUrl).hostname; } catch { /* fall through */ }
  }
  return "localhost";
}
function rpName(): string {
  return process.env.BRAND_NAME || "QuillHive";
}

function allowedOrigins(): string[] {
  const origins = new Set<string>();
  for (const value of [
    process.env.PUBLIC_APP_URL,
    process.env.APP_URL,
    process.env.FRONTEND_URL,
    ...(process.env.PASSKEY_ALLOWED_ORIGINS ?? "").split(","),
  ]) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed env values.
    }
  }
  return [...origins];
}

function allowLocalhostOrigin(): boolean {
  // Exact development only: a staging/unset NODE_ENV must not accept
  // localhost WebAuthn origins.
  return exposeDevTokens();
}

function requireUserVerification(): boolean {
  return process.env.PASSKEY_REQUIRE_USER_VERIFICATION === "1";
}

function safeParseTransports(value: string): string[] | undefined {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : undefined;
  } catch {
    return undefined;
  }
}

const base64UrlField = z.string().min(1).max(16_384).regex(/^[A-Za-z0-9_-]+={0,2}$/);

const reauthFields = {
  currentPassword: z.string().max(128).optional(),
  totpCode: z.string().max(32).optional(),
  recoveryCode: z.string().max(32).optional(),
};

const registrationOptionsSchema = z.object({ ...reauthFields });

const registerSchema = z.object({
  ...reauthFields,
  challengeId: z.string().min(1).max(128),
  credentialId: base64UrlField.optional(),
  attestationObject: base64UrlField,
  clientDataJSON: base64UrlField,
  transports: z.array(z.string().max(32)).max(8).optional(),
  deviceName: z.string().max(80).optional(),
});

const authenticateSchema = z.object({
  challengeId: z.string().min(1).max(128),
  credentialId: base64UrlField,
  authenticatorData: base64UrlField,
  clientDataJSON: base64UrlField,
  signature: base64UrlField,
  userHandle: base64UrlField.nullable().optional(),
});

passkeyRouter.post("/registration-options", passkeyRegisterLimit, validateBody(registrationOptionsSchema), async (req, res: Response) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  // Re-authentication before a challenge is even issued, so a stolen
  // session cannot enrol its own passkey. A recovery code is only
  // consumed at /register (below), not here, so the same proof can be
  // presented to both steps.
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  const existing = await db.select({ credentialId: passkeysTable.credentialId, transports: passkeysTable.transports })
    .from(passkeysTable).where(eq(passkeysTable.userId, userId));
  const { id, challenge } = newChallenge(userId, "register");
  return res.json({
    challengeId: id,
    publicKeyOptions: {
      rp: { name: rpName(), id: rpId() },
      user: {
        id: String(userId),
        name: user?.username ?? `user-${userId}`,
        displayName: user?.displayName ?? `User ${userId}`,
      },
      challenge,
      pubKeyCredParams: [
        { alg: -7, type: "public-key" },
        { alg: -8, type: "public-key" },
        { alg: -257, type: "public-key" },
      ],
      timeout: 60000,
      attestation: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      excludeCredentials: existing.map((row) => ({
        id: row.credentialId,
        type: "public-key",
        transports: row.transports ? safeParseTransports(row.transports) : undefined,
      })),
    },
  });
});

passkeyRouter.post("/register", passkeyRegisterLimit, validateBody(registerSchema), async (req, res: Response) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const { challengeId, credentialId, attestationObject, clientDataJSON, transports, deviceName } = req.body;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  const c = challenges.get(challengeId);
  if (!c || c.type !== "register" || c.userId !== userId || c.expiresAt < Date.now()) {
    return res.status(400).json({ error: "Invalid or expired challenge" });
  }
  challenges.delete(challengeId);

  let verified;
  try {
    verified = verifyRegistration({
      attestationObject: Buffer.from(attestationObject, "base64url"),
      clientDataJSON: Buffer.from(clientDataJSON, "base64url"),
      challenge: c.challenge,
      rpId: rpId(),
      allowedOrigins: allowedOrigins(),
      allowLocalhostOrigin: allowLocalhostOrigin(),
      requireUserVerification: requireUserVerification(),
    });
  } catch (err) {
    if (err instanceof WebAuthnError) {
      logger.warn({ code: err.code, userId }, "passkey_registration_rejected");
      return res.status(400).json({ error: err.code, message: err.message });
    }
    throw err;
  }

  if (credentialId && credentialId !== verified.credentialId) {
    return res.status(400).json({ error: "credential_id_mismatch" });
  }

  const [existing] = await db.select().from(passkeysTable).where(eq(passkeysTable.credentialId, verified.credentialId));
  if (existing) return res.status(409).json({ error: "Credential already registered" });

  const [created] = await db.insert(passkeysTable).values({
    userId,
    credentialId: verified.credentialId,
    publicKey: verified.storedPublicKey,
    counter: verified.counter,
    transports: transports ? JSON.stringify(transports) : null,
    deviceName: deviceName ? String(deviceName).slice(0, 80) : null,
  }).returning();
  if (reauth.remainingRecoveryCodeHashes) {
    await db.update(usersTable)
      .set({ twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes })
      .where(eq(usersTable.id, userId));
  }
  return res.status(201).json({ ok: true, passkey: { id: created.id, deviceName: created.deviceName, createdAt: created.createdAt } });
});

passkeyRouter.get("/authentication-options", passkeyAuthLimit, async (_req, res: Response) => {
  const { id, challenge } = newChallenge(undefined, "authenticate");
  return res.json({
    challengeId: id,
    publicKeyOptions: {
      challenge,
      timeout: 60000,
      rpId: rpId(),
      userVerification: "preferred",
      allowCredentials: [],
    },
  });
});

passkeyRouter.post("/authenticate", passkeyAuthLimit, validateBody(authenticateSchema), async (req: Request, res: Response) => {
  const { challengeId, credentialId, authenticatorData, clientDataJSON, signature, userHandle } = req.body;
  const c = challenges.get(challengeId);
  if (!c || c.type !== "authenticate" || c.expiresAt < Date.now()) {
    return res.status(400).json({ error: "Invalid or expired challenge" });
  }
  challenges.delete(challengeId);

  const [pk] = await db.select().from(passkeysTable).where(eq(passkeysTable.credentialId, String(credentialId)));
  if (!pk) return res.status(401).json({ error: "Unknown credential" });

  if (userHandle) {
    const handle = Buffer.from(userHandle, "base64url").toString("utf8");
    if (handle !== String(pk.userId)) {
      return res.status(401).json({ error: "Credential does not belong to this account" });
    }
  }

  let verified;
  try {
    verified = verifyAuthentication({
      authenticatorData: Buffer.from(authenticatorData, "base64url"),
      clientDataJSON: Buffer.from(clientDataJSON, "base64url"),
      signature: Buffer.from(signature, "base64url"),
      storedPublicKey: pk.publicKey,
      storedCounter: pk.counter ?? 0,
      challenge: c.challenge,
      rpId: rpId(),
      allowedOrigins: allowedOrigins(),
      allowLocalhostOrigin: allowLocalhostOrigin(),
      requireUserVerification: requireUserVerification(),
    });
  } catch (err) {
    if (err instanceof WebAuthnError) {
      logger.warn({ code: err.code, userId: pk.userId }, "passkey_authentication_rejected");
      const status = err.code === "passkey_reregister_required" ? 409 : 401;
      return res.status(status).json({ error: err.code, message: err.message });
    }
    throw err;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, pk.userId));
  if (!user || user.isDeleted) return res.status(401).json({ error: "Unknown credential" });

  const banStatus = await getUserAccountBanStatus(pk.userId);
  if (banStatus?.kind === "temporary") return res.status(403).json(temporaryRestrictionResponse(banStatus.until, banStatus.reason));
  if (banStatus?.kind === "permanent") return res.status(403).json({ error: "Account banned", reason: banStatus.reason });

  await db.update(passkeysTable)
    .set({ lastUsedAt: new Date(), counter: verified.newCounter })
    .where(eq(passkeysTable.id, pk.id));

  if (twoFactorRequired(user)) {
    return res.status(202).json(twoFactorChallengeBody(user));
  }

  const tokens = await createAuthTokens(pk.userId, { userAgent: (req.headers["user-agent"] || "").slice(0, 200) });
  return res.json({ ok: true, userId: pk.userId, ...tokens });
});

passkeyRouter.get("/", async (req, res: Response) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const rows = await db.select({
    id: passkeysTable.id,
    deviceName: passkeysTable.deviceName,
    createdAt: passkeysTable.createdAt,
    lastUsedAt: passkeysTable.lastUsedAt,
  })
    .from(passkeysTable)
    .where(eq(passkeysTable.userId, userId))
    .orderBy(desc(passkeysTable.createdAt));
  return res.json({ passkeys: rows });
});

passkeyRouter.delete("/:id", async (req, res: Response) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  const [passkey] = await db.select({ id: passkeysTable.id }).from(passkeysTable)
    .where(and(eq(passkeysTable.id, id), eq(passkeysTable.userId, userId)));
  if (!passkey) return res.status(404).json({ error: "Passkey not found" });
  const [oauth, passkeys] = await Promise.all([
    db.select({ id: oauthAccountsTable.id }).from(oauthAccountsTable).where(eq(oauthAccountsTable.userId, userId)),
    db.select({ id: passkeysTable.id }).from(passkeysTable).where(eq(passkeysTable.userId, userId)),
  ]);
  const loginMethods = (user.hasPassword ? 1 : 0) + oauth.length + passkeys.length;
  if (loginMethods <= 1) {
    return res.status(409).json({
      error: "last_login_method",
      message: "This passkey is your only way to sign in. Set a password or connect another account before removing it.",
    });
  }
  await db.delete(passkeysTable).where(and(eq(passkeysTable.id, id), eq(passkeysTable.userId, userId)));
  if (reauth.remainingRecoveryCodeHashes) {
    await db.update(usersTable)
      .set({ twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes })
      .where(eq(usersTable.id, userId));
  }
  return res.json({ ok: true });
});
