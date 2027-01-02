import { Request, Response } from "express";
import { createHash } from "crypto";
import { db } from "@workspace/db";
import { usersTable, followsTable, postsTable, commentsTable, likesTable, postTopicsTable, userTrustScoresTable, workHistoryTable, educationHistoryTable, savedPostsTable, profileViewsTable, creatorAvailabilityTable, opportunityApplicationsTable, jobsTable, seriesTable, chainsTable, cvProfilesTable, skillEndorsementsTable } from "@workspace/db/schema";
import { eq, and, sql, ilike, desc, or, inArray, notInArray } from "drizzle-orm";
import {
  hashPassword,
  verifyPassword,
  verifyPasswordAgainstDummy,
  isLegacyPasswordHash,
  createAuthTokens,
  refreshSession,
  getSessionUserId,
  destroySession,
  blacklistToken,
} from "../../lib/auth";
import { attachTrustBadges } from "../trust/trustVisibility";
import {
  getUserWithCounts,
  getUsersWithCounts,
  invalidateUserCache,
  enrichPosts,
  getCreatorProfile,
  upsertCreatorProfile,
  syncCreatorAvailability,
} from "./profile.service";
import {
  checkEmail,
  createEmailVerification,
  logBlockedEmailAttempt,
  verifyEmailToken,
  getPublicAppUrl,
} from "../email/email.service";
import { acceptLoginIntegrity, recordLoginIntegrity, getLoginMeta } from "../security/locationIntegrity";
import { createLoginEmailChallenge, verifyLoginEmailChallenge } from "./loginEmailChallenge.service";
import { emitEvent, maskIp } from "../../lib/events";
import { exposeDevTokens } from "../../lib/devTokens";
import { recordSignup } from "../../lib/alertEngine";
import { visiblePostExpiryCondition } from "../posts/postExpiry";
import { notArchivedGroupCondition, postVisibilityCondition } from "../posts/postVisibility";
import { consumeInvite } from "../invites/invites.routes";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { sendEmail } from "../email/email.service";
import { welcomeEmailHtml, welcomeEmailText } from "../email/email.templates";
import { getRedis } from "../../lib/redis";
import { deleteCachePattern } from "../../lib/cache";
import { getAccountBanStatus, temporaryRestrictionResponse } from "../../lib/accountRestriction";
import { canViewProfile } from "./profileAccess.service";
import { getUserAchievements } from "../achievements/achievement.service";
import { getPortfolioItems } from "../gallery/gallery.service";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { twoFactorChallengeBody, twoFactorRequired } from "../twofa/loginChallenge";
import { getClientIp } from "../../lib/clientIp";
import { assembleCv } from "./cv.logic";
import { peopleDiscoveryCondition, severFollowsBetween, shapeDiscoveredPerson } from "./peopleDiscovery";
import { getMutualBlockSet, isBlockedBetween } from "../safety/blocks.service";
import { listSavedPosts } from "../posts/savedPosts";
import { likeContainsPattern, escapeLike } from "../../lib/likeEscape";
import {
  clearLoginFailures,
  isLoginLockedOut,
  recordLoginFailure,
  LOGIN_FAILURE_LIMIT,
} from "../../lib/loginLockout";
import {
  isUniqueViolation,
  REGISTER_CONFLICT,
  sanitizeOnboardingList,
  turnstileRequired,
  ONBOARDING_CAPS,
} from "./authGuards";

function getViewerId(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

// ─── Reserved usernames ───────────────────────────────────────────────────────

const RESERVED_USERNAMES = new Set([
  // Platform identity
  "quillhive","quill","hive","qh","quillhiveapp","quillhiveteam","quillhiveofficial","quillhivehq",
  // Owner reserved
  "xcel","xcel06","xcell",
  // Platform roles
  "admin","administrator","superadmin","super_admin","moderator","mod","staff","team","official",
  "support","help","helpdesk","contact","security","abuse","trust","safety",
  "legal","privacy","dmca","appeals","billing","payments","finance",
  "press","media","news","blog","careers","jobs","hiring","partner","partners","business",
  "ambassador","creator",
  // Technical routes
  "api","www","app","mail","smtp","ftp","dev","staging","beta","alpha","test",
  "demo","example","sandbox","preview","localhost","root","system","platform",
  "null","undefined","true","false","none","anonymous","deleted","ghost","unknown",
  // Platform feature routes
  "write","post","spark","motion","studio","explore","discover","trending","featured",
  "home","feed","timeline","dashboard","analytics","promotions","boost",
  "workspace","library","collections","groups","community","circles",
  "notifications","alerts","messages","settings","profile","account","onboarding",
  "invite","referral","affiliates","about","terms","privacy","cookie",
  "sitemap","robots","favicon","login","logout","signup","register",
  "auth","oauth","callback","verify","search","tags","topics","hashtag",
  "chains","series","highlights","saved","bookmarks","drafts","scheduled","published",
  "pro","premium","plus","enterprise","free","trial","upgrade","downgrade",
  "everyone","all","me","you","we","us","god","real","original",
  "verified","certified","trusted","no-reply","noreply","donotreply",
]);

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "10minutemail.com",
  "guerrillamail.com",
  "tempmail.com",
  "throwawaymail.com",
  "yopmail.com",
  "temp-mail.org",
  "fakeinbox.com",
  "trashmail.com",
  "getnada.com",
  "sharklasers.com",
  "dispostable.com",
]);

// ─── Auth ────────────────────────────────────────────────────────────────────

export const register = async (req: Request, res: Response) => {
  const { username, email, password, displayName } = req.body;
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  const refRaw = (req.body?.ref ?? req.query?.ref ?? "") as string;
  const inviteCodeRaw = (req.body?.inviteCode ?? req.query?.invite ?? "") as string;
  const referralSource = typeof refRaw === "string" ? refRaw.slice(0, 80) : null;
  const inviteCode = typeof inviteCodeRaw === "string" ? inviteCodeRaw.slice(0, 32) : "";
  if (!username || !email || !password || !displayName) {
    return res.status(400).json({ error: "All fields are required" });
  }
  const emailDomain = normalizedEmail.split("@")[1];
  if (emailDomain && DISPOSABLE_DOMAINS.has(emailDomain)) {
    return res.status(400).json({
      error: "Please use a permanent email address to register.",
    });
  }
  if (!(await isFeatureEnabled("registration_open"))) {
    return res.status(403).json({ error: "registration_closed", message: "New account registration is currently closed." });
  }
  // When Turnstile is configured in production it is mandatory:
  // omitting the token must not bypass bot verification (scripted
  // signups simply left the field out). A deployment that has not
  // configured the secret is unaffected.
  if (turnstileRequired()) {
    const token = (req.body as any).turnstileToken;
    if (typeof token !== "string" || !token) {
      return res.status(400).json({ error: "Bot verification is required. Please complete the verification and try again." });
    }
    try {
      const verifyRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        signal: AbortSignal.timeout(5_000),
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: process.env.TURNSTILE_SECRET_KEY,
          response: token,
          remoteip: req.ip,
        }),
      });
      const { success } = await verifyRes.json() as { success: boolean };
      if (!success) {
        return res.status(400).json({ error: "Bot verification failed. Please try again." });
      }
    } catch {
      // If Turnstile verification is unavailable, allow registration rather
      // than turning a third-party outage into an auth outage.
    }
  }
  if (RESERVED_USERNAMES.has(username.toLowerCase())) {
    return res.status(400).json({ error: "This username is reserved and cannot be registered." });
  }
  const emailCheck = checkEmail(email);
  if (!emailCheck.allowed) {
    await logBlockedEmailAttempt(email, emailCheck, req);
    return res.status(400).json({ error: emailCheck.reason || "Email is not allowed.", emailCheck });
  }
  // Enumeration-safe: email and username collisions return the exact
  // same generic conflict, so the endpoint cannot be used to probe
  // which emails hold accounts.
  const existing = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.email, normalizedEmail));
  if (existing.length > 0) return res.status(REGISTER_CONFLICT.status).json(REGISTER_CONFLICT.body);

  const existingUsername = await db.select({ id: usersTable.id }).from(usersTable)
    .where(sql`lower(${usersTable.username}) = lower(${username})`);
  if (existingUsername.length > 0) return res.status(REGISTER_CONFLICT.status).json(REGISTER_CONFLICT.body);

  const passwordHash = hashPassword(password);
  const loginMeta = getLoginMeta(req);
  const signupIpHash = createHash("sha256")
    .update((req.ip ?? "") + (process.env.JWT_SECRET ?? ""))
    .digest("hex");
  let user;
  try {
    [user] = await db.insert(usersTable).values({
      username,
      email: emailCheck.email,
      passwordHash,
      displayName,
      emailVerified: false,
      signupIpHash,
      signupCountry: loginMeta.country,
      signupUserAgent: req.headers["user-agent"] ?? null,
      lastKnownIPHash: loginMeta.ipHash,
      lastKnownCountry: loginMeta.country,
      lastKnownTimezone: loginMeta.timezone,
      locationIntegrityStatus: "normal",
      referralSource: referralSource || null,
    }).returning();
  } catch (error) {
    // Lost a concurrent-registration race on the email/username unique
    // index: same clean generic conflict, not a 500.
    if (isUniqueViolation(error)) {
      return res.status(REGISTER_CONFLICT.status).json(REGISTER_CONFLICT.body);
    }
    throw error;
  }

  // Consume invite code (optional) and link referredBy
  let inviteApplied = !inviteCode;
  if (inviteCode) {
    try {
      const inviterId = await consumeInvite(inviteCode, user.id);
      if (inviterId) {
        await db.update(usersTable).set({ referredBy: inviterId }).where(eq(usersTable.id, user.id));
        inviteApplied = true;
      }
    } catch {
      // never block registration on invite issues
    }
  }

  // Owner intelligence: signup signal
  recordSignup();
  emitEvent({
    type: "USER_EVENT",
    severity: "low",
    message: `New user signup: ${user.username}`,
    metadata: {
      type: "signup",
      userId: user.id,
      username: user.username,
      ipMasked: maskIp(getClientIp(req)),
      country: loginMeta.country,
      source: referralSource || undefined,
    },
  });

  const verificationToken = await createEmailVerification(user.id);

  // Send welcome email (fire-and-forget - never block registration)
  const appUrl = getPublicAppUrl();
  const verificationUrl = `${appUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;
  const emailResult = await sendEmail({
    to: emailCheck.email,
    subject: `Welcome to QuillHive, ${displayName}!`,
    html: welcomeEmailHtml({ displayName, username, appUrl, verificationUrl }),
    text: welcomeEmailText({ displayName, username, appUrl, verificationUrl }),
  });

  const userWithCounts = await getUserWithCounts(user.id, null);
  return res.status(201).json({
    verificationRequired: true,
    message: "Account created. Please verify your email to activate sign in.",
    emailSent: emailResult.ok,
    emailError: emailResult.ok ? undefined : emailResult.error,
    verificationToken: exposeDevTokens() ? verificationToken : undefined,
    verificationUrl: exposeDevTokens() ? verificationUrl : undefined,
    inviteApplied,
    user: userWithCounts,
  });
};

const loginFailureLockoutMessage = 'Too many failed login attempts for this account. Please wait a few minutes and try again, or use "Forgot password" to reset it.';

export const login = async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: "Email and password are required" });
  const rawIp = getClientIp(req);
  const normalizedEmail = String(email).trim().toLowerCase();

  // Real server-side lockout (Redis-backed when configured), checked
  // BEFORE password verification so guessing actually stops at the
  // limit, including a correct guess after it. The response is the
  // same whether or not the account exists.
  if (await isLoginLockedOut(rawIp, normalizedEmail)) {
    return res.status(429).json({ error: loginFailureLockoutMessage });
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail));
  if (!user || user.isDeleted) {
    // Burn the same scrypt work as a real check so timing does not
    // reveal whether the email is registered.
    verifyPasswordAgainstDummy(password);
    const fails = await recordLoginFailure(rawIp, normalizedEmail);
    if (fails >= LOGIN_FAILURE_LIMIT) {
      emitEvent({
        type: "SECURITY_ALERT",
        severity: "high",
        message: `Repeated failed logins for account (${fails} attempts in 10m)`,
        metadata: { ipMasked: maskIp(rawIp), email: normalizedEmail, count: fails, reason: "user_not_found" },
      });
      return res.status(429).json({ error: loginFailureLockoutMessage });
    }
    return res.status(401).json({ error: "Invalid credentials" });
  }
  if (!verifyPassword(password, user.passwordHash)) {
    const fails = await recordLoginFailure(rawIp, normalizedEmail);
    if (fails >= LOGIN_FAILURE_LIMIT) {
      emitEvent({
        type: "SECURITY_ALERT",
        severity: "high",
        message: `Repeated failed logins for account (${fails} attempts in 10m)`,
        metadata: { ipMasked: maskIp(rawIp), email: normalizedEmail, count: fails, reason: "bad_password", userId: user.id },
      });
      return res.status(429).json({ error: loginFailureLockoutMessage });
    }
    return res.status(401).json({ error: "Invalid credentials" });
  }
  const banStatus = getAccountBanStatus(user.isBanned, user.bannedUntil, user.banReason);
  if (banStatus.kind === "temporary") {
    return res.status(403).json(temporaryRestrictionResponse(banStatus.until, banStatus.reason));
  }
  if (banStatus.kind === "permanent") {
    return res.status(403).json({ error: "Account banned", reason: banStatus.reason });
  }
  if (banStatus.kind === "expired") {
    await db.update(usersTable).set({
      isBanned: false,
      bannedAt: null,
      bannedUntil: null,
      banReason: null,
      updatedAt: new Date(),
    }).where(eq(usersTable.id, user.id));
    user.isBanned = false;
    user.bannedAt = null;
    user.bannedUntil = null;
    user.banReason = null;
  }
  await clearLoginFailures(rawIp, normalizedEmail);
  // Auto-upgrade weak SHA-256 hashes to scrypt on successful login
  if (isLegacyPasswordHash(user.passwordHash)) {
    void db.update(usersTable).set({ passwordHash: hashPassword(password) }).where(eq(usersTable.id, user.id));
  }
  if (!user.emailVerified) return res.status(403).json({ error: "Please verify your email before signing in." });

  const loginIntegrity = await recordLoginIntegrity(user.id, req, { deferReviewBaseline: true });
  if (loginIntegrity.integrityStatus === "unknown") {
    return res.status(503).json({ error: "Sign-in security checks are temporarily unavailable. Please try again." });
  }
  if (loginIntegrity.integrityStatus === "review") {
    let challenge;
    try {
      challenge = await createLoginEmailChallenge({
        userId: user.id,
        authVersion: user.authVersion,
        email: user.email,
        metadata: loginIntegrity,
      });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("We could not send a verification code")) {
        return res.status(503).json({ error: error.message });
      }
      throw error;
    }
    return res.status(202).json({
      requiresEmailCode: true,
      ...challenge,
      message: "We sent a sign-in code to your email. Enter it to finish signing in.",
    });
  }

  if (twoFactorRequired(user)) {
    return res.status(202).json(twoFactorChallengeBody(user));
  }

  const authTokens = await createAuthTokens(user.id, { userAgent: loginIntegrity.userAgent, ipHash: loginIntegrity.ipHash });
  const userWithCounts = await getUserWithCounts(user.id, null);
  emitEvent({
    type: "USER_EVENT",
    severity: "low",
    message: `User login: ${user.username}`,
    metadata: {
      type: "login",
      userId: user.id,
      username: user.username,
      country: loginIntegrity.country || user.lastKnownCountry || undefined,
      source: "login",
    },
  });
  return res.json({ ...authTokens, user: userWithCounts, loginIntegrity: { status: loginIntegrity.integrityStatus, riskScore: loginIntegrity.riskScore } });
};

export const verifyLoginEmailCode = async (req: Request, res: Response) => {
  const challenge = await verifyLoginEmailChallenge(Number(req.body.challengeId), String(req.body.code));
  if (!challenge) return res.status(400).json({ error: "The sign-in code is invalid, expired, or has reached its attempt limit. Sign in again to request a new code." });

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, challenge.userId));
  if (user && user.isBanned) {
    const banStatus = getAccountBanStatus(user.isBanned, user.bannedUntil, user.banReason);
    if (banStatus.kind === "temporary") {
      return res.status(403).json(temporaryRestrictionResponse(banStatus.until, banStatus.reason));
    }
    if (banStatus.kind === "expired") {
      await db.update(usersTable).set({
        isBanned: false,
        bannedAt: null,
        bannedUntil: null,
        banReason: null,
        updatedAt: new Date(),
      }).where(eq(usersTable.id, user.id));
      user.isBanned = false;
      user.bannedAt = null;
      user.bannedUntil = null;
      user.banReason = null;
    }
  }
  if (!user || !user.emailVerified || user.isDeleted || user.isBanned || user.authVersion !== challenge.authVersion) {
    return res.status(401).json({ error: "This sign-in request is no longer valid. Please sign in again." });
  }

  await acceptLoginIntegrity(user.id, challenge);
  if (twoFactorRequired(user)) {
    return res.status(202).json(twoFactorChallengeBody(user));
  }
  const authTokens = await createAuthTokens(user.id, { userAgent: challenge.userAgent ?? undefined, ipHash: challenge.ipHash });
  const userWithCounts = await getUserWithCounts(user.id, null);
  emitEvent({
    type: "USER_EVENT",
    severity: "low",
    message: `User login: ${user.username}`,
    metadata: { type: "login", userId: user.id, username: user.username, country: challenge.country || undefined, source: "email_code" },
  });
  return res.json({ ...authTokens, user: userWithCounts, loginIntegrity: { status: "normal", riskScore: 0 } });
};

export const logout = async (req: Request, res: Response) => {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) {
    await blacklistToken(auth.slice(7));
    await destroySession(auth.slice(7));
  }
  if (typeof req.body?.refreshToken === "string") await destroySession(req.body.refreshToken);
  return res.json({ success: true });
};

export const refresh = async (req: Request, res: Response) => {
  const tokens = await refreshSession(req.body.refreshToken);
  if (!tokens) return res.status(401).json({ error: "Invalid refresh token" });
  return res.json(tokens);
};

export const verifyEmail = async (req: Request, res: Response) => {
  const user = await verifyEmailToken(req.body.token);
  if (!user) return res.status(400).json({ error: "Invalid or expired verification token." });
  // A banned/deleted account verifying its email must get a clean
  // refusal, not a 500 from token creation further down.
  if (user.isDeleted) return res.status(400).json({ error: "Invalid or expired verification token." });
  const banStatus = getAccountBanStatus(user.isBanned, user.bannedUntil, user.banReason);
  if (banStatus.kind === "temporary") {
    return res.status(403).json(temporaryRestrictionResponse(banStatus.until, banStatus.reason));
  }
  if (banStatus.kind === "permanent") {
    return res.status(403).json({ error: "Account banned", reason: banStatus.reason });
  }
  if (banStatus.kind === "expired") {
    await db.update(usersTable).set({
      isBanned: false, bannedAt: null, bannedUntil: null, banReason: null, updatedAt: new Date(),
    }).where(eq(usersTable.id, user.id));
    user.isBanned = false;
    user.bannedAt = null;
    user.bannedUntil = null;
    user.banReason = null;
  }
  const loginIntegrity = await recordLoginIntegrity(user.id, req);
  if (loginIntegrity.integrityStatus === "unknown") {
    return res.status(503).json({ error: "Sign-in security checks are temporarily unavailable. Please try again." });
  }
  if (twoFactorRequired(user)) {
    return res.status(202).json({ ...twoFactorChallengeBody(user), message: "Email verified. Enter your authenticator code to finish signing in." });
  }
  const authTokens = await createAuthTokens(user.id, { userAgent: loginIntegrity.userAgent, ipHash: loginIntegrity.ipHash });
  const userWithCounts = await getUserWithCounts(user.id, null);
  return res.json({ ...authTokens, user: userWithCounts, message: "Email verified successfully.", loginIntegrity: { status: loginIntegrity.integrityStatus, riskScore: loginIntegrity.riskScore } });
};

export const me = async (req: Request, res: Response) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return res.status(401).json({ error: "Unauthorized" });
  const userId = getSessionUserId(auth.slice(7));
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const userWithCounts = await getUserWithCounts(userId, userId);
  if (!userWithCounts) return res.status(404).json({ error: "User not found" });
  const [withBadge] = await attachTrustBadges([userWithCounts], userId);
  return res.json(withBadge);
};

// ─── Users ───────────────────────────────────────────────────────────────────

export const listUsers = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const search = (req.query.search as string | undefined)?.trim();
  const page = Math.min(10_000, Math.max(1, parseInt(req.query.page as string) || 1));
  const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 30, 1), 100);
  const blocked = viewerId !== null ? await getMutualBlockSet(viewerId) : new Set<number>();
  const conditions = [
    peopleDiscoveryCondition(viewerId, blocked),
    ...(search ? [or(ilike(usersTable.displayName, likeContainsPattern(search)), ilike(usersTable.username, likeContainsPattern(search)))!] : []),
  ];
  const [totalRow] = await db.select({ total: sql<number>`count(*)::int` })
    .from(usersTable).where(and(...conditions));
  const rows = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(...conditions))
    .orderBy(desc(usersTable.createdAt))
    .limit(limit).offset((page - 1) * limit);
  const result = await getUsersWithCounts(rows.map(row => row.id), viewerId);
  const total = Number(totalRow?.total ?? 0);
  return res.json({ users: await attachTrustBadges(result as any[], viewerId), total, page, limit, hasMore: page * limit < total });
};

export const searchUsers = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const q = ((req.query.q as string) || "").trim();
  const country = ((req.query.country as string) || "").trim();
  const skillsParam = ((req.query.skills as string) || "").trim();
  const category = ((req.query.category as string) || "").trim();

  if (!q && !country && !skillsParam && !category) return res.json([]);

  const blocked = viewerId !== null ? await getMutualBlockSet(viewerId) : new Set<number>();
  const conditions = [peopleDiscoveryCondition(viewerId, blocked)];
  if (q) conditions.push(or(ilike(usersTable.username, likeContainsPattern(q)), ilike(usersTable.displayName, likeContainsPattern(q)))!);
  // Location search only matches people who chose to show location;
  // email is never a search key.
  if (country) conditions.push(and(eq(usersTable.showLocation, true), ilike(usersTable.country, likeContainsPattern(country)))!);

  const users = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(...conditions))
    .orderBy(desc(usersTable.createdAt))
    .limit(200);

  let filtered = users;

  if (skillsParam || category) {
    const skillsList = skillsParam ? skillsParam.split(",").map(s => s.trim().toLowerCase()).filter(Boolean) : [];
    const catLower = category.toLowerCase();

    const { creatorProfilesTable } = await import("@workspace/db/schema");
    const profiles = filtered.length > 0
      ? await db.select().from(creatorProfilesTable)
          .where(inArray(creatorProfilesTable.userId, filtered.map(u => u.id)))
      : [];
    const profileMap = new Map(profiles.map(p => [p.userId, p]));

    filtered = filtered.filter(u => {
      const profile = profileMap.get(u.id);
      if (!profile) return skillsList.length === 0 && !catLower;
      const skills: string[] = JSON.parse((profile as any).skills || "[]").map((s: string) => s.toLowerCase());
      const category_field = (profile as any).category?.toLowerCase() || "";
      const skillMatch = skillsList.length === 0 || skillsList.some(s => skills.some(sk => sk.includes(s)));
      const catMatch = !catLower || category_field.includes(catLower) || skills.some(s => s.includes(catLower));
      return skillMatch && catMatch;
    });
  }

  const page = Math.min(50, Math.max(1, parseInt(req.query.page as string) || 1));
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20));
  const result = await getUsersWithCounts(
    filtered.slice((page - 1) * limit, page * limit).map(u => u.id), viewerId);
  res.setHeader("X-Has-More", String(page * limit < filtered.length));
  return res.json(await attachTrustBadges(result as any[], viewerId));
};

export const getRecommendedUsers = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const limit = Math.min(parseInt(req.query.limit as string) || 8, 20);

  const blocked = viewerId !== null ? await getMutualBlockSet(viewerId) : new Set<number>();
  const allUsers = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(peopleDiscoveryCondition(viewerId, blocked))
    .orderBy(sql`RANDOM()`)
    .limit(100);

  let candidates = allUsers.map(u => u.id).filter(id => id !== viewerId);

  if (viewerId) {
    const following = await db
      .select({ followingId: followsTable.followingId })
      .from(followsTable)
      .where(eq(followsTable.followerId, viewerId));
    const followingIds = new Set(following.map(f => f.followingId));
    candidates = candidates.filter(id => !followingIds.has(id));
  }

  const result = await getUsersWithCounts(candidates.slice(0, limit), viewerId);
  return res.json(await attachTrustBadges(result as any[], viewerId));
};

export const getSuggestedUsers = async (req: Request, res: Response) => {
  const viewerId = (req as any).currentUser.id as number;

  const [followingRows, blocked] = await Promise.all([
    db
      .select({ followingId: followsTable.followingId })
      .from(followsTable)
      .where(eq(followsTable.followerId, viewerId)),
    getMutualBlockSet(viewerId),
  ]);

  const followingIds = followingRows.map(row => row.followingId);
  const excludedIds = [viewerId, ...followingIds];

  const candidates = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(
      peopleDiscoveryCondition(viewerId, blocked),
      notInArray(usersTable.id, excludedIds),
    ))
    .limit(500);
  const trustRows = candidates.length > 0
    ? await db
        .select({
          userId: userTrustScoresTable.userId,
          cvs: userTrustScoresTable.cvs,
          bcs: userTrustScoresTable.bcs,
          cts: userTrustScoresTable.cts,
          avgCis: userTrustScoresTable.avgCis,
          uti: userTrustScoresTable.uti,
        })
        .from(userTrustScoresTable)
        .where(inArray(userTrustScoresTable.userId, candidates.map(c => c.id)))
    : [];

  if (candidates.length === 0) return res.json([]);

  const candidateIds = candidates.map(candidate => candidate.id);
  const [authoredTopics, likedTopics, commentedTopics] = await Promise.all([
    db.selectDistinct({ topicId: postTopicsTable.topicId })
      .from(postTopicsTable)
      .innerJoin(postsTable, eq(postsTable.id, postTopicsTable.postId))
      .where(and(eq(postsTable.authorId, viewerId), eq(postsTable.isDeleted, false))),
    db.selectDistinct({ topicId: postTopicsTable.topicId })
      .from(likesTable)
      .innerJoin(postTopicsTable, eq(postTopicsTable.postId, likesTable.postId))
      .innerJoin(postsTable, eq(postsTable.id, likesTable.postId))
      .where(and(eq(likesTable.userId, viewerId), eq(postsTable.isDeleted, false))),
    db.selectDistinct({ topicId: postTopicsTable.topicId })
      .from(commentsTable)
      .innerJoin(postTopicsTable, eq(postTopicsTable.postId, commentsTable.postId))
      .innerJoin(postsTable, eq(postsTable.id, commentsTable.postId))
      .where(and(eq(commentsTable.authorId, viewerId), eq(postsTable.isDeleted, false))),
  ]);

  const interactedTopicIds = new Set([
    ...authoredTopics.map(row => row.topicId),
    ...likedTopics.map(row => row.topicId),
    ...commentedTopics.map(row => row.topicId),
  ]);

  const [mutualRows, sharedRows] = await Promise.all([
    followingIds.length === 0 ? Promise.resolve([]) : db
      .selectDistinct({ userId: followsTable.followerId })
      .from(followsTable)
      .where(and(
        inArray(followsTable.followingId, followingIds),
        inArray(followsTable.followerId, candidateIds),
      )),
    interactedTopicIds.size === 0 ? Promise.resolve([]) : db
      .selectDistinct({ userId: likesTable.userId })
      .from(likesTable)
      .innerJoin(postTopicsTable, eq(postTopicsTable.postId, likesTable.postId))
      .innerJoin(postsTable, eq(postsTable.id, likesTable.postId))
      .where(and(
        inArray(likesTable.userId, candidateIds),
        inArray(postTopicsTable.topicId, [...interactedTopicIds]),
        eq(postsTable.isDeleted, false),
      ))
      .then(rows => rows.map(row => row.userId))
      .then(likeUsers => {
        const shared = new Set(likeUsers);
        return Promise.all([
          Promise.resolve(shared),
          db.selectDistinct({ userId: commentsTable.authorId })
            .from(commentsTable)
            .innerJoin(postTopicsTable, eq(postTopicsTable.postId, commentsTable.postId))
            .innerJoin(postsTable, eq(postsTable.id, commentsTable.postId))
            .where(and(
              inArray(commentsTable.authorId, candidateIds),
              inArray(postTopicsTable.topicId, [...interactedTopicIds]),
              eq(postsTable.isDeleted, false),
            )),
          db.selectDistinct({ userId: postsTable.authorId })
            .from(postsTable)
            .innerJoin(postTopicsTable, eq(postTopicsTable.postId, postsTable.id))
            .where(and(
              inArray(postsTable.authorId, candidateIds),
              inArray(postTopicsTable.topicId, [...interactedTopicIds]),
              eq(postsTable.isPublished, true),
              eq(postsTable.isDeleted, false),
            )),
        ]).then(([likeSet, commentRows, postRows]) => {
          const merged = new Set(likeSet);
          commentRows.forEach(row => merged.add(row.userId));
          postRows.forEach(row => merged.add(row.userId));
          return [...merged];
        });
      }),
  ]);

  const mutualIds = new Set(mutualRows.map(row => row.userId));
  const sharedTopicIds = new Set(sharedRows);
  const trustByUser = new Map(trustRows.map(row => [row.userId, row]));

  const ranked = candidates
    .map(candidate => {
      const trust = trustByUser.get(candidate.id);
      const trustValues = trust ? [trust.cvs, trust.bcs, trust.cts, trust.avgCis, trust.uti] : [];
      const normalizedTrust = trustValues.length > 0
        ? Math.max(0, Math.min(1, trustValues.reduce((sum, value) => sum + Number(value ?? 0), 0) / trustValues.length / 100))
        : 0;

      const mutualConnection = mutualIds.has(candidate.id);
      const sharesTopic = sharedTopicIds.has(candidate.id) && interactedTopicIds.size > 0;

      return {
        ...candidate,
        score: (mutualConnection ? 3 : 0) + (sharesTopic ? 2 : 0) + normalizedTrust,
        mutualConnection,
        sharesTopic,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);

  const rankedUsers = await getUsersWithCounts(ranked.map(c => c.id), viewerId);
  const rankedById = new Map(ranked.map(c => [c.id, c]));
  const result = rankedUsers.map(user => {
    const candidate = rankedById.get((user as any).id)!;
    return { ...user, score: candidate.score, mutualConnection: candidate.mutualConnection, sharesTopic: candidate.sharesTopic };
  });

  return res.json(await attachTrustBadges(result as any[], viewerId));
};

export const getFeaturedUsers = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const now = new Date();

  const blocked = viewerId !== null ? await getMutualBlockSet(viewerId) : new Set<number>();
  const featured = await db
    .select({ id: usersTable.id, featuredUntil: usersTable.featuredUntil })
    .from(usersTable)
    .where(and(eq(usersTable.isFeatured, true), peopleDiscoveryCondition(viewerId, blocked)))
    .limit(12);

  const valid = featured.filter(u => !u.featuredUntil || u.featuredUntil > now);
  const result = await getUsersWithCounts(valid.map(u => u.id), viewerId);
  return res.json(await attachTrustBadges(result as any[], viewerId));
};

export const getHireableCreators = async (req: Request, res: Response) => {
  const limit = Math.min(parseInt(req.query.limit as string) || 6, 20);
  const viewerId = getViewerId(req);
  try {
    const blocked = viewerId !== null ? await getMutualBlockSet(viewerId) : new Set<number>();
    const rows = await db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        displayName: usersTable.displayName,
        avatarUrl: usersTable.avatarUrl,
        bio: usersTable.bio,
        headline: usersTable.headline,
        isAi: usersTable.isAi,
        email: usersTable.email,
        showEmail: usersTable.showEmail,
        location: usersTable.location,
        country: usersTable.country,
        showLocation: usersTable.showLocation,
      })
      .from(creatorAvailabilityTable)
      .innerJoin(usersTable, and(eq(usersTable.id, creatorAvailabilityTable.userId), eq(usersTable.isDeleted, false), eq(usersTable.isBanned, false), eq(usersTable.showInSearch, true), eq(usersTable.profileVisibility, "public"), ...(blocked.size > 0 ? [notInArray(usersTable.id, [...blocked])] : [])))
      .where(and(eq(creatorAvailabilityTable.isPublic, true), or(eq(creatorAvailabilityTable.status, "available"), eq(creatorAvailabilityTable.status, "open_to_opportunities"))))
      .orderBy(sql`RANDOM()`)
      .limit(limit);
    return res.json(await attachTrustBadges(rows.map(row => shapeDiscoveredPerson(row, viewerId)), viewerId));
  } catch {
    return res.json([]);
  }
};

export const getUserByUsername = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const { username } = req.params;

  const [profileUser] = await (db as any).select().from(usersTable)
    .where(and(ilike(usersTable.username, escapeLike(username as string)), eq(usersTable.isDeleted, false)));
  if (!profileUser) return res.status(404).json({ error: "User not found" });
  if (!(await canViewProfile(profileUser, viewerId))) return res.status(404).json({ error: "User not found" });

  // Non-blocking profile view tracking (never fails the request)
  void (async () => {
    try {
      if (viewerId && viewerId === profileUser.id) return;
      const redis = getRedis();
      const viewerKey = viewerId
        ? `pv:${profileUser.id}:u${viewerId}`
        : `pv:${profileUser.id}:ip${req.ip}`;
      if (redis) {
        const exists = await redis.get(viewerKey);
        if (exists) return;
        await redis.set(viewerKey, "1", { ex: 3600 });
      }
      await db.insert(profileViewsTable).values({
        profileUserId: profileUser.id,
        viewerUserId: viewerId,
      });
    } catch { }
  })();

  const userWithCounts = await getUserWithCounts(profileUser.id, viewerId);
  const workHistory = await db
    .select()
    .from(workHistoryTable)
    .where(eq(workHistoryTable.userId, profileUser.id))
    .orderBy(desc(workHistoryTable.startYear));

  const educationHistory = await db
    .select()
    .from(educationHistoryTable)
    .where(eq(educationHistoryTable.userId, profileUser.id))
    .orderBy(desc(educationHistoryTable.startYear));

  const recentPostRows = await db
    .select()
    .from(postsTable)
    .where(and(
      eq(postsTable.authorId, profileUser.id),
      eq(postsTable.isPublished, true),
      eq(postsTable.isDeleted, false),
      eq(postsTable.isArchived, false),
      sql`${postsTable.moderationHiddenAt} IS NULL`,
      eq(postsTable.distributionLimited, false),
      visiblePostExpiryCondition(),
      postVisibilityCondition(viewerId),
      notArchivedGroupCondition(),
    ))
    .orderBy(desc(postsTable.createdAt))
    .limit(6);
  const recentPosts = await enrichPosts(recentPostRows, viewerId);

  const creatorProfile = await getCreatorProfile(profileUser.id);
  const [publicUser] = await attachTrustBadges(
    [{ ...userWithCounts } as Record<string, any>],
    viewerId,
  );
  if (profileUser.showEmail) publicUser.email = profileUser.email;
  if (!profileUser.showWebsite) publicUser.website = null;
  if (!profileUser.showLocation) {
    publicUser.location = null;
    publicUser.country = null;
  }

  return res.json({
    user: publicUser,
    workHistory,
    educationHistory,
    creatorProfile,
    recentPosts,
  });
};

export const getMyCvData = async (req: Request, res: Response) => {
  if (!(await isFeatureEnabled("profile_cv_enabled"))) {
    return res.status(404).json({ error: "CV downloads are not available." });
  }
  const userId = (req as any).currentUser.id as number;
  const premiumOnly = await isFeatureEnabled("profile_cv_premium_only");
  const [user] = await db.select({
    id: usersTable.id,
    username: usersTable.username,
    email: usersTable.email,
    displayName: usersTable.displayName,
    headline: usersTable.headline,
    bio: usersTable.bio,
    location: usersTable.location,
    country: usersTable.country,
    website: usersTable.website,
    linkedin: usersTable.linkedin,
    lang: usersTable.lang,
    showLocation: usersTable.showLocation,
    isPremium: usersTable.isPremium,
  }).from(usersTable).where(and(eq(usersTable.id, userId), eq(usersTable.isDeleted, false)));
  if (!user) return res.status(404).json({ error: "Profile not found." });
  if (premiumOnly && !user.isPremium) {
    return res.status(403).json({ error: "A premium membership is required to download a CV." });
  }

  const [workHistory, educationHistory, creatorProfile, portfolio, endorsements, trustRow, savedRow] = await Promise.all([
    db.select({
      title: workHistoryTable.title,
      organization: workHistoryTable.organization,
      startYear: workHistoryTable.startYear,
      endYear: workHistoryTable.endYear,
      description: workHistoryTable.description,
    }).from(workHistoryTable).where(eq(workHistoryTable.userId, userId)).orderBy(desc(workHistoryTable.startYear)),
    db.select({
      school: educationHistoryTable.school,
      degree: educationHistoryTable.degree,
      field: educationHistoryTable.field,
      startYear: educationHistoryTable.startYear,
      endYear: educationHistoryTable.endYear,
      description: educationHistoryTable.description,
    }).from(educationHistoryTable).where(eq(educationHistoryTable.userId, userId)).orderBy(desc(educationHistoryTable.startYear)),
    getCreatorProfile(userId),
    // Portfolio items are core profile data, decoupled from gallery_enabled.
    getPortfolioItems(userId, userId),
    db.select({ skill: skillEndorsementsTable.skill }).from(skillEndorsementsTable).where(eq(skillEndorsementsTable.toUserId, userId)),
    db.select({ score: userTrustScoresTable.uti, level: userTrustScoresTable.creatorLevel }).from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, userId)),
    db.select().from(cvProfilesTable).where(eq(cvProfilesTable.userId, userId)),
  ]);
  const endorsed = [...new Set(endorsements.map(e => e.skill))];
  const auto = { user, workHistory, educationHistory, portfolio,
    skills: [...(creatorProfile?.skills ?? []), ...endorsed],
    trust: trustRow[0] ? { score: Math.round(trustRow[0].score), level: trustRow[0].level } : null };
  return res.json({ user, workHistory, educationHistory,
    skills: auto.skills, links: creatorProfile?.links ?? [],
    cv: assembleCv(auto, savedRow[0]?.data ?? null) });
};

export const saveMyCv = async (req: Request, res: Response) => {
  if (!(await isFeatureEnabled("profile_cv_enabled"))) return res.status(404).json({ error: "CV downloads are not available." });
  const userId = (req as any).currentUser.id as number;
  const premiumOnly = await isFeatureEnabled("profile_cv_premium_only");
  const [user] = await db.select({ isPremium: usersTable.isPremium }).from(usersTable)
    .where(and(eq(usersTable.id, userId), eq(usersTable.isDeleted, false)));
  if (!user) return res.status(404).json({ error: "Profile not found." });
  if (premiumOnly && !user.isPremium) return res.status(403).json({ error: "A premium membership is required to download a CV." });
  const data = req.body?.cv ?? {};
  await db.insert(cvProfilesTable).values({ userId, data, updatedAt: new Date() })
    .onConflictDoUpdate({ target: cvProfilesTable.userId, set: { data, updatedAt: new Date() } });
  return res.json({ ok: true });
};

export const getProfileViewers = async (req: Request, res: Response) => {
  const viewerId = (req as any).currentUser.id as number;
  const result = await db.execute(sql`
    SELECT
      u.id,
      u.username,
      u.display_name AS "displayName",
      u.avatar_url AS "avatarUrl",
      pv.viewed_at AS "viewedAt",
      EXISTS (
        SELECT 1
        FROM follows f
        WHERE f.follower_id = ${viewerId}
          AND f.following_id = pv.viewer_user_id
      ) AS "isFollowing"
    FROM profile_views pv
    INNER JOIN users u ON u.id = pv.viewer_user_id
    WHERE pv.profile_user_id = ${viewerId}
      AND pv.viewer_user_id IS NOT NULL
      AND pv.id IN (
        SELECT DISTINCT ON (viewer_user_id) id
        FROM profile_views
        WHERE profile_user_id = ${viewerId}
          AND viewer_user_id IS NOT NULL
        ORDER BY viewer_user_id, viewed_at DESC, id DESC
      )
    ORDER BY pv.viewed_at DESC, pv.id DESC
    LIMIT 20
  `);

  return res.json(result.rows);
};

export const getUserPosts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const { username } = req.params;
  const page = Math.max(parseInt(req.query.page as string) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 30, 1), 100);

  const [user] = await (db as any).select().from(usersTable)
    .where(and(eq(usersTable.username, username as string), eq(usersTable.isDeleted, false)));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!(await canViewProfile(user, viewerId))) return res.status(404).json({ error: "User not found" });

  const postFilter = and(
    eq(postsTable.authorId, user.id),
    eq(postsTable.isPublished, true),
    eq(postsTable.isDeleted, false),
    eq(postsTable.isArchived, false),
    sql`${postsTable.moderationHiddenAt} IS NULL`,
    visiblePostExpiryCondition(),
    postVisibilityCondition(viewerId),
    notArchivedGroupCondition(),
  );
  const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(postsTable).where(postFilter);
  const posts = await db
    .select()
    .from(postsTable)
    .where(postFilter)
    .orderBy(desc(postsTable.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);

  const enriched = await enrichPosts(posts, viewerId);
  const total = Number(countRow?.count ?? 0);
  return res.json({ posts: enriched, total, page, limit, hasMore: page * limit < total });
};

export const followUser = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const { username } = req.params;
  const [target] = await (db as any).select().from(usersTable)
    .where(and(eq(usersTable.username, username as string), eq(usersTable.isDeleted, false)));
  if (!target || target.isBanned) return res.status(404).json({ error: "User not found" });
  if (target.id === viewerId) {
    return res.status(400).json({ error: "You cannot follow yourself", following: false });
  }
  // Explicit action makes follow/unfollow idempotent for clients that
  // send it; without it the historical toggle behaviour is kept.
  const action = req.body?.action === "follow" || req.body?.action === "unfollow"
    ? req.body.action as "follow" | "unfollow"
    : null;
  if (await isBlockedBetween(viewerId, target.id)) {
    // A block severs follows in both directions (follow side).
    await severFollowsBetween(viewerId, target.id);
    await Promise.all([invalidateUserCache(viewerId), invalidateUserCache(target.id)]);
    return res.status(403).json({ error: "You cannot follow this account", following: false });
  }

  const existing = await db
    .select()
    .from(followsTable)
    .where(and(eq(followsTable.followerId, viewerId), eq(followsTable.followingId, target.id)));
  const alreadyFollowing = existing.length > 0;

  // Honest interim for private profiles: there is no follow-request
  // flow yet, and a follow row would grant no access to a private
  // profile while inflating its follower count. Refuse new follows
  // plainly instead of pretending; unfollowing always works.
  const wantsFollow = action === "follow" || (action === null && !alreadyFollowing);
  if (wantsFollow && !alreadyFollowing && target.profileVisibility === "private") {
    return res.status(403).json({
      error: "This profile is private. Follow requests are not available yet.",
      code: "private_profile_follow_unavailable",
      following: false,
    });
  }

  let following: boolean;
  if (alreadyFollowing && action !== "follow") {
    await db
      .delete(followsTable)
      .where(and(eq(followsTable.followerId, viewerId), eq(followsTable.followingId, target.id)));
    following = false;
  } else if (alreadyFollowing || action === "unfollow") {
    following = alreadyFollowing;
  } else {
    const [inserted] = await db.insert(followsTable)
      .values({ followerId: viewerId, followingId: target.id })
      .onConflictDoNothing({ target: [followsTable.followerId, followsTable.followingId] })
      .returning({ id: followsTable.id });
    following = true;
    if (!inserted) {
      // Lost a concurrent double-tap race: state is already correct,
      // and the winner already notified.
      const [raceCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(followsTable)
        .innerJoin(usersTable, and(eq(usersTable.id, followsTable.followerId), eq(usersTable.isDeleted, false), eq(usersTable.isBanned, false)))
        .where(eq(followsTable.followingId, target.id));
      return res.json({ following, followersCount: raceCount?.count ?? 0 });
    }
    const [follower] = await db.select({ username: usersTable.username, displayName: usersTable.displayName }).from(usersTable).where(eq(usersTable.id, viewerId));
    const followerUsername = follower?.username ?? "Someone";
    const referer = (req.headers.referer || req.headers.referrer || "") as string;
    const postMatch = referer.match(/\/post\/(\d+)/);
    const fromPostId = postMatch ? parseInt(postMatch[1]) : null;
    const followMsg = fromPostId
      ? `@${followerUsername} followed you after reading your post`
      : `@${followerUsername} started following you`;
    const { notify } = await import("../notifications/notification.service");
    await notify({
      userId: target.id,
      actorId: viewerId,
      type: "follow",
      message: followMsg,
      ...(fromPostId ? { postId: fromPostId } : {}),
    });
    const { checkFollowMilestones } = await import("../achievements/achievement.service");
    void checkFollowMilestones(target.id);
    // Creator webhook to the followed user, only on a genuinely new
    // follow (this branch runs after the insert above succeeded).
    void import("../distribution/webhooks.service")
      .then(({ dispatchWebhook }) => dispatchWebhook({
        userId: target.id,
        event: "user.followed",
        data: {
          followerId: viewerId,
          followerUsername: follower?.username ?? null,
          followedUserId: target.id,
          followedUsername: target.username,
        },
      }))
      .catch(() => {});

    // Fire-and-forget: opportunity nudge at follower milestones
    (async () => {
      try {
        const { adminLogsTable } = await import("@workspace/db/schema");
        const { eq: _eq, and: _and } = await import("drizzle-orm");
        const [followedUser] = await db
          .select({ id: usersTable.id, followerCount: sql<number>`(SELECT COUNT(*)::int FROM follows WHERE following_id = ${usersTable.id})`, hireMeEnabled: usersTable.hireMeEnabled, displayName: usersTable.displayName })
          .from(usersTable)
          .where(_eq(usersTable.id, target.id));
        if (!followedUser) return;
        const followerCount = Number(followedUser.followerCount ?? 0);
        const MILESTONES = [50, 100, 500, 1000, 5000, 10000];
        for (const milestone of MILESTONES) {
          if (followerCount !== milestone) continue;
          const logKey = `opp_nudge_${followedUser.id}_${milestone}`;
          const existingLog = await db
            .select({ id: adminLogsTable.id })
            .from(adminLogsTable)
            .where(_and(
              _eq(adminLogsTable.targetId, followedUser.id),
              _eq(adminLogsTable.action, logKey),
            ))
            .limit(1);
          if (existingLog.length > 0) break;
          await db.insert(adminLogsTable).values({
            adminId: followedUser.id,
            action: logKey,
            targetType: "user",
            targetId: followedUser.id,
            details: `Opportunity nudge at ${milestone} followers`,
          });
          const hirePrompt = followedUser.hireMeEnabled
            ? ""
            : " Open yourself to opportunities in Settings → Creator Profile.";
          const { notify } = await import("../notifications/notification.service");
          await notify({
            userId: followedUser.id,
            type: "opportunity_nudge",
            message: `🎯 You reached ${milestone.toLocaleString()} followers, ${followedUser.displayName}!${hirePrompt}`,
            url: "/workspace",
          });
          break;
        }
      } catch (err) {
        const { logger } = await import("../../lib/logger");
        logger.warn({ err, userId: target.id }, "opportunity_nudge_failed");
      }
    })();
  }

  await Promise.all([invalidateUserCache(viewerId), invalidateUserCache(target.id)]);

  const [followersResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(followsTable)
    .innerJoin(usersTable, and(eq(usersTable.id, followsTable.followerId), eq(usersTable.isDeleted, false), eq(usersTable.isBanned, false)))
    .where(eq(followsTable.followingId, target.id));

  return res.json({ following, followersCount: followersResult?.count ?? 0 });
};

async function listFollowEdges(
  req: Request,
  res: Response,
  direction: "followers" | "following",
) {
  const viewerId = getViewerId(req);
  const { username } = req.params;
  const page = Math.min(10_000, Math.max(1, parseInt(req.query.page as string) || 1));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 100));
  const [user] = await (db as any).select().from(usersTable)
    .where(and(eq(usersTable.username, username as string), eq(usersTable.isDeleted, false)));
  if (!user || user.isBanned) return res.status(404).json({ error: "User not found" });
  // Privacy: the edge list follows profile visibility (private and
  // followers-only profiles do not expose it to non-followers), and a
  // blocked viewer sees nothing, with any stale follows severed.
  if (viewerId !== null && viewerId !== user.id && await isBlockedBetween(viewerId, user.id)) {
    await severFollowsBetween(viewerId, user.id);
    return res.status(404).json({ error: "User not found" });
  }
  if (!(await canViewProfile(user, viewerId))) {
    return res.status(404).json({ error: "User not found" });
  }
  const blocked = viewerId !== null ? await getMutualBlockSet(viewerId) : new Set<number>();
  const edgeUserId = direction === "followers" ? followsTable.followerId : followsTable.followingId;
  const anchor = direction === "followers"
    ? eq(followsTable.followingId, user.id)
    : eq(followsTable.followerId, user.id);
  const conditions = [
    anchor,
    eq(usersTable.isDeleted, false),
    eq(usersTable.isBanned, false),
    ...(blocked.size > 0 ? [notInArray(edgeUserId, [...blocked])] : []),
  ];
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(followsTable)
    .innerJoin(usersTable, eq(usersTable.id, edgeUserId))
    .where(and(...conditions));
  const edges = await db
    .select({ userId: edgeUserId })
    .from(followsTable)
    .innerJoin(usersTable, eq(usersTable.id, edgeUserId))
    .where(and(...conditions))
    .orderBy(desc(followsTable.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);
  const result = await getUsersWithCounts(edges.map(edge => edge.userId), viewerId);
  const total = Number(totalRow?.total ?? 0);
  // Array contract kept for existing clients; pagination via
  // page/limit query params, totals in headers.
  res.setHeader("X-Total-Count", String(total));
  res.setHeader("X-Page", String(page));
  res.setHeader("X-Limit", String(limit));
  res.setHeader("X-Has-More", String(page * limit < total));
  return res.json(await attachTrustBadges(result as any[], viewerId));
}

/** Remove someone from MY followers (they stop following me). Own list only. */
export const removeFollower = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { username } = req.params;
  const [target] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(eq(usersTable.username, username as string));
  if (!target) return res.status(404).json({ error: "User not found" });
  const deleted = await db.delete(followsTable)
    .where(and(eq(followsTable.followerId, target.id), eq(followsTable.followingId, viewerId)))
    .returning({ id: followsTable.id });
  return res.json({ removed: deleted.length > 0 });
};

export const getFollowers = async (req: Request, res: Response) =>
  listFollowEdges(req, res, "followers");

export const getFollowing = async (req: Request, res: Response) =>
  listFollowEdges(req, res, "following");

export const updateMyProfile = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const [currentUser] = await db
    .select({ username: usersTable.username, lastUsernameChangeAt: usersTable.lastUsernameChangeAt })
    .from(usersTable)
    .where(eq(usersTable.id, viewerId));
  if (!currentUser) return res.status(404).json({ error: "User not found" });

  if (req.body.username !== undefined) {
    const username = String(req.body.username).trim();
    if (username !== currentUser.username) {
      const lastChange = currentUser.lastUsernameChangeAt;
      if (lastChange && Date.now() - new Date(lastChange).getTime() < 14 * 24 * 60 * 60 * 1000) {
        return res.status(429).json({ error: "You can only change your username once every 14 days." });
      }
    }
    // Only police reserved names on an actual change: profile saves resend
    // the current username, and owners of since-reserved names (e.g. xcel06)
    // must still be able to save their profile.
    if (username !== currentUser.username && RESERVED_USERNAMES.has(username.toLowerCase())) {
      return res.status(400).json({ error: "This username is reserved and cannot be used." });
    }
    const [existing] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(sql`lower(${usersTable.username}) = lower(${username})`);
    if (existing && existing.id !== viewerId) {
      return res.status(409).json({ error: "Username already taken" });
    }
    req.body.username = username;
  }

  const mediaOwnership = await assertOwnedMediaUrls(viewerId, [req.body.avatarUrl, req.body.coverUrl]);
  if (!mediaOwnership.ok) return res.status(mediaOwnership.status).json({ error: mediaOwnership.error });

  const fields = [
    "username", "displayName", "bio", "headline", "avatarUrl", "coverUrl", "website", "location",
    "country", "facebook", "linkedin", "twitter", "instagram",
    "profileVisibility", "showEmail", "showWebsite", "showLocation",
    "identityType", "dateOfBirth",
  ];
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  for (const field of fields) {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  }
  if (typeof updates.username === "string" && updates.username !== currentUser.username) {
    updates.lastUsernameChangeAt = new Date();
  }

  // Users commonly paste domains or handles without a scheme. Store a
  // clickable URL so profile links work consistently everywhere.
  for (const field of ["website", "facebook", "linkedin", "twitter", "instagram"]) {
    const value = updates[field];
    if (typeof value === "string" && value.trim() && !/^https?:\/\//i.test(value.trim())) {
      updates[field] = `https://${value.trim()}`;
    }
  }

  await db.update(usersTable).set(updates).where(eq(usersTable.id, viewerId));
  await invalidateUserCache(viewerId);
  // Feed/trending payloads embed the author card (name, avatar, trust
  // badge, visibility flags); refresh both cache backends when any of
  // those inputs change, not only profileVisibility.
  if (["profileVisibility", "showEmail", "showWebsite", "showLocation", "username", "displayName", "avatarUrl", "bio", "headline"]
    .some((field) => updates[field] !== undefined)) {
    await deleteCachePattern("feed:*");
    await deleteCachePattern("trending:*");
  }
  const reportedUsername = typeof req.body.username === "string" ? req.body.username.trim() : currentUser.username;
  emitEvent({
    type: "USER_EVENT",
    severity: "low",
    message: `Profile updated: ${reportedUsername}`,
    metadata: {
      type: "profile_update",
      userId: viewerId,
      username: reportedUsername,
      count: Object.keys(updates).filter((key) => key !== "updatedAt").length,
    },
  });
  const user = await getUserWithCounts(viewerId, viewerId);
  return res.json(user);
};

// ─── Work History CRUD ───────────────────────────────────────────────────────

export const getMyWorkHistory = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const entries = await db
    .select()
    .from(workHistoryTable)
    .where(eq(workHistoryTable.userId, viewerId))
    .orderBy(desc(workHistoryTable.startYear));
  return res.json(entries);
};

export const addWorkHistory = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { title, organization, startYear, endYear, description } = req.body;
  const [entry] = await db
    .insert(workHistoryTable)
    .values({ userId: viewerId, title, organization, startYear, endYear: endYear ?? null, description: description ?? null })
    .returning();
  return res.status(201).json(entry);
};

export const updateWorkHistory = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  const [entry] = await db.select().from(workHistoryTable).where(eq(workHistoryTable.id, id));
  if (!entry || entry.userId !== viewerId) return res.status(404).json({ error: "Not found" });
  const updates: Record<string, unknown> = {};
  for (const field of ["title", "organization", "startYear", "endYear", "description"]) {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  }
  const mergedStart = typeof updates.startYear === "number" ? updates.startYear : entry.startYear;
  const mergedEnd = updates.endYear !== undefined ? updates.endYear as number | null : entry.endYear;
  if (mergedEnd !== null && mergedEnd < mergedStart) {
    return res.status(400).json({ error: "End year cannot be before start year" });
  }
  const [updated] = await db.update(workHistoryTable).set(updates).where(eq(workHistoryTable.id, id)).returning();
  return res.json(updated);
};

export const deleteWorkHistory = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  const [entry] = await db.select().from(workHistoryTable).where(eq(workHistoryTable.id, id));
  if (!entry || entry.userId !== viewerId) return res.status(404).json({ error: "Not found" });
  await db.delete(workHistoryTable).where(eq(workHistoryTable.id, id));
  return res.json({ success: true });
};

// ─── Education History CRUD ──────────────────────────────────────────────────

export const getMyEducation = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const entries = await db
    .select()
    .from(educationHistoryTable)
    .where(eq(educationHistoryTable.userId, viewerId))
    .orderBy(desc(educationHistoryTable.startYear));
  return res.json(entries);
};

export const addEducation = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { school, degree, field, startYear, endYear, description } = req.body;
  const [entry] = await db
    .insert(educationHistoryTable)
    .values({ userId: viewerId, school, degree, field: field ?? null, startYear, endYear: endYear ?? null, description: description ?? null })
    .returning();
  return res.status(201).json(entry);
};

export const updateEducation = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  const [entry] = await db.select().from(educationHistoryTable).where(eq(educationHistoryTable.id, id));
  if (!entry || entry.userId !== viewerId) return res.status(404).json({ error: "Not found" });
  const updates: Record<string, unknown> = {};
  for (const field of ["school", "degree", "field", "startYear", "endYear", "description"]) {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  }
  const mergedStart = typeof updates.startYear === "number" ? updates.startYear : entry.startYear;
  const mergedEnd = updates.endYear !== undefined ? updates.endYear as number | null : entry.endYear;
  if (mergedEnd !== null && mergedEnd < mergedStart) {
    return res.status(400).json({ error: "End year cannot be before start year" });
  }
  const [updated] = await db.update(educationHistoryTable).set(updates).where(eq(educationHistoryTable.id, id)).returning();
  return res.json(updated);
};

export const deleteEducation = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  const [entry] = await db.select().from(educationHistoryTable).where(eq(educationHistoryTable.id, id));
  if (!entry || entry.userId !== viewerId) return res.status(404).json({ error: "Not found" });
  await db.delete(educationHistoryTable).where(eq(educationHistoryTable.id, id));
  return res.json({ success: true });
};

export const updateMyCreatorProfile = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const { skills, links, isAvailableForHire, availableFor } = req.body;
  const profile = await upsertCreatorProfile(viewerId, { skills, links, isAvailableForHire, availableFor });
  if (typeof isAvailableForHire === "boolean") {
    await syncCreatorAvailability(viewerId, isAvailableForHire);
  }
  return res.json(profile);
};

export const getCreatorProfileByUsername = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const { username } = req.params;
  const [user] = await (db as any).select().from(usersTable)
    .where(and(eq(usersTable.username, username as string), eq(usersTable.isDeleted, false)));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!(await canViewProfile(user, viewerId))) return res.status(404).json({ error: "User not found" });

  const profile = await getCreatorProfile(user.id);
  return res.json(profile || { userId: user.id, skills: [], links: [], verified: false, isAvailableForHire: false, availableFor: [] });
};

export const completeOnboarding = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (req.body.username !== undefined) {
    const username = String(req.body.username).trim();
    if (!/^[a-zA-Z0-9_]{3,32}$/.test(username)) {
      return res.status(400).json({ error: "Username must be 3-32 characters using letters, numbers, or underscores." });
    }
    if (RESERVED_USERNAMES.has(username.toLowerCase())) {
      return res.status(400).json({ error: "This username is reserved and cannot be used." });
    }
    const [existing] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(sql`lower(${usersTable.username}) = lower(${username})`);
    if (existing && existing.id !== viewerId) {
      return res.status(409).json({ error: "Username already taken" });
    }
    updates.username = username;
  }
  if (req.body.displayName !== undefined) {
    const displayName = String(req.body.displayName).trim().slice(0, ONBOARDING_CAPS.displayNameMaxLength);
    if (!displayName) return res.status(400).json({ error: "Display name cannot be empty." });
    updates.displayName = displayName;
  }
  if (typeof req.body.onboardingComplete === "boolean") updates.onboardingComplete = req.body.onboardingComplete;
  if (Array.isArray(req.body.onboardingGoals)) {
    // Bounded, string-only, de-duplicated goals (previously arbitrary
    // JSON entries were stored).
    updates.onboardingGoals = JSON.stringify(
      sanitizeOnboardingList(req.body.onboardingGoals, ONBOARDING_CAPS.goals.maxItems, ONBOARDING_CAPS.goals.maxLength),
    );
  }
  try {
    await db.update(usersTable).set(updates as any).where(eq(usersTable.id, viewerId));
  } catch (error) {
    if (isUniqueViolation(error)) return res.status(409).json({ error: "Username already taken" });
    throw error;
  }
  await invalidateUserCache(viewerId);
  const user = await getUserWithCounts(viewerId, viewerId);

  // Fire-and-forget: pre-seed topic affinity from selected interests
  const interests: string[] = sanitizeOnboardingList(
    Array.isArray(req.body.interests) ? req.body.interests : req.body.onboardingGoals,
    ONBOARDING_CAPS.interests.maxItems,
    ONBOARDING_CAPS.interests.maxLength,
  );
  if (interests.length > 0) {
    const newUserId = viewerId;
    (async () => {
      try {
        const { db: _db } = await import("@workspace/db");
        const { userTopicAffinityTable, topicsTable } = await import("@workspace/db/schema");
        const { inArray: _inArray } = await import("drizzle-orm");
        const topics = await _db
          .select({ id: topicsTable.id, slug: topicsTable.slug })
          .from(topicsTable)
          .where(_inArray(topicsTable.slug, interests.map(i => i.toLowerCase())));
        if (topics.length > 0) {
          // One batched insert instead of a round trip per topic.
          await _db.insert(userTopicAffinityTable)
            .values(topics.map((topic) => ({
              userId: newUserId,
              topicId: topic.id,
              affinityScore: 0.5,
              viewCount: 0,
              readDepthTotal: 0,
              likeCount: 0,
              commentCount: 0,
              updatedAt: new Date(),
            })))
            .onConflictDoNothing();
        }
      } catch { /* never block onboarding completion */ }
    })();
  }

  return res.json(user);
};

export const updateSettings = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const allowed: Record<string, boolean | string> = {};
  if (typeof req.body.emailDigestEnabled === "boolean") allowed.emailDigestEnabled = req.body.emailDigestEnabled;
  if (typeof req.body.hireMeEnabled === "boolean") allowed.hireMeEnabled = req.body.hireMeEnabled;
  if (typeof req.body.sparksRailHidden === "boolean") allowed.sparksRailHidden = req.body.sparksRailHidden;
  if (["small", "default", "large", "extra-large"].includes(req.body.textSize)) allowed.textSize = req.body.textSize;
  if (Object.keys(allowed).length === 0) return res.status(400).json({ error: "No valid settings provided" });
  await db.update(usersTable).set({ ...allowed, updatedAt: new Date() }).where(eq(usersTable.id, viewerId));
  if (typeof allowed.hireMeEnabled === "boolean") {
    await upsertCreatorProfile(viewerId, { isAvailableForHire: allowed.hireMeEnabled });
    await syncCreatorAvailability(viewerId, allowed.hireMeEnabled);
  }
  // Without invalidation the 60s user cache returns the pre-save values and
  // the Settings toggle visibly flips back after a successful save.
  await invalidateUserCache(viewerId);
  const user = await getUserWithCounts(viewerId, viewerId);
  return res.json(user);
};

export const requestVerification = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const kind = req.body?.kind === "phone" ? "phone" : req.body?.kind === "identity" ? "identity" : null;
  if (!kind) return res.status(400).json({ error: "kind must be phone or identity" });

  const { isFeatureEnabled } = await import("../../lib/featureFlags");
  const flag = kind === "phone" ? "phone_verification_enabled" : "identity_verification_enabled";
  if (!(await isFeatureEnabled(flag))) {
    return res.status(403).json({ error: `${kind}_verification_disabled`, message: "This verification option is not enabled." });
  }
  const providerConfigured = kind === "phone"
    ? Boolean(process.env.SMS_PROVIDER_API_KEY)
    : Boolean(process.env.IDENTITY_VERIFICATION_PROVIDER_KEY);
  if (!providerConfigured) {
    return res.status(503).json({ error: "verification_not_configured", message: "Verification is enabled but its provider is not configured yet." });
  }
  return res.status(501).json({ error: "verification_provider_unavailable", message: "The configured verification provider is not available yet." });
};

export const getMySavedPosts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  return res.json(await listSavedPosts(viewerId, {
    page: parseInt(req.query.page as string) || 1,
    limit: parseInt(req.query.limit as string) || 20,
    q: typeof req.query.q === "string" ? req.query.q : undefined,
    type: typeof req.query.type === "string" ? req.query.type : undefined,
    sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
  }));
};

export const getUserPortfolio = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  const username = String(req.params.username ?? "").trim().replace(/^@+/, "").toLowerCase();
  if (!username) return res.status(404).json({ error: "User not found" });
  const [user] = await (db as any).select().from(usersTable)
    .where(and(ilike(usersTable.username, escapeLike(username)), eq(usersTable.isDeleted, false)));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!(await canViewProfile(user, viewerId))) return res.status(404).json({ error: "User not found" });

  const featured = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      type: postsTable.type,
      excerpt: postsTable.excerpt,
      imageUrl: postsTable.imageUrl,
      createdAt: postsTable.createdAt,
      likeCount: (postsTable as any).likeCount,
    })
    .from(postsTable)
    .where(and(eq(postsTable.authorId, user.id), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false), eq(postsTable.isArchived, false), sql`${postsTable.moderationHiddenAt} IS NULL`, visiblePostExpiryCondition(), postVisibilityCondition(viewerId), notArchivedGroupCondition()))
    .orderBy(desc((postsTable as any).likeCount), desc(postsTable.createdAt))
    .limit(6);

  const counts = await getUserWithCounts(user.id, null);
  const creatorProfile = await getCreatorProfile(user.id);
  // Portfolio items are decoupled from gallery_enabled; series and
  // chains still only return while their own flag is on.
  const [seriesEnabled, chainsEnabled] = await Promise.all([
    isFeatureEnabled("series_enabled"),
    isFeatureEnabled("chains_enabled"),
  ]);
  const [portfolioItems, achievements, verifiedOutcomes, publishedSeries, publicChains] = await Promise.all([
    getPortfolioItems(user.id, viewerId),
    getUserAchievements(user.id),
    db.select({
      id: opportunityApplicationsTable.id,
      title: jobsTable.title,
      completedAt: opportunityApplicationsTable.completedAt,
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(and(
        eq(opportunityApplicationsTable.applicantId, user.id),
        eq(opportunityApplicationsTable.status, "completed"),
        eq(jobsTable.isApproved, true),
        eq(jobsTable.moderationStatus, "published"),
      ))
      .orderBy(desc(opportunityApplicationsTable.completedAt)),
    seriesEnabled ? db.selectDistinct({
      id: seriesTable.id,
      title: seriesTable.title,
      description: seriesTable.description,
      slug: seriesTable.slug,
    }).from(seriesTable)
      .innerJoin(postsTable, eq(postsTable.seriesId, seriesTable.id))
      .where(and(
        eq(seriesTable.userId, user.id),
        eq(postsTable.authorId, user.id),
        eq(postsTable.isPublished, true),
        eq(postsTable.isDeleted, false),
        eq(postsTable.visibility, "public"),
      )) : Promise.resolve([]),
    chainsEnabled ? db.select({
      id: chainsTable.id,
      title: chainsTable.title,
      description: chainsTable.description,
      isComplete: chainsTable.isComplete,
    }).from(chainsTable)
      .where(and(eq(chainsTable.creatorId, user.id), eq(chainsTable.isPublic, true)))
      .orderBy(desc(chainsTable.updatedAt)) : Promise.resolve([]),
  ]);

  const safeUser: Record<string, unknown> = {
    id: user.id,
    displayName: user.displayName,
    username: user.username,
    bio: user.bio,
    headline: user.headline,
    avatarUrl: user.avatarUrl,
    coverUrl: user.coverUrl,
    website: user.showWebsite ? user.website : null,
    twitter: user.twitter,
    linkedin: user.linkedin,
    instagram: user.instagram,
    facebook: user.facebook,
    location: user.showLocation ? user.location : null,
    country: user.showLocation ? user.country : null,
    hireMeEnabled: creatorProfile?.isAvailableForHire ?? false,
    showEmail: user.showEmail,
    identityType: user.identityType ?? null,
    isAi: user.isAi === true,
    isPremium: user.isPremium,
  };
  if (user.showEmail) safeUser.email = user.email;

  return res.json({
    user: safeUser,
    creatorProfile: creatorProfile ? {
      skills: creatorProfile.skills,
      links: creatorProfile.links,
      isAvailableForHire: creatorProfile.isAvailableForHire,
      availableFor: creatorProfile.availableFor,
    } : null,
    featuredPosts: featured.map(p => ({ ...p, tags: [] })),
    portfolioItems: portfolioItems.map(item => ({
      ...item,
      evidenceStatus: item.evidenceUrl ? "evidence_attached" : "self_reported",
      evidenceUrl: viewerId === user.id ? item.evidenceUrl : null,
    })),
    achievements,
    verifiedOutcomes,
    publishedSeries,
    publicChains,
    stats: {
      postCount: counts?.postsCount ?? 0,
      followerCount: counts?.followersCount ?? 0,
    },
  });
};

export const getProfileStrength = async (req: Request, res: Response) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return res.status(401).json({ error: "Unauthorized" });
  const { getSessionUserId } = await import("../../lib/auth");
  const userId = getSessionUserId(auth.slice(7));
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });

  const {
    portfolioItemsTable,
    skillEndorsementsTable,
    creatorProfilesTable,
    serviceListingsTable,
  } = await import("@workspace/db/schema");
  const { count: drizzleCount } = await import("drizzle-orm");
  const creatorIncomeEnabled = await isFeatureEnabled("creator_income_enabled");

  // Skills/endorsements/links/availability are not earnings and always
  // count; only the paid service-listing item follows the earnings flag.
  const [portfolioRow, endorsementRow, creatorRow, servicesRow] = await Promise.all([
    db.select({ count: drizzleCount() }).from(portfolioItemsTable).where(eq(portfolioItemsTable.userId, userId)),
    db.select({ count: drizzleCount() }).from(skillEndorsementsTable).where(eq(skillEndorsementsTable.toUserId, userId)),
    db.select({ skills: creatorProfilesTable.skills, links: creatorProfilesTable.links, isAvailableForHire: creatorProfilesTable.isAvailableForHire })
      .from(creatorProfilesTable).where(eq(creatorProfilesTable.userId, userId)).limit(1),
    creatorIncomeEnabled
      ? db.select({ count: drizzleCount() }).from(serviceListingsTable)
        .where(and(eq(serviceListingsTable.creatorId, userId), eq(serviceListingsTable.isActive, true)))
      : Promise.resolve([]),
  ]);

  const portfolioCount = Number(portfolioRow[0]?.count ?? 0);
  const endorsementCount = Number(endorsementRow[0]?.count ?? 0);
  const servicesCount = Number(servicesRow[0]?.count ?? 0);
  const creatorProfile = creatorRow[0] ?? null;
  let skills: string[] = [];
  let creatorLinks: unknown[] = [];
  try { skills = JSON.parse(creatorProfile?.skills || "[]"); } catch { /* */ }
  try { creatorLinks = JSON.parse((creatorProfile as any)?.links || "[]"); } catch { /* */ }

  const hasSocial = !!(user.twitter || user.linkedin || user.instagram || user.facebook);

  const items = [
    { label: "Profile photo", key: "avatar", done: !!user.avatarUrl, points: 15, category: "basics", tip: "Add a photo so people can put a face to your name.", actionUrl: "/settings" },
    { label: "Bio", key: "bio", done: !!(user.bio && (user.bio as string).length > 20), points: 15, category: "basics", tip: "Write a short bio that tells your story.", actionUrl: "/settings" },
    { label: "Headline", key: "headline", done: !!(user.headline), points: 15, category: "basics", tip: "Add a professional headline like 'Fiction writer & storyteller'.", actionUrl: "/settings" },
    { label: "Cover image", key: "cover", done: !!(user.coverUrl), points: 10, category: "branding", tip: "Set a cover image to make your profile stand out.", actionUrl: "/settings" },
    { label: "Website link", key: "website", done: !!(user.website), points: 10, category: "branding", tip: "Link to your portfolio, blog, or personal site.", actionUrl: "/settings" },
    { label: "Location", key: "location", done: !!(user.location), points: 5, category: "basics", tip: "Add your city or country to attract local opportunities.", actionUrl: "/settings" },
    { label: "Social links", key: "social", done: hasSocial, points: 10, category: "social", tip: "Connect at least one social account (Twitter, LinkedIn, Instagram, Facebook).", actionUrl: "/settings" },
    { label: "Portfolio item", key: "portfolio", done: portfolioCount >= 1, points: 10, category: "work", tip: "Add at least one portfolio piece to showcase your best work.", actionUrl: "/portfolio/" + encodeURIComponent(user.username.toLowerCase()) },
    { label: "Open to opportunities", key: "hire", done: !!(user.hireMeEnabled), points: 3, category: "opportunities", tip: "Toggle 'Open to opportunities' so people know you're available.", actionUrl: "/settings" },
    { label: "Creator skills", key: "skills", done: skills.length >= 2, points: 5, category: "work", tip: "List your skills so collaborators can find you.", actionUrl: "/profile/" + user.username },
    { label: "Skill endorsement", key: "endorsed", done: endorsementCount >= 1, points: 5, category: "social", tip: "Get endorsed by a peer - collaborate and ask for endorsements.", actionUrl: "/profile/" + user.username },
    ...(creatorIncomeEnabled ? [
      { label: "Service listing", key: "service", done: servicesCount >= 1, points: 5, category: "opportunities", tip: "Add a service to unlock income and booking opportunities.", actionUrl: "/profile/" + user.username },
    ] : []),
    { label: "Creator links", key: "links", done: creatorLinks.length >= 1, points: 2, category: "branding", tip: "Add links to your external work, Gumroad, Patreon, or newsletter.", actionUrl: "/profile/" + user.username },
  ] as const;

  const totalPoints = items.reduce((s, i) => s + i.points, 0);
  const earnedPoints = items.filter(i => i.done).reduce((s, i) => s + i.points, 0);
  const score = Math.round((earnedPoints / totalPoints) * 100);

  const level = score >= 90 ? "elite" : score >= 70 ? "strong" : score >= 45 ? "growing" : "starter";
  const levelLabel = { elite: "Elite Profile", strong: "Strong Profile", growing: "Growing", starter: "Getting Started" }[level];

  return res.json({
    score,
    earnedPoints,
    totalPoints,
    level,
    levelLabel,
    items,
    missing: items.filter(i => !i.done).sort((a, b) => b.points - a.points),
    completed: items.filter(i => i.done),
  });
};
