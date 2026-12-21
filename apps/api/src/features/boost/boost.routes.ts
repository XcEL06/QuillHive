import { Router, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import { boostRequestsTable, postsTable, usersTable } from "@workspace/db/schema";
import { eq, and, desc, gt, max } from "drizzle-orm";
import { requireAuth, requireAdmin } from "../../middleware/admin";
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
import { extendedBoostEndsAt, paymentCovers, refundCreditCents, toCents } from "../payments/money.logic";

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

export const BOOST_PLANS = {
  starter:   { label: "Starter Boost",  durationHours: 48,  amountUsd: 5,  reachMultiplier: 3.5, placementPriority: 10 },
  growth:    { label: "Growth Boost",   durationHours: 168, amountUsd: 15, reachMultiplier: 3.5, placementPriority: 20 },
  spotlight: { label: "Spotlight",      durationHours: 360, amountUsd: 30, reachMultiplier: 3.5, placementPriority: 30 },
} as const;
export type PlanKey = keyof typeof BOOST_PLANS;

async function invalidateRankingCaches(): Promise<void> {
  await Promise.all([
    deleteCachePattern("feed:*"),
    deleteCachePattern("trending:*"),
  ]);
  memDeletePattern("trending:");
}

/**
 * Idempotent boost activation shared by Flutterwave/Stripe, verify and
 * webhook. Success is reported only when this row actually transitions to
 * approved (or already was). Re-boosting extends from the latest active
 * boost end for the post instead of resetting the clock.
 */
async function activateBoost(
  boostRequest: any,
  amountCents: number,
  currency: string,
  reference: string,
  gatewayLabel: string,
): Promise<{ ok: boolean; boostEndsAt?: Date }> {
  if (boostRequest.status === "approved") {
    return { ok: true, boostEndsAt: boostRequest.boostEndsAt ?? undefined };
  }
  const planInfo = BOOST_PLANS[boostRequest.plan as PlanKey];
  if (!planInfo) return { ok: false };
  if (!paymentCovers(amountCents / 100, currency, toCents(planInfo.amountUsd), "USD")) {
    return { ok: false };
  }
  if (boostRequest.status !== "pending_payment") return { ok: false };

  const now = new Date();
  const [latest] = await db
    .select({ endsAt: max(boostRequestsTable.boostEndsAt) })
    .from(boostRequestsTable)
    .where(and(
      eq(boostRequestsTable.postId, boostRequest.postId),
      eq(boostRequestsTable.status, "approved"),
      gt(boostRequestsTable.boostEndsAt, now),
    ));
  const boostEndsAt = extendedBoostEndsAt(latest?.endsAt ?? null, boostRequest.durationHours, now);
  const boostStartsAt = latest?.endsAt && latest.endsAt > now ? latest.endsAt : now;

  const updated = await db
    .update(boostRequestsTable)
    .set({
      status: "approved",
      paidAmountCents: amountCents,
      reviewedAt: now,
      boostStartsAt,
      boostEndsAt,
      adminNote: `Auto-approved via ${gatewayLabel} (reference: ${reference})`,
      ...(gatewayLabel === "Flutterwave" ? { flwTransactionId: reference } : {}),
    })
    .where(and(eq(boostRequestsTable.id, boostRequest.id), eq(boostRequestsTable.status, "pending_payment")))
    .returning({ id: boostRequestsTable.id, boostEndsAt: boostRequestsTable.boostEndsAt });

  if (updated.length === 0) {
    // Lost a race: success only if the row really is approved now.
    const [current] = await db.select().from(boostRequestsTable)
      .where(eq(boostRequestsTable.id, boostRequest.id));
    return current?.status === "approved"
      ? { ok: true, boostEndsAt: current.boostEndsAt ?? undefined }
      : { ok: false };
  }
  await invalidateRankingCaches();

  // Platform revenue is accounted from paidAmountCents in admin reporting;
  // it is not the buyer's income and must not land in their income log.
  void notify({
    userId: boostRequest.userId,
    actorId: boostRequest.userId,
    type: "system",
    title: "🚀 Your boost is live!",
    message: `${planInfo.label} activated. Post boosted until ${boostEndsAt.toUTCString()}.`,
    url: "/promotions",
    postId: boostRequest.postId ?? undefined,
  }).catch(() => {});

  void db.select({ email: usersTable.email, displayName: usersTable.displayName })
    .from(usersTable).where(eq(usersTable.id, boostRequest.userId)).limit(1)
    .then(([u]) => {
      if (!u?.email) return;
      return sendEmail({
        to: u.email,
        subject: "Your QuillHive Boost is Live! 🚀",
        html: boostReceiptHtml({
          displayName: u.displayName ?? "Creator",
          planLabel: planInfo.label,
          durationHours: boostRequest.durationHours,
          amountUsd: planInfo.amountUsd,
          boostEndsAt,
        }),
      });
    }).catch(() => {});

  return { ok: true, boostEndsAt };
}

async function activateStripeBoost(boostRequest: any, amountCents: number, reference: string): Promise<boolean> {
  return (await activateBoost(boostRequest, amountCents, "USD", reference, "Stripe")).ok;
}

boostRouter.get("/payment-methods", (_req: Request, res: Response) => {
  return res.json({
    flutterwave: Boolean(process.env.FLW_PUBLIC_KEY ?? process.env.FLUTTERWAVE_PUBLIC_KEY),
    stripe: isStripeConfigured(),
    stripePublishableKey: getStripePublishableKey(),
  });
});

// ── Initialize Stripe Checkout for a boost ───────────────────────────────────
boostRouter.post("/stripe/init-payment", requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured()) return res.status(503).json({ error: "Stripe payment processing is not configured" });

  const userId = (req as AuthedReq).currentUser.id;
  const { postId, plan, targeting } = req.body as { postId?: number; plan?: string; targeting?: Record<string, unknown> };
  if (!postId || !plan || !(plan in BOOST_PLANS)) {
    return res.status(400).json({ error: "postId and a valid plan (starter/growth/spotlight) are required" });
  }
  if (hasUnsupportedTargeting(targeting)) {
    return res.status(400).json({ error: "Boost targeting is not available; boosts increase reach in the discovery feed." });
  }

  const [post] = await db
    .select({ id: postsTable.id, authorId: postsTable.authorId, distributionLimited: postsTable.distributionLimited })
    .from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (post.distributionLimited) return res.status(409).json({ error: "This post has distribution limited and cannot be boosted" });
  if (post.authorId !== userId) return res.status(403).json({ error: "Only the author can boost this post" });

  const planInfo = BOOST_PLANS[plan as PlanKey];
  const [existing] = await db
    .select()
    .from(boostRequestsTable)
    .where(and(
      eq(boostRequestsTable.postId, postId),
      eq(boostRequestsTable.userId, userId),
      eq(boostRequestsTable.status, "pending_payment"),
    ))
    .limit(1);

  let boostRequestId: number;
  if (existing && existing.plan === plan) {
    boostRequestId = existing.id;
  } else {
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
    boostRequestId = created.id;
  }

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
    return res.status(502).json({ error: err instanceof Error && err.message === "stripe_not_configured" ? "Stripe payment processing is not configured" : "Stripe checkout could not be created" });
  }
});

boostRouter.get("/stripe/session/:sessionId", requireAuth, async (req: Request, res: Response) => {
  if (!isStripeConfigured()) return res.status(503).json({ error: "Stripe payment processing is not configured" });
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
    // Metadata (userId + boostRequestId) binds the session; an earlier
    // checkout session for the same boost stays payable after re-init.
    if ((session.currency ?? "usd").toLowerCase() !== "usd") {
      return res.status(402).json({ error: "Stripe payment currency does not match this boost" });
    }
    const activated = await activateBoost(boostRequest, session.amount_total ?? 0, "USD", session.id, "Stripe");
    if (!activated.ok) return res.status(402).json({ error: "Stripe payment does not match this boost" });
    return res.json({ ok: true, boostEndsAt: activated.boostEndsAt });
  } catch (err) {
    return res.status(502).json({ error: "Stripe session verification failed" });
  }
});

boostRouter.post("/stripe/webhook", async (req: Request, res: Response) => {
  const signature = req.headers["stripe-signature"] as string | undefined;
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!signature || !rawBody || !isStripeConfigured()) return res.status(503).json({ error: "Stripe webhook is not configured" });

  let event;
  try {
    event = constructStripeEvent(rawBody, signature);
  } catch {
    return res.status(400).json({ error: "Invalid Stripe webhook signature" });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as import("stripe").default.Checkout.Session;
    if (session.payment_status === "paid" && session.metadata?.boostRequestId && (session.currency ?? "usd").toLowerCase() === "usd") {
      const [boostRequest] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, Number(session.metadata.boostRequestId)));
      if (boostRequest) await activateStripeBoost(boostRequest, session.amount_total ?? 0, session.id);
    }
  } else if (event.type === "payment_intent.succeeded") {
    const intent = event.data.object as import("stripe").default.PaymentIntent;
    if (intent.metadata?.boostRequestId) {
      const [boostRequest] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, Number(intent.metadata.boostRequestId)));
      if (boostRequest) await activateStripeBoost(boostRequest, intent.amount_received, intent.id);
    }
  }

  return res.json({ received: true });
});

// ── Initialize Flutterwave payment ───────────────────────────────────────────
boostRouter.post("/init-payment", requireAuth, async (req: Request, res: Response) => {
  const flwPublicKey = process.env.FLW_PUBLIC_KEY ?? process.env.FLUTTERWAVE_PUBLIC_KEY;
  if (!flwPublicKey) return res.status(503).json({ error: "Payment processing is not configured" });

  const userId = (req as AuthedReq).currentUser.id;
  const user = (req as AuthedReq).currentUser;
  const { postId, plan, targeting } = req.body as { postId?: number; plan?: string; targeting?: Record<string, unknown> };

  if (!postId || !plan || !(plan in BOOST_PLANS)) {
    return res.status(400).json({ error: "postId and a valid plan (starter/growth/spotlight) are required" });
  }
  if (hasUnsupportedTargeting(targeting)) {
    return res.status(400).json({ error: "Boost targeting is not available; boosts increase reach in the discovery feed." });
  }

  const [post] = await db
    .select({ id: postsTable.id, authorId: postsTable.authorId, title: postsTable.title, distributionLimited: postsTable.distributionLimited })
    .from(postsTable)
    .where(and(eq(postsTable.id, postId), eq(postsTable.isDeleted, false)));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (post.distributionLimited) return res.status(409).json({ error: "This post has distribution limited and cannot be boosted" });
  if (post.authorId !== userId) return res.status(403).json({ error: "Only the author can boost this post" });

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
  if (boostRequest.status === "approved") {
    return res.json({ ok: true, message: "Boost already active", boostEndsAt: boostRequest.boostEndsAt });
  }

  let result;
  try {
    result = await verifyTransaction(transaction_id);
  } catch (err) {
    return res.status(502).json({ error: `Payment verification failed: ${err instanceof Error ? err.message : "unknown"}` });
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
    return res.status(402).json({ error: "Payment amount or currency does not cover this boost" });
  }
  const planInfo = BOOST_PLANS[boostRequest.plan as PlanKey];
  return res.json({
    ok: true,
    message: `${planInfo.label} activated! Your post will be boosted for ${boostRequest.durationHours} hours.`,
    boostEndsAt: activated.boostEndsAt,
  });
});

// ── Flutterwave Webhook ───────────────────────────────────────────────────────
boostRouter.post("/webhook", async (req: Request, res: Response) => {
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
      if (!activated.ok && boostRequest.status === "pending_payment") {
        return res.status(400).json({ error: "Payment amount or currency does not cover this boost" });
      }
    }
  }

  return res.json({ received: true });
});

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

// ── Request a boost (legacy admin-flow) — CLOSED ─────────────────────────────
// This created unpaid "pending" boosts an admin could approve for free.
// Boosts are paid (Flutterwave/Stripe) or explicitly granted by an admin
// via /admin/posts/:id/grant-boost.
boostRouter.post("/request", requireAuth, async (_req: Request, res: Response) => {
  return res.status(410).json({
    error: "Free boost requests are no longer available. Use paid Boost checkout instead.",
  });
});

// ── Admin: list all boost requests ───────────────────────────────────────
boostRouter.get("/admin", requireAdmin, async (_req: Request, res: Response) => {
  const rows = await db
    .select({
      id: boostRequestsTable.id,
      plan: boostRequestsTable.plan,
      durationHours: boostRequestsTable.durationHours,
      status: boostRequestsTable.status,
      adminNote: boostRequestsTable.adminNote,
      createdAt: boostRequestsTable.createdAt,
      reviewedAt: boostRequestsTable.reviewedAt,
      boostEndsAt: boostRequestsTable.boostEndsAt,
      paidAmountCents: boostRequestsTable.paidAmountCents,
      postId: postsTable.id,
      postTitle: postsTable.title,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
    })
    .from(boostRequestsTable)
    .leftJoin(postsTable, eq(postsTable.id, boostRequestsTable.postId))
    .leftJoin(usersTable, eq(usersTable.id, boostRequestsTable.userId))
    .orderBy(desc(boostRequestsTable.createdAt))
    .limit(100);
  return res.json({ requests: rows });
});

// ── Admin: approve ────────────────────────────────────────────────────────
boostRouter.post("/:id/approve", requireAdmin, async (req: Request, res: Response) => {
  const adminId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (request.status !== "pending") return res.status(400).json({ error: "Request is not pending" });

  const now = new Date();
  const boostEndsAt = new Date(now.getTime() + request.durationHours * 3_600_000);
  const adminNote = (req.body as { adminNote?: string }).adminNote;

  await db
    .update(boostRequestsTable)
    .set({ status: "approved", reviewedBy: adminId, reviewedAt: now, boostStartsAt: now, boostEndsAt, adminNote: adminNote || null })
    .where(eq(boostRequestsTable.id, id));
  await invalidateRankingCaches();
  await notify({
    userId: request.userId,
    type: "system",
    title: "🚀 Your boost is live!",
    message: "An admin approved your boost. It is now active.",
    url: "/promotions",
    postId: request.postId ?? undefined,
  }).catch(() => {});

  return res.json({ ok: true, boostEndsAt });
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
      boostEndsAt: boostRequestsTable.boostEndsAt,
      createdAt: boostRequestsTable.createdAt,
      adminNote: boostRequestsTable.adminNote,
      paidAmountCents: boostRequestsTable.paidAmountCents,
      refundCreditCents: boostRequestsTable.refundCreditCents,
      refundStatus: boostRequestsTable.refundStatus,
    })
    .from(boostRequestsTable)
    .leftJoin(postsTable, eq(boostRequestsTable.postId, postsTable.id))
    .where(eq(boostRequestsTable.userId, userId))
    .orderBy(desc(boostRequestsTable.createdAt))
    .limit(50);

  return res.json(boosts);
});

// ── Admin: revoke / reject ───────────────────────────────────────────────────
// Revoking or rejecting a PAID boost records a pro-rata refund credit owed
// and notifies the buyer; it never silently keeps the money.
async function adminEndBoost(req: Request, res: Response, mode: "revoke" | "reject") {
  const adminId = (req as AuthedReq).currentUser.id;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  const [request] = await db.select().from(boostRequestsTable).where(eq(boostRequestsTable.id, id));
  if (!request) return res.status(404).json({ error: "Not found" });
  if (request.status === "rejected" || request.status === "expired") {
    return res.status(409).json({ error: `Boost is already ${request.status}` });
  }
  if (mode === "reject" && request.status === "approved") {
    return res.status(409).json({ error: "An active paid boost must be revoked, not rejected" });
  }

  const now = new Date();
  const credit = refundCreditCents(
    request.paidAmountCents ?? 0,
    request.boostStartsAt,
    request.boostEndsAt,
    now,
  );
  const adminNote = (req.body as { adminNote?: string })?.adminNote;
  const updated = await db
    .update(boostRequestsTable)
    .set({
      status: "rejected",
      reviewedBy: adminId,
      reviewedAt: now,
      boostEndsAt: mode === "revoke" ? now : request.boostEndsAt,
      adminNote: adminNote || (mode === "revoke" ? "Revoked by admin" : "Rejected by admin"),
      refundCreditCents: credit,
      refundStatus: credit > 0 ? "credit_owed" : null,
    })
    .where(eq(boostRequestsTable.id, id))
    .returning({ id: boostRequestsTable.id });
  if (updated.length === 0) return res.status(404).json({ error: "Not found" });
  await invalidateRankingCaches();

  await notify({
    userId: request.userId,
    type: "system",
    title: mode === "revoke" ? "Your boost was revoked" : "Your boost request was rejected",
    message: credit > 0
      ? `A refund credit of $${(credit / 100).toFixed(2)} is owed to you for the unused boost time. Contact support to claim it.`
      : "Contact support if you believe this was a mistake.",
    url: "/promotions",
    postId: request.postId ?? undefined,
  }).catch(() => {});

  return res.json({ ok: true, refundCreditCents: credit, refundStatus: credit > 0 ? "credit_owed" : null });
}

boostRouter.post("/:id/revoke", requireAdmin, (req, res) => adminEndBoost(req, res, "revoke"));
boostRouter.post("/:id/reject", requireAdmin, (req, res) => adminEndBoost(req, res, "reject"));
