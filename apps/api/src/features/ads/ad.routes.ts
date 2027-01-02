import { Router, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import {
  adminLogsTable,
  adCampaignsTable,
  adEventsTable,
  followsTable,
  topicFollowsTable,
  topicsTable,
  usersTable,
  type AdCampaign,
} from "@workspace/db/schema";
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, lte, ne, notInArray, sql } from "drizzle-orm";
import { requireAuth, requirePermission } from "../../middleware/admin";
import { verifyTransaction, verifyWebhookSignature, generateTxRef } from "../boost/flutterwave.service";
import {
  constructStripeEvent,
  createAdCheckoutSession,
  getStripePublishableKey,
  isStripeConfigured,
  retrieveCheckoutSession,
} from "../boost/stripe.service";
import { notify } from "../notifications/notification.service";
import { logger } from "../../lib/logger";
import { publicPaymentStatus } from "../../lib/paymentHealth";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import {
  AD_CPM_USD,
  AD_MAX_BUDGET_USD,
  AD_MAX_DURATION_DAYS,
  AD_MIN_BUDGET_USD,
  AD_MIN_DURATION_DAYS,
  adEventDedupeKey,
  adRefundCreditCents,
  effectiveAdStatus,
  isAdClickCountable,
  isAdEligibleForViewer,
  paymentCoversBudget,
  validateCreateAd,
  type ViewerContext,
} from "./ad.logic";
import {
  completeExpiredAds,
  recordAdRefundCredit,
  REJECTABLE_AD_STATUSES,
} from "./ad.lifecycle";
import {
  flutterwaveDiagnostics,
  flutterwaveNotConfiguredMessage,
  flutterwavePublicKeyFromEnv,
  orderAdsForDelivery,
  resumedAdEndsAt,
} from "../payments/money.logic";
import { flutterwaveErrorResponse } from "../payments/flutterwaveError";
import { requireFeatureFlag } from "../../middleware/featureFlag";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { getMutualBlockSet, isBlockedBetween } from "../safety/blocks.service";

/**
 * ads_enabled is enforced server-side for creating/paying/delivering ads.
 * Webhooks, payment verification, pause/resume and admin moderation stay
 * available when the flag is off so already-paid campaigns can fulfil,
 * finish, or be refunded instead of being stranded. Paid campaigns are
 * suspended (paid clock stopped) while the flag is off, see
 * ad.lifecycle.ts. Ads are platform revenue: creator_income_enabled
 * (the earnings toggle) deliberately has no effect on any route here.
 */
const requireAdsEnabled = requireFeatureFlag("ads_enabled");
const requireManageAds = requirePermission("manage_ads");

/**
 * Paid "Create Ad": dedicated sponsored posts in other users' feeds.
 * Fully separate from Boost (boost.routes.ts / boost_requests): separate
 * table, routes, payment references and UI. Only the payment gateway
 * service helpers are shared.
 */
export const adsRouter: Router = Router();

interface AuthedReq extends Request {
  currentUser: { id: number; role: string; email?: string; displayName?: string; isAi?: boolean };
}

function campaignId(req: Request): number | null {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function getOwnedCampaign(id: number, userId: number): Promise<AdCampaign | null> {
  const [campaign] = await db.select().from(adCampaignsTable)
    .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.advertiserId, userId)));
  return campaign ?? null;
}

type ActivationResult =
  | { ok: true; outcome: "activated" | "suspended" | "already_paid" | "refund_credited" }
  | { ok: false; error: string };

function storedPaymentReference(campaign: AdCampaign, gateway: "flutterwave" | "stripe"): string | null {
  return gateway === "flutterwave" ? campaign.flwTransactionId : campaign.stripeSessionId;
}

function paymentReferenceFields(gateway: "flutterwave" | "stripe", reference: string) {
  return gateway === "flutterwave"
    ? { flwTransactionId: reference }
    : { stripeSessionId: reference };
}

/**
 * Apply a VERIFIED gateway payment to a campaign, exactly once.
 *
 * - pending_payment + full USD payment -> active (or suspended, with the
 *   paid window not yet started, when ads_enabled is off).
 * - Same gateway reference again (webhook retry / verify-return) ->
 *   idempotent no-op.
 * - A second, different payment for an already-paid campaign, a payment
 *   arriving after rejection/expiry/completion, or a partial payment ->
 *   the money is recorded as a refund credit owed, never silently kept
 *   and never double-activating the campaign.
 * - Overpayment -> campaign runs on its budget; the excess is credited.
 */
async function activateCampaign(
  campaign: AdCampaign,
  gateway: "flutterwave" | "stripe",
  paidAmountCents: number,
  reference: string,
  verifiedCurrency: string,
): Promise<ActivationResult> {
  // Currency of the VERIFIED payment, not the campaign row: a cheap-currency
  // charge numerically matching the USD budget must not activate the ad.
  if (!paymentCoversBudget(paidAmountCents, verifiedCurrency, campaign.budgetCents)) {
    if (verifiedCurrency?.trim().toUpperCase() === "USD"
      && Number.isInteger(paidAmountCents) && paidAmountCents > 0
      && paidAmountCents < campaign.budgetCents) {
      await recordAdRefundCredit(campaign, gateway, reference, paidAmountCents,
        "partial payment below the campaign budget");
      return { ok: false, error: "Payment amount does not cover this campaign budget; the partial payment was recorded as a refund credit" };
    }
    return { ok: false, error: "Payment amount or currency does not cover this campaign budget" };
  }

  if (campaign.paidAmountCents != null) {
    if (storedPaymentReference(campaign, gateway) === reference) {
      return { ok: true, outcome: "already_paid" };
    }
    await recordAdRefundCredit(campaign, gateway, reference, paidAmountCents,
      "duplicate payment for an already-paid campaign");
    return { ok: true, outcome: "refund_credited" };
  }

  const now = new Date();
  const excessCents = paidAmountCents - campaign.budgetCents;

  if (campaign.status !== "pending_payment") {
    // Paid, but the campaign can no longer run (rejected/expired/completed
    // before the webhook landed) or is already running without a recorded
    // payment (legacy row). Record the payment; credit it back in full
    // when the campaign never ran.
    const neverRan = ["rejected", "expired", "completed"].includes(campaign.status)
      && campaign.startsAt == null;
    const updated = await db.update(adCampaignsTable).set({
      paymentGateway: gateway,
      paidAmountCents,
      updatedAt: now,
      ...paymentReferenceFields(gateway, reference),
    }).where(and(
      eq(adCampaignsTable.id, campaign.id),
      isNull(adCampaignsTable.paidAmountCents),
    )).returning({ id: adCampaignsTable.id });
    if (updated.length === 0) {
      const [current] = await db.select().from(adCampaignsTable)
        .where(eq(adCampaignsTable.id, campaign.id));
      if (current && storedPaymentReference(current, gateway) === reference) {
        return { ok: true, outcome: "already_paid" };
      }
      await recordAdRefundCredit(campaign, gateway, reference, paidAmountCents,
        "duplicate payment for an already-paid campaign");
      return { ok: true, outcome: "refund_credited" };
    }
    if (neverRan) {
      await recordAdRefundCredit(campaign, gateway, reference, paidAmountCents,
        `campaign was already ${campaign.status} when payment verified`);
      return { ok: true, outcome: "refund_credited" };
    }
    return { ok: true, outcome: "already_paid" };
  }

  const adsEnabled = await isFeatureEnabled("ads_enabled");
  const endsAt = new Date(now.getTime() + campaign.durationDays * 86_400_000);
  const updated = await db.update(adCampaignsTable).set({
    status: adsEnabled ? "active" : "suspended",
    paymentGateway: gateway,
    paidAmountCents,
    startsAt: adsEnabled ? now : null,
    endsAt: adsEnabled ? endsAt : null,
    suspendedAt: adsEnabled ? null : now,
    ...(excessCents > 0
      ? {
          refundCreditCents: sql`case when ${adCampaignsTable.refundStatus} = 'refunded' then ${excessCents} else ${adCampaignsTable.refundCreditCents} + ${excessCents} end`,
          refundStatus: "credit_owed",
        }
      : {}),
    updatedAt: now,
    ...paymentReferenceFields(gateway, reference),
  }).where(and(
    eq(adCampaignsTable.id, campaign.id),
    eq(adCampaignsTable.status, "pending_payment"),
    isNull(adCampaignsTable.paidAmountCents),
  )).returning({ id: adCampaignsTable.id });

  if (updated.length === 0) {
    const [current] = await db.select().from(adCampaignsTable)
      .where(eq(adCampaignsTable.id, campaign.id));
    if (current?.paidAmountCents != null) {
      if (storedPaymentReference(current, gateway) === reference) {
        return { ok: true, outcome: "already_paid" };
      }
      await recordAdRefundCredit(campaign, gateway, reference, paidAmountCents,
        "duplicate payment for an already-paid campaign");
      return { ok: true, outcome: "refund_credited" };
    }
    return { ok: false, error: "Campaign is no longer awaiting payment" };
  }
  // Platform revenue is accounted from paidAmountCents; it is not the
  // advertiser's income and must not land in their income log.
  void notify({
    userId: campaign.advertiserId,
    actorId: campaign.advertiserId,
    type: "system",
    title: adsEnabled ? "📣 Your ad is live!" : "📣 Your ad is paid and queued",
    message: adsEnabled
      ? `"${campaign.headline}" is now running as a sponsored post for ${campaign.durationDays} day${campaign.durationDays === 1 ? "" : "s"}.${excessCents > 0 ? ` You overpaid by $${(excessCents / 100).toFixed(2)}; that excess is recorded as a refund credit.` : ""}`
      : `"${campaign.headline}" is paid. Ads are currently paused on QuillHive, so your ${campaign.durationDays}-day campaign will start in full when ads resume, no paid time is being used.`,
    url: "/ads",
  }).catch(() => {});
  return { ok: true, outcome: adsEnabled ? "activated" : "suspended" };
}

adsRouter.get("/payment-methods", async (_req: Request, res: Response) => {
  const status = publicPaymentStatus("ads");
  return res.json({
    adsEnabled: await isFeatureEnabled("ads_enabled"),
    flutterwave: status.flutterwave,
    stripe: status.stripe,
    modes: status.modes,
    anyConfigured: status.anyConfigured,
    diagnostics: status.diagnostics,
    stripePublishableKey: getStripePublishableKey(),
    pricing: {
      minBudgetUsd: AD_MIN_BUDGET_USD,
      maxBudgetUsd: AD_MAX_BUDGET_USD,
      minDurationDays: AD_MIN_DURATION_DAYS,
      maxDurationDays: AD_MAX_DURATION_DAYS,
      cpmUsd: AD_CPM_USD,
    },
  });
});

// ── Create campaign (pending payment; never active until payment verifies) ──
adsRouter.post("/", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const [advertiser] = await db.select({
    isBanned: usersTable.isBanned, isDeleted: usersTable.isDeleted, isAi: usersTable.isAi,
  }).from(usersTable).where(eq(usersTable.id, userId));
  if (!advertiser || advertiser.isDeleted) return res.status(404).json({ error: "Account not found" });
  if (advertiser.isBanned) return res.status(403).json({ error: "Banned accounts cannot create ads" });
  if (advertiser.isAi) return res.status(403).json({ error: "AI accounts cannot create ads" });
  const [{ pendingCount }] = await db.select({ pendingCount: count() }).from(adCampaignsTable)
    .where(and(
      eq(adCampaignsTable.advertiserId, userId),
      eq(adCampaignsTable.status, "pending_payment"),
    ));
  if (pendingCount >= 10) {
    return res.status(409).json({ error: "You already have 10 unpaid ad campaigns. Pay for or let one expire before creating another." });
  }

  const validated = validateCreateAd(req.body ?? {});
  if (!validated.ok) return res.status(400).json({ error: validated.error });

  const ownership = await assertOwnedMediaUrls(userId, [validated.value.mediaUrl]);
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });

  const [campaign] = await db.insert(adCampaignsTable).values({
    advertiserId: userId,
    ...validated.value,
    currency: "USD",
    status: "pending_payment",
  }).returning();
  return res.status(201).json({ campaign });
});

/**
 * Advertiser stats are derived from ad_events (the deduped source of
 * truth) rather than trusting the denormalized counters alone, so the
 * numbers shown always match counted impressions/clicks.
 */
async function withEventStats<T extends AdCampaign>(campaigns: T[]) {
  if (campaigns.length === 0) return campaigns.map((c) => ({ ...c, ctr: 0 }));
  const rows = await db.select({
    campaignId: adEventsTable.campaignId,
    type: adEventsTable.type,
    total: count(),
  }).from(adEventsTable)
    .where(and(
      inArray(adEventsTable.campaignId, campaigns.map((c) => c.id)),
      inArray(adEventsTable.type, ["impression", "click"]),
    ))
    .groupBy(adEventsTable.campaignId, adEventsTable.type);
  const byCampaign = new Map<number, { impressions: number; clicks: number }>();
  for (const row of rows) {
    const entry = byCampaign.get(row.campaignId) ?? { impressions: 0, clicks: 0 };
    if (row.type === "impression") entry.impressions = row.total;
    if (row.type === "click") entry.clicks = row.total;
    byCampaign.set(row.campaignId, entry);
  }
  const now = new Date();
  return campaigns.map((campaign) => {
    const stats = byCampaign.get(campaign.id);
    const impressions = stats?.impressions ?? 0;
    const clicks = stats?.clicks ?? 0;
    return {
      ...campaign,
      status: effectiveAdStatus(campaign, now),
      impressions,
      clicks,
      ctr: impressions > 0 ? clicks / impressions : 0,
    };
  });
}

adsRouter.get("/my", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  await completeExpiredAds();
  const campaigns = await db.select().from(adCampaignsTable)
    .where(eq(adCampaignsTable.advertiserId, userId))
    .orderBy(desc(adCampaignsTable.createdAt))
    .limit(50);
  return res.json({ campaigns: await withEventStats(campaigns) });
});

// ── Admin: campaigns (paginated, optional status filter), platform
// totals, moderation queue. This is the ONLY GET /admin handler: a
// second registration previously sat below /feed unreachable, so its
// limit/offset/status parameters silently did nothing.
adsRouter.get("/admin", requireManageAds, async (req: Request, res: Response) => {
  const rawLimit = Number(req.query.limit);
  const rawOffset = Number(req.query.offset);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(200, rawLimit) : 100;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  if (status && !["draft", "pending_payment", "active", "paused", "suspended", "completed", "rejected", "expired"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  await completeExpiredAds();
  const [rows, totals] = await Promise.all([
    db.select({
      campaign: adCampaignsTable,
      advertiserUsername: usersTable.username,
      advertiserDisplayName: usersTable.displayName,
    }).from(adCampaignsTable)
      .innerJoin(usersTable, eq(usersTable.id, adCampaignsTable.advertiserId))
      .where(status ? eq(adCampaignsTable.status, status) : undefined)
      .orderBy(desc(adCampaignsTable.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({
      paidCents: sql<number>`coalesce(sum(${adCampaignsTable.paidAmountCents}), 0)::int`,
      refundOwedCents: sql<number>`coalesce(sum(case when ${adCampaignsTable.refundStatus} = 'credit_owed' then ${adCampaignsTable.refundCreditCents} else 0 end), 0)::int`,
      activeCount: sql<number>`count(*) filter (where ${adCampaignsTable.status} = 'active')::int`,
      suspendedCount: sql<number>`count(*) filter (where ${adCampaignsTable.status} = 'suspended')::int`,
    }).from(adCampaignsTable),
  ]);
  const campaigns = await withEventStats(rows.map((row) => row.campaign));
  return res.json({
    campaigns: campaigns.map((campaign, index) => ({
      ...campaign,
      advertiserUsername: rows[index].advertiserUsername,
      advertiserDisplayName: rows[index].advertiserDisplayName,
    })),
    totals: totals[0] ?? { paidCents: 0, refundOwedCents: 0, activeCount: 0, suspendedCount: 0 },
    limit,
    offset,
  });
});

// ── Feed delivery: eligible sponsored posts for this viewer ─────────────────
adsRouter.get("/feed", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  const viewerId = (req as AuthedReq).currentUser.id;
  // AI-network accounts never receive paid ads: their impressions would
  // burn advertiser budgets without a human seeing anything.
  if ((req as AuthedReq).currentUser.isAi) return res.json({ ads: [] });
  const now = new Date();
  await completeExpiredAds(now);
  const blockedAdvertiserIds = [...await getMutualBlockSet(viewerId)];
  const [viewer] = await db.select({
    country: usersTable.country,
    lastKnownCountry: usersTable.lastKnownCountry,
  }).from(usersTable).where(eq(usersTable.id, viewerId));
  const [topicRows, followRows, impressedToday] = await Promise.all([
    db.select({ slug: topicsTable.slug, name: topicsTable.name })
      .from(topicFollowsTable)
      .innerJoin(topicsTable, eq(topicsTable.id, topicFollowsTable.topicId))
      .where(eq(topicFollowsTable.userId, viewerId)),
    db.select({ followingId: followsTable.followingId })
      .from(followsTable).where(eq(followsTable.followerId, viewerId)),
    // Frequency cap: an ad already counted for this viewer today is not
    // re-delivered for free on every feed load.
    db.select({ campaignId: adEventsTable.campaignId }).from(adEventsTable)
      .where(and(
        eq(adEventsTable.viewerId, viewerId),
        eq(adEventsTable.type, "impression"),
        eq(adEventsTable.dedupeKey, adEventDedupeKey("impression", now)),
      )),
  ]);
  const impressedIds = new Set(impressedToday.map((row) => row.campaignId));
  const context: ViewerContext = {
    userId: viewerId,
    // Profile country is a full name, IP country is an ISO code; both are
    // passed and normalized in ad.logic (empty string must not shadow).
    countries: [viewer?.country, viewer?.lastKnownCountry],
    topicSlugs: topicRows.flatMap((row) => [row.slug, row.name]),
    followingIds: new Set(followRows.map((row) => row.followingId)),
  };

  // Scan in batches: a fixed newest/least-delivered window of ineligible
  // campaigns (wrong country/topic/audience) must not starve eligible
  // campaigns behind it.
  type CandidateRow = {
    campaign: AdCampaign;
    advertiserUsername: string;
    advertiserDisplayName: string;
    advertiserAvatarUrl: string | null;
  };
  const eligibleRows: CandidateRow[] = [];
  const seenCampaignIds = new Set<number>();
  const batchSize = 200;
  for (let offset = 0; offset < 2000 && eligibleRows.length < 50; offset += batchSize) {
    const candidates = await db.select({
      campaign: adCampaignsTable,
      advertiserUsername: usersTable.username,
      advertiserDisplayName: usersTable.displayName,
      advertiserAvatarUrl: usersTable.avatarUrl,
    }).from(adCampaignsTable)
      .innerJoin(usersTable, eq(usersTable.id, adCampaignsTable.advertiserId))
      .where(and(
        eq(adCampaignsTable.status, "active"),
        ne(adCampaignsTable.advertiserId, viewerId),
        lt(adCampaignsTable.impressions, adCampaignsTable.impressionCap),
        lte(adCampaignsTable.startsAt, now),
        gt(adCampaignsTable.endsAt, now),
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
        eq(usersTable.isAi, false),
        // A blocked advertiser (either direction) never reaches this
        // viewer, and their budget never burns on them.
        ...(blockedAdvertiserIds.length > 0
          ? [notInArray(adCampaignsTable.advertiserId, blockedAdvertiserIds)]
          : []),
      ))
      // Least-delivered first so older campaigns are not starved by a
      // newest-first window; final ordering is by cap share used.
      .orderBy(asc(adCampaignsTable.impressions), asc(adCampaignsTable.createdAt))
      .limit(batchSize)
      .offset(offset);
    for (const row of candidates) {
      if (blockedAdvertiserIds.includes(row.campaign.advertiserId)) continue;
      if (seenCampaignIds.has(row.campaign.id) || impressedIds.has(row.campaign.id)) continue;
      seenCampaignIds.add(row.campaign.id);
      if (isAdEligibleForViewer(row.campaign, context, now)) eligibleRows.push(row);
    }
    if (candidates.length < batchSize) break;
  }

  const ordered = orderAdsForDelivery(eligibleRows.map((row) => row.campaign));
  const rowByCampaignId = new Map(eligibleRows.map((row) => [row.campaign.id, row]));
  const eligible = ordered
    .slice(0, 3)
    .map((campaign) => rowByCampaignId.get(campaign.id)!)
    .map((row) => ({
      id: row.campaign.id,
      headline: row.campaign.headline,
      body: row.campaign.body,
      mediaUrl: row.campaign.mediaUrl,
      destinationUrl: row.campaign.destinationUrl,
      callToAction: row.campaign.callToAction,
      advertiser: {
        id: row.campaign.advertiserId,
        username: row.advertiserUsername,
        displayName: row.advertiserDisplayName,
        avatarUrl: row.advertiserAvatarUrl,
        // AI advertisers are excluded above; stated explicitly so the
        // client disclosure logic never has to guess.
        isAi: false,
      },
      sponsored: true as const,
    }));
  return res.json({ ads: eligible });
});

adsRouter.get("/:id", requireAuth, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  await completeExpiredAds();
  const campaign = await getOwnedCampaign(id, (req as AuthedReq).currentUser.id);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  const [withStats] = await withEventStats([campaign]);
  return res.json({ campaign: withStats });
});

// Pause / resume own campaign. Pausing never burns paid days: the end
// date shifts by the pause length on resume. Resuming while ads_enabled
// is off moves the campaign to suspended instead of active, so the paid
// clock stays stopped until ads return. A suspended campaign can be
// paused so it does not auto-resume when ads are turned back on.
adsRouter.patch("/:id", requireAuth, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const userId = (req as AuthedReq).currentUser.id;
  await completeExpiredAds();
  const campaign = await getOwnedCampaign(id, userId);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });

  const action = (req.body as { action?: string })?.action;
  const now = new Date();
  if (action === "pause" && (campaign.status === "active" || campaign.status === "suspended")) {
    // Preserve the original stop time so suspended+paused time is fully
    // compensated on resume.
    const pausedAt = campaign.status === "suspended" && campaign.suspendedAt
      ? campaign.suspendedAt
      : now;
    const updated = await db.update(adCampaignsTable)
      .set({ status: "paused", pausedAt, suspendedAt: null, updatedAt: now })
      .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, campaign.status)))
      .returning({ id: adCampaignsTable.id });
    if (updated.length === 0) return res.status(409).json({ error: "Campaign state changed; refresh and try again" });
  } else if (action === "resume" && campaign.status === "paused") {
    if (campaign.impressions >= campaign.impressionCap) {
      await db.update(adCampaignsTable)
        .set({ status: "completed", pausedAt: null, updatedAt: now })
        .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, "paused")));
      return res.status(409).json({ error: "This campaign has used its impression budget" });
    }
    const adsEnabled = await isFeatureEnabled("ads_enabled");
    let set: Partial<typeof adCampaignsTable.$inferInsert>;
    if (!campaign.startsAt || !campaign.endsAt) {
      // Paid while ads were off and paused before ever starting.
      set = adsEnabled
        ? {
            status: "active",
            startsAt: now,
            endsAt: new Date(now.getTime() + campaign.durationDays * 86_400_000),
            pausedAt: null,
            suspendedAt: null,
            updatedAt: now,
          }
        : { status: "suspended", pausedAt: null, suspendedAt: now, updatedAt: now };
    } else {
      const endsAt = resumedAdEndsAt(campaign.endsAt, campaign.pausedAt, now);
      if (!endsAt || endsAt <= now) {
        return res.status(409).json({ error: "This campaign has ended and cannot be resumed" });
      }
      set = adsEnabled
        ? { status: "active", pausedAt: null, suspendedAt: null, endsAt, updatedAt: now }
        : { status: "suspended", pausedAt: null, suspendedAt: now, endsAt, updatedAt: now };
    }
    const updated = await db.update(adCampaignsTable).set(set)
      .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, "paused")))
      .returning({ id: adCampaignsTable.id });
    if (updated.length === 0) return res.status(409).json({ error: "Campaign state changed; refresh and try again" });
  } else {
    return res.status(400).json({ error: "Action must be pause (active/suspended ads) or resume (paused ads)" });
  }
  const updated = await getOwnedCampaign(id, userId);
  const [withStats] = updated ? await withEventStats([updated]) : [updated];
  return res.json({ campaign: withStats });
});

// ── Flutterwave payment ──────────────────────────────────────────────────────
adsRouter.post("/:id/flutterwave/init-payment", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  const flwPublicKey = flutterwavePublicKeyFromEnv();
  const flwDiag = flutterwaveDiagnostics();
  if (!flwPublicKey || !flwDiag.checkoutReady) {
    return res.status(503).json({
      error: flutterwaveNotConfiguredMessage(),
      code: "flutterwave_not_configured",
      missingEnv: flwDiag.checkoutMissingEnv,
      problems: flwDiag.problems.filter((p) => p.severity === "blocking"),
    });
  }
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const userId = (req as AuthedReq).currentUser.id;
  const campaign = await getOwnedCampaign(id, userId);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  if (campaign.status !== "pending_payment") return res.status(409).json({ error: "This campaign is not awaiting payment" });

  // Reuse the existing reference so an earlier checkout stays payable.
  const txRef = campaign.flwTxRef ?? generateTxRef(`qh-ad-${userId}-${id}`);
  if (!campaign.flwTxRef) {
    await db.update(adCampaignsTable)
      .set({ flwTxRef: txRef, paymentGateway: "flutterwave", updatedAt: new Date() })
      .where(eq(adCampaignsTable.id, id));
  }
  const [user] = await db.select({ email: usersTable.email, displayName: usersTable.displayName })
    .from(usersTable).where(eq(usersTable.id, userId));
  return res.json({
    txRef,
    amount: campaign.budgetCents / 100,
    currency: "USD",
    publicKey: flwPublicKey,
    customerEmail: user?.email ?? "",
    customerName: user?.displayName ?? "Creator",
    headline: campaign.headline,
  });
});

async function verifyFlutterwaveForCampaign(campaign: AdCampaign, txRef: string, transactionId: string) {
  // Idempotent fast path: this exact transaction already paid the campaign.
  if (campaign.flwTxRef === txRef && campaign.flwTransactionId === transactionId
    && campaign.paidAmountCents != null) {
    return { ok: true as const, outcome: "already_paid" as const };
  }
  const result = await verifyTransaction(transactionId);
  if (result.status !== "successful") return { ok: false as const, status: 402, error: `Payment not successful (status: ${result.status})` };
  if (result.txRef !== txRef || campaign.flwTxRef !== txRef) {
    return { ok: false as const, status: 402, error: "Payment does not match this ad campaign" };
  }
  const activated = await activateCampaign(
    campaign, "flutterwave",
    Math.round(result.amount * 100),
    String(result.transactionId),
    result.currency,
  );
  if (!activated.ok) return { ok: false as const, status: 402, error: activated.error };
  return { ok: true as const, outcome: activated.outcome };
}

adsRouter.get("/:id/flutterwave/verify", requireAuth, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const { tx_ref, transaction_id } = req.query as { tx_ref?: string; transaction_id?: string };
  if (!tx_ref || !transaction_id) return res.status(400).json({ error: "tx_ref and transaction_id are required" });
  const campaign = await getOwnedCampaign(id, (req as AuthedReq).currentUser.id);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  let outcome: string;
  try {
    const result = await verifyFlutterwaveForCampaign(campaign, tx_ref, transaction_id);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    outcome = result.outcome;
  } catch (err) {
    const mapped = flutterwaveErrorResponse(err, "verify this payment", "after_payment");
    return res.status(mapped.status).json({
      error: `${mapped.message} Check My Ads shortly.`,
      code: mapped.code,
    });
  }
  const updated = await getOwnedCampaign(id, campaign.advertiserId);
  return res.json({ ok: true, outcome, campaign: updated });
});

// Exported for the unified dispatcher at POST /api/payments/webhook
// (Flutterwave allows one dashboard webhook URL per account).
export async function handleAdsFlutterwaveWebhook(req: Request, res: Response) {
  const signature = req.headers["verif-hash"] as string | undefined;
  if (!signature || !verifyWebhookSignature(JSON.stringify(req.body), signature)) {
    return res.status(400).json({ error: "Invalid webhook signature" });
  }
  const event = req.body as { event?: string; data?: { id?: number; status?: string; tx_ref?: string } };
  if (event.event === "charge.completed" && event.data?.status === "successful" && event.data.tx_ref && event.data.id) {
    const [campaign] = await db.select().from(adCampaignsTable)
      .where(eq(adCampaignsTable.flwTxRef, event.data.tx_ref));
    if (campaign) {
      try {
        // Any campaign status: activation is idempotent, and a payment
        // landing after rejection/expiry becomes a refund credit.
        const result = await verifyFlutterwaveForCampaign(campaign, event.data.tx_ref, String(event.data.id));
        if (!result.ok) {
          // Permanent mismatch (amount/currency/reference): acknowledge so
          // Flutterwave stops retrying; the credit/log already recorded it.
          logger.warn({ campaignId: campaign.id, error: result.error }, "ad flutterwave webhook not applied");
        }
      } catch {
        return res.status(502).json({ error: "Payment verification unavailable" });
      }
    }
  }
  return res.json({ received: true });
}
adsRouter.post("/flutterwave/webhook", handleAdsFlutterwaveWebhook);

// ── Stripe payment ───────────────────────────────────────────────────────────
type StripeSession = import("stripe").default.Checkout.Session;

async function activateFromStripeSession(
  campaign: AdCampaign,
  session: StripeSession,
): Promise<ActivationResult> {
  if (session.metadata?.kind !== "ad_campaign"
    || session.metadata?.adCampaignId !== String(campaign.id)
    || session.metadata?.userId !== String(campaign.advertiserId)) {
    return { ok: false, error: "Stripe session does not belong to this ad campaign" };
  }
  if (session.payment_status !== "paid") {
    return { ok: false, error: "Stripe payment is not complete" };
  }
  // Currency must be present and USD; never assume it.
  if (!session.currency || session.currency.toLowerCase() !== "usd") {
    return { ok: false, error: "Stripe payment currency does not match this campaign" };
  }
  return activateCampaign(campaign, "stripe", session.amount_total ?? 0, session.id, session.currency);
}

adsRouter.post("/:id/stripe/init-payment", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured("ads")) return res.status(503).json({ error: "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged." });
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const userId = (req as AuthedReq).currentUser.id;
  const campaign = await getOwnedCampaign(id, userId);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  if (campaign.status !== "pending_payment") return res.status(409).json({ error: "This campaign is not awaiting payment" });
  const [user] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, userId));
  if (!user?.email) return res.status(400).json({ error: "A valid email is required for Stripe checkout" });

  const appUrl = getAppUrl();
  try {
    // Reuse a still-open checkout session instead of minting a second
    // payable session for the same campaign on every retry.
    if (campaign.stripeSessionId) {
      const existing = await retrieveCheckoutSession(campaign.stripeSessionId).catch(() => null);
      if (existing?.status === "open" && existing.url
        && existing.metadata?.kind === "ad_campaign"
        && existing.metadata?.adCampaignId === String(id)) {
        return res.json({ ok: true, checkoutUrl: existing.url, sessionId: existing.id });
      }
      if (existing?.payment_status === "paid") {
        const activated = await activateFromStripeSession(campaign, existing);
        if (activated.ok) {
          const updated = await getOwnedCampaign(id, userId);
          return res.json({ ok: true, alreadyPaid: true, outcome: activated.outcome, campaign: updated });
        }
      }
    }
    const session = await createAdCheckoutSession({
      amountUsd: campaign.budgetCents / 100,
      adCampaignId: id,
      userId,
      headline: campaign.headline,
      durationDays: campaign.durationDays,
      customerEmail: user.email,
      successUrl: `${appUrl}/ads?stripe_session_id={CHECKOUT_SESSION_ID}&ad_id=${id}`,
      cancelUrl: `${appUrl}/ads`,
    });
    await db.update(adCampaignsTable)
      .set({ stripeSessionId: session.id, paymentGateway: "stripe", updatedAt: new Date() })
      .where(eq(adCampaignsTable.id, id));
    return res.json({ ok: true, checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    return res.status(502).json({
      error: err instanceof Error && err.message === "stripe_not_configured"
        ? "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged."
        : "Stripe checkout could not be created. You have not been charged, please try again.",
    });
  }
});

adsRouter.get("/:id/stripe/session/:sessionId", requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured("ads")) return res.status(503).json({ error: "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged." });
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const userId = (req as AuthedReq).currentUser.id;
  const campaign = await getOwnedCampaign(id, userId);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  try {
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    const session = await retrieveCheckoutSession(sessionId);
    const activated = await activateFromStripeSession(campaign, session);
    if (!activated.ok) return res.status(402).json({ error: activated.error });
    const updated = await getOwnedCampaign(id, userId);
    return res.json({ ok: true, outcome: activated.outcome, campaign: updated });
  } catch {
    return res.status(502).json({ error: "Stripe session verification failed" });
  }
});

adsRouter.post("/stripe/webhook", async (req: Request, res: Response) => {
  const signature = req.headers["stripe-signature"] as string | undefined;
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!signature || !rawBody || !isStripeConfigured("ads")) {
    return res.status(503).json({ error: "Stripe webhook is not configured" });
  }
  let event;
  try {
    event = constructStripeEvent(rawBody, signature, "ads");
  } catch {
    return res.status(400).json({ error: "Invalid Stripe webhook signature" });
  }
  const session = event.type === "checkout.session.completed"
    ? event.data.object as StripeSession
    : null;
  if (session?.payment_status === "paid" && session.metadata?.kind === "ad_campaign" && session.metadata.adCampaignId) {
    const [campaign] = await db.select().from(adCampaignsTable)
      .where(eq(adCampaignsTable.id, Number(session.metadata.adCampaignId)));
    if (campaign) {
      // Any campaign status: idempotent activation, duplicate/late
      // payments become refund credits. Metadata advertiser must match.
      const activated = await activateFromStripeSession(campaign, session);
      if (!activated.ok) {
        logger.warn({ campaignId: campaign.id, error: activated.error }, "ad stripe webhook not applied");
      }
    }
  }
  return res.json({ received: true });
});

// ── Impression / click tracking (deduped per viewer per day/hour) ───────────
async function loadViewerContext(viewerId: number): Promise<ViewerContext> {
  const [viewer, topicRows, followRows] = await Promise.all([
    db.select({ country: usersTable.country, lastKnownCountry: usersTable.lastKnownCountry })
      .from(usersTable).where(eq(usersTable.id, viewerId)),
    db.select({ slug: topicsTable.slug, name: topicsTable.name })
      .from(topicFollowsTable)
      .innerJoin(topicsTable, eq(topicsTable.id, topicFollowsTable.topicId))
      .where(eq(topicFollowsTable.userId, viewerId)),
    db.select({ followingId: followsTable.followingId })
      .from(followsTable).where(eq(followsTable.followerId, viewerId)),
  ]);
  return {
    userId: viewerId,
    countries: [viewer[0]?.country, viewer[0]?.lastKnownCountry],
    topicSlugs: topicRows.flatMap((row) => [row.slug, row.name]),
    followingIds: new Set(followRows.map((row) => row.followingId)),
  };
}

async function recordAdEvent(req: Request, res: Response, type: "impression" | "click") {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const viewerId = (req as AuthedReq).currentUser.id;
  // AI accounts never count: no human saw the ad, so no budget may burn.
  if ((req as AuthedReq).currentUser.isAi) return res.json({ ok: true, counted: false });
  const [campaign] = await db.select().from(adCampaignsTable).where(eq(adCampaignsTable.id, id));
  if (!campaign) return res.json({ ok: true, counted: false });
  if (await isBlockedBetween(viewerId, campaign.advertiserId)) {
    return res.json({ ok: true, counted: false });
  }
  const now = new Date();
  const dedupeKey = adEventDedupeKey(type, now);

  if (type === "impression") {
    // Full eligibility (targeting, window, cap, not the advertiser):
    // events from viewers the ad could never be shown to do not count.
    const context = await loadViewerContext(viewerId);
    if (!isAdEligibleForViewer(campaign, context, now)) {
      return res.json({ ok: true, counted: false });
    }
  } else {
    // A click only counts after a counted impression for this viewer
    // today (proof of delivery). It still counts if the campaign has
    // since hit its cap/expired/been paused, the card was on screen,
    // but never for the advertiser or after admin rejection.
    const [impression] = await db.select({ id: adEventsTable.id }).from(adEventsTable)
      .where(and(
        eq(adEventsTable.campaignId, id),
        eq(adEventsTable.viewerId, viewerId),
        eq(adEventsTable.type, "impression"),
        eq(adEventsTable.dedupeKey, adEventDedupeKey("impression", now)),
      ));
    if (!isAdClickCountable(campaign, viewerId, Boolean(impression))) {
      return res.json({ ok: true, counted: false });
    }
  }

  let completedNow = false;
  const counted = await db.transaction(async (tx) => {
    const inserted = await tx.insert(adEventsTable)
      .values({ campaignId: id, viewerId, type, dedupeKey })
      .onConflictDoNothing()
      .returning({ id: adEventsTable.id });
    if (inserted.length === 0) return false;
    if (type === "impression") {
      // Atomic cap + window: concurrent impressions cannot overshoot the
      // budget, and a campaign paused/expired/suspended after the
      // eligibility check does not count.
      const [updated] = await tx.update(adCampaignsTable).set({
        impressions: sql`${adCampaignsTable.impressions} + 1`,
        updatedAt: now,
      }).where(and(
        eq(adCampaignsTable.id, id),
        eq(adCampaignsTable.status, "active"),
        lt(adCampaignsTable.impressions, adCampaignsTable.impressionCap),
        lte(adCampaignsTable.startsAt, now),
        gt(adCampaignsTable.endsAt, now),
      )).returning({
        impressions: adCampaignsTable.impressions,
        impressionCap: adCampaignsTable.impressionCap,
      });
      if (!updated) {
        await tx.delete(adEventsTable).where(eq(adEventsTable.id, inserted[0].id));
        return false;
      }
      if (updated.impressions >= updated.impressionCap) {
        const completed = await tx.update(adCampaignsTable)
          .set({ status: "completed", updatedAt: now })
          .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, "active")))
          .returning({ id: adCampaignsTable.id });
        completedNow = completed.length > 0;
      }
    } else {
      const updated = await tx.update(adCampaignsTable).set({
        clicks: sql`${adCampaignsTable.clicks} + 1`,
        updatedAt: now,
      }).where(and(
        eq(adCampaignsTable.id, id),
        inArray(adCampaignsTable.status, ["active", "paused", "suspended", "completed"]),
      )).returning({ id: adCampaignsTable.id });
      if (updated.length === 0) {
        await tx.delete(adEventsTable).where(eq(adEventsTable.id, inserted[0].id));
        return false;
      }
    }
    return true;
  });
  if (counted && completedNow) {
    void notify({
      userId: campaign.advertiserId,
      type: "system",
      title: "Your ad finished",
      message: `"${campaign.headline}" reached its impression budget and has completed.`,
      url: "/ads",
    }).catch(() => {});
  }
  return res.json({ ok: true, counted });
}

adsRouter.post("/:id/impression", requireAdsEnabled, requireAuth, (req, res) => recordAdEvent(req, res, "impression"));
adsRouter.post("/:id/click", requireAdsEnabled, requireAuth, (req, res) => recordAdEvent(req, res, "click"));

// ── Admin moderation: reject/revoke a campaign ───────────────────────────────
// Rejecting a PAID campaign records a pro-rata refund credit owed (unused
// time/impressions; paused/suspended time does not burn) and notifies the
// advertiser; it never silently keeps the money. Existing credits (e.g.
// overpayment excess) are preserved and added to, not overwritten.
adsRouter.post("/:id/reject", requireManageAds, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const adminId = (req as AuthedReq).currentUser.id;
  await completeExpiredAds();
  const [campaign] = await db.select().from(adCampaignsTable).where(eq(adCampaignsTable.id, id));
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  if (!(REJECTABLE_AD_STATUSES as readonly string[]).includes(campaign.status)) {
    return res.status(409).json({ error: `Ad campaign is already ${campaign.status}` });
  }
  const now = new Date();
  // Pro-rata base is the campaign value; any overpayment excess was
  // already credited separately at activation.
  const newCredit = adRefundCreditCents({
    ...campaign,
    paidAmountCents: campaign.paidAmountCents == null
      ? null
      : Math.min(campaign.paidAmountCents, campaign.budgetCents),
  }, now);
  const totalCredit = campaign.refundStatus === "refunded"
    ? newCredit
    : campaign.refundCreditCents + newCredit;
  const updated = await db.update(adCampaignsTable).set({
    status: "rejected",
    reviewedBy: adminId,
    reviewedAt: now,
    adminNote: (req.body as { adminNote?: string })?.adminNote ?? "Rejected by admin",
    refundCreditCents: totalCredit,
    refundStatus: totalCredit > 0 ? "credit_owed" : campaign.refundStatus,
    pausedAt: null,
    suspendedAt: null,
    updatedAt: now,
  }).where(and(
    eq(adCampaignsTable.id, id),
    inArray(adCampaignsTable.status, [...REJECTABLE_AD_STATUSES]),
  )).returning({ id: adCampaignsTable.id });
  if (updated.length > 0) {
    try {
      await db.insert(adminLogsTable).values({
        adminId, action: "ad_campaign_rejected", targetType: "ad_campaign", targetId: id,
        details: JSON.stringify({ refundCreditCents: totalCredit }),
      });
    } catch { /* audit log must never block the rejection */ }
  }
  if (updated.length === 0) return res.status(409).json({ error: "Ad campaign already finished" });

  await notify({
    userId: campaign.advertiserId,
    type: "system",
    title: "Your ad was rejected",
    message: totalCredit > 0
      ? `"${campaign.headline}" was rejected by an admin. A refund credit of $${(totalCredit / 100).toFixed(2)} is owed to you for the unused campaign. Contact support to claim it.`
      : `"${campaign.headline}" was rejected by an admin. Contact support if you believe this was a mistake.`,
    url: "/ads",
  }).catch(() => {});
  return res.json({
    ok: true,
    refundCreditCents: totalCredit,
    newRefundCreditCents: newCredit,
    refundStatus: totalCredit > 0 ? "credit_owed" : campaign.refundStatus,
  });
});

// Admin marks an owed refund credit as paid out (manual payout; there is
// no automated payout provider yet), closing the credit loop.
adsRouter.patch("/:id/refund", requireManageAds, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const adminId = (req as AuthedReq).currentUser.id;
  const [campaign] = await db.select().from(adCampaignsTable).where(eq(adCampaignsTable.id, id));
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  if (campaign.refundStatus !== "credit_owed" || campaign.refundCreditCents <= 0) {
    return res.status(409).json({ error: "No refund credit is owed on this campaign" });
  }
  const now = new Date();
  const adminNote = (req.body as { adminNote?: string })?.adminNote;
  const updated = await db.transaction(async (tx) => {
    const rows = await tx.update(adCampaignsTable).set({
      refundStatus: "refunded",
      reviewedBy: adminId,
      reviewedAt: now,
      adminNote: adminNote ?? campaign.adminNote,
      updatedAt: now,
    }).where(and(
      eq(adCampaignsTable.id, id),
      eq(adCampaignsTable.refundStatus, "credit_owed"),
    )).returning({ id: adCampaignsTable.id });
    if (rows.length === 0) return rows;
    // Money leaving the platform is always audited, atomically with
    // the state change (previously this mark-paid left no log entry).
    await tx.insert(adminLogsTable).values({
      adminId, action: "ad_refund_paid", targetType: "ad_campaign", targetId: id,
      details: JSON.stringify({ refundCreditCents: campaign.refundCreditCents, adminNote: adminNote ?? null }),
    });
    return rows;
  });
  if (updated.length === 0) return res.status(409).json({ error: "Refund credit already settled" });
  void notify({
    userId: campaign.advertiserId,
    type: "system",
    title: "Ad refund paid",
    message: `Your refund credit of $${(campaign.refundCreditCents / 100).toFixed(2)} for "${campaign.headline}" has been paid.`,
    url: "/ads",
  }).catch(() => {});
  return res.json({ ok: true, refundCreditCents: campaign.refundCreditCents, refundStatus: "refunded" });
});
