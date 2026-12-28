import { Router, type Request, type Response } from "express";
import { randomBytes, createHash, timingSafeEqual } from "crypto";
import { z } from "zod";
import { db } from "@workspace/db";
import { oauthAccountsTable, passkeysTable, usersTable } from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import { createAuthTokens } from "../../lib/auth";
import { logger } from "../../lib/logger";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { getUserAccountBanStatus } from "../../lib/accountRestriction";
import { rateLimit } from "../../middleware/rateLimit";
import { requireAuth } from "../../middleware/admin";
import { verifyReauth } from "../profiles/reauth";
import { validateBody } from "../../middleware/validate";
import { twoFactorChallengeBody, twoFactorRequired } from "../twofa/loginChallenge";
import { getLoginMeta } from "../security/locationIntegrity";

// OAuth (Google / GitHub) authorization-code flow with PKCE.
//
// Security properties:
//   - State + PKCE verifier live in httpOnly, SameSite=Lax cookies
//     (cookie-parser is mounted in app.ts; previously it never was, so
//     every callback failed state validation).
//   - Auth tokens are NEVER placed in redirect URLs. The callback mints
//     a one-time, 2-minute exchange code and redirects to
//     /auth/oauth-complete?code=...; the web app POSTs it to
//     /api/auth/oauth/exchange and receives tokens (or a 202 two-factor
//     challenge) in the response body.
//   - An OAuth identity is only linked to an existing account when the
//     provider asserts a verified email (Google email_verified, GitHub
//     verified email). Unverified provider emails cannot take over or
//     squat an account.

export const oauthRouter = Router();

type Provider = "google" | "github";

interface ProviderConfig {
  clientId?: string;
  clientSecret?: string;
  authUrl: string;
  tokenUrl: string;
  userInfoUrl?: string;
  scope: string;
}

function configFor(p: Provider): ProviderConfig {
  if (p === "github") {
    return {
      clientId: process.env.GITHUB_CLIENT_ID,
      clientSecret: process.env.GITHUB_CLIENT_SECRET,
      authUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      userInfoUrl: "https://api.github.com/user",
      scope: "read:user user:email",
    };
  }
  return {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    userInfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
  };
}

function callbackUrl(req: Request, provider: Provider): string {
  const baseUrl = (process.env.API_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
  return `${baseUrl}/api/auth/oauth/${provider}/callback`;
}

function frontendUrl(): string {
  return (process.env.APP_URL
    ?? process.env.FRONTEND_URL
    ?? process.env.PUBLIC_APP_URL
    ?? "http://localhost:5173").replace(/\/+$/, "");
}

const KNOWN_PROVIDERS: Provider[] = ["google", "github"];

function providerFlag(provider: Provider): string {
  return provider === "google" ? "google_oauth_enabled" : "github_oauth_enabled";
}

function redirectLoginError(res: Response, error: string, provider?: Provider, extra?: Record<string, string>) {
  const target = new URL("/login", frontendUrl());
  target.searchParams.set("error", error);
  if (provider) target.searchParams.set("provider", provider);
  for (const [key, value] of Object.entries(extra ?? {})) target.searchParams.set(key, value);
  return res.redirect(target.toString());
}

const oauthLimit = rateLimit({ windowMs: 15 * 60_000, max: 60, prefix: "oauth" });
const oauthExchangeLimit = rateLimit({ windowMs: 15 * 60_000, max: 30, prefix: "oauth-exchange" });

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge: 10 * 60_000,
    path: "/api/auth/oauth",
  };
}

// ─── Connected accounts (Settings) ─────────────────────────────────────────
// Link intents bind an OAuth round-trip to the signed-in account that
// started it (keyed by the state hash, 10-minute expiry, single-use),
// so a provider identity with a different email can be linked safely
// and a forged callback cannot attach it to someone else.
const linkIntents = new Map<string, { userId: number; provider: Provider; expiresAt: number }>();

function providerAuthUrl(req: Request, provider: Provider, state: string, codeChallenge: string): string {
  const cfg = configFor(provider);
  const params = new URLSearchParams({
    client_id: cfg.clientId!,
    redirect_uri: callbackUrl(req, provider),
    response_type: "code",
    scope: cfg.scope,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  if (provider === "github") params.set("allow_signup", "true");
  return `${cfg.authUrl}?${params.toString()}`;
}

async function loginMethodCount(userId: number, hasPassword: boolean): Promise<number> {
  const [oauth, passkeys] = await Promise.all([
    db.select({ id: oauthAccountsTable.id }).from(oauthAccountsTable).where(eq(oauthAccountsTable.userId, userId)),
    db.select({ id: passkeysTable.id }).from(passkeysTable).where(eq(passkeysTable.userId, userId)),
  ]);
  return (hasPassword ? 1 : 0) + oauth.length + passkeys.length;
}

oauthRouter.get("/accounts", requireAuth, async (req: any, res: Response) => {
  const userId = req.currentUser.id as number;
  const [user] = await db.select({
    hasPassword: usersTable.hasPassword,
    email: usersTable.email,
    emailVerified: usersTable.emailVerified,
  }).from(usersTable).where(eq(usersTable.id, userId));
  const accounts = await db.select({
    id: oauthAccountsTable.id,
    provider: oauthAccountsTable.provider,
    email: oauthAccountsTable.email,
    createdAt: oauthAccountsTable.createdAt,
  }).from(oauthAccountsTable).where(eq(oauthAccountsTable.userId, userId));
  const passkeys = await db.select({ id: passkeysTable.id })
    .from(passkeysTable).where(eq(passkeysTable.userId, userId));
  const providers = await Promise.all(KNOWN_PROVIDERS.map(async (provider) => {
    const cfg = configFor(provider);
    const account = accounts.find((row) => row.provider === provider) ?? null;
    return {
      provider,
      enabled: await isFeatureEnabled(providerFlag(provider)),
      configured: Boolean(cfg.clientId && cfg.clientSecret),
      connected: Boolean(account),
      email: account?.email ?? null,
      connectedAt: account?.createdAt ?? null,
    };
  }));
  return res.json({
    providers,
    hasPassword: user?.hasPassword ?? true,
    email: user?.email ?? null,
    emailVerified: user?.emailVerified ?? false,
    passkeyCount: passkeys.length,
    loginMethodCount: await loginMethodCount(userId, user?.hasPassword ?? true),
  });
});

// Start linking: returns the provider URL for the browser to navigate
// to (the start itself is an authenticated fetch, so re-authentication
// can be checked before the round-trip begins).
oauthRouter.post("/:provider/link-start", oauthLimit, requireAuth, async (req: any, res: Response) => {
  const provider = req.params.provider as Provider;
  if (!KNOWN_PROVIDERS.includes(provider)) return res.status(404).json({ error: "Unknown provider" });
  if (!(await isFeatureEnabled(providerFlag(provider)))) {
    return res.status(403).json({ error: "provider_disabled", message: "This sign-in provider is currently disabled." });
  }
  const cfg = configFor(provider);
  if (!cfg.clientId || !cfg.clientSecret) {
    return res.status(503).json({ error: "provider_not_configured", message: "This sign-in provider is not configured." });
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  if (reauth.remainingRecoveryCodeHashes) {
    await db.update(usersTable)
      .set({ twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes })
      .where(eq(usersTable.id, user.id));
  }
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const now = Date.now();
  for (const [hash, intent] of linkIntents) {
    if (intent.expiresAt <= now) linkIntents.delete(hash);
  }
  linkIntents.set(createHash("sha256").update(state).digest("hex"), {
    userId: req.currentUser.id,
    provider,
    expiresAt: now + 10 * 60_000,
  });
  res.cookie(`oauth_state_${provider}`, state, cookieOptions());
  res.cookie(`oauth_pkce_${provider}`, codeVerifier, cookieOptions());
  return res.json({ url: providerAuthUrl(req, provider, state, codeChallenge) });
});

oauthRouter.delete("/:provider", oauthLimit, requireAuth, async (req: any, res: Response) => {
  const provider = req.params.provider as Provider;
  if (!KNOWN_PROVIDERS.includes(provider)) return res.status(404).json({ error: "Unknown provider" });
  const userId = req.currentUser.id as number;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  const [account] = await db.select().from(oauthAccountsTable)
    .where(and(eq(oauthAccountsTable.userId, userId), eq(oauthAccountsTable.provider, provider)));
  if (!account) return res.status(404).json({ error: "not_connected", message: "That account is not connected." });
  // Never strand the account: unlinking the last login method would
  // lock the owner out (magic-link sign-in is flag-gated off by
  // default, so it does not count as a fallback here).
  if (await loginMethodCount(userId, user.hasPassword) <= 1) {
    return res.status(409).json({
      error: "last_login_method",
      message: "This is your only way to sign in. Set a password or add a passkey before unlinking it.",
    });
  }
  await db.delete(oauthAccountsTable).where(eq(oauthAccountsTable.id, account.id));
  if (reauth.remainingRecoveryCodeHashes) {
    await db.update(usersTable)
      .set({ twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes })
      .where(eq(usersTable.id, userId));
  }
  return res.json({ ok: true, provider, connected: false });
});

oauthRouter.get("/:provider/start", oauthLimit, async (req, res: Response) => {
  const provider = req.params.provider as Provider;
  if (!KNOWN_PROVIDERS.includes(provider)) return res.status(404).send("Unknown provider");
  if (!(await isFeatureEnabled(providerFlag(provider)))) return redirectLoginError(res, "provider_disabled", provider);
  const cfg = configFor(provider);
  if (!cfg.clientId || !cfg.clientSecret) {
    return redirectLoginError(res, "provider_not_configured", provider);
  }
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  res.cookie(`oauth_state_${provider}`, state, cookieOptions());
  res.cookie(`oauth_pkce_${provider}`, codeVerifier, cookieOptions());
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: callbackUrl(req, provider),
    response_type: "code",
    scope: cfg.scope,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  if (provider === "github") params.set("allow_signup", "true");
  return res.redirect(`${cfg.authUrl}?${params.toString()}`);
});

// ─── One-time exchange codes ─────────────────────────────────────────────────
// In-memory (single-instance assumption, same as the 2FA attempt
// registry): codes are hashed at rest, expire in 2 minutes, single-use.

const exchangeCodes = new Map<string, { userId: number; expiresAt: number }>();

function mintExchangeCode(userId: number): string {
  const now = Date.now();
  for (const [hash, entry] of exchangeCodes) {
    if (entry.expiresAt <= now) exchangeCodes.delete(hash);
  }
  const code = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(code).digest("hex");
  exchangeCodes.set(hash, { userId, expiresAt: now + 2 * 60_000 });
  return code;
}

function consumeExchangeCode(code: string): number | null {
  const hash = createHash("sha256").update(code).digest("hex");
  const entry = exchangeCodes.get(hash);
  if (!entry) return null;
  exchangeCodes.delete(hash);
  if (entry.expiresAt <= Date.now()) return null;
  return entry.userId;
}

oauthRouter.post(
  "/exchange",
  oauthExchangeLimit,
  validateBody(z.object({ code: z.string().min(20).max(256) })),
  async (req, res: Response) => {
    const userId = consumeExchangeCode(req.body.code);
    if (!userId) return res.status(401).json({ error: "Invalid or expired code. Sign in again." });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    if (!user || user.isDeleted) return res.status(401).json({ error: "Invalid or expired code. Sign in again." });
    const banStatus = await getUserAccountBanStatus(userId);
    if (banStatus?.kind === "temporary" || banStatus?.kind === "permanent") {
      return res.status(403).json({ error: banStatus.kind === "temporary" ? "temporarily_restricted" : "account_banned" });
    }
    if (twoFactorRequired(user)) {
      return res.status(202).json(twoFactorChallengeBody(user));
    }
    const tokens = await createAuthTokens(userId, { userAgent: (req.headers["user-agent"] || "").slice(0, 200) });
    const { getUserWithCounts } = await import("../profiles/profile.service");
    const userWithCounts = await getUserWithCounts(userId, userId);
    return res.json({ ...tokens, user: userWithCounts });
  },
);

// ─── Provider callbacks ──────────────────────────────────────────────────────

interface ProviderIdentity {
  providerAccountId: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarUrl: string | null;
  suggestedUsername: string;
}

async function fetchGithubIdentity(accessToken: string): Promise<ProviderIdentity | null> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "User-Agent": "QuillHive/1.0",
    Accept: "application/vnd.github.v3+json",
  };
  const profile = await fetch("https://api.github.com/user", {
    headers,
    signal: AbortSignal.timeout(10_000),
  }).then((r) => (r.ok ? r.json() : null)) as {
    id: number; login: string; name?: string; avatar_url?: string;
  } | null;
  if (!profile?.id) return null;

  // Only verified emails may link/create accounts. The public profile
  // email is not proof of ownership, so it is never used directly.
  const emailList = await fetch("https://api.github.com/user/emails", {
    headers,
    signal: AbortSignal.timeout(10_000),
  }).then((r) => (r.ok ? r.json() : [])) as Array<{ email: string; primary: boolean; verified: boolean }>;
  const verifiedEmail = Array.isArray(emailList)
    ? emailList.find((e) => e.primary && e.verified)?.email ?? emailList.find((e) => e.verified)?.email ?? null
    : null;

  return {
    providerAccountId: String(profile.id),
    email: verifiedEmail?.toLowerCase() ?? null,
    emailVerified: Boolean(verifiedEmail),
    displayName: profile.name || profile.login,
    avatarUrl: profile.avatar_url ?? null,
    suggestedUsername: profile.login.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 28),
  };
}

async function fetchGoogleIdentity(accessToken: string): Promise<ProviderIdentity | null> {
  const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  }).then((r) => (r.ok ? r.json() : null)) as {
    email?: string; email_verified?: boolean; sub?: string; name?: string; picture?: string;
  } | null;
  if (!info?.sub) return null;
  const email = info.email?.toLowerCase() ?? null;
  return {
    providerAccountId: info.sub,
    email,
    emailVerified: info.email_verified === true && Boolean(email),
    displayName: info.name || (email ? email.split("@")[0]! : "QuillHive member"),
    avatarUrl: info.picture ?? null,
    suggestedUsername: email ? email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 28) : "",
  };
}

async function resolveOAuthUser(
  provider: Provider,
  identity: ProviderIdentity,
  res: Response,
  signupCountry: string | null = null,
): Promise<number | null> {
  const [link] = await db.select().from(oauthAccountsTable)
    .where(and(eq(oauthAccountsTable.provider, provider), eq(oauthAccountsTable.providerAccountId, identity.providerAccountId)));
  if (link) {
    const [linkedUser] = await db.select({ id: usersTable.id, isDeleted: usersTable.isDeleted })
      .from(usersTable).where(eq(usersTable.id, link.userId));
    if (!linkedUser || linkedUser.isDeleted) {
      redirectLoginError(res, "oauth_failed", provider);
      return null;
    }
    return link.userId;
  }

  // New link: a verified provider email is mandatory. Without it an
  // attacker could register a provider account with a victim's email
  // and be linked straight into the victim's QuillHive account.
  if (!identity.email || !identity.emailVerified) {
    redirectLoginError(res, "email_not_verified", provider);
    return null;
  }

  let [user] = await db.select().from(usersTable).where(eq(usersTable.email, identity.email));
  if (user?.isDeleted) {
    redirectLoginError(res, "oauth_failed", provider);
    return null;
  }
  if (!user) {
    if (!(await isFeatureEnabled("registration_open"))) {
      redirectLoginError(res, "registration_closed", provider);
      return null;
    }
    let baseUsername = identity.suggestedUsername || `user_${randomBytes(4).toString("hex")}`;
    if (baseUsername.length < 3) baseUsername = `user_${randomBytes(4).toString("hex")}`;
    let username = baseUsername;
    let suffix = 1;
    for (;;) {
      const [existing] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.username, username));
      if (!existing) break;
      username = `${baseUsername}${suffix}`;
      suffix += 1;
    }
    [user] = await db.insert(usersTable).values({
      username,
      email: identity.email,
      passwordHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
      hasPassword: false,
      displayName: identity.displayName,
      avatarUrl: identity.avatarUrl,
      emailVerified: true,
      signupCountry,
      lastKnownCountry: signupCountry,
    }).returning();
  }

  await db.insert(oauthAccountsTable).values({
    userId: user.id,
    provider,
    providerAccountId: identity.providerAccountId,
    email: identity.email,
    isPrimary: true,
  });
  return user.id;
}

async function handleCallback(req: Request, res: Response, provider: string) {
  if (!KNOWN_PROVIDERS.includes(provider as Provider)) return res.status(404).send("Unknown provider");
  const providerKey = provider as Provider;
  if (!(await isFeatureEnabled(providerFlag(providerKey)))) {
    return redirectLoginError(res, "provider_disabled", providerKey);
  }
  const cfg = configFor(providerKey);
  if (!cfg.clientId || !cfg.clientSecret) {
    return redirectLoginError(res, "provider_not_configured", providerKey);
  }

  const clearCookies = () => {
    res.clearCookie(`oauth_state_${providerKey}`, { path: "/api/auth/oauth" });
    res.clearCookie(`oauth_pkce_${providerKey}`, { path: "/api/auth/oauth" });
  };

  if (req.query.error) {
    clearCookies();
    return redirectLoginError(res, "oauth_cancelled", providerKey);
  }

  const code = String((req.query.code ?? req.body?.code) || "");
  const state = String((req.query.state ?? req.body?.state) || "");
  const cookieState = req.cookies?.[`oauth_state_${providerKey}`] as string | undefined;
  const codeVerifier = req.cookies?.[`oauth_pkce_${providerKey}`] as string | undefined;
  clearCookies();

  const stateMatches = Boolean(
    code && state && cookieState && codeVerifier
    && state.length === cookieState.length
    && timingSafeEqual(Buffer.from(state), Buffer.from(cookieState)),
  );
  if (!stateMatches) return res.status(400).send("Invalid state");

  try {
    const tokenBody = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: callbackUrl(req, providerKey),
      grant_type: "authorization_code",
      code_verifier: codeVerifier!,
    });
    const tokenRes = await fetch(cfg.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "QuillHive/1.0",
      },
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const tokenData = await tokenRes.json().catch(() => ({})) as { access_token?: string };
    if (!tokenRes.ok || !tokenData.access_token) {
      return redirectLoginError(res, "oauth_failed", providerKey);
    }

    const identity = providerKey === "github"
      ? await fetchGithubIdentity(tokenData.access_token)
      : await fetchGoogleIdentity(tokenData.access_token);
    if (!identity) return redirectLoginError(res, "oauth_failed", providerKey);

    const intentHash = createHash("sha256").update(state).digest("hex");
    const intent = linkIntents.get(intentHash);
    if (intent) {
      linkIntents.delete(intentHash);
      const settingsUrl = new URL("/settings", frontendUrl());
      settingsUrl.hash = "connectedApps";
      if (intent.provider !== providerKey || intent.expiresAt <= Date.now()) {
        settingsUrl.searchParams.set("connect_error", "expired");
        return res.redirect(settingsUrl.toString());
      }
      const [existing] = await db.select().from(oauthAccountsTable)
        .where(and(
          eq(oauthAccountsTable.provider, providerKey),
          eq(oauthAccountsTable.providerAccountId, identity.providerAccountId),
        ));
      if (existing && existing.userId !== intent.userId) {
        settingsUrl.searchParams.set("connect_error", "already_linked");
        return res.redirect(settingsUrl.toString());
      }
      if (!existing) {
        await db.insert(oauthAccountsTable).values({
          userId: intent.userId,
          provider: providerKey,
          providerAccountId: identity.providerAccountId,
          email: identity.email,
          isPrimary: false,
        });
      }
      settingsUrl.searchParams.set("connected", providerKey);
      return res.redirect(settingsUrl.toString());
    }

    const userId = await resolveOAuthUser(providerKey, identity, res, getLoginMeta(req).country);
    if (userId === null) return; // resolveOAuthUser already redirected.

    const banStatus = await getUserAccountBanStatus(userId);
    if (banStatus?.kind === "temporary" || banStatus?.kind === "permanent") {
      return redirectLoginError(
        res,
        banStatus.kind === "temporary" ? "temporarily_restricted" : "account_banned",
        providerKey,
        banStatus.kind === "temporary" ? { until: banStatus.until.toISOString() } : undefined,
      );
    }

    const exchangeCode = mintExchangeCode(userId);
    const target = new URL("/auth/oauth-complete", frontendUrl());
    target.searchParams.set("code", exchangeCode);
    return res.redirect(target.toString());
  } catch (error) {
    logger.error({ err: error, provider: providerKey }, "OAuth callback error");
    return redirectLoginError(res, "oauth_error", providerKey);
  }
}

oauthRouter.get("/:provider/callback", oauthLimit, (req, res) => handleCallback(req, res, String(req.params.provider)));
oauthRouter.post("/:provider/callback", oauthLimit, (req, res) => handleCallback(req, res, String(req.params.provider)));
