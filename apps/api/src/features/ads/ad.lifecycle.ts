import { db } from "@workspace/db";
import { adCampaignsTable, adEventsTable, type AdCampaign } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { unsuspendedAdWindow } from "./ad.logic";
import { notify } from "../notifications/notification.service";
import { logger } from "../../lib/logger";

/**
 * Paid-campaign lifecycle transitions shared by the ads router and the
 * admin feature-flag toggle:
 *  - expiry/cap completion (lazy, so stats are right between cron runs)
 *  - suspend/unsuspend when ads_enabled flips, so the platform toggle
 *    never burns an advertiser's paid days
 *  - refund-credit recording for payments that cannot activate a
 *    campaign (duplicate payment, payment after rejection/expiry,
 *    partial payment), idempotent per gateway reference
 */

/** Complete active campaigns past their end date or at their cap. */
export async function completeExpiredAds(now = new Date()): Promise<number> {
  const completed = await db.update(adCampaignsTable)
    .set({ status: "completed", updatedAt: now })
    .where(and(
      eq(adCampaignsTable.status, "active"),
      sql`(${adCampaignsTable.endsAt} <= ${now} OR ${adCampaignsTable.impressions} >= ${adCampaignsTable.impressionCap})`,
    ))
    .returning({ id: adCampaignsTable.id, advertiserId: adCampaignsTable.advertiserId, headline: adCampaignsTable.headline });
  for (const ad of completed) {
    void notify({
      userId: ad.advertiserId,
      type: "system",
      title: "Your ad finished",
      message: `"${ad.headline}" has completed its campaign.`,
      url: "/ads",
    }).catch(() => {});
  }
  return completed.length;
}

/**
 * ads_enabled turned OFF: every running campaign suspends. Delivery and
 * tracking are already gated by the flag; suspension additionally stops
 * the paid clock. Paused campaigns are untouched (their clock is already
 * stopped and resume shifts the end past the whole off period).
 */
export async function suspendActiveAds(now = new Date()): Promise<number> {
  await completeExpiredAds(now);
  const suspended = await db.update(adCampaignsTable)
    .set({ status: "suspended", suspendedAt: now, updatedAt: now })
    .where(eq(adCampaignsTable.status, "active"))
    .returning({ id: adCampaignsTable.id });
  if (suspended.length > 0) {
    logger.info({ count: suspended.length }, "ads suspended (ads_enabled off)");
  }
  return suspended.length;
}

/**
 * ads_enabled turned ON: suspended campaigns resume with their paid
 * window shifted by the suspended duration. Campaigns paid for while
 * ads were off (null window) start their full duration now. Campaigns
 * already at their impression cap complete instead of resuming.
 */
export async function unsuspendAds(now = new Date()): Promise<number> {
  const suspended = await db.select().from(adCampaignsTable)
    .where(eq(adCampaignsTable.status, "suspended"));
  let resumed = 0;
  for (const campaign of suspended) {
    if (campaign.impressions >= campaign.impressionCap) {
      await db.update(adCampaignsTable)
        .set({ status: "completed", suspendedAt: null, updatedAt: now })
        .where(and(eq(adCampaignsTable.id, campaign.id), eq(adCampaignsTable.status, "suspended")));
      continue;
    }
    const window = unsuspendedAdWindow(campaign, now);
    const updated = await db.update(adCampaignsTable)
      .set({
        status: "active",
        startsAt: window.startsAt,
        endsAt: window.endsAt,
        suspendedAt: null,
        updatedAt: now,
      })
      .where(and(eq(adCampaignsTable.id, campaign.id), eq(adCampaignsTable.status, "suspended")))
      .returning({ id: adCampaignsTable.id });
    if (updated.length > 0) {
      resumed += 1;
      void notify({
        userId: campaign.advertiserId,
        type: "system",
        title: "📣 Your ad is live!",
        message: `"${campaign.headline}" is running again as a sponsored post. Time while ads were paused did not count against your campaign.`,
        url: "/ads",
      }).catch(() => {});
    }
  }
  if (resumed > 0) logger.info({ count: resumed }, "ads unsuspended (ads_enabled on)");
  return resumed;
}

/** Apply the ads_enabled toggle to paid campaigns. Safe to re-run. */
export async function applyAdsEnabledToggle(enabled: boolean, now = new Date()): Promise<void> {
  if (enabled) await unsuspendAds(now);
  else await suspendActiveAds(now);
}

/**
 * Record a refund credit owed for a verified payment that did not (or
 * cannot) activate the campaign. Idempotent per gateway reference via an
 * ad_events row: webhook retries / verify-return repeats with the same
 * reference credit exactly once. Returns true when a new credit landed.
 */
export async function recordAdRefundCredit(
  campaign: Pick<AdCampaign, "id" | "advertiserId" | "headline">,
  gateway: "flutterwave" | "stripe",
  reference: string,
  amountCents: number,
  reason: string,
): Promise<boolean> {
  if (!Number.isInteger(amountCents) || amountCents <= 0) return false;
  const dedupeKey = `${gateway}:${reference}`.slice(0, 200);
  const credited = await db.transaction(async (tx) => {
    const inserted = await tx.insert(adEventsTable)
      .values({
        campaignId: campaign.id,
        viewerId: campaign.advertiserId,
        type: "payment_refund",
        dedupeKey,
      })
      .onConflictDoNothing()
      .returning({ id: adEventsTable.id });
    if (inserted.length === 0) return false;
    await tx.update(adCampaignsTable).set({
      // A previously refunded credit must not be owed twice: start fresh.
      refundCreditCents: sql`case when ${adCampaignsTable.refundStatus} = 'refunded' then ${amountCents} else ${adCampaignsTable.refundCreditCents} + ${amountCents} end`,
      refundStatus: "credit_owed",
      updatedAt: new Date(),
    }).where(eq(adCampaignsTable.id, campaign.id));
    return true;
  });
  if (credited) {
    logger.warn(
      { campaignId: campaign.id, gateway, amountCents, reason },
      "ad payment recorded as refund credit",
    );
    void notify({
      userId: campaign.advertiserId,
      type: "system",
      title: "Ad payment refund credit",
      message: `A payment of $${(amountCents / 100).toFixed(2)} for "${campaign.headline}" could not be applied to a running campaign (${reason}). A refund credit of that amount is owed to you. Contact support to claim it.`,
      url: "/ads",
    }).catch(() => {});
  }
  return credited;
}

/** Campaigns an admin may still reject/revoke. */
export const REJECTABLE_AD_STATUSES = ["pending_payment", "active", "paused", "suspended"] as const;

