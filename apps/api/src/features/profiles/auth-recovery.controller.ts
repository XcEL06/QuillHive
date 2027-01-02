import { Request, Response } from "express";
import { createHash, randomBytes } from "crypto";
import { db } from "@workspace/db";
import {
  usersTable, postsTable, commentsTable, followsTable, likesTable, sessionsTable,
  workHistoryTable, educationHistoryTable, notificationsTable, oauthAccountsTable,
  passkeysTable, mutedUsersTable, savedPostsTable, messagesTable,
  conversationParticipantsTable, creatorEarningsTable, creatorWithdrawRequestsTable,
  boostRequestsTable, opportunityApplicationsTable, jobsTable, serviceListingsTable,
  commissionRequestsTable, safetyPreferencesTable,
} from "@workspace/db/schema";
import { and, desc, eq, gt, inArray, ne, or, sql } from "drizzle-orm";
import { hashPassword, verifyPassword, getSessionUserId, destroySession } from "../../lib/auth";
import { createEmailVerification, getPublicAppUrl, sendEmail } from "../email/email.service";
import { logger } from "../../lib/logger";
import { disconnectUserSockets } from "../../lib/socket";
import { permanentlyDeleteAccountData, DELETION_GRACE_DAYS } from "./accountDeletion.service";
import { verifyReauth } from "./reauth";
import { invalidateUserCache } from "./profile.service";
import { exposeDevTokens } from "../../lib/devTokens";

function getUserIdFromAuth(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

export const forgotPassword = async (req: Request, res: Response) => {
  const email = String(req.body?.email || "").toLowerCase().trim();
  // Always respond OK to avoid user enumeration - but log and 500 in prod if email fails.
  if (!email) return res.json({ success: true });

  const [user] = await db.select().from(usersTable).where(and(eq(usersTable.email, email), eq(usersTable.isDeleted, false)));
  if (user) {
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const expires = new Date(Date.now() + RESET_TTL_MS);
    await db.update(usersTable)
      .set({ passwordResetTokenHash: tokenHash, passwordResetExpires: expires })
      .where(eq(usersTable.id, user.id));

    const resetUrl = `${getPublicAppUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
    const brand = process.env.BRAND_NAME || "QuillHive";

    logger.info({ userId: user.id }, "Password reset requested - sending email");

    try {
      const result = await sendEmail({
        to: email,
        subject: `Reset your ${brand} password`,
        html:
          `<p>You requested a password reset for your ${brand} account.</p>` +
          `<p><a href="${resetUrl}">Click here to reset your password</a></p>` +
          `<p>This link expires in 1 hour. If you didn't request this, ignore this email.</p>`,
        text: `Reset your ${brand} password: ${resetUrl}\nExpires in 1 hour.`,
      });
      if (!result.ok) {
        // Log only: a 503 here (only for existing accounts) would be an
        // account-enumeration oracle.
        logger.warn({ userId: user.id, reason: result.error }, "Password reset email unavailable");
      } else {
        logger.info({ userId: user.id, email }, "Password reset email sent successfully");
      }
    } catch (err) {
      logger.error({ err, userId: user.id }, "Failed to send password reset email");
      // Fall through with the same response as for unknown emails.
    }

    if (exposeDevTokens()) {
      // Development only (exact NODE_ENV match); never log the link.
      return res.json({ success: true, devResetUrl: resetUrl });
    }
  }

  return res.json({ success: true });
};

export const resetPassword = async (req: Request, res: Response) => {
  const token = String(req.body?.token || "");
  const password = String(req.body?.password || "");
  if (!token || password.length < 8) {
    return res.status(400).json({ error: "Invalid token or password too short" });
  }
  const tokenHash = hashToken(token);
  // Atomic consume: the UPDATE only matches while the token is still
  // valid, so concurrent requests with the same token cannot both
  // reset the password (previously select-then-update raced).
  const [user] = await db.update(usersTable).set({
    passwordHash: hashPassword(password),
    authVersion: sql`${usersTable.authVersion} + 1`,
    passwordResetTokenHash: null,
    passwordResetExpires: null,
  }).where(and(
    eq(usersTable.passwordResetTokenHash, tokenHash),
    gt(usersTable.passwordResetExpires, new Date()),
    eq(usersTable.isDeleted, false),
  )).returning({ id: usersTable.id });
  if (!user) return res.status(400).json({ error: "Invalid or expired token" });
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, user.id));
  disconnectUserSockets(user.id);
  return res.json({ success: true });
};

export const changePassword = async (req: Request, res: Response) => {
  const userId = getUserIdFromAuth(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.hasPassword === false) {
    return res.status(400).json({
      error: "This account signs in with a connected account and has no password yet. Use Set password instead.",
      code: "no_password_set",
    });
  }
  if (!verifyPassword(currentPassword, user.passwordHash)) {
    return res.status(400).json({ error: "Current password is incorrect" });
  }

  await db.update(usersTable).set({
    passwordHash: hashPassword(newPassword),
    hasPassword: true,
    authVersion: sql`${usersTable.authVersion} + 1`,
  }).where(eq(usersTable.id, userId));
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, userId));
  disconnectUserSockets(userId);
  return res.json({
    success: true,
    sessionsRevoked: true,
    message: "Password changed. Every signed-in session was signed out; sign in again with your new password.",
  });
};

/**
 * Set a first password on an OAuth-created account. Requires
 * re-authentication when a proof exists (2FA); with neither password
 * nor 2FA the live session is the only proof, which the response
 * discloses. Other sessions are revoked either way.
 */
export const setPassword = async (req: Request, res: Response) => {
  const userId = getUserIdFromAuth(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const newPassword = String(req.body?.newPassword || "");
  if (newPassword.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.hasPassword !== false) {
    return res.status(409).json({
      error: "This account already has a password. Use Change password instead.",
      code: "password_already_set",
    });
  }
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  await db.update(usersTable).set({
    passwordHash: hashPassword(newPassword),
    hasPassword: true,
    authVersion: sql`${usersTable.authVersion} + 1`,
    ...(reauth.remainingRecoveryCodeHashes
      ? { twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes }
      : {}),
  }).where(eq(usersTable.id, userId));
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, userId));
  disconnectUserSockets(userId);
  return res.json({
    success: true,
    hasPassword: true,
    sessionsRevoked: true,
    message: "Password set. Every signed-in session was signed out; sign in again with your new password.",
  });
};

const EMAIL_CHANGE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Request an email change. The current email keeps working until the
 * verification link sent to the NEW address is consumed; the old
 * address is notified so a hijacked session cannot silently move the
 * account. Requires re-authentication.
 */
export const requestEmailChange = async (req: Request, res: Response) => {
  const userId = getUserIdFromAuth(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const newEmail = String(req.body?.newEmail || "").toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || newEmail.length > 254) {
    return res.status(400).json({ error: "Enter a valid email address" });
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  if (newEmail === user.email) return res.status(400).json({ error: "That is already your email address" });
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  const [taken] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.email, newEmail), ne(usersTable.id, userId)));
  if (taken) return res.status(409).json({ error: "That email address is already in use" });

  const rawToken = randomBytes(32).toString("hex");
  await db.update(usersTable).set({
    pendingEmail: newEmail,
    pendingEmailTokenHash: hashToken(rawToken),
    pendingEmailExpiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
    ...(reauth.remainingRecoveryCodeHashes
      ? { twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes }
      : {}),
  }).where(eq(usersTable.id, userId));

  const confirmUrl = `${getPublicAppUrl()}/settings/confirm-email?token=${rawToken}`;
  const brand = process.env.BRAND_NAME || "QuillHive";
  const [confirmResult] = await Promise.all([
    sendEmail({
      to: newEmail,
      subject: `Confirm your new ${brand} email`,
      html: `<p>Confirm this address to make it your ${brand} account email.</p><p><a href="${confirmUrl}">Confirm email change</a></p><p>This link expires in 24 hours. If you did not request this, ignore this email.</p>`,
      text: `Confirm your new ${brand} email: ${confirmUrl}\nExpires in 24 hours.`,
    }),
    sendEmail({
      to: user.email,
      subject: `Your ${brand} email change was requested`,
      html: `<p>Someone requested changing your ${brand} account email to ${newEmail}. Your current email stays active until the new address confirms. If this was not you, change your password and review your sessions now.</p>`,
      text: `An email change to ${newEmail} was requested for your ${brand} account. Your current email stays active until the new address confirms. If this was not you, change your password now.`,
    }).catch(() => null),
  ]);
  if (!confirmResult.ok) {
    logger.warn({ userId, reason: confirmResult.error }, "Email change confirmation unavailable");
    return res.status(503).json({
      error: "We could not send the confirmation email right now. Your email has not changed; try again later.",
      code: "email_unavailable",
    });
  }
  return res.json({
    success: true,
    pendingEmail: newEmail,
    message: `Confirmation sent to ${newEmail}. Your current email stays active until you confirm.`,
  });
};

/** Consume an email-change token (link opened from the new inbox). */
export const confirmEmailChange = async (req: Request, res: Response) => {
  const token = String(req.body?.token || "");
  if (!token) return res.status(400).json({ error: "Invalid or expired link" });
  const [pending] = await db.select({
    id: usersTable.id,
    pendingEmail: usersTable.pendingEmail,
  }).from(usersTable).where(and(
    eq(usersTable.pendingEmailTokenHash, hashToken(token)),
    gt(usersTable.pendingEmailExpiresAt, new Date()),
    eq(usersTable.isDeleted, false),
  ));
  if (!pending?.pendingEmail) return res.status(400).json({ error: "Invalid or expired link" });
  const [taken] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.email, pending.pendingEmail), ne(usersTable.id, pending.id)));
  if (taken) return res.status(409).json({ error: "That email address is already in use" });
  // Atomic consume: only the request that still matches the token wins.
  const [updated] = await db.update(usersTable).set({
    email: pending.pendingEmail,
    emailVerified: true,
    pendingEmail: null,
    pendingEmailTokenHash: null,
    pendingEmailExpiresAt: null,
    authVersion: sql`${usersTable.authVersion} + 1`,
    updatedAt: new Date(),
  }).where(and(
    eq(usersTable.id, pending.id),
    eq(usersTable.pendingEmailTokenHash, hashToken(token)),
  )).returning({ id: usersTable.id, email: usersTable.email });
  if (!updated) return res.status(400).json({ error: "Invalid or expired link" });
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, updated.id));
  disconnectUserSockets(updated.id);
  await invalidateUserCache(updated.id);
  return res.json({
    success: true,
    email: updated.email,
    sessionsRevoked: true,
    message: "Email changed. Every signed-in session was signed out; sign in again with your new email.",
  });
};

async function revokeAllSessions(userId: number) {
  await db.update(usersTable)
    .set({ authVersion: sql`${usersTable.authVersion} + 1`, updatedAt: new Date() })
    .where(eq(usersTable.id, userId));
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, userId));
  disconnectUserSockets(userId);
  await invalidateUserCache(userId);
}

/**
 * Deactivate: profile/posts hidden, sessions revoked, nothing deleted.
 * Signing back in reactivates.
 */
export const deactivateAccount = async (req: Request, res: Response) => {
  const userId = getUserIdFromAuth(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  await db.update(usersTable).set({
    deactivatedAt: new Date(),
    ...(reauth.remainingRecoveryCodeHashes
      ? { twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes }
      : {}),
  }).where(eq(usersTable.id, userId));
  await revokeAllSessions(userId);
  const { deleteCachePattern } = await import("../../lib/cache");
  await deleteCachePattern("feed:*");
  await deleteCachePattern("trending:*");
  return res.json({
    success: true,
    deactivated: true,
    sessionsRevoked: true,
    message: "Account deactivated. Your profile and posts are hidden and every session was signed out. Sign in again any time to reactivate.",
  });
};

export const resendVerification = async (req: Request, res: Response) => {
  const email = String(req.body?.email || "").toLowerCase().trim();
  if (!email) return res.json({ success: true });
  const [user] = await db.select().from(usersTable).where(and(eq(usersTable.email, email), eq(usersTable.isDeleted, false)));
  if (user && !user.emailVerified) {
    const verificationToken = await createEmailVerification(user.id);
    const verificationUrl = `${getPublicAppUrl()}/verify-email?token=${encodeURIComponent(verificationToken)}`;
    const result = await sendEmail({
      to: email,
      subject: "Verify your QuillHive email",
      html: `<p>Please verify your QuillHive email address.</p><p><a href="${verificationUrl}">Verify your email</a></p><p>This link expires in 24 hours.</p>`,
      text: `Verify your QuillHive email: ${verificationUrl}\nThis link expires in 24 hours.`,
    });
    if (!result.ok) {
      // Log only; surfacing failure only for existing unverified
      // accounts would enumerate them.
      logger.warn({ userId: user.id, reason: result.error }, "Verification email unavailable");
    }
    if (exposeDevTokens()) {
      return res.json({ success: true, emailSent: result.ok, devVerificationToken: verificationToken, devVerificationUrl: verificationUrl, message: result.ok ? "Verification email sent." : result.error });
    }
  }
  return res.json({ success: true });
};

export const exportMyData = async (req: Request, res: Response) => {
  const userId = getUserIdFromAuth(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "Not found" });

  // The export is the whole account in one file (profile, posts,
  // messages sent, earnings, sessions): a stolen session alone must
  // not be able to download it. Same re-authentication proof as
  // deleting/deactivating the account.
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });
  if (reauth.remainingRecoveryCodeHashes) {
    await db.update(usersTable)
      .set({ twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes })
      .where(eq(usersTable.id, userId));
  }

  // Bounded per section (resource burn): the export notes truncation
  // instead of silently returning a partial history as if complete.
  const LIMIT = 5000;
  const [
    posts, comments, following, followers, likes, savedPosts,
    workHistory, education, notifications, oauthAccounts, passkeys,
    muted, safety, sessions, earnings, withdrawals, boosts,
    applications, opportunities, serviceListings, commissions,
    sentMessages, participations,
  ] = await Promise.all([
    db.select().from(postsTable).where(eq(postsTable.authorId, userId)).limit(LIMIT),
    db.select().from(commentsTable).where(eq(commentsTable.authorId, userId)).limit(LIMIT),
    db.select().from(followsTable).where(eq(followsTable.followerId, userId)).limit(LIMIT),
    db.select().from(followsTable).where(eq(followsTable.followingId, userId)).limit(LIMIT),
    db.select().from(likesTable).where(eq(likesTable.userId, userId)).limit(LIMIT),
    db.select().from(savedPostsTable).where(eq(savedPostsTable.userId, userId)).limit(LIMIT),
    db.select().from(workHistoryTable).where(eq(workHistoryTable.userId, userId)).limit(LIMIT),
    db.select().from(educationHistoryTable).where(eq(educationHistoryTable.userId, userId)).limit(LIMIT),
    db.select().from(notificationsTable).where(eq(notificationsTable.userId, userId))
      .orderBy(desc(notificationsTable.createdAt)).limit(LIMIT),
    db.select({
      provider: oauthAccountsTable.provider,
      email: oauthAccountsTable.email,
      createdAt: oauthAccountsTable.createdAt,
    }).from(oauthAccountsTable).where(eq(oauthAccountsTable.userId, userId)),
    db.select({
      deviceName: passkeysTable.deviceName,
      createdAt: passkeysTable.createdAt,
      lastUsedAt: passkeysTable.lastUsedAt,
    }).from(passkeysTable).where(eq(passkeysTable.userId, userId)),
    db.select({ mutedId: mutedUsersTable.mutedId, createdAt: mutedUsersTable.createdAt })
      .from(mutedUsersTable).where(eq(mutedUsersTable.muterId, userId)).limit(LIMIT),
    db.select().from(safetyPreferencesTable).where(eq(safetyPreferencesTable.userId, userId)),
    db.select({
      userAgent: sessionsTable.userAgent,
      createdAt: sessionsTable.createdAt,
      expiresAt: sessionsTable.expiresAt,
    }).from(sessionsTable).where(eq(sessionsTable.userId, userId)).limit(LIMIT),
    db.select().from(creatorEarningsTable).where(eq(creatorEarningsTable.creatorId, userId)).limit(LIMIT),
    db.select().from(creatorWithdrawRequestsTable)
      .where(eq(creatorWithdrawRequestsTable.creatorId, userId)).limit(LIMIT),
    db.select().from(boostRequestsTable).where(eq(boostRequestsTable.userId, userId)).limit(LIMIT),
    db.select().from(opportunityApplicationsTable)
      .where(eq(opportunityApplicationsTable.applicantId, userId)).limit(LIMIT),
    db.select().from(jobsTable).where(eq(jobsTable.authorId, userId)).limit(LIMIT),
    db.select().from(serviceListingsTable).where(eq(serviceListingsTable.creatorId, userId)).limit(LIMIT),
    db.select().from(commissionRequestsTable).where(or(
      eq(commissionRequestsTable.fromUserId, userId),
      eq(commissionRequestsTable.toCreatorId, userId),
    )).limit(LIMIT),
    db.select().from(messagesTable).where(eq(messagesTable.senderId, userId))
      .orderBy(desc(messagesTable.createdAt)).limit(LIMIT),
    db.select().from(conversationParticipantsTable)
      .where(eq(conversationParticipantsTable.userId, userId)).limit(LIMIT),
  ]);

  // Received messages are other people's words: metadata only, content
  // redacted. Sent messages are the exporter's own and included whole.
  const conversationIds = participations.map((row) => row.conversationId);
  const receivedMessages = conversationIds.length === 0 ? [] : await db
    .select({
      id: messagesTable.id,
      conversationId: messagesTable.conversationId,
      senderId: messagesTable.senderId,
      createdAt: messagesTable.createdAt,
    })
    .from(messagesTable)
    .where(and(
      inArray(messagesTable.conversationId, conversationIds),
      ne(messagesTable.senderId, userId),
    ))
    .orderBy(desc(messagesTable.createdAt))
    .limit(LIMIT);

  const {
    passwordHash, passwordResetTokenHash, passwordResetExpires, twoFactorSecret,
    twoFactorRecoveryCodeHashes, pendingEmailTokenHash, pendingEmailExpiresAt,
    signupIpHash, lastKnownIPHash, ...safeUser
  } = user as any;
  const sections: Record<string, unknown[]> = {
    posts, comments, following, followers, likes, savedPosts, workHistory,
    education, notifications, mutedUsers: muted, sessions, earnings,
    withdrawals, boosts, applications, opportunities, serviceListings,
    commissions, sentMessages, receivedMessages,
  };
  const truncated = Object.entries(sections)
    .filter(([, rows]) => rows.length >= LIMIT)
    .map(([name]) => name);
  res.setHeader("Content-Disposition", `attachment; filename="quillhive-export-${userId}.json"`);
  res.setHeader("Content-Type", "application/json");
  return res.send(JSON.stringify({
    exportedAt: new Date().toISOString(),
    notes: [
      "Credential material (password hash, 2FA secret/recovery codes, tokens, session hashes, IP hashes) is never exported.",
      "Messages you received are listed as metadata only; their content belongs to the sender and is redacted.",
      ...(truncated.length > 0
        ? [`These sections hit the ${LIMIT}-row export limit and may be incomplete: ${truncated.join(", ")}.`]
        : []),
    ],
    user: safeUser,
    connectedAccounts: oauthAccounts,
    passkeys,
    safetyPreferences: safety[0] ?? null,
    ...sections,
  }, null, 2));
};

export const deleteMyAccount = async (req: Request, res: Response) => {
  const userId = getUserIdFromAuth(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const confirm = String(req.body?.confirm || "");
  if (confirm !== "DELETE") {
    return res.status(400).json({ error: "Type DELETE to confirm" });
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) return res.status(404).json({ error: "User not found" });
  const reauth = verifyReauth(user, req.body ?? {});
  if (!reauth.ok) return res.status(403).json({ error: reauth.error, code: reauth.code });

  // Default for older clients is immediate; Settings offers the grace
  // period explicitly. Grace = hidden now, permanently deleted after
  // DELETION_GRACE_DAYS, cancelled by signing back in.
  const mode = req.body?.mode === "grace" ? "grace" : "immediate";
  if (mode === "grace") {
    const deletionScheduledAt = new Date(Date.now() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
    await db.update(usersTable).set({
      deactivatedAt: new Date(),
      deletionScheduledAt,
      ...(reauth.remainingRecoveryCodeHashes
        ? { twoFactorRecoveryCodeHashes: reauth.remainingRecoveryCodeHashes }
        : {}),
    }).where(eq(usersTable.id, userId));
    await revokeAllSessions(userId);
    const { deleteCachePattern } = await import("../../lib/cache");
    await deleteCachePattern("feed:*");
    await deleteCachePattern("trending:*");
    return res.json({
      success: true,
      mode,
      deletionScheduledAt: deletionScheduledAt.toISOString(),
      sessionsRevoked: true,
      message: `Your account is hidden now and will be permanently deleted on ${deletionScheduledAt.toDateString()}. Sign in before then to cancel.`,
    });
  }

  await permanentlyDeleteAccountData(userId);
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) await destroySession(auth.slice(7));
  return res.json({
    success: true,
    mode,
    sessionsRevoked: true,
    message: "Your account and personal data were permanently deleted. Payment and moderation records are kept anonymised where required.",
  });
};
