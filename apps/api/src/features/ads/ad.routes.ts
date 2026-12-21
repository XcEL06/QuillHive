import { Router, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import {
  adCampaignsTable,
  adEventsTable,
  followsTable,
  topicFollowsTable,
  topicsTable,
  usersTable,
  type AdCampaign,
} from "@workspace/db/schema";
import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { requireAdmin, requireAuth } from "../../middleware/admin";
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
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import {
  AD_CPM_USD,
  AD_MAX_BUDGET_USD,
  AD_MAX_DURATION_DAYS,
  AD_MIN_BUDGET_USD,
  AD_MIN_DURATION_DAYS,
  isAdEligibleForViewer,
  paymentCoversBudget,
  validateCreateAd,
  type ViewerContext,
} from "./ad.logic";
import { orderAdsForDelivery, refundCreditCents, resumedAdEndsAt } from "../payments/money.logic";
import { requireFeatureFlag } from "../../middleware/featureFlag";

/**
 * ads_enabled is enforced server-side for creating/paying/delivering ads.
 * Webhooks, payment verification, pause/resume and admin moderation stay
 * available when the flag is off so already-paid campaigns can fulfil,
 * finish, or be refunded instead of being stranded.
 */
const requireAdsEnabled = requireFeatureFlag("ads_enabled");

/**
 * Paid "Create Ad": dedicated sponsored posts in other users' feeds.
 * Fully separate from Boost (boost.routes.ts / boost_requests): separate
 * table, routes, payment references and UI. Only the payment gateway
 * service helpers are shared.
 */
export const adsRouter: Router = Router();

interface AuthedReq extends Request {
  currentUser: { id: number; role: string; email?: string; displayName?: string };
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

/** Idempotent activation: only a pending_payment campaign can go active, once. */
async function activateCampaign(
  campaign: AdCampaign,
  gateway: "flutterwave" | "stripe",
  paidAmountCents: number,
  reference: string,
  verifiedCurrency: string,
): Promise<boolean> {
  if (campaign.status === "active" || campaign.status === "paused") return true;
  if (campaign.status !== "pending_payment") return false;
  // Currency of the VERIFIED payment, not the campaign row: a cheap-currency
  // charge numerically matching the USD budget must not activate the ad.
  if (!paymentCoversBudget(paidAmountCents, verifiedCurrency, campaign.budgetCents)) return false;

  const now = new Date();
  const endsAt = new Date(now.getTime() + campaign.durationDays * 86_400_000);
  const updated = await db.update(adCampaignsTable).set({
    status: "active",
    paymentGateway: gateway,
    paidAmountCents,
    startsAt: now,
    endsAt,
    updatedAt: now,
    ...(gateway === "flutterwave" ? { flwTransactionId: reference } : {}),
  }).where(and(
    eq(adCampaignsTable.id, campaign.id),
    eq(adCampaignsTable.status, "pending_payment"),
  )).returning({ id: adCampaignsTable.id });

  if (updated.length === 0) {
    const [current] = await db.select({ status: adCampaignsTable.status })
      .from(adCampaignsTable).where(eq(adCampaignsTable.id, campaign.id));
    return current?.status === "active" || current?.status === "paused";
  }
  // Platform revenue is accounted from paidAmountCents; it is not the
  // advertiser's income and must not land in their income log.

  void notify({
    userId: campaign.advertiserId,
    actorId: campaign.advertiserId,
    type: "system",
    title: "📣 Your ad is live!",
    message: `"${campaign.headline}" is now running as a sponsored post for ${campaign.durationDays} day${campaign.durationDays === 1 ? "" : "s"}.`,
    url: "/ads",
  }).catch(() => {});
  return true;
}

adsRouter.get("/payment-methods", (_req: Request, res: Response) => {
  return res.json({
    flutterwave: Boolean(process.env.FLW_PUBLIC_KEY ?? process.env.FLUTTERWAVE_PUBLIC_KEY),
    stripe: isStripeConfigured(),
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
  const [advertiser] = await db.select({ isBanned: usersTable.isBanned, isDeleted: usersTable.isDeleted })
    .from(usersTable).where(eq(usersTable.id, userId));
  if (!advertiser || advertiser.isDeleted) return res.status(404).json({ error: "Account not found" });
  if (advertiser.isBanned) return res.status(403).json({ error: "Banned accounts cannot create ads" });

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

adsRouter.get("/my", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const campaigns = await db.select().from(adCampaignsTable)
    .where(eq(adCampaignsTable.advertiserId, userId))
    .orderBy(desc(adCampaignsTable.createdAt))
    .limit(50);
  return res.json({ campaigns });
});

// ── Feed delivery: eligible sponsored posts for this viewer ─────────────────
adsRouter.get("/feed", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  const viewerId = (req as AuthedReq).currentUser.id;
  const now = new Date();
  const [viewer] = await db.select({
    country: usersTable.country,
    lastKnownCountry: usersTable.lastKnownCountry,
  }).from(usersTable).where(eq(usersTable.id, viewerId));
  const [topicRows, followRows, candidates] = await Promise.all([
    db.select({ slug: topicsTable.slug, name: topicsTable.name })
      .from(topicFollowsTable)
      .innerJoin(topicsTable, eq(topicsTable.id, topicFollowsTable.topicId))
      .where(eq(topicFollowsTable.userId, viewerId)),
    db.select({ followingId: followsTable.followingId })
      .from(followsTable).where(eq(followsTable.followerId, viewerId)),
    db.select({
      campaign: adCampaignsTable,
      advertiserUsername: usersTable.username,
      advertiserDisplayName: usersTable.displayName,
      advertiserAvatarUrl: usersTable.avatarUrl,
      advertiserBanned: usersTable.isBanned,
    }).from(adCampaignsTable)
      .innerJoin(usersTable, eq(usersTable.id, adCampaignsTable.advertiserId))
      .where(and(
        eq(adCampaignsTable.status, "active"),
        ne(adCampaignsTable.advertiserId, viewerId),
        lt(adCampaignsTable.impressions, adCampaignsTable.impressionCap),
        gt(adCampaignsTable.endsAt, now),
      ))
      // Least-delivered first so older campaigns are not starved by a
      // newest-first window; final ordering is by cap share used.
      .orderBy(asc(adCampaignsTable.impressions), asc(adCampaignsTable.createdAt))
      .limit(200),
  ]);

  const context: ViewerContext = {
    userId: viewerId,
    country: viewer?.country ?? viewer?.lastKnownCountry ?? null,
    topicSlugs: topicRows.flatMap((row) => [row.slug, row.name]),
    followingIds: new Set(followRows.map((row) => row.followingId)),
  };
  const eligibleRows = candidates
    .filter((row) => !row.advertiserBanned && isAdEligibleForViewer(row.campaign, context, now));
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
      },
      sponsored: true as const,
    }));
  return res.json({ ads: eligible });
});

adsRouter.get("/:id", requireAuth, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const campaign = await getOwnedCampaign(id, (req as AuthedReq).currentUser.id);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  return res.json({ campaign });
});

// Pause / resume own campaign.
adsRouter.patch("/:id", requireAuth, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const userId = (req as AuthedReq).currentUser.id;
  const campaign = await getOwnedCampaign(id, userId);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });

  const action = (req.body as { action?: string })?.action;
  if (action === "pause" && campaign.status === "active") {
    // Pausing does not burn paid days: the end date shifts by the pause
    // length on resume.
    await db.update(adCampaignsTable).set({ status: "paused", pausedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, "active")));
  } else if (action === "resume" && campaign.status === "paused") {
    if (campaign.impressions >= campaign.impressionCap) {
      return res.status(409).json({ error: "This campaign has used its impression budget" });
    }
    const endsAt = resumedAdEndsAt(campaign.endsAt, campaign.pausedAt, new Date());
    if (endsAt && endsAt <= new Date()) {
      return res.status(409).json({ error: "This campaign has ended and cannot be resumed" });
    }
    await db.update(adCampaignsTable).set({ status: "active", pausedAt: null, endsAt, updatedAt: new Date() })
      .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, "paused")));
  } else {
    return res.status(400).json({ error: "Action must be pause (active ads) or resume (paused ads)" });
  }
  const updated = await getOwnedCampaign(id, userId);
  return res.json({ campaign: updated });
});

// ── Flutterwave payment ──────────────────────────────────────────────────────
adsRouter.post("/:id/flutterwave/init-payment", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  const flwPublicKey = process.env.FLW_PUBLIC_KEY ?? process.env.FLUTTERWAVE_PUBLIC_KEY;
  if (!flwPublicKey) return res.status(503).json({ error: "Flutterwave payment processing is not configured" });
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
  const result = await verifyTransaction(transactionId);
  if (result.status !== "successful") return { ok: false as const, status: 402, error: `Payment not successful (status: ${result.status})` };
  if (result.txRef !== txRef || campaign.flwTxRef !== txRef) {
    return { ok: false as const, status: 402, error: "Payment does not match this ad campaign" };
  }
  const activated = await activateCampaign(campaign, "flutterwave", Math.round(result.amount * 100), String(result.transactionId), result.currency);
  if (!activated) return { ok: false as const, status: 402, error: "Payment amount does not cover this campaign budget" };
  return { ok: true as const };
}

adsRouter.get("/:id/flutterwave/verify", requireAuth, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const { tx_ref, transaction_id } = req.query as { tx_ref?: string; transaction_id?: string };
  if (!tx_ref || !transaction_id) return res.status(400).json({ error: "tx_ref and transaction_id are required" });
  const campaign = await getOwnedCampaign(id, (req as AuthedReq).currentUser.id);
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  if (campaign.status === "active") return res.json({ ok: true, message: "Ad already active" });
  try {
    const result = await verifyFlutterwaveForCampaign(campaign, tx_ref, transaction_id);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
  } catch (err) {
    return res.status(502).json({ error: `Payment verification failed: ${err instanceof Error ? err.message : "unknown"}` });
  }
  const updated = await getOwnedCampaign(id, campaign.advertiserId);
  return res.json({ ok: true, campaign: updated });
});

adsRouter.post("/flutterwave/webhook", async (req: Request, res: Response) => {
  const signature = req.headers["verif-hash"] as string | undefined;
  if (!signature || !verifyWebhookSignature(JSON.stringify(req.body), signature)) {
    return res.status(400).json({ error: "Invalid webhook signature" });
  }
  const event = req.body as { event?: string; data?: { id?: number; status?: string; tx_ref?: string } };
  if (event.event === "charge.completed" && event.data?.status === "successful" && event.data.tx_ref && event.data.id) {
    const [campaign] = await db.select().from(adCampaignsTable)
      .where(eq(adCampaignsTable.flwTxRef, event.data.tx_ref));
    if (campaign && campaign.status === "pending_payment") {
      try {
        const result = await verifyFlutterwaveForCampaign(campaign, event.data.tx_ref, String(event.data.id));
        if (!result.ok) return res.status(result.status).json({ error: result.error });
      } catch {
        return res.status(502).json({ error: "Payment verification unavailable" });
      }
    }
  }
  return res.json({ received: true });
});

// ── Stripe payment ───────────────────────────────────────────────────────────
adsRouter.post("/:id/stripe/init-payment", requireAdsEnabled, requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured()) return res.status(503).json({ error: "Stripe payment processing is not configured" });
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
        ? "Stripe payment processing is not configured"
        : "Stripe checkout could not be created",
    });
  }
});

adsRouter.get("/:id/stripe/session/:sessionId", requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured()) return res.status(503).json({ error: "Stripe payment processing is not configured" });
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const userId = (req as AuthedReq).currentUser.id;
  try {
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    const session = await retrieveCheckoutSession(sessionId);
    if (session.metadata?.kind !== "ad_campaign" || session.metadata?.userId !== String(userId)
      || session.metadata?.adCampaignId !== String(id)) {
      return res.status(403).json({ error: "Stripe session does not belong to this ad campaign" });
    }
    if (session.payment_status !== "paid") return res.status(402).json({ error: "Stripe payment is not complete" });
    if ((session.currency ?? "usd").toLowerCase() !== "usd") {
      return res.status(402).json({ error: "Stripe payment currency does not match this campaign" });
    }
    const campaign = await getOwnedCampaign(id, userId);
    if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
    const activated = await activateCampaign(campaign, "stripe", session.amount_total ?? 0, session.id, session.currency ?? "usd");
    if (!activated) return res.status(402).json({ error: "Stripe payment does not cover this campaign budget" });
    const updated = await getOwnedCampaign(id, userId);
    return res.json({ ok: true, campaign: updated });
  } catch {
    return res.status(502).json({ error: "Stripe session verification failed" });
  }
});

adsRouter.post("/stripe/webhook", async (req: Request, res: Response) => {
  const signature = req.headers["stripe-signature"] as string | undefined;
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!signature || !rawBody || !isStripeConfigured()) {
    return res.status(503).json({ error: "Stripe webhook is not configured" });
  }
  let event;
  try {
    event = constructStripeEvent(rawBody, signature);
  } catch {
    return res.status(400).json({ error: "Invalid Stripe webhook signature" });
  }
  const session = event.type === "checkout.session.completed"
    ? event.data.object as import("stripe").default.Checkout.Session
    : null;
  if (session?.payment_status === "paid" && session.metadata?.kind === "ad_campaign" && session.metadata.adCampaignId) {
    const [campaign] = await db.select().from(adCampaignsTable)
      .where(eq(adCampaignsTable.id, Number(session.metadata.adCampaignId)));
    if (campaign && (session.currency ?? "usd").toLowerCase() === "usd") {
      await activateCampaign(campaign, "stripe", session.amount_total ?? 0, session.id, session.currency ?? "usd");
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
    country: viewer[0]?.country ?? viewer[0]?.lastKnownCountry ?? null,
    topicSlugs: topicRows.flatMap((row) => [row.slug, row.name]),
    followingIds: new Set(followRows.map((row) => row.followingId)),
  };
}

async function recordAdEvent(req: Request, res: Response, type: "impression" | "click") {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const viewerId = (req as AuthedReq).currentUser.id;
  const [campaign] = await db.select().from(adCampaignsTable).where(eq(adCampaignsTable.id, id));
  if (!campaign) return res.json({ ok: true, counted: false });
  // Full eligibility (targeting, window, cap, not the advertiser): events
  // from viewers the ad could never be shown to do not count.
  const context = await loadViewerContext(viewerId);
  if (!isAdEligibleForViewer(campaign, context)) {
    return res.json({ ok: true, counted: false });
  }
  const now = new Date();
  const dedupeKey = type === "impression"
    ? now.toISOString().slice(0, 10)
    : now.toISOString().slice(0, 13);

  if (type === "click") {
    // A click only counts after a counted impression for this viewer today.
    const [impression] = await db.select({ id: adEventsTable.id }).from(adEventsTable)
      .where(and(
        eq(adEventsTable.campaignId, id),
        eq(adEventsTable.viewerId, viewerId),
        eq(adEventsTable.type, "impression"),
        eq(adEventsTable.dedupeKey, now.toISOString().slice(0, 10)),
      ));
    if (!impression) return res.json({ ok: true, counted: false });
  }

  const counted = await db.transaction(async (tx) => {
    const inserted = await tx.insert(adEventsTable)
      .values({ campaignId: id, viewerId, type, dedupeKey })
      .onConflictDoNothing()
      .returning({ id: adEventsTable.id });
    if (inserted.length === 0) return false;
    if (type === "impression") {
      // Atomic cap: concurrent impressions cannot overshoot the budget.
      const [updated] = await tx.update(adCampaignsTable).set({
        impressions: sql`${adCampaignsTable.impressions} + 1`,
        updatedAt: now,
      }).where(and(
        eq(adCampaignsTable.id, id),
        eq(adCampaignsTable.status, "active"),
        lt(adCampaignsTable.impressions, adCampaignsTable.impressionCap),
      )).returning({
        impressions: adCampaignsTable.impressions,
        impressionCap: adCampaignsTable.impressionCap,
      });
      if (!updated) {
        await tx.delete(adEventsTable).where(eq(adEventsTable.id, inserted[0].id));
        return false;
      }
      if (updated.impressions >= updated.impressionCap) {
        await tx.update(adCampaignsTable).set({ status: "completed", updatedAt: now })
          .where(and(eq(adCampaignsTable.id, id), eq(adCampaignsTable.status, "active")));
        void notify({
          userId: campaign.advertiserId,
          type: "system",
          title: "Your ad finished",
          message: `"${campaign.headline}" reached its impression budget and has completed.`,
          url: "/ads",
        }).catch(() => {});
      }
    } else {
      await tx.update(adCampaignsTable).set({
        clicks: sql`${adCampaignsTable.clicks} + 1`,
        updatedAt: now,
      }).where(eq(adCampaignsTable.id, id));
    }
    return true;
  });
  return res.json({ ok: true, counted });
}

adsRouter.post("/:id/impression", requireAdsEnabled, requireAuth, (req, res) => recordAdEvent(req, res, "impression"));
adsRouter.post("/:id/click", requireAdsEnabled, requireAuth, (req, res) => recordAdEvent(req, res, "click"));

// ── Admin moderation: reject/revoke a campaign ───────────────────────────────
// Rejecting a PAID campaign records a pro-rata refund credit owed and
// notifies the advertiser; it never silently keeps the money.
adsRouter.post("/:id/reject", requireAdmin, async (req: Request, res: Response) => {
  const id = campaignId(req);
  if (!id) return res.status(400).json({ error: "Invalid ad id" });
  const adminId = (req as AuthedReq).currentUser.id;
  const [campaign] = await db.select().from(adCampaignsTable).where(eq(adCampaignsTable.id, id));
  if (!campaign) return res.status(404).json({ error: "Ad campaign not found" });
  if (!["pending_payment", "active", "paused"].includes(campaign.status)) {
    return res.status(409).json({ error: `Ad campaign is already ${campaign.status}` });
  }
  const now = new Date();
  const credit = refundCreditCents(campaign.paidAmountCents ?? 0, campaign.startsAt, campaign.endsAt, now);
  const updated = await db.update(adCampaignsTable).set({
    status: "rejected",
    reviewedBy: adminId,
    reviewedAt: now,
    adminNote: (req.body as { adminNote?: string })?.adminNote ?? "Rejected by admin",
    refundCreditCents: credit,
    refundStatus: credit > 0 ? "credit_owed" : null,
    updatedAt: now,
  }).where(and(
    eq(adCampaignsTable.id, id),
    inArray(adCampaignsTable.status, ["pending_payment", "active", "paused"]),
  )).returning({ id: adCampaignsTable.id });
  if (updated.length === 0) return res.status(409).json({ error: "Ad campaign already finished" });

  await notify({
    userId: campaign.advertiserId,
    type: "system",
    title: "Your ad was rejected",
    message: credit > 0
      ? `"${campaign.headline}" was rejected by an admin. A refund credit of $${(credit / 100).toFixed(2)} is owed to you for the unused campaign time. Contact support to claim it.`
      : `"${campaign.headline}" was rejected by an admin. Contact support if you believe this was a mistake.`,
    url: "/ads",
  }).catch(() => {});
  return res.json({ ok: true, refundCreditCents: credit, refundStatus: credit > 0 ? "credit_owed" : null });
});
