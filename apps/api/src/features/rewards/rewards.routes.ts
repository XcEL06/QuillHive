import { Router, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import {
  commentsTable,
  postsTable,
  referralAttributionsTable,
  userTrustScoresTable,
  usersTable,
} from "@workspace/db/schema";
import { and, count, desc, eq, gte, inArray } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { calculateCoinBalance, getOrCreateReferralCode } from "./rewards.service";
import {
  MAX_REWARDED_REFERRALS_LIFETIME,
  MAX_REWARDED_REFERRALS_PER_DAY,
  nextReferralMilestone,
} from "./referralPolicy";

interface AuthedRequest extends Request {
  currentUser: { id: number; role: string };
}

export const rewardsRouter = Router();

const REFERRALS_PAGE_SIZE = 100;

async function getActivityCounts(userIds: number[]): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  if (userIds.length === 0) return result;

  const [posts, comments] = await Promise.all([
    db.select({ userId: postsTable.authorId, total: count() })
      .from(postsTable)
      .where(and(inArray(postsTable.authorId, userIds), eq(postsTable.isDeleted, false)))
      .groupBy(postsTable.authorId),
    db.select({ userId: commentsTable.authorId, total: count() })
      .from(commentsTable)
      .where(inArray(commentsTable.authorId, userIds))
      .groupBy(commentsTable.authorId),
  ]);

  for (const item of [...posts, ...comments]) {
    result.set(item.userId, (result.get(item.userId) ?? 0) + Number(item.total));
  }
  return result;
}

function shareUrl(code: string): string {
  const origin = getAppUrl().replace(/\/+$/, "");
  return `${origin}/signup?invite=${encodeURIComponent(code)}`;
}

rewardsRouter.get("/mine", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedRequest).currentUser.id;
  const [enabled, rewardsEnabled, coinsEnabled] = await Promise.all([
    isFeatureEnabled("referral_program_enabled"),
    isFeatureEnabled("referral_rewards_enabled"),
    isFeatureEnabled("quillhive_coins_enabled"),
  ]);

  // The personal link only exists while the program is on; counts and
  // history stay visible afterwards so past referrals never vanish.
  let referral: { code: string; shareUrl: string } | null = null;
  if (enabled) {
    const invite = await getOrCreateReferralCode(userId);
    referral = { code: invite.code, shareUrl: shareUrl(invite.code) };
  }

  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [attributedRows, statusRows, [creditedTodayRow]] = await Promise.all([
    db.select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      joinedAt: usersTable.createdAt,
      status: referralAttributionsTable.status,
      rewardBonus: referralAttributionsTable.rewardBonus,
    })
      .from(usersTable)
      .leftJoin(
        referralAttributionsTable,
        and(
          eq(referralAttributionsTable.referredUserId, usersTable.id),
          eq(referralAttributionsTable.inviterId, userId),
        ),
      )
      .where(and(eq(usersTable.referredBy, userId), eq(usersTable.isDeleted, false)))
      .orderBy(desc(usersTable.createdAt))
      .limit(REFERRALS_PAGE_SIZE),
    db.select({ status: referralAttributionsTable.status, total: count() })
      .from(referralAttributionsTable)
      .where(eq(referralAttributionsTable.inviterId, userId))
      .groupBy(referralAttributionsTable.status),
    db.select({ total: count() })
      .from(referralAttributionsTable)
      .where(and(
        eq(referralAttributionsTable.inviterId, userId),
        eq(referralAttributionsTable.status, "credited"),
        gte(referralAttributionsTable.createdAt, dayAgo),
      )),
  ]);

  const byStatus = new Map(statusRows.map((row) => [row.status, Number(row.total)]));
  const referrals = attributedRows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    joinedAt: row.joinedAt,
    // Backfilled/legacy rows have no attribution status; they were
    // attributed before reward tracking existed.
    status: row.status ?? "attributed",
    rewardBonus: Number(row.rewardBonus ?? 0),
  }));

  const [[attributedCountRow]] = await Promise.all([
    db.select({ total: count() }).from(usersTable)
      .where(and(eq(usersTable.referredBy, userId), eq(usersTable.isDeleted, false))),
  ]);
  const totalReferrals = Number(attributedCountRow?.total ?? 0);
  const counts = {
    total: totalReferrals,
    credited: byStatus.get("credited") ?? 0,
    creditedToday: Number(creditedTodayRow?.total ?? 0),
    capped: (byStatus.get("daily_cap") ?? 0) + (byStatus.get("lifetime_cap") ?? 0),
    rewardsDisabled: byStatus.get("rewards_disabled") ?? 0,
    // Flagged attempts are counted for transparency but the accounts are
    // never listed (they were not attributed).
    flagged: (byStatus.get("flagged_self") ?? 0) + (byStatus.get("flagged_same_network") ?? 0),
  };

  let coinBreakdown = { trustCoins: 0, referralCoins: 0, activityCoins: 0, totalCoins: 0 };
  if (coinsEnabled) {
    const [[trust], activityCounts] = await Promise.all([
      db.select({ trustScore: userTrustScoresTable.uti })
        .from(userTrustScoresTable)
        .where(eq(userTrustScoresTable.userId, userId))
        .limit(1),
      getActivityCounts([userId]),
    ]);
    coinBreakdown = calculateCoinBalance({
      trustScore: trust?.trustScore === null || trust?.trustScore === undefined ? null : Number(trust.trustScore),
      referralCount: totalReferrals,
      activityCount: activityCounts.get(userId) ?? 0,
    });
  }

  return res.json({
    enabled,
    rewardsEnabled,
    coinsEnabled,
    referral,
    referrals,
    referralsShown: referrals.length,
    counts,
    caps: {
      rewardedPerDay: MAX_REWARDED_REFERRALS_PER_DAY,
      rewardedLifetime: MAX_REWARDED_REFERRALS_LIFETIME,
    },
    nextMilestone: nextReferralMilestone(totalReferrals),
    ...coinBreakdown,
  });
});
