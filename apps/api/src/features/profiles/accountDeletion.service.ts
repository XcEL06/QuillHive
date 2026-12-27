import { randomBytes } from "node:crypto";
import { db } from "@workspace/db";
import {
  apiKeysTable,
  commentsTable,
  commentLikesTable,
  commissionRequestsTable,
  conversationsTable,
  creatorProfilesTable,
  cvProfilesTable,
  educationHistoryTable,
  followsTable,
  likesTable,
  loginEmailChallengesTable,
  magicLinkTokensTable,
  mutedUsersTable,
  notificationsTable,
  oauthAccountsTable,
  passkeysTable,
  pushSubscriptionsTable,
  safetyPreferencesTable,
  savedPostsTable,
  workHistoryTable,
  creatorPaymentTransactionsTable,
  emailVerificationTokensTable,
  chainEntriesTable,
  chainsTable,
  jobsTable,
  opportunityApplicationsTable,
  postsTable,
  seriesTable,
  serviceListingsTable,
  sessionsTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, inArray, lte, or, sql } from "drizzle-orm";
import { disconnectUserSockets } from "../../lib/socket";
import { hashPassword } from "../../lib/auth";
import { deletePostsPermanently } from "../posts/post.service";
import { invalidateUserCache } from "./profile.service";

export const DELETION_GRACE_DAYS = 30;

/**
 * Permanently delete an account's data and scrub its identity.
 *
 * What goes: authored posts/comments/series/chains/jobs/listings,
 * profile fields, work/education/CV/creator profile, follows, likes,
 * saves, notifications, blocks/mutes, and every credential (password,
 * 2FA + recovery codes, OAuth links, passkeys, API keys, push
 * subscriptions, sessions, magic-link/verification/login tokens).
 * The row itself stays as an anonymised tombstone ("Deleted user",
 * deleted-<id>@deleted.invalid) so foreign keys from records that
 * must be retained — payment/withdrawal accounting, messages other
 * people received, moderation/support history — keep resolving
 * without exposing who the account was. The Settings copy says
 * exactly this; nothing here is restorable.
 */
export async function permanentlyDeleteAccountData(userId: number) {
  const deletedAt = new Date();
  await db.transaction(async (tx) => {
    const [account] = await tx.select({ email: usersTable.email })
      .from(usersTable).where(eq(usersTable.id, userId));
    const posts = await tx.select({ id: postsTable.id }).from(postsTable).where(eq(postsTable.authorId, userId));
    await deletePostsPermanently(posts.map(({ id }) => id), tx);

    const comments = await tx.select({ id: commentsTable.id })
      .from(commentsTable)
      .where(eq(commentsTable.authorId, userId));
    const commentIds = comments.map(({ id }) => id);
    if (commentIds.length > 0) {
      await tx.update(commentsTable).set({ parentCommentId: null })
        .where(inArray(commentsTable.parentCommentId, commentIds));
      await tx.delete(commentLikesTable).where(inArray(commentLikesTable.commentId, commentIds));
      await tx.delete(commentsTable).where(inArray(commentsTable.id, commentIds));
    }

    const series = await tx.select({ id: seriesTable.id })
      .from(seriesTable)
      .where(eq(seriesTable.userId, userId));
    const seriesIds = series.map(({ id }) => id);
    if (seriesIds.length > 0) {
      await tx.update(postsTable).set({ seriesId: null })
        .where(inArray(postsTable.seriesId, seriesIds));
      await tx.delete(seriesTable).where(inArray(seriesTable.id, seriesIds));
    }

    await tx.delete(chainEntriesTable).where(eq(chainEntriesTable.authorId, userId));
    await tx.delete(chainsTable).where(eq(chainsTable.creatorId, userId));

    const jobs = await tx.select({ id: jobsTable.id })
      .from(jobsTable)
      .where(eq(jobsTable.authorId, userId));
    const jobIds = jobs.map(({ id }) => id);
    if (jobIds.length > 0) {
      await tx.update(conversationsTable).set({ opportunityId: null })
        .where(inArray(conversationsTable.opportunityId, jobIds));
      await tx.delete(opportunityApplicationsTable).where(inArray(opportunityApplicationsTable.jobId, jobIds));
      await tx.delete(jobsTable).where(inArray(jobsTable.id, jobIds));
    }

    const serviceListings = await tx.select({ id: serviceListingsTable.id })
      .from(serviceListingsTable)
      .where(eq(serviceListingsTable.creatorId, userId));
    const serviceListingIds = serviceListings.map(({ id }) => id);
    if (serviceListingIds.length > 0) {
      await tx.update(commissionRequestsTable).set({ serviceListingId: null })
        .where(inArray(commissionRequestsTable.serviceListingId, serviceListingIds));
      await tx.update(creatorPaymentTransactionsTable).set({ serviceListingId: null })
        .where(inArray(creatorPaymentTransactionsTable.serviceListingId, serviceListingIds));
      await tx.delete(serviceListingsTable).where(inArray(serviceListingsTable.id, serviceListingIds));
    }

    await tx.delete(opportunityApplicationsTable).where(eq(opportunityApplicationsTable.applicantId, userId));
    await tx.delete(sessionsTable).where(eq(sessionsTable.userId, userId));
    await tx.delete(emailVerificationTokensTable).where(eq(emailVerificationTokensTable.userId, userId));
    // Revoke every credential and sign-in path.
    await tx.delete(oauthAccountsTable).where(eq(oauthAccountsTable.userId, userId));
    await tx.delete(passkeysTable).where(eq(passkeysTable.userId, userId));
    await tx.delete(apiKeysTable).where(eq(apiKeysTable.userId, userId));
    await tx.delete(pushSubscriptionsTable).where(eq(pushSubscriptionsTable.userId, userId));
    await tx.delete(loginEmailChallengesTable).where(eq(loginEmailChallengesTable.userId, userId));
    if (account?.email) {
      await tx.delete(magicLinkTokensTable).where(eq(magicLinkTokensTable.email, account.email));
    }
    // Personal graph/preference data.
    await tx.delete(followsTable).where(or(
      eq(followsTable.followerId, userId),
      eq(followsTable.followingId, userId),
    ));
    await tx.delete(likesTable).where(eq(likesTable.userId, userId));
    await tx.delete(savedPostsTable).where(eq(savedPostsTable.userId, userId));
    await tx.delete(notificationsTable).where(eq(notificationsTable.userId, userId));
    await tx.delete(mutedUsersTable).where(or(
      eq(mutedUsersTable.muterId, userId),
      eq(mutedUsersTable.mutedId, userId),
    ));
    await tx.delete(safetyPreferencesTable).where(eq(safetyPreferencesTable.userId, userId));
    await tx.delete(workHistoryTable).where(eq(workHistoryTable.userId, userId));
    await tx.delete(educationHistoryTable).where(eq(educationHistoryTable.userId, userId));
    await tx.delete(cvProfilesTable).where(eq(cvProfilesTable.userId, userId));
    await tx.delete(creatorProfilesTable).where(eq(creatorProfilesTable.userId, userId));

    await tx.update(usersTable).set({
      isDeleted: true,
      deletedAt,
      // Identity scrub: the tombstone must not keep the person's
      // handle, email, name, photo or profile details.
      username: `deleted_${userId}`,
      email: `deleted-${userId}@deleted.invalid`,
      pendingEmail: null,
      pendingEmailTokenHash: null,
      pendingEmailExpiresAt: null,
      displayName: "Deleted user",
      dateOfBirth: null,
      bio: null,
      headline: null,
      avatarUrl: null,
      coverUrl: null,
      website: null,
      location: null,
      country: null,
      facebook: null,
      linkedin: null,
      twitter: null,
      instagram: null,
      identityType: null,
      profileVisibility: "private",
      showEmail: false,
      showWebsite: false,
      showLocation: false,
      showPostsToEveryone: false,
      allowMessagesFromAnyone: false,
      showInSearch: false,
      emailVerified: false,
      hireMeEnabled: false,
      emailDigestEnabled: false,
      topicNotificationEnabled: false,
      notificationPrefs: null,
      quietHoursEnabled: false,
      quietHoursTimezone: null,
      deactivatedAt: null,
      deletionScheduledAt: null,
      signupIpHash: null,
      signupUserAgent: null,
      lastKnownIPHash: null,
      lastKnownCountry: null,
      lastKnownTimezone: null,
      passwordHash: hashPassword(randomBytes(32).toString("hex")),
      hasPassword: false,
      authVersion: sql`${usersTable.authVersion} + 1`,
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorRecoveryCodeHashes: null,
      passwordResetTokenHash: null,
      passwordResetExpires: null,
      updatedAt: deletedAt,
    }).where(eq(usersTable.id, userId));
  });
  await disconnectUserSockets(userId);
  await invalidateUserCache(userId);
  const { deleteCachePattern } = await import("../../lib/cache");
  await deleteCachePattern("feed:*");
  await deleteCachePattern("trending:*");
}

/**
 * Run due grace-period deletions. Called from the periodic jobs loop;
 * each account is deleted independently so one failure cannot block
 * the rest. Returns how many accounts were permanently deleted.
 */
export async function purgeDueAccountDeletions(now = new Date()): Promise<number> {
  const due = await db.select({ id: usersTable.id })
    .from(usersTable)
    .where(lte(usersTable.deletionScheduledAt, now))
    .limit(50);
  let purged = 0;
  for (const { id } of due) {
    try {
      await permanentlyDeleteAccountData(id);
      purged += 1;
    } catch {
      // Retried on the next run; the schedule row is untouched.
    }
  }
  return purged;
}
