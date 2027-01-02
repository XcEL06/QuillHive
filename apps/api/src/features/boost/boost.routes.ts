import { Router, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import { adminLogsTable, boostRequestsTable, postsTable, usersTable } from "@workspace/db/schema";
import { eq, and, desc, gt, inArray, ne, sql, max } from "drizzle-orm";
import { requireAuth, requirePermission } from "../../middleware/admin";
import { requireFeatureFlag } from "../../middleware/featureFlag";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { verifyTransaction, verifyWebhookSignature, generateTxRef } from "./flutterwave.service";
import {
  constructStripeEvent,
  createBoostCheckoutSession,
  getStripePublishableKey,
  isStripeConfigured,
  retrieveCheckoutSession,
} from "./stripe.service";
import { notify } from "../notifications/notification.service";
import { sendEmail } from "../email/email.service";
import { deleteCachePattern } from "../../lib/cache";
import { memDeletePattern } from "../../lib/memCache";
import {
  flutterwaveDiagnostics,
  flutterwaveNotConfiguredMessage,
  flutterwavePublicKeyFromEnv,
  refundCreditCents,
  toCents,
} from "../payments/money.logic";
import { flutterwaveErrorResponse } from "../payments/flutterwaveError";
import { publicPaymentStatus } from "../../lib/paymentHealth";
import {
  BOOST_PLANS,
  boostIneligibilityReason,
  boostMetadataMatches,
  computeBoostWindow,
  decideBoostPayment,
  isBoostActive,
  resumedBoostEndsAt,
  type PlanKey,
} from "./boost.logic";
import { logger } from "../../lib/logger";

export { BOOST_PLANS, type PlanKey };

/**
 * boost_enabled (default ON, super-admin only) gates NEW boost purchases
 * and admin grants. Payment verification/webhooks, pause/resume/cancel
 * and admin refund handling stay available while off so already-paid
 * boosts fulfil and finish instead of being stranded; turning the flag
 * off never burns or confiscates paid time. Boost is platform revenue:
 * creator_income_enabled (earnings) has no effect here.
 */
const requireBoostEnabled = requireFeatureFlag("boost_enabled");
const requireManageBoosts = requirePermission("manage_boosts");

/** Boost targeting is not implemented in ranking; never sell it. */
function hasUnsupportedTargeting(targeting: unknown): boolean {
  return !!targeting && typeof targeting === "object" && Object.keys(targeting as object).length > 0;
}

function boostReceiptHtml(opts: {
  displayName: string;
  planLabel: string;
  durationHours: number;
  amountUsd: number;
  boostEndsAt: Date;
}): string {
  const endsStr = opts.boostEndsAt.toUTCString();
  return `<!DOCTYPE html><html><body style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#0f0f0f;color:#fff">
<div style="background:#1a1a1a;border-radius:12px;padding:32px;border:1px solid #333">
<h1 style="color:#f59e0b;margin:0 0 8px">🚀 Your Boost is Live!</h1>
<p style="color:#aaa;margin:0 0 24px">Hi ${opts.displayName.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}, your boost campaign is now active.</p>
<div style="background:#111;border-radius:8px;padding:20px;margin-bottom:24px">
<div style="display:flex;justify-content:space-between;margin-bottom:12px">
<span style="color:#888">Plan</span><strong>${opts.planLabel}</strong></div>
<div style="display:flex;justify-content:space-between;margin-bottom:12px">
<span style="color:#888">Duration</span><strong>${opts.durationHours}h</strong></div>
<div style="display:flex;justify-content:space-between;margin-bottom:12px">
<span style="color:#888">Amount Paid</span><strong>$${opts.amountUsd} USD</strong></div>
<div style="display:flex;justify-content:space-between">
<span style="color:#888">Expires</span><strong style="font-size:12px">${endsStr}</strong></div>
</div>
<a href="${getAppUrl()}/promotions" style="display:inline-block;background:#f59e0b;color:#000;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700">View My Promotions</a>
<p style="color:#555;font-size:12px;margin-top:24px">QuillHive - Your quill is your voice. Your hive is where it grows. For everyone.</p>
</div></body></html>`;
}

interface AuthedReq extends Request {
  currentUser: { id: number; role: string; email?: string; displayName?: string; username?: string };
}

export const boostRouter: Router = Router();


async function invalidateRankingCaches(): Promise<void> {
  await Promise.all([
    deleteCachePattern("feed:*"),
    deleteCachePattern("trending:*"),
  ]);
  memDeletePattern("trending:");
}

const postEligibilitySelection = {
  id: postsTable.id,
  authorId: postsTable.authorId,
  title: postsTable.title,
  type: postsTable.type,
  isPublished: postsTable.isPublished,
  isDeleted: postsTable.isDeleted,
  isArchived: postsTable.isArchived,
  distributionLimited: postsTable.distributionLimited,
  moderationHiddenAt: postsTable.moderationHiddenAt,
  scheduledAt: postsTable.scheduledAt,
  expiresAt: postsTable.expiresAt,
  groupId: postsTable.groupId,
  visibility: postsTable.visibility,
  authorProfileVisibility: usersTable.profileVisibility,
  authorShowPostsToEveryone: usersTable.showPostsToEveryone,
  authorIsBanned: usersTable.isBanned,
  authorIsDeleted: usersTable.isDeleted,
};

async function loadBoostablePost(executor: any, postId: number) {
  const [post] = await executor
    .select(postEligibilitySelection)
    .from(postsTable)
    .leftJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .where(eq(postsTable.id, postId));
  return post ?? null;
}

function postIneligibility(post: any, now = new Date()): string | null {
  if (!post) return "Post not found";
  return boostIneligibilityReason(post, {
    profileVisibility: post.authorProfileVisibility,
    showPostsToEveryone: post.authorShowPostsToEveryone,
    isBanned: post.authorIsBanned,
    isDeleted: post.authorIsDeleted,
  }, now);
}

export interface ActivateBoostResult {
  ok: boolean;
  boostStartsAt?: Date;
  boostEndsAt?: Date;
  reason?: "already_processed" | "payment_mismatch" | "refund_credit";
  refundCreditCents?: number;
}

/**
 * Idempotent boost activation shared by Flutterwave/Stripe, verify-return
 * and webhook. Serialized per post with an advisory lock so concurrent
 * payments stack instead of overlapping. A repeat callback carrying the
 * same gateway reference is a no-op; a distinct payment always delivers
 * its paid window (stacked after any live/queued boost) or, when the row
 * or post can no longer deliver, a recorded refund credit, never
 * silently kept money.
 */
async function activateBoost(
  boostRequest: any,
  amountCents: number,
  currency: string,
  reference: string,
  gatewayLabel: string,
): Promise<ActivateBoostResult> {
  const now = new Date();
  const outcome = await db.transaction(async (tx: any): Promise<ActivateBoostResult & { notify?: boolean }> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"boost-post:" + boostRequest.postId}))`);
    const [row] = await tx.select().from(boostRequestsTable)
      .where(eq(boostRequestsTable.id, boostRequest.id));
    if (!row) return { ok: false, reason: "payment_mismatch" };

    const decision = decideBoostPayment({
      status: row.status,
      plan: row.plan,
      amountCents,
      currency,
      reference,
      processedReference: row.paymentReference,
    });
    if (decision === "reject") return { ok: false, reason: "payment_mismatch" };
    if (decision === "already_processed") {
      return {
        ok: row.status !== "rejected",
        reason: "already_processed",
        boostStartsAt: row.boostStartsAt ?? undefined,
        boostEndsAt: row.boostEndsAt ?? undefined,
        refundCreditCents: row.refundCreditCents ?? 0,
      };
    }

    const planInfo = BOOST_PLANS[row.plan as PlanKey];
    const post = await loadBoostablePost(tx, row.postId);
    const ineligible = decision === "refund_credit"
      ? "This boost was rejected before payment completed"
      : postIneligibility(post, now);

    if (ineligible) {
      // Credit the new payment in full, plus any undelivered remainder of
      // a live/paused window this payment would otherwise have extended.
      const undelivered = row.status === "approved" || row.status === "paused"
        ? refundCreditCents(
            row.paidAmountCents ?? 0,
            row.boostStartsAt,
            row.boostEndsAt,
            row.status === "paused" && row.pausedAt ? row.pausedAt : now,
          )
        : 0;
      const credit = (row.refundCreditCents ?? 0) + undelivered + amountCents;
      await tx.update(boostRequestsTable).set({
        status: "rejected",
        paidAmountCents: (row.paidAmountCents ?? 0) + amountCents,
        refundCreditCents: credit,
        refundStatus: "credit_owed",
        paymentReference: reference,
        reviewedAt: now,
        pausedAt: null,
        adminNote: `Paid via ${gatewayLabel} (reference: ${reference}) but not delivered: ${ineligible}. Refund credit owed.`,
        ...(gatewayLabel === "Flutterwave" ? { flwTransactionId: reference } : {}),
      }).where(eq(boostRequestsTable.id, row.id));
      return { ok: false, reason: "refund_credit", refundCreditCents: credit, notify: true };
    }

    const others = await tx.select().from(boostRequestsTable).where(and(
      eq(boostRequestsTable.postId, row.postId),
      ne(boostRequestsTable.id, row.id),
      inArray(boostRequestsTable.status, ["approved", "paused"]),
    ));
    const { boostStartsAt, boostEndsAt } = computeBoostWindow({
      self: row,
      others,
      durationHours: row.durationHours,
      now,
    });
    const wasPaused = row.status === "paused";
    await tx.update(boostRequestsTable).set({
      status: wasPaused ? "paused" : "approved",
      paidAmountCents: (row.paidAmountCents ?? 0) + amountCents,
      refundCreditCents: 0,
      refundStatus: null,
      paymentReference: reference,
      reviewedAt: now,
      boostStartsAt,
      boostEndsAt,
      adminNote: `Auto-approved via ${gatewayLabel} (reference: ${reference})`,
      ...(gatewayLabel === "Flutterwave" ? { flwTransactionId: reference } : {}),
    }).where(eq(boostRequestsTable.id, row.id));
    void planInfo;
    return { ok: true, boostStartsAt, boostEndsAt, notify: true };
  });

  if (outcome.notify) await invalidateRankingCaches();
  if (outcome.notify) {
    const planInfo = BOOST_PLANS[boostRequest.plan as PlanKey];
    const queued = outcome.boostStartsAt && outcome.boostStartsAt.getTime() > now.getTime();
    void notify({
      userId: boostRequest.userId,
      actorId: boostRequest.userId,
      type: "system",
      title: outcome.ok ? "🚀 Your boost is live!" : "Boost payment refund credit owed",
      message: outcome.ok
        ? queued
          ? `${planInfo.label} paid and queued: it extends your boost until ${outcome.boostEndsAt?.toUTCString()}.`
          : `${planInfo.label} activated. Post boosted until ${outcome.boostEndsAt?.toUTCString()}.`
        : `Your boost payment could not be delivered, so a refund credit of $${((outcome.refundCreditCents ?? 0) / 100).toFixed(2)} is owed to you. Contact support to claim it.`,
      url: "/promotions",
      postId: boostRequest.postId ?? undefined,
    }).catch(() => {});

    if (outcome.ok && outcome.boostEndsAt) {
      const boostEndsAt = outcome.boostEndsAt;
      void db.select({ email: usersTable.email, displayName: usersTable.displayName })
        .from(usersTable).where(eq(usersTable.id, boostRequest.userId)).limit(1)
        .then(([u]: any[]) => {
          if (!u?.email) return;
          return sendEmail({
            to: u.email,
            subject: "Your QuillHive Boost is Live! 🚀",
            html: boostReceiptHtml({
              displayName: u.displayName ?? "Creator",
              planLabel: planInfo.label,
              durationHours: boostRequest.durationHours,
              amountUsd: amountCents / 100,
              boostEndsAt,
            }),
          });
        }).catch(() => {});
    }
  }
  const { notify: _notify, ...result } = outcome;
  return result;
}

boostRouter.get("/payment-methods", async (_req: Request, res: Response) => {
  // Honest availability: Flutterwave needs public + secret + webhook
  // hash for checkout to verify and fulfil, not just a public key.
  // modes lets the UI say "test mode, no real money" instead of a bare
  // "not configured"; variable names stay on the admin health endpoint.
  const status = publicPaymentStatus("boost");
  return res.json({
    boostEnabled: await isFeatureEnabled("boost_enabled"),
    flutterwave: status.flutterwave,
    stripe: status.stripe,
    modes: status.modes,
    anyConfigured: status.anyConfigured,
    diagnostics: status.diagnostics,
    stripePublishableKey: getStripePublishableKey(),
  });
});

// ── Initialize Stripe Checkout for a boost ───────────────────────────────────
boostRouter.post("/stripe/init-payment", requireBoostEnabled, requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured("boost")) return res.status(503).json({ error: "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged." });

  const userId = (req as AuthedReq).currentUser.id;
  const { postId, plan, targeting } = req.body as { postId?: number; plan?: string; targeting?: Record<string, unknown> };
  if (!postId || !plan || !(plan in BOOST_PLANS)) {
    return res.status(400).json({ error: "postId and a valid plan (starter/growth/spotlight) are required" });
  }
  if (hasUnsupportedTargeting(targeting)) {
    return res.status(400).json({ error: "Boost targeting is not available; boosts increase reach in the discovery feed." });
  }

  const post = await loadBoostablePost(db, postId);
  if (!post || post.isDeleted) return res.status(404).json({ error: "Post not found" });
  if (post.authorId !== userId) return res.status(403).json({ error: "Only the author can boost this post" });
  const ineligible = postIneligibility(post);
  if (ineligible) return res.status(409).json({ error: ineligible });

  const planInfo = BOOST_PLANS[plan as PlanKey];
  // A fresh row per Stripe checkout: reusing one row across sessions left
  // every earlier session payable, and paying two of them delivered one
  // boost for two charges. Separate rows stack as separate paid windows.
  const [created] = await db.insert(boostRequestsTable).values({
    userId,
    postId,
    plan,
    durationHours: planInfo.durationHours,
    reachMultiplier: planInfo.reachMultiplier,
    placementPriority: planInfo.placementPriority,
    targeting: null,
    status: "pending_payment",
  }).returning({ id: boostRequestsTable.id });
  const boostRequestId = created.id;

  const [user] = await db.select({ email: usersTable.email, displayName: usersTable.displayName })
    .from(usersTable).where(eq(usersTable.id, userId));
  if (!user?.email) return res.status(400).json({ error: "A valid email is required for Stripe checkout" });

  const appUrl = getAppUrl();
  try {
    const session = await createBoostCheckoutSession({
      amountUsd: planInfo.amountUsd,
      plan,
      planLabel: planInfo.label,
      durationHours: planInfo.durationHours,
      postId,
      userId,
      boostRequestId,
      customerEmail: user.email,
      customerName: user.displayName ?? "Creator",
      successUrl: `${appUrl}/post/${postId}?stripe_session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${appUrl}/post/${postId}`,
    });
    await db.update(boostRequestsTable).set({ stripeSessionId: session.id }).where(eq(boostRequestsTable.id, boostRequestId));
    return res.json({ ok: true, checkoutUrl: session.url, sessionId: session.id, publishableKey: getStripePublishableKey() });
  } catch (err) {
    return res.status(502).json({ error: err instanceof Error && err.message === "stripe_not_configured" ? "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged." : "Stripe checkout could not be created. You have not been charged, please try again." });
  }
});

boostRouter.get("/stripe/session/:sessionId", requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured("boost")) return res.status(503).json({ error: "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged." });
  const userId = (req as AuthedReq).currentUser.id;
  try {
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    const session = await retrieveCheckoutSession(sessionId);
    if (session.metadata?.userId !== String(userId)) return res.status(403).json({ error: "Stripe session does not belong to this user" });
    if (session.payment_status !== "paid") return res.status(402).json({ error: "Stripe payment is not complete" });
    const boostRequestId = Number(session.metadata?.boostRequestId);
    const [boostRequest] = await db.select().from(boostRequestsTable).where(and(
      eq(boostRequestsTable.id, boostRequestId),
      eq(boostRequestsTable.userId, userId),
    ));
    if (!boostRequest) return res.status(404).json({ error: "Boost request not found" });
    // The session must name exactly this boost, post, buyer and plan:
    // a payment for another post must never activate this one.
    if (!boostMetadataMatches(session.metadata, {
      boostRequestId: boostRequest.id,
      postId: boostRequest.postId,
      userId: boostRequest.userId,
      plan: boostRequest.plan,
    })) {
      return res.status(402).json({ error: "Stripe payment does not match this boost" });
    }
    if ((session.currency ?? "").toLowerCase() !== "usd") {
      return res.status(402).json({ error: "Stripe payment currency does not match this boost" });
    }
    // Canonical reference is the payment intent, so the checkout-session
    // and payment-intent callbacks for one payment dedupe against each other.
    const reference = typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id ?? session.id;
    const activated = await activateBoost(boostRequest, session.amount_total ?? 0, "USD", reference, "Stripe");
    if (!activated.ok) {
      return res.status(402).json({
        error: activated.reason === "refund_credit"
          ? "This boost could not be delivered; a refund credit is owed to you"
          : "Stripe payment does not match this boost",
        refundCreditCents: activated.refundCreditCents,
      });
    }
    return res.json({ ok: true, boostStartsAt: activated.boostStartsAt, boostEndsAt: activated.boostEndsAt });
  } catch (err) {
    return res.status(502).json({ error: "Stripe session verification failed" });
  }
});

boostRouter.post("/stripe/webhook", async (req: Request, res: Response) => {
  const signature = req.headers["stripe-signature"] as string | undefined;
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!signature || !rawBody || !isStripeConfigured("boost")) return res.status(503).json({ error: "Stripe webhook is not configured" });

  let event;
  try {
    event = constructStripeEvent(rawBody, signature, "boost");
  } catch {
    return res.status(400).json({ error: "Invalid Stripe webhook signature" });
  }

  const activateFromMetadata = async (
    metadata: Record<string, string> | null | undefined,
    amountCents: number,
    currency: string | null | undefined,
    reference: string,
  ) => {
    if (!metadata?.boostRequestId) return;
    const [boostRequest] = await db.select().from(boostRequestsTable)
      .where(eq(boostRequestsTable.id, Number(metadata.boostRequestId)));
    if (!boostRequest) return;
    if (!boostMetadataMatches(metadata, {
      boostRequestId: boostRequest.id,
      postId: boostRequest.postId,
      userId: boostRequest.userId,
      plan: boostRequest.plan,
    })) {
      logger.warn({ boostRequestId: boostRequest.id }, "Stripe boost webhook metadata does not match boost row; not activating");
      return;
    }
    await activateBoost(boostRequest, amountCents, (currency ?? "").toUpperCase(), reference, "Stripe");
  };

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as import("stripe").default.Checkout.Session;
    if (session.payment_status === "paid") {
      const reference = typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? session.id;
      await activateFromMetadata(session.metadata, session.amount_total ?? 0, session.currency, reference);
    }
  } else if (event.type === "payment_intent.succeeded") {
    const intent = event.data.object as import("stripe").default.PaymentIntent;
    await activateFromMetadata(intent.metadata, intent.amount_received, intent.currency, intent.id);
  }

  return res.json({ received: true });
});

// ── Initialize Flutterwave payment ───────────────────────────────────────────
boostRouter.post("/init-payment", requireBoostEnabled, requireAuth, async (req: Request, res: Response) => {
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

  const userId = (req as AuthedReq).currentUser.id;
  const user = (req as AuthedReq).currentUser;
  const { postId, plan, targeting } = req.body as { postId?: number; plan?: string; targeting?: Record<string, unknown> };

  if (!postId || !plan || !(plan in BOOST_PLANS)) {
    return res.status(400).json({ error: "postId and a valid plan (starter/growth/spotlight) are required" });
  }
  if (hasUnsupportedTargeting(targeting)) {
    return res.status(400).json({ error: "Boost targeting is not available; boosts increase reach in the discovery feed." });
  }

  const post = await loadBoostablePost(db, postId);
  if (!post || post.isDeleted) return res.status(404).json({ error: "Post not found" });
  if (post.authorId !== userId) return res.status(403).json({ error: "Only the author can boost this post" });
  const ineligible = postIneligibility(post);
  if (ineligible) return res.status(409).json({ error: ineligible });

  const [existing] = await db
    .select()
    .from(boostRequestsTable)
    .where(and(
      eq(boostRequestsTable.postId, postId),
      eq(boostRequestsTable.userId, userId),
      eq(boostRequestsTable.status, "pending_payment"),
      eq(boostRequestsTable.plan, plan),
    ))
    .orderBy(desc(boostRequestsTable.createdAt))
    .limit(1);

  const planInfo = BOOST_PLANS[plan as PlanKey];
  // Re-initiating the same plan reuses the existing tx_ref so an earlier
  // checkout link stays payable; a different plan gets its own row/ref and
  // the earlier one remains valid for the plan it was sold as. Paying
  // either activates exactly that row once.
  let txRef = existing?.flwTxRef ?? null;
  if (!txRef) {
    txRef = generateTxRef(`qh-boost-${userId}-${postId}`);
    if (existing) {
      await db.update(boostRequestsTable)
        .set({ flwTxRef: txRef, reachMultiplier: planInfo.reachMultiplier, placementPriority: planInfo.placementPriority, targeting: null })
        .where(eq(boostRequestsTable.id, existing.id));
    } else {
      await db.insert(boostRequestsTable).values({
        userId,
        postId,
        plan,
        durationHours: planInfo.durationHours,
        reachMultiplier: planInfo.reachMultiplier,
        placementPriority: planInfo.placementPriority,
        targeting: null,
        status: "pending_payment",
        flwTxRef: txRef,
      } as any);
    }
  }

  const [freshUser] = await db
    .select({ email: usersTable.email, displayName: usersTable.displayName })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  return res.json({
    txRef,
    amount: planInfo.amountUsd,
    currency: "USD",
    publicKey: flwPublicKey,
    planLabel: planInfo.label,
    planDuration: `${planInfo.durationHours}h visibility boost`,
    reachMultiplier: planInfo.reachMultiplier,
    placementPriority: planInfo.placementPriority,
    targeting: null,
    customerEmail: freshUser?.email ?? (user as { email?: string }).email ?? "",
    customerName: freshUser?.displayName ?? (user as { displayName?: string }).displayName ?? "Creator",
  });
});

// ── Client-side verify after FLW callback ────────────────────────────────────
boostRouter.get("/verify-payment", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const { tx_ref, transaction_id } = req.query as { tx_ref?: string; transaction_id?: string };

  if (!tx_ref || !transaction_id) {
    return res.status(400).json({ error: "tx_ref and transaction_id are required" });
  }

  // Indexed lookup by tx_ref (was: scan first 50 rows, so boosts silently
  // never activated once a user had more than 50 boost rows).
  const [boostRequest] = await db
    .select()
    .from(boostRequestsTable)
    .where(and(
      eq(boostRequestsTable.flwTxRef, tx_ref),
      eq(boostRequestsTable.userId, userId),
    ));

  if (!boostRequest) return res.status(404).json({ error: "Boost request not found" });

  let result;
  try {
    result = await verifyTransaction(transaction_id);
  } catch (err) {
    const mapped = flutterwaveErrorResponse(err, "verify this payment", "after_payment");
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
  if (result.status !== "successful") {
    return res.status(402).json({ error: `Payment not successful (status: ${result.status})` });
  }
  if (result.txRef !== tx_ref) {
    return res.status(402).json({ error: "Payment does not match this boost" });
  }

  const activated = await activateBoost(
    boostRequest,
    toCents(result.amount),
    result.currency,
    result.flwRef,
    "Flutterwave",
  );
  if (!activated.ok) {
    return res.status(402).json({
      error: activated.reason === "refund_credit"
        ? "This boost could not be delivered; a refund credit is owed to you"
        : "Payment amount or currency does not cover this boost",
      refundCreditCents: activated.refundCreditCents,
    });
  }
  const planInfo = BOOST_PLANS[boostRequest.plan as PlanKey];
  const queued = activated.boostStartsAt && activated.boostStartsAt.getTime() > Date.now();
  return res.json({
    ok: true,
    message: queued
      ? `${planInfo.label} paid and queued: it extends your boost by ${boostRequest.durationHours} hours.`
      : `${planInfo.label} activated! Your post will be boosted for ${boostRequest.durationHours} hours.`,
    boostStartsAt: activated.boostStartsAt,
    boostEndsAt: activated.boostEndsAt,
  });
});

// ── Flutterwave Webhook ───────────────────────────────────────────────────────
// Exported for the unified dispatcher at POST /api/payments/webhook
// (Flutterwave allows one dashboard webhook URL per account). This route
// stays mounted for direct/legacy pointing, but the dashboard must use
// the unified endpoint or Workspace/Ad webhooks never arrive.
export async function handleBoostFlutterwaveWebhook(req: Request, res: Response) {
  const signature = req.headers["verif-hash"] as string | undefined;

  if (!signature || !verifyWebhookSignature(JSON.stringify(req.body), signature)) {
    return res.status(400).json({ error: "Invalid webhook signature" });
  }

  const event = req.body as {
    event?: string;
    data?: { id?: number; status?: string; amount?: number; tx_ref?: string };
  };

  if (event.event === "charge.completed" && event.data?.status === "successful") {
    const txRef = event.data.tx_ref;
    if (!txRef || !event.data.id) return res.json({ received: true });

    let verified;
    try {
      verified = await verifyTransaction(String(event.data.id));
    } catch {
      return res.status(502).json({ error: "Payment verification unavailable" });
    }
    if (verified.status !== "successful" || verified.txRef !== txRef) {
      return res.status(400).json({ error: "Payment verification failed" });
    }

    // Indexed lookup by tx_ref (was: scan first 100 rows globally).
    const [boostRequest] = await db
      .select()
      .from(boostRequestsTable)
      .where(eq(boostRequestsTable.flwTxRef, txRef));
    if (boostRequest) {
      const activated = await activateBoost(
        boostRequest,
        toCents(verified.amount),
        verified.currency,
        verified.flwRef,
        "Flutterwave",
      );
      if (!activated.ok && activated.reason === "payment_mismatch") {
        logger.warn({ boostRequestId: boostRequest.id }, "Flutterwave boost payment does not cover the boost; not activating");
        return res.status(400).json({ error: "Payment amount or currency does not cover this boost" });
      }
    }
  }

  return res.json({ received: true });
}
boostRouter.post("/webhook", handleBoostFlutterwaveWebhook);

// ── Plans info (public) ────────────────────────────────────────────────────
boostRouter.get("/plans", (_req: Request, res: Response) => {
  return res.json({
    plans: Object.entries(BOOST_PLANS).map(([key, p]) => ({
      key,
      label: p.label,
      durationHours: p.durationHours,
      amountUsd: p.amountUsd,
      priceDisplay: `$${p.amountUsd}`,
      reachMultiplier: p.reachMultiplier,
      placementPriority: p.placementPriority,
    })),
  });
});

// ── Request a boost (legacy admin-flow), CLOSED ─────────────────────────────
// This created unpaid "pending" boosts an admin could approve for free.
// Boosts are paid (Flutterwave/Stripe) or explicitly granted by an admin
// via /admin/posts/:id/grant-boost.
boostRouter.post("/request", requireAuth, async (_req: Request, res: Response) => {
  return res.status(410).json({
    error: "Free boost requests are no longer available. Use paid Boost checkout instead.",
  });
});

// ── Admin: list all boost requests ───────────────────────────────────────
boostRouter.get("/admin", requireManageBoosts, async (req: Request, res: Response) => {
  const rawLimit = Number(req.query.limit);
  const rawOffset = Number(req.query.offset);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(200, rawLimit) : 100;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  if (status && !["pending", "pending_payment", "approved", "paused", "rejected", "expired"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  const rows = await db
    .select({
      id: boostRequestsTable.id,
      plan: boostRequestsTable.plan,
      durationHours: boostRequestsTable.durationHours,
      status: boostRequestsTable.status,
      adminNote: boostRequestsTable.adminNote,
      createdAt: boostRequestsTable.createdAt,
      reviewedAt: boostRequestsTable.reviewedAt,
      boostStartsAt: boostRequestsTable.boostStartsAt,
      boostEndsAt: boostRequestsTable.boostEndsAt,
      paidAmountCents: boostRequestsTable.paidAmountCents,
      refundCreditCents: boostRequestsTable.refundCreditCents,
      refundStatus: boostRequestsTable.refundStatus,
      stripeSessionId: boostRequestsTable.stripeSessionId,
      flwTxRef: boostRequestsTable.flwTxRef,
      grantedByAdminId: boostRequestsTable.grantedByAdminId,
      postId: postsTable.id,
      postTitle: postsTable.title,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
    })
    .from(boostRequestsTable)
    .leftJoin(postsTable, eq(postsTable.id, boostRequestsTable.postId))
    .leftJoin(usersTable, eq(usersTable.id, boostRequestsTable.userId))
    .where(status ? eq(boostRequestsTable.status, status) : undefined)
    .orderBy(desc(boostRequestsTable.createdAt))
    .limit(limit)
    .offset(offset);
  // Platform totals over ALL boost rows, not just this page, so the
  // admin cards stay honest past the first 100 requests.
  const [totals] = await db.select({
    paidCents: sql<number>`coalesce(sum(${boostRequestsTable.paidAmountCents}), 0)::int`,
    refundOwedCents: sql<number>`coalesce(sum(case when ${boostRequestsTable.refundStatus} = 'credit_owed' then ${boostRequestsTable.refundCreditCents} else 0 end), 0)::int`,
    refundPaidCents: sql<number>`coalesce(sum(case when ${boostRequestsTable.refundStatus} = 'refunded' then ${boostRequestsTable.refundCreditCents} else 0 end), 0)::int`,
    activeCount: sql<number>`count(*) filter (where ${boostRequestsTable.status} = 'approved' and ${boostRequestsTable.boostEndsAt} > now() and (${boostRequestsTable.boostStartsAt} is null or ${boostRequestsTable.boostStartsAt} <= now()))::int`,
    pendingCount: sql<number>`count(*) filter (where ${boostRequestsTable.status} = 'pending')::int`,
    totalCount: sql<number>`count(*)::int`,
  }).from(boostRequestsTable);
  return res.json({
    // Provider derived from the gateway reference recorded, same as /my;
    // a row paid through both providers (reused pending row) shows the
    // Stripe reference first, matching the user-facing history.
    requests: rows.map(({ stripeSessionId, flwTxRef, grantedByAdminId, ...row }) => ({
      ...row,
      provider: stripeSessionId ? "Stripe" : flwTxRef ? "Flutterwave" : grantedByAdminId ? "Granted by QuillHive" : null,
    })),
    limit, offset,
    totals: totals ?? { paidCents: 0, refundOwedCents: 0, refundPaidCents: 0, activeCount: 0, pendingCount: 0, totalCount: 0 },
  });
});

// ── Admin: approve ────────────────────────────────────────────────────────
boostRouter.post("/:id/approve", requireManageBoosts, async (req: Request, res: Response) => {
  const adminId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (request.status !== "pending") return res.status(400).json({ error: "Request is not pending" });

  const post = await loadBoostablePost(db, request.postId);
  const ineligible = postIneligibility(post);
  if (ineligible) return res.status(409).json({ error: ineligible });

  const now = new Date();
  const others = await db.select().from(boostRequestsTable).where(and(
    eq(boostRequestsTable.postId, request.postId),
    ne(boostRequestsTable.id, id),
    inArray(boostRequestsTable.status, ["approved", "paused"]),
  ));
  const { boostStartsAt, boostEndsAt } = computeBoostWindow({
    self: request, others, durationHours: request.durationHours, now,
  });
  const adminNote = typeof req.body?.adminNote === "string" ? req.body.adminNote.slice(0, 500) : null;

  const approved = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(boostRequestsTable)
      .set({ status: "approved", reviewedBy: adminId, reviewedAt: now, boostStartsAt, boostEndsAt, adminNote })
      .where(and(eq(boostRequestsTable.id, id), eq(boostRequestsTable.status, "pending")))
      .returning({ id: boostRequestsTable.id });
    if (!updated) return null;
    await tx.insert(adminLogsTable).values({
      adminId, action: "boost_approved", targetType: "boost_request", targetId: id,
      details: adminNote,
    });
    return updated;
  });
  if (!approved) return res.status(409).json({ error: "Request is not pending" });

  await invalidateRankingCaches();
  await notify({
    userId: request.userId,
    type: "system",
    title: "🚀 Your boost is live!",
    message: "An admin approved your boost. It is now active.",
    url: "/promotions",
    postId: request.postId ?? undefined,
  }).catch(() => {});

  return res.json({ ok: true, boostStartsAt, boostEndsAt });
});

// ── My boosts (authenticated user's own history) ──────────────────────────
boostRouter.get("/my", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;

  const boosts = await db
    .select({
      id: boostRequestsTable.id,
      status: boostRequestsTable.status,
      plan: boostRequestsTable.plan,
      postId: boostRequestsTable.postId,
      postTitle: postsTable.title,
      boostStartsAt: boostRequestsTable.boostStartsAt,
      boostEndsAt: boostRequestsTable.boostEndsAt,
      pausedAt: boostRequestsTable.pausedAt,
      createdAt: boostRequestsTable.createdAt,
      adminNote: boostRequestsTable.adminNote,
      paidAmountCents: boostRequestsTable.paidAmountCents,
      refundCreditCents: boostRequestsTable.refundCreditCents,
      refundStatus: boostRequestsTable.refundStatus,
      stripeSessionId: boostRequestsTable.stripeSessionId,
      flwTxRef: boostRequestsTable.flwTxRef,
      grantedByAdminId: boostRequestsTable.grantedByAdminId,
    })
    .from(boostRequestsTable)
    .leftJoin(postsTable, eq(boostRequestsTable.postId, postsTable.id))
    .where(eq(boostRequestsTable.userId, userId))
    .orderBy(desc(boostRequestsTable.createdAt))
    .limit(50);

  // Boost prices are USD-denominated; provider is derived from the
  // gateway reference actually recorded, never assumed.
  return res.json(boosts.map(({ stripeSessionId, flwTxRef, grantedByAdminId, ...boost }) => ({
    ...boost,
    currency: "USD",
    provider: stripeSessionId ? "Stripe" : flwTxRef ? "Flutterwave" : grantedByAdminId ? "Granted by QuillHive" : null,
  })));
});

// ── End a boost: admin revoke/reject, owner cancel ───────────────────────────
// Ending a PAID boost records a pro-rata refund credit owed and notifies
// the buyer; it never silently keeps the money. A queued extension behind
// the ended boost is pulled forward so paid time is not stranded.
async function pullForwardQueuedBoosts(executor: any, postId: number, excludeId: number, now: Date) {
  const queued = await executor.select().from(boostRequestsTable).where(and(
    eq(boostRequestsTable.postId, postId),
    ne(boostRequestsTable.id, excludeId),
    eq(boostRequestsTable.status, "approved"),
    gt(boostRequestsTable.boostStartsAt, now),
  )).orderBy(boostRequestsTable.boostStartsAt);
  let cursor = now;
  for (const row of queued) {
    const durationMs = Math.max(0, (row.boostEndsAt?.getTime() ?? cursor.getTime()) - (row.boostStartsAt?.getTime() ?? cursor.getTime()));
    const startsAt = cursor;
    const endsAt = new Date(cursor.getTime() + durationMs);
    await executor.update(boostRequestsTable)
      .set({ boostStartsAt: startsAt, boostEndsAt: endsAt })
      .where(eq(boostRequestsTable.id, row.id));
    cursor = endsAt;
  }
}

async function endBoost(
  req: Request,
  res: Response,
  mode: "revoke" | "reject" | "cancel",
) {
  const actorId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (mode === "cancel" && request.userId !== actorId) {
    return res.status(403).json({ error: "Only the buyer can cancel this boost" });
  }
  if (request.status === "rejected" || request.status === "expired") {
    return res.status(409).json({ error: `Boost is already ${request.status}` });
  }
  if (mode === "reject" && (request.status === "approved" || request.status === "paused")) {
    return res.status(409).json({ error: "An active paid boost must be revoked, not rejected" });
  }
  if (mode === "cancel" && request.status !== "approved" && request.status !== "paused") {
    return res.status(409).json({ error: "Only an active or queued boost can be cancelled" });
  }

  const now = new Date();
  // A paused boost's unused time is frozen at the pause moment.
  const credit = refundCreditCents(
    request.paidAmountCents ?? 0,
    request.boostStartsAt,
    request.boostEndsAt,
    request.status === "paused" && request.pausedAt ? request.pausedAt : now,
  ) + (request.refundCreditCents ?? 0);
  const adminNote = typeof req.body?.adminNote === "string" ? req.body.adminNote.slice(0, 500) : null;
  const wasLive = isBoostActive(request, now);

  const updated = await db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"boost-post:" + request.postId}))`);
    const rows = await tx.update(boostRequestsTable).set({
      status: "rejected",
      reviewedBy: mode === "cancel" ? request.reviewedBy : actorId,
      reviewedAt: now,
      boostEndsAt: mode === "reject" ? request.boostEndsAt : now,
      pausedAt: null,
      adminNote: adminNote || (
        mode === "revoke" ? "Revoked by admin"
        : mode === "cancel" ? "Cancelled by buyer"
        : "Rejected by admin"
      ),
      refundCreditCents: credit,
      refundStatus: credit > 0 ? "credit_owed" : null,
    }).where(and(eq(boostRequestsTable.id, id), eq(boostRequestsTable.status, request.status)))
      .returning({ id: boostRequestsTable.id });
    if (rows.length === 0) return rows;
    if (mode !== "cancel") {
      await tx.insert(adminLogsTable).values({
        adminId: actorId, action: mode === "revoke" ? "boost_revoked" : "boost_rejected",
        targetType: "boost_request", targetId: id,
        details: JSON.stringify({ refundCreditCents: credit, adminNote }),
      });
    }
    if (wasLive) await pullForwardQueuedBoosts(tx, request.postId, id, now);
    return rows;
  });
  if (updated.length === 0) return res.status(409).json({ error: "Boost was already processed" });

  await invalidateRankingCaches();

  await notify({
    userId: request.userId,
    type: "system",
    title: mode === "revoke" ? "Your boost was revoked"
      : mode === "cancel" ? "Your boost was cancelled"
      : "Your boost request was rejected",
    message: credit > 0
      ? `A refund credit of $${(credit / 100).toFixed(2)} is owed to you for the unused boost time. Contact support to claim it.`
      : "Contact support if you believe this was a mistake.",
    url: "/promotions",
    postId: request.postId ?? undefined,
  }).catch(() => {});

  return res.json({ ok: true, refundCreditCents: credit, refundStatus: credit > 0 ? "credit_owed" : null });
}

boostRouter.post("/:id/revoke", requireManageBoosts, (req, res) => endBoost(req, res, "revoke"));
boostRouter.post("/:id/reject", requireManageBoosts, (req, res) => endBoost(req, res, "reject"));
boostRouter.post("/:id/cancel", requireAuth, (req, res) => endBoost(req, res, "cancel"));

// Admin marks an owed boost refund credit as paid out (manual payout),
// closing the credit loop like Create Ad. Audited in the same
// transaction; a second mark-paid is a 409, never a double payout record.
boostRouter.patch("/:id/refund", requireManageBoosts, async (req: Request, res: Response) => {
  const adminId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (request.refundStatus !== "credit_owed" || (request.refundCreditCents ?? 0) <= 0) {
    return res.status(409).json({ error: "No refund credit is owed on this boost" });
  }
  const adminNote = typeof req.body?.adminNote === "string" ? req.body.adminNote.slice(0, 500) : null;
  const updated = await db.transaction(async (tx: any) => {
    const rows = await tx.update(boostRequestsTable).set({
      refundStatus: "refunded",
      reviewedBy: adminId,
      reviewedAt: new Date(),
      ...(adminNote ? { adminNote } : {}),
    }).where(and(
      eq(boostRequestsTable.id, id),
      eq(boostRequestsTable.refundStatus, "credit_owed"),
    )).returning({ id: boostRequestsTable.id });
    if (rows.length === 0) return rows;
    await tx.insert(adminLogsTable).values({
      adminId, action: "boost_refund_paid", targetType: "boost_request", targetId: id,
      details: JSON.stringify({ refundCreditCents: request.refundCreditCents, adminNote }),
    });
    return rows;
  });
  if (updated.length === 0) return res.status(409).json({ error: "Refund credit already settled" });
  await notify({
    userId: request.userId,
    type: "system",
    title: "Boost refund paid",
    message: `Your refund credit of $${((request.refundCreditCents ?? 0) / 100).toFixed(2)} for your boost has been paid.`,
    url: "/promotions",
    postId: request.postId ?? undefined,
  }).catch(() => {});
  return res.json({ ok: true, refundCreditCents: request.refundCreditCents, refundStatus: "refunded" });
});

// ── Owner pause / resume ─────────────────────────────────────────────────────
// Pausing stops the boost ranking immediately and freezes the paid clock;
// resuming shifts the end (and any queued extension) by the paused span.
boostRouter.post("/:id/pause", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (request.userId !== userId) return res.status(403).json({ error: "Only the buyer can pause this boost" });
  const now = new Date();
  if (!isBoostActive(request, now)) {
    return res.status(409).json({ error: "Only a live boost can be paused" });
  }
  const updated = await db.update(boostRequestsTable)
    .set({ status: "paused", pausedAt: now })
    .where(and(eq(boostRequestsTable.id, id), eq(boostRequestsTable.status, "approved")))
    .returning({ id: boostRequestsTable.id });
  if (updated.length === 0) return res.status(409).json({ error: "Boost is no longer live" });
  await invalidateRankingCaches();
  return res.json({ ok: true, status: "paused", pausedAt: now, boostEndsAt: request.boostEndsAt });
});

boostRouter.post("/:id/resume", requireAuth, async (req: Request, res: Response) => {
  const userId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (request.userId !== userId) return res.status(403).json({ error: "Only the buyer can resume this boost" });
  if (request.status !== "paused") return res.status(409).json({ error: "Boost is not paused" });

  const now = new Date();
  const post = await loadBoostablePost(db, request.postId);
  const ineligible = postIneligibility(post, now);
  if (ineligible) return res.status(409).json({ error: ineligible });

  const boostEndsAt = resumedBoostEndsAt(request.boostEndsAt, request.pausedAt, now);
  const shiftMs = boostEndsAt && request.boostEndsAt
    ? boostEndsAt.getTime() - request.boostEndsAt.getTime()
    : 0;
  await db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"boost-post:" + request.postId}))`);
    await tx.update(boostRequestsTable)
      .set({ status: "approved", pausedAt: null, boostEndsAt })
      .where(and(eq(boostRequestsTable.id, id), eq(boostRequestsTable.status, "paused")));
    if (shiftMs > 0) {
      const queued = await tx.select().from(boostRequestsTable).where(and(
        eq(boostRequestsTable.postId, request.postId),
        ne(boostRequestsTable.id, id),
        eq(boostRequestsTable.status, "approved"),
        gt(boostRequestsTable.boostStartsAt, request.boostEndsAt ?? now),
      ));
      for (const row of queued) {
        await tx.update(boostRequestsTable).set({
          boostStartsAt: row.boostStartsAt ? new Date(row.boostStartsAt.getTime() + shiftMs) : row.boostStartsAt,
          boostEndsAt: row.boostEndsAt ? new Date(row.boostEndsAt.getTime() + shiftMs) : row.boostEndsAt,
        }).where(eq(boostRequestsTable.id, row.id));
      }
    }
  });
  await invalidateRankingCaches();
  return res.json({ ok: true, status: "approved", boostEndsAt });
});
