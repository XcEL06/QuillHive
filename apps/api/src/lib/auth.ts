import { createHash, createHmac, randomBytes, timingSafeEqual, scryptSync } from "crypto";
import { db } from "@workspace/db";
import { revokedTokensTable, sessionsTable, usersTable } from "@workspace/db/schema";
import { and, eq, gt, lt } from "drizzle-orm";

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derivedKey = scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
  return `scrypt:${salt.toString("hex")}:${derivedKey.toString("hex")}`;
}

/** Returns true if the stored hash should be upgraded to scrypt. */
export function isLegacyPasswordHash(storedHash: string): boolean {
  return !storedHash.startsWith("scrypt:");
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    if (storedHash.startsWith("scrypt:")) {
      const parts = storedHash.slice("scrypt:".length).split(":");
      if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
      const salt = Buffer.from(parts[0], "hex");
      const expected = Buffer.from(parts[1], "hex");
      const actual = scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
      return timingSafeEqual(actual, expected);
    }
    // Legacy SHA-256 fallback - after verifying, caller should upgrade hash
    const [salt, hash] = storedHash.split(":");
    if (!salt || !hash) return false;
    const testHash = createHash("sha256").update(password + salt).digest("hex");
    const testBuf = Buffer.from(testHash, "hex");
    const hashBuf = Buffer.from(hash, "hex");
    if (testBuf.length !== hashBuf.length) return false;
    return timingSafeEqual(testBuf, hashBuf);
  } catch {
    return false;
  }
}

/**
 * Burn the same scrypt work as a real password check. Login calls this
 * when the account does not exist (or is deleted) so response timing
 * does not reveal whether an email is registered.
 */
const DUMMY_PASSWORD_HASH =
  "scrypt:30313233343536373839616263646566:bcd2eab71c47c4ef57943258664f93e8ecebc88ec74ae6e2b1c31224369666d7746eede1daf9a67652ac019a429f7576d2af91fca38b260265f661d7df62c388";

export function verifyPasswordAgainstDummy(password: string): void {
  verifyPassword(password, DUMMY_PASSWORD_HASH);
}

type TokenType = "access" | "refresh" | "two_factor";

type TokenPayload = {
  sub: number;
  ver?: number;
  sid?: string;
  typ: TokenType;
  iat: number;
  exp: number;
  jti: string;
};

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be set to at least 32 characters in production.");
  }
  return "quillhive-development-jwt-secret-change-before-production";
}

function base64UrlEncode(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function sign(header: string, payload: string): string {
  return createHmac("sha256", getJwtSecret()).update(`${header}.${payload}`).digest("base64url");
}

function hashJti(jti: string): string {
  return createHash("sha256").update(jti).digest("hex");
}

function createJwt(userId: number, type: TokenType, ttlSeconds: number, authVersion = 0, sessionId?: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify({
    sub: userId,
    ver: authVersion,
    ...(sessionId ? { sid: sessionId } : {}),
    typ: type,
    iat: now,
    exp: now + ttlSeconds,
    jti: randomBytes(16).toString("hex"),
  } satisfies TokenPayload));
  return `${header}.${payload}.${sign(header, payload)}`;
}

function verifyJwtSync(token: string, expectedType: TokenType): TokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expectedSignature = sign(header, payload);
  const provided = Buffer.from(signature);
  const expected = Buffer.from(expectedSignature);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TokenPayload;
    if (decoded.typ !== expectedType) return null;
    if (decoded.sid !== undefined && !/^[a-f0-9]{32}$/.test(decoded.sid)) return null;
    if (!Number.isInteger(decoded.sub) || decoded.sub <= 0) return null;
    if (!Number.isInteger(decoded.exp) || decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

/** Creates an unbound legacy token; HTTP requests require tokens from createAuthTokens. */
export function createSession(userId: number): string {
  return createJwt(userId, "access", ACCESS_TOKEN_TTL_SECONDS);
}

export async function createAuthTokens(userId: number, meta?: { userAgent?: string; ipHash?: string }) {
  const [user] = await db.select({
    authVersion: usersTable.authVersion,
    isBanned: usersTable.isBanned,
    bannedUntil: usersTable.bannedUntil,
    isDeleted: usersTable.isDeleted,
    deactivatedAt: usersTable.deactivatedAt,
    deletionScheduledAt: usersTable.deletionScheduledAt,
  }).from(usersTable).where(eq(usersTable.id, userId));
  if (!user || user.isDeleted) throw new Error("Cannot create auth tokens for a missing user");
  // Signing in is the way back: it reactivates a deactivated account
  // and cancels a pending grace-period deletion. (Deactivation and
  // deletion-scheduling revoke sessions + bump authVersion, so only a
  // fresh primary sign-in can reach this point.)
  if (user.deactivatedAt || user.deletionScheduledAt) {
    await db.update(usersTable)
      .set({ deactivatedAt: null, deletionScheduledAt: null, updatedAt: new Date() })
      .where(eq(usersTable.id, userId));
  }
  if (user.isBanned && (!user.bannedUntil || user.bannedUntil.getTime() > Date.now())) {
    throw new Error("Cannot create auth tokens for a banned user");
  }
  const refreshToken = createJwt(userId, "refresh", REFRESH_TOKEN_TTL_SECONDS, user.authVersion);

  const refreshPayload = verifyJwtSync(refreshToken, "refresh");
  if (!refreshPayload) throw new Error("Failed to create a valid refresh token");
  const tokenHash = hashJti(refreshPayload.jti);
  const expiresAt = new Date(refreshPayload.exp * 1000);
  await db.insert(sessionsTable).values({
    userId,
    tokenHash,
    userAgent: meta?.userAgent ?? null,
    ipHash: meta?.ipHash ?? null,
    expiresAt,
  }).onConflictDoNothing();
  const accessToken = createJwt(userId, "access", ACCESS_TOKEN_TTL_SECONDS, user.authVersion, refreshPayload.jti);

  return {
    token: accessToken,
    refreshToken,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    refreshExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
  };
}

export async function refreshSession(refreshToken: string, meta?: { userAgent?: string; ipHash?: string }) {
  const payload = verifyJwtSync(refreshToken, "refresh");
  if (!payload) return null;

  const [user] = await db.select({
    authVersion: usersTable.authVersion,
    isBanned: usersTable.isBanned,
    bannedUntil: usersTable.bannedUntil,
    isDeleted: usersTable.isDeleted,
  }).from(usersTable).where(eq(usersTable.id, payload.sub));
  if (!user || user.isDeleted || (payload.ver ?? 0) !== user.authVersion) return null;
  if (user.isBanned && (!user.bannedUntil || user.bannedUntil.getTime() > Date.now())) return null;

  const tokenHash = hashJti(payload.jti);
  const [session] = await db.delete(sessionsTable)
    .where(and(
      eq(sessionsTable.tokenHash, tokenHash),
      eq(sessionsTable.userId, payload.sub),
      gt(sessionsTable.expiresAt, new Date()),
    ))
    .returning({ id: sessionsTable.id });
  if (!session) return null;

  return createAuthTokens(payload.sub, meta);
}

export async function destroySession(token: string): Promise<void> {
  // Accept either token type: a refresh token identifies its session by
  // jti, an access token by its sid claim (the refresh jti it was bound
  // to). Previously an access token silently destroyed nothing, so
  // logout without a refresh token in the body left the session alive.
  const refreshPayload = verifyJwtSync(token, "refresh");
  if (refreshPayload) {
    await db.delete(sessionsTable).where(eq(sessionsTable.tokenHash, hashJti(refreshPayload.jti)));
    return;
  }
  const accessPayload = verifyJwtSync(token, "access");
  if (accessPayload?.sid) {
    await db.delete(sessionsTable).where(eq(sessionsTable.tokenHash, hashJti(accessPayload.sid)));
  }
}

export function getSessionUserId(token: string): number | null {
  return verifyJwtSync(token, "access")?.sub ?? null;
}

export function getSessionAuthVersion(token: string): number | null {
  const payload = verifyJwtSync(token, "access");
  return payload ? payload.ver ?? 0 : null;
}

export function getSessionTokenHash(token: string): string | null {
  const payload = verifyJwtSync(token, "access");
  return payload?.sid ? hashJti(payload.sid) : null;
}

export async function isSessionActive(token: string, userId: number): Promise<boolean> {
  const tokenHash = getSessionTokenHash(token);
  if (!tokenHash) return false;
  const [session] = await db.select({ id: sessionsTable.id })
    .from(sessionsTable)
    .where(and(
      eq(sessionsTable.tokenHash, tokenHash),
      eq(sessionsTable.userId, userId),
      gt(sessionsTable.expiresAt, new Date()),
    ));
  return Boolean(session);
}

export async function blacklistToken(token: string): Promise<void> {
  const payload = verifyJwtSync(token, "access");
  if (!payload) return;
  const ttl = payload.exp - Math.floor(Date.now() / 1000);
  if (ttl <= 0) return;

  const key = `bl:${hashJti(payload.jti)}`;
  await db.delete(revokedTokensTable).where(lt(revokedTokensTable.expiresAt, new Date()));
  await db.insert(revokedTokensTable).values({
    tokenHash: key,
    expiresAt: new Date(payload.exp * 1000),
  }).onConflictDoNothing();
}

export async function isTokenBlacklisted(token: string): Promise<boolean> {
  const payload = verifyJwtSync(token, "access");
  if (!payload) return false;

  const key = `bl:${hashJti(payload.jti)}`;
  try {
    const [revoked] = await db.select({ id: revokedTokensTable.id })
      .from(revokedTokensTable)
      .where(and(eq(revokedTokensTable.tokenHash, key), gt(revokedTokensTable.expiresAt, new Date())));
    return !!revoked;
  } catch {
    return true;
  }
}

// ─── Two-factor login challenge tokens ───────────────────────────────────────
// Issued after primary authentication (password / magic link / OAuth /
// passkey) when the account has TOTP 2FA enabled. A challenge token is NOT
// an access token: it carries typ "two_factor", lives 5 minutes, and can
// only be exchanged (with a valid TOTP code) at POST /api/auth/2fa/login-verify.

export const TWO_FACTOR_CHALLENGE_TTL_SECONDS = 5 * 60;

export function createTwoFactorChallengeToken(userId: number, authVersion: number): string {
  return createJwt(userId, "two_factor", TWO_FACTOR_CHALLENGE_TTL_SECONDS, authVersion);
}

export function verifyTwoFactorChallengeToken(
  token: string,
): { userId: number; authVersion: number; jti: string } | null {
  const payload = verifyJwtSync(token, "two_factor");
  if (!payload) return null;
  return { userId: payload.sub, authVersion: payload.ver ?? 0, jti: payload.jti };
}
