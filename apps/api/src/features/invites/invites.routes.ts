import { Router, type IRouter, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import { inviteCodesTable, loginEventsTable, referralAttributionsTable, usersTable } from "@workspace/db/schema";
import { eq, and, gt, gte, isNull, or, count, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { getOrCreateReferralCode } from "../rewards/rewards.service";
import { decideReferral, REFERRAL_TRUST_BONUS } from "../rewards/referralPolicy";
import { rateLimit } from "../../middleware/rateLimit";
import { parsePagination } from "../../lib/pagination";

interface AuthedReq extends Request {
  currentUser: { id: number };
}

export const invitesRouter: IRouter = Router();

function shareUrl(code: string): string {
  const origin = getAppUrl().replace(/\/+$/, "");
  return `${origin}/signup?invite=${encodeURIComponent(code)}`;
}

invitesRouter.post("/generate", requireAuth, rateLimit({ windowMs: 60 * 60_000, max: 20, prefix: "invite-generate" }), async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  if (!(await isFeatureEnabled("referral_program_enabled"))) {
    res.status(404).json({ error: "The referral program is not available right now." });
    return;
  }

  // Idempotent: every user has exactly one reusable code; asking again
  // returns the same link instead of minting a new one.
  const invite = await getOrCreateReferralCode(userId);
  res.json({ invite, shareUrl: shareUrl(invite.code) });
});

invitesRouter.get("/mine", requireAuth, async (req: Request, res: Response) => {
  if (!(await isFeatureEnabled("referral_program_enabled"))) {
    res.status(404).json({ error: "The referral program is not available right now." });
    return;
  }
  const userId = (req as AuthedReq).currentUser.id;
  const { limit, offset, page } = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 });
  const invite = await getOrCreateReferralCode(userId);
  const codes = await db
    .select()
    .from(inviteCodesTable)
    .where(eq(inviteCodesTable.createdBy, userId))
    .orderBy(inviteCodesTable.createdAt)
    .limit(limit)
    .offset(offset);
  const [[{ totalInvited }], [{ credited }]] = await Promise.all([
    db.select({ totalInvited: count() }).from(usersTable)
      .where(and(eq(usersTable.referredBy, userId), eq(usersTable.isDeleted, false))),
    db.select({ credited: count() }).from(referralAttributionsTable)
      .where(and(eq(referralAttributionsTable.inviterId, userId), eq(referralAttributionsTable.status, "credited"))),
  ]);
  res.json({
    invite,
    shareUrl: shareUrl(invite.code),
    codes,
    totalInvited: Number(totalInvited),
    creditedReferrals: Number(credited),
    page,
    limit,
  });
});

invitesRouter.get("/validate/:code", rateLimit({ windowMs: 15 * 60_000, max: 30, prefix: "invite-validate" }), async (req: Request, res: Response) => {
  if (!(await isFeatureEnabled("referral_program_enabled"))) {
    return res.json({ valid: false, programEnabled: false });
  }
  const code = String(req.params["code"] || "").trim().slice(0, 64).toUpperCase();
  if (!code) return res.json({ valid: false, programEnabled: true });
  const [invite] = await db
    .select({ code: inviteCodesTable.code })
    .from(inviteCodesTable)
    .where(
      and(
        eq(inviteCodesTable.code, code),
        eq(inviteCodesTable.isActive, true),
        or(
          isNull(inviteCodesTable.expiresAt),
          and(gt(inviteCodesTable.expiresAt, new Date()), isNull(inviteCodesTable.usedBy)),
        ),
      ),
    );
  // Never reveal who owns the code to an unauthenticated visitor.
  res.json({ valid: Boolean(invite), programEnabled: true, ...(invite ? { code: invite.code } : {}) });
});

/**
 * Attribute a new signup to the owner of `code`, applying the referral
 * policy (self-referral, unavailable inviter, same-network, reward caps).
 * Returns the inviter id only when the referral is attributed; the caller
 * also writes users.referred_by, which this function has already set in
 * the same transaction, so the two can never disagree.
 */
export async function consumeInvite(code: string, newUserId: number): Promise<number | null> {
  // While the referral program is off, invite links neither attribute a
  // referral nor trigger rewards; the account itself is unaffected.
  if (!(await isFeatureEnabled("referral_program_enabled"))) return null;
  const upper = code.trim().toUpperCase();
  if (!upper) return null;
  const now = new Date();
  const [invite] = await db
    .select()
    .from(inviteCodesTable)
    .where(and(
      eq(inviteCodesTable.code, upper),
      eq(inviteCodesTable.isActive, true),
      or(
        isNull(inviteCodesTable.expiresAt),
        and(gt(inviteCodesTable.expiresAt, now), isNull(inviteCodesTable.usedBy)),
      ),
    ));
  if (!invite) return null;

  const rewardsEnabled = await isFeatureEnabled("referral_rewards_enabled");

  const outcome = await db.transaction(async (tx) => {
    // Serialize attributions per inviter so daily/lifetime caps and the
    // one-attribution-per-account rule hold under concurrent signups.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(742014, ${invite.createdBy})`);

    const [existing] = await tx
      .select({ id: referralAttributionsTable.id })
      .from(referralAttributionsTable)
      .where(eq(referralAttributionsTable.referredUserId, newUserId))
      .limit(1);
    if (existing) return null;

    const [newUser] = await tx
      .select({
        username: usersTable.username,
        displayName: usersTable.displayName,
        signupIpHash: usersTable.signupIpHash,
        referredBy: usersTable.referredBy,
      })
      .from(usersTable)
      .where(eq(usersTable.id, newUserId));
    if (!newUser || newUser.referredBy !== null) return null;

    const [inviter] = await tx
      .select({
        signupIpHash: usersTable.signupIpHash,
        isDeleted: usersTable.isDeleted,
        isBanned: usersTable.isBanned,
        isAi: usersTable.isAi,
      })
      .from(usersTable)
      .where(eq(usersTable.id, invite.createdBy));
    if (!inviter) return null;

    // Same-network fingerprint: the inviter signed up from, or recently
    // logged in from, the same IP hash as this new account.
    let sameNetwork = Boolean(
      newUser.signupIpHash && inviter.signupIpHash === newUser.signupIpHash,
    );
    if (!sameNetwork && newUser.signupIpHash) {
      const recentLoginWindow = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
      const [matchingLogin] = await tx
        .select({ id: loginEventsTable.id })
        .from(loginEventsTable)
        .where(and(
          eq(loginEventsTable.userId, invite.createdBy),
          eq(loginEventsTable.ipHash, newUser.signupIpHash),
          gte(loginEventsTable.createdAt, recentLoginWindow),
        ))
        .limit(1);
      sameNetwork = Boolean(matchingLogin);
    }

    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [[{ creditedLifetime }], [{ creditedLast24h }], [{ attributedTotal }]] = await Promise.all([
      tx.select({ creditedLifetime: count() }).from(referralAttributionsTable)
        .where(and(eq(referralAttributionsTable.inviterId, invite.createdBy), eq(referralAttributionsTable.status, "credited"))),
      tx.select({ creditedLast24h: count() }).from(referralAttributionsTable)
        .where(and(
          eq(referralAttributionsTable.inviterId, invite.createdBy),
          eq(referralAttributionsTable.status, "credited"),
          gte(referralAttributionsTable.createdAt, dayAgo),
        )),
      tx.select({ attributedTotal: count() }).from(usersTable)
        .where(and(eq(usersTable.referredBy, invite.createdBy), eq(usersTable.isDeleted, false))),
    ]);

    const decision = decideReferral({
      inviterId: invite.createdBy,
      newUserId,
      inviterDeleted: inviter.isDeleted,
      inviterBanned: inviter.isBanned,
      inviterIsAi: inviter.isAi,
      sameNetwork,
      rewardsEnabled,
      creditedLast24h: Number(creditedLast24h),
      creditedLifetime: Number(creditedLifetime),
    });

    // One-time (expiring) codes are claimed atomically; reusable personal
    // codes (expiresAt null) are never marked used.
    if (invite.expiresAt !== null) {
      const [claimed] = await tx
        .update(inviteCodesTable)
        .set({ usedBy: newUserId, usedAt: new Date() })
        .where(and(
          eq(inviteCodesTable.id, invite.id),
          eq(inviteCodesTable.isActive, true),
          gt(inviteCodesTable.expiresAt, now),
          isNull(inviteCodesTable.usedBy),
        ))
        .returning({ id: inviteCodesTable.id });
      if (!claimed) return null;
    }

    const [attribution] = await tx
      .insert(referralAttributionsTable)
      .values({
        inviterId: invite.createdBy,
        referredUserId: newUserId,
        inviteCodeId: invite.id,
        status: decision.status,
        rewardBonus: decision.rewardEligible ? REFERRAL_TRUST_BONUS : 0,
      })
      .onConflictDoNothing({ target: referralAttributionsTable.referredUserId })
      .returning({ id: referralAttributionsTable.id });
    if (!attribution) return null;

    if (decision.attributed) {
      await tx.update(usersTable)
        .set({ referredBy: invite.createdBy })
        .where(and(eq(usersTable.id, newUserId), isNull(usersTable.referredBy)));
    }

    return {
      decision,
      newUserName: newUser.displayName || newUser.username || "Someone",
      referralCount: Number(attributedTotal) + (decision.attributed ? 1 : 0),
    };
  });

  if (!outcome) return null;
  const { decision, newUserName: name, referralCount } = outcome;

  // Best-effort side effects after the attribution is durable: trust
  // bonus (idempotent via the reputation event key), inviter
  // notification, and an admin alert for flagged attempts.
  void (async () => {
    try {
      const { notify } = await import("../notifications/notification.service");
      if (decision.flagged) {
        const admins = await db
          .select({ id: usersTable.id })
          .from(usersTable)
          .where(and(
            or(eq(usersTable.role, "admin"), eq(usersTable.role, "super_admin")),
            eq(usersTable.isDeleted, false),
          ));
        await Promise.all(admins.map((admin) => notify({
          userId: admin.id,
          actorId: 0,
          type: "admin_alert",
          title: "Suspicious referral flagged",
          message: decision.status === "flagged_self"
            ? `Account ${invite.createdBy} tried to refer itself. No attribution or reward was given.`
            : `A referral for user ${invite.createdBy} matched the inviter's network fingerprint. It was not attributed or rewarded; review it in Admin → Referrals.`,
          url: "/admin",
        })));
        return;
      }
      if (!decision.attributed) return;

      if (decision.rewardEligible) {
        const { addReputationEvent } = await import("../trust/reputation.service");
        const { updateUserTrustScore } = await import("../trust/trust.service");
        await addReputationEvent(
          invite.createdBy,
          "milestone",
          "referral_reward",
          REFERRAL_TRUST_BONUS,
          `referral:${invite.id}:${newUserId}`,
        );
        await updateUserTrustScore(invite.createdBy);
      }

      const MILESTONES: Record<number, string> = {
        1: `🎉 ${name} just joined using your invite!`,
        3: `🚀 ${name} joined - that's 3 referrals!`,
        10: `🏆 10 friends joined through your link! You've reached Elite Referrer status.`,
        25: `👑 Incredible - 25 referrals! You've unlocked the Ambassador tier.`,
        50: `🌟 50 referrals! You've reached the referral reward cap, thank you for growing the hive.`,
      };
      // Never promise a reward that was capped or switched off.
      const message = MILESTONES[referralCount]
        ?? `🎁 ${name} joined using your invite! (Referral #${referralCount})`;
      await notify({
        userId: invite.createdBy,
        actorId: newUserId,
        type: "referral_reward",
        message,
      });
    } catch { /* best-effort */ }
  })();

  return decision.attributed ? invite.createdBy : null;
}
