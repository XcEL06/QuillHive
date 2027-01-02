import { Router, type Request, type Response } from "express";
import { randomBytes } from "crypto";
import { z } from "zod";
import { db } from "@workspace/db";
import { oauthAccountsTable, passkeysTable, usersTable } from "@workspace/db/schema";
import { eq, and, desc, or } from "drizzle-orm";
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
import { passkeyConfig, passkeyOriginProblem, type PasskeyConfig } from "./passkeyConfig";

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
//        session alone must not be enough: registration-options requires
//        re-authentication and the issued challenge carries that grant
//        to /register (an authenticator code must not expire mid-flow).
//        -> 201 { ok, passkey }
//   GET|POST /api/auth/passkey/authentication-options
//        POST body { username? } (email or username) lists that
//        account's credentials for non-discoverable keys; without it
//        only discoverable passkeys can sign in.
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

interface ChallengeEntry {
  challenge: string;
  expiresAt: number;
  userId?: number;
  type: "register" | "authenticate";
  /**
   * Re-authentication already proven at registration-options time.
   * The register step must not demand the same proof again: an
   * authenticator code entered before the browser passkey prompt can
   * expire while the user completes it, which made adding a passkey
   * with TOTP reauth fail. The challenge id is random, user-bound,
   * single-use and short-lived, so it carries the grant. A recovery
   * code is still only consumed when registration succeeds.
   */
  reauthGrant?: { remainingRecoveryCodeHashes?: string[] };
}

const challenges = new Map<string, ChallengeEntry>();

function newChallenge(
  userId: number | undefined,
  type: "register" | "authenticate",
  reauthGrant?: ChallengeEntry["reauthGrant"],
) {
  const now = Date.now();
  for (const [id, entry] of challenges) {
    if (entry.expiresAt <= now) challenges.delete(id);
  }
  const challenge = randomBytes(32).toString("base64url");
  const id = randomBytes(16).toString("base64url");
  challenges.set(id, { challenge, expiresAt: now + 5 * 60_000, userId, type, reauthGrant });
  return { id, challenge };
}

function config(): PasskeyConfig {
  return passkeyConfig();
}

/** Human, actionable message for a WebAuthn verification failure. */
function webAuthnFailureMessage(code: string): string {
  switch (code) {
    case "origin_mismatch":
    case "rp_id_mismatch":
    case "cross_origin":
      return "Passkeys are not set up for this site address. An admin needs to check APP_URL, PASSKEY_RP_ID and PASSKEY_ALLOWED_ORIGINS on the API service.";
    case "challenge_mismatch":
      return "That passkey attempt expired. Start again.";
    case "passkey_reregister_required":
      return "This passkey was registered before verification existed. Sign in another way, then remove and re-add it in Settings, Security.";
    case "user_not_verified":
      return "Your device did not confirm it was you. Try again and complete the fingerprint, face or PIN check.";
    case "unsupported_attestation_format":
    case "unsupported_alg":
    case "unsupported_curve":
    case "unsupported_kty":
      return "This device or security key uses a passkey format QuillHive does not support yet. Try a different device.";
    default:
      return "That passkey could not be verified. Try again.";
  }
}

function originProblemResponse(req: Request, res: Response, cfg: PasskeyConfig): boolean {
  const problem = passkeyOriginProblem(cfg, req.headers.origin);
  if (!problem) return false;
  logger.warn({ rpId: cfg.rpId }, "passkey_origin_not_configured");
  res.status(409).json({ error: "passkey_origin_not_configured", message: problem });
  return true;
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
  const cfg = config();
  if (originProblemResponse(req, res, cfg)) return;
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code, message: reauth.error });
  const existing = await db.select({ credentialId: passkeysTable.credentialId, transports: passkeysTable.transports })
    .from(passkeysTable).where(eq(passkeysTable.userId, userId));
  const { id, challenge } = newChallenge(userId, "register", {
    ...(reauth.remainingRecoveryCodeHashes
      ? { remainingRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes }
      : {}),
  });
  return res.json({
    challengeId: id,
    publicKeyOptions: {
      rp: { name: cfg.rpName, id: cfg.rpId },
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
      // Cross-device passkeys (QR code to a phone) routinely take
      // longer than 60 seconds to complete.
      timeout: 180000,
      attestation: "none",
      authenticatorSelection: {
        residentKey: "preferred",
        requireResidentKey: false,
        userVerification: cfg.requireUserVerification ? "required" : "preferred",
      },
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
  const c = challenges.get(challengeId);
  if (!c || c.type !== "register" || c.userId !== userId || c.expiresAt < Date.now()) {
    return res.status(400).json({
      error: "passkey_challenge_expired",
      message: "That passkey attempt expired. Start again.",
    });
  }
  // Re-authentication was proven when the challenge was issued and is
  // carried by the challenge grant (see ChallengeEntry). Only fall
  // back to checking a fresh proof for challenges without a grant.
  let remainingRecoveryCodeHashes = c.reauthGrant?.remainingRecoveryCodeHashes;
  if (!c.reauthGrant) {
    const reauth = verifyReauth(user, req.body ?? {});
    if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code, message: reauth.error });
    remainingRecoveryCodeHashes = reauth.remainingRecoveryCodeHashes;
  }
  challenges.delete(challengeId);
  const cfg = config();

  let verified;
  try {
    verified = verifyRegistration({
      attestationObject: Buffer.from(attestationObject, "base64url"),
      clientDataJSON: Buffer.from(clientDataJSON, "base64url"),
      challenge: c.challenge,
      rpId: cfg.rpId,
      allowedOrigins: cfg.allowedOrigins,
      allowLocalhostOrigin: cfg.allowLocalhostOrigin,
      requireUserVerification: cfg.requireUserVerification,
    });
  } catch (err) {
    if (err instanceof WebAuthnError) {
      logger.warn({ code: err.code, userId }, "passkey_registration_rejected");
      return res.status(400).json({ error: err.code, message: webAuthnFailureMessage(err.code) });
    }
    throw err;
  }

  if (credentialId && credentialId !== verified.credentialId) {
    return res.status(400).json({
      error: "credential_id_mismatch",
      message: "That passkey could not be verified. Try again.",
    });
  }

  const [existing] = await db.select().from(passkeysTable).where(eq(passkeysTable.credentialId, verified.credentialId));
  if (existing) {
    return res.status(409).json({
      error: "passkey_already_registered",
      message: existing.userId === userId
        ? "This passkey is already added to your account."
        : "This passkey is already registered to another account.",
    });
  }

  const [created] = await db.insert(passkeysTable).values({
    userId,
    credentialId: verified.credentialId,
    publicKey: verified.storedPublicKey,
    counter: verified.counter,
    transports: transports ? JSON.stringify(transports) : null,
    deviceName: deviceName ? String(deviceName).slice(0, 80) : null,
  }).returning();
  if (remainingRecoveryCodeHashes) {
    await db.update(usersTable)
      .set({ twoFactorRecoveryCodeHashes: remainingRecoveryCodeHashes })
      .where(eq(usersTable.id, userId));
  }
  return res.status(201).json({ ok: true, passkey: { id: created.id, deviceName: created.deviceName, createdAt: created.createdAt } });
});

const authenticationOptionsSchema = z.object({
  username: z.string().trim().max(254).optional(),
});

async function authenticationOptions(req: Request, res: Response, username: string | undefined) {
  const cfg = config();
  if (originProblemResponse(req, res, cfg)) return;
  // Discoverable credentials sign in with no username. When the user
  // typed their email or username first, also list their credentials
  // so non-discoverable keys (some security keys and older platform
  // authenticators) can sign in. Unknown names get the same empty
  // list, so this does not confirm whether an account exists.
  let allowCredentials: Array<{ id: string; type: "public-key"; transports?: string[] }> = [];
  const identifier = username?.trim().toLowerCase();
  if (identifier) {
    const [user] = await db.select({ id: usersTable.id }).from(usersTable)
      .where(or(eq(usersTable.username, identifier), eq(usersTable.email, identifier)));
    if (user) {
      const rows = await db.select({
        credentialId: passkeysTable.credentialId,
        transports: passkeysTable.transports,
      }).from(passkeysTable).where(eq(passkeysTable.userId, user.id));
      allowCredentials = rows.map((row) => ({
        id: row.credentialId,
        type: "public-key" as const,
        transports: row.transports ? safeParseTransports(row.transports) : undefined,
      }));
    }
  }
  const { id, challenge } = newChallenge(undefined, "authenticate");
  return res.json({
    challengeId: id,
    publicKeyOptions: {
      challenge,
      timeout: 180000,
      rpId: cfg.rpId,
      userVerification: cfg.requireUserVerification ? "required" : "preferred",
      allowCredentials,
    },
  });
}

passkeyRouter.get("/authentication-options", passkeyAuthLimit, async (req: Request, res: Response) => {
  const username = typeof req.query.username === "string" ? req.query.username : undefined;
  return authenticationOptions(req, res, username);
});

passkeyRouter.post(
  "/authentication-options",
  passkeyAuthLimit,
  validateBody(authenticationOptionsSchema),
  async (req: Request, res: Response) => authenticationOptions(req, res, req.body?.username),
);

passkeyRouter.post("/authenticate", passkeyAuthLimit, validateBody(authenticateSchema), async (req: Request, res: Response) => {
  const { challengeId, credentialId, authenticatorData, clientDataJSON, signature, userHandle } = req.body;
  const c = challenges.get(challengeId);
  if (!c || c.type !== "authenticate" || c.expiresAt < Date.now()) {
    return res.status(400).json({
      error: "passkey_challenge_expired",
      message: "That passkey attempt expired. Start again.",
    });
  }
  challenges.delete(challengeId);

  const [pk] = await db.select().from(passkeysTable).where(eq(passkeysTable.credentialId, String(credentialId)));
  if (!pk) {
    return res.status(401).json({
      error: "passkey_unknown_credential",
      message: "This passkey is not registered on QuillHive. Sign in another way, then add it in Settings, Security.",
    });
  }

  if (userHandle) {
    const handle = Buffer.from(userHandle, "base64url").toString("utf8");
    if (handle !== String(pk.userId)) {
      return res.status(401).json({
        error: "passkey_unknown_credential",
        message: "This passkey does not belong to that account.",
      });
    }
  }

  const cfg = config();
  let verified;
  try {
    verified = verifyAuthentication({
      authenticatorData: Buffer.from(authenticatorData, "base64url"),
      clientDataJSON: Buffer.from(clientDataJSON, "base64url"),
      signature: Buffer.from(signature, "base64url"),
      storedPublicKey: pk.publicKey,
      storedCounter: pk.counter ?? 0,
      challenge: c.challenge,
      rpId: cfg.rpId,
      allowedOrigins: cfg.allowedOrigins,
      allowLocalhostOrigin: cfg.allowLocalhostOrigin,
      requireUserVerification: cfg.requireUserVerification,
    });
  } catch (err) {
    if (err instanceof WebAuthnError) {
      logger.warn({ code: err.code, userId: pk.userId }, "passkey_authentication_rejected");
      const status = err.code === "passkey_reregister_required" ? 409 : 401;
      return res.status(status).json({ error: err.code, message: webAuthnFailureMessage(err.code) });
    }
    throw err;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, pk.userId));
  if (!user || user.isDeleted) {
    return res.status(401).json({
      error: "passkey_unknown_credential",
      message: "This passkey is not registered on QuillHive. Sign in another way, then add it in Settings, Security.",
    });
  }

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
  // The web client stores data.user as the signed-in account; without
  // it a successful passkey sign-in was immediately treated as signed
  // out. Match the password and 2FA login responses.
  const { getUserWithCounts } = await import("../profiles/profile.service");
  const userWithCounts = await getUserWithCounts(pk.userId, pk.userId);
  return res.json({ ok: true, userId: pk.userId, ...tokens, user: userWithCounts });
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
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code, message: reauth.error });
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
