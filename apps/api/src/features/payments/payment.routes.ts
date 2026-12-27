import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth, requirePermission } from "../../middleware/admin";
import { validateBody, validateParams } from "../../middleware/validate";
import {
  initiatePayment,
  verifyTransaction,
  verifyWebhookSignature,
  isConfigured,
  type Currency,
} from "./flutterwave.service";
import { logger } from "../../lib/logger";
import { db } from "@workspace/db";
import {
  adminLogsTable,
  usersTable,
  serviceListingsTable,
  commissionRequestsTable,
  creatorPaymentTransactionsTable,
  creatorWithdrawRequestsTable,
} from "@workspace/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireCreatorIncomeEnabled } from "../../middleware/creatorIncome";
import {
  canTransitionWithdraw,
  fromCents,
  generateTxRef,
  isAllowedRedirectUrl,
  toCents,
} from "./money.logic";
import { fulfilServicePayment, getCreatorBalances } from "./serviceFulfilment";
import { notify } from "../notifications/notification.service";
import { isFeatureEnabled } from "../../lib/featureFlags";

interface AuthedReq extends Request {
  currentUser: { id: number; email?: string; displayName?: string };
}

export const paymentRouter = Router();

paymentRouter.get("/status", (_req, res) => {
  return res.json({ configured: isConfigured(), gateway: "flutterwave" });
});

const serviceCheckoutSchema = z.object({
  serviceListingId: z.number().int().positive(),
  redirectUrl: z.string().url(),
});
const SUPPORTED_SERVICE_CURRENCIES = ["USD", "NGN", "GHS", "KES", "ZAR", "UGX", "TZS", "RWF", "GBP", "EUR"] as const;

paymentRouter.post("/service/initiate", requireCreatorIncomeEnabled, requireAuth, validateBody(serviceCheckoutSchema), async (req: Request, res: Response) => {
  if (!isConfigured()) return res.status(503).json({ error: "payment_gateway_not_configured" });

  const buyerId = (req as AuthedReq).currentUser.id;
  const { serviceListingId, redirectUrl } = req.body as z.infer<typeof serviceCheckoutSchema>;
  if (!isAllowedRedirectUrl(redirectUrl)) {
    return res.status(400).json({ error: "redirect_url_not_allowed" });
  }
  const [listing] = await db.select().from(serviceListingsTable).where(and(
    eq(serviceListingsTable.id, serviceListingId),
    eq(serviceListingsTable.isActive, true),
    eq(serviceListingsTable.pricingModel, "fixed"),
  ));
  if (!listing) return res.status(404).json({ error: "fixed_price_service_not_found" });
  if (listing.creatorId === buyerId) return res.status(400).json({ error: "cannot_buy_own_service" });
  if (!listing.priceFrom || listing.priceFrom <= 0) return res.status(400).json({ error: "service_price_not_set" });
  if (!(SUPPORTED_SERVICE_CURRENCIES as readonly string[]).includes(listing.currency)) return res.status(400).json({ error: "service_currency_not_supported" });

  const [buyer] = await db.select({ email: usersTable.email, displayName: usersTable.displayName }).from(usersTable).where(eq(usersTable.id, buyerId));
  if (!buyer) return res.status(404).json({ error: "user_not_found" });

  const amount = fromCents(toCents(listing.priceFrom));
  // Re-initiating checkout reuses the same pending commission and keeps
  // earlier payment references valid; paying any one of them fulfils the
  // purchase exactly once (see fulfilServicePayment). The old flow created
  // a fresh commission per attempt and orphaned earlier payments.
  const [existingCommission] = await db
    .select({ id: commissionRequestsTable.id })
    .from(commissionRequestsTable)
    .where(and(
      eq(commissionRequestsTable.fromUserId, buyerId),
      eq(commissionRequestsTable.serviceListingId, listing.id),
      eq(commissionRequestsTable.status, "payment_pending"),
    ))
    .orderBy(desc(commissionRequestsTable.createdAt))
    .limit(1);
  const commissionId = existingCommission?.id ?? (await db.insert(commissionRequestsTable).values({
    fromUserId: buyerId,
    toCreatorId: listing.creatorId,
    serviceListingId: listing.id,
    title: listing.title,
    description: `Paid service purchase for "${listing.title}". The creator can begin delivery after confirming the brief.`,
    budget: amount,
    currency: listing.currency,
    status: "payment_pending",
  }).returning({ id: commissionRequestsTable.id }))[0].id;

  const txRef = generateTxRef(`QH-SVC-${buyerId}`);
  await db.insert(creatorPaymentTransactionsTable).values({
    buyerId,
    creatorId: listing.creatorId,
    serviceListingId: listing.id,
    commissionRequestId: commissionId,
    amount,
    currency: listing.currency as Currency,
    txRef,
  });

  try {
    const result = await initiatePayment({
      amount,
      currency: listing.currency as Currency,
      email: buyer.email,
      name: buyer.displayName || buyer.email,
      userId: buyerId,
      txRef,
      redirectUrl,
      description: `Purchase: ${listing.title}`,
      meta: { service_listing_id: listing.id, creator_id: listing.creatorId },
    });
    return res.json({ ok: true, link: result.link, txRef: result.txRef });
  } catch (err) {
    // Only this attempt failed; the commission stays payable via a retry.
    await db.update(creatorPaymentTransactionsTable).set({ status: "failed" }).where(eq(creatorPaymentTransactionsTable.txRef, txRef));
    logger.error({ err, buyerId, serviceListingId }, "service_payment_initiate_failed");
    return res.status(502).json({ error: "payment_initiate_failed" });
  }
});

// The generic "pay any amount for nothing" endpoint is removed. Money may
// only move against a concrete purchase (service, boost, ad campaign).
paymentRouter.post("/initiate", requireAuth, async (_req: Request, res: Response) => {
  return res.status(410).json({ error: "generic_payment_endpoint_removed" });
});

const verifyParams = z.object({ transactionId: z.string().min(1) });

/**
 * Verify a transaction the caller owns. Previously any signed-in user could
 * read any Flutterwave transaction (amount, customer email/name) by id.
 */
paymentRouter.get(
  "/verify/:transactionId",
  requireAuth,
  validateParams(verifyParams),
  async (req: Request, res: Response) => {
    if (!isConfigured()) return res.status(503).json({ error: "payment_gateway_not_configured" });
    const userId = (req as AuthedReq).currentUser.id;
    const transactionId = req.params.transactionId as string;
    const [owned] = await db
      .select({ id: creatorPaymentTransactionsTable.id })
      .from(creatorPaymentTransactionsTable)
      .where(and(
        eq(creatorPaymentTransactionsTable.buyerId, userId),
        eq(creatorPaymentTransactionsTable.transactionId, transactionId),
      ));
    if (!owned) return res.status(404).json({ error: "payment_not_found" });
    try {
      const result = await verifyTransaction(transactionId);
      return res.json({
        success: result.success,
        amount: result.amount,
        currency: result.currency,
        status: result.status,
        txRef: result.txRef,
      });
    } catch (err) {
      logger.error({ err, userId }, "payment_verify_failed");
      return res.status(502).json({ error: "payment_verify_failed" });
    }
  },
);

const serviceVerifySchema = z.object({ transactionId: z.string().min(1), txRef: z.string().min(1) });

// Not gated by creator_income_enabled: checkout initiation is blocked
// while earnings are off, so a verifiable transaction here was already
// paid for. Completing its fulfilment (like the webhook below) holds the
// earnings pending instead of stranding a buyer who has already paid.
paymentRouter.get("/service/verify", requireAuth, async (req: Request, res: Response) => {
  if (!isConfigured()) return res.status(503).json({ error: "payment_gateway_not_configured" });
  const parsed = serviceVerifySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "transactionId and txRef are required" });
  const buyerId = (req as AuthedReq).currentUser.id;
  const [payment] = await db.select().from(creatorPaymentTransactionsTable).where(and(
    eq(creatorPaymentTransactionsTable.txRef, parsed.data.txRef),
    eq(creatorPaymentTransactionsTable.buyerId, buyerId),
  ));
  if (!payment) return res.status(404).json({ error: "payment_not_found" });
  if (payment.status === "paid") return res.json({ ok: true, status: "paid", creatorId: payment.creatorId });

  try {
    const result = await verifyTransaction(parsed.data.transactionId);
    if (!result.success) return res.status(400).json({ error: "payment_verification_failed" });
    const fulfilled = await fulfilServicePayment({
      txRef: payment.txRef,
      transactionId: parsed.data.transactionId,
      amount: result.amount,
      currency: result.currency,
    });
    if (!fulfilled.ok || result.txRef !== payment.txRef) {
      return res.status(400).json({ error: "payment_verification_failed" });
    }
    return res.json({ ok: true, status: "paid", creatorId: payment.creatorId });
  } catch (err) {
    logger.error({ err, buyerId, txRef: payment.txRef }, "service_payment_verify_failed");
    return res.status(502).json({ error: "payment_verify_failed" });
  }
});

/**
 * Flutterwave webhook: the authoritative fulfilment path. A purchase is
 * fulfilled here even if the buyer never returns to the site.
 */
paymentRouter.post("/webhook", async (req: Request, res: Response) => {
  const sig = req.headers["verif-hash"] as string | undefined;
  if (!sig) return res.status(400).json({ error: "missing_signature" });
  if (!verifyWebhookSignature(JSON.stringify(req.body), sig)) {
    return res.status(401).json({ error: "invalid_signature" });
  }
  const event = req.body as {
    event?: string;
    data?: { id?: number; status?: string; amount?: number; currency?: string; tx_ref?: string };
  };
  logger.info({ event: event.event, txRef: event.data?.tx_ref }, "flutterwave_webhook_received");
  if (event.event !== "charge.completed" || event.data?.status !== "successful" || !event.data.tx_ref) {
    return res.json({ received: true });
  }
  // Boost/ad charges have their own webhook endpoints.
  if (!event.data.tx_ref.startsWith("QH-SVC-")) return res.json({ received: true, ignored: true });

  try {
    // Re-verify with the gateway rather than trusting the payload amounts.
    let amount = event.data.amount;
    let currency = event.data.currency;
    let transactionId = event.data.id ? String(event.data.id) : "";
    if (event.data.id && isConfigured()) {
      const verified = await verifyTransaction(transactionId);
      if (!verified.success || verified.txRef !== event.data.tx_ref) {
        return res.status(400).json({ error: "payment_verification_failed" });
      }
      amount = verified.amount;
      currency = verified.currency;
    }
    if (amount == null || !currency || !transactionId) {
      return res.status(400).json({ error: "payment_verification_failed" });
    }
    const fulfilled = await fulfilServicePayment({
      txRef: event.data.tx_ref,
      transactionId,
      amount,
      currency,
    });
    if (!fulfilled.ok && fulfilled.status === "mismatch") {
      return res.status(400).json({ error: "payment_verification_failed" });
    }
    return res.json({ received: true, status: fulfilled.status });
  } catch (err) {
    logger.error({ err, txRef: event.data.tx_ref }, "service_payment_webhook_failed");
    // 502 so Flutterwave retries instead of dropping the fulfilment.
    return res.status(502).json({ error: "webhook_processing_failed" });
  }
});

// ── Creator balance & withdrawals ───────────────────────────────────────────
// No automated payout provider is configured yet. Released earnings sit in
// the creator's QuillHive balance; a withdrawal request reserves funds and
// an admin pays out-of-band, then marks it paid. The UI must say exactly
// that — earnings are never "credited"/"paid" before release + payout.

// Reading your own balance/requests is deliberately NOT gated by
// creator_income_enabled: switching earnings off must not hide money
// already earned or requests already in flight. Creating a withdrawal
// (below) stays gated.
paymentRouter.get("/earnings/balance", requireAuth, async (req: Request, res: Response) => {
  const creatorId = (req as AuthedReq).currentUser.id;
  const [balances, requests] = await Promise.all([
    getCreatorBalances(creatorId),
    db.select().from(creatorWithdrawRequestsTable)
      .where(eq(creatorWithdrawRequestsTable.creatorId, creatorId))
      .orderBy(desc(creatorWithdrawRequestsTable.createdAt))
      .limit(50),
  ]);
  return res.json({
    balances,
    withdrawRequests: requests.map((r) => ({ ...r, payoutDetails: undefined })),
    payoutMethod: "manual_admin_processing",
    earningsEnabled: await isFeatureEnabled("creator_income_enabled"),
  });
});

const withdrawSchema = z.object({
  amount: z.number().positive(),
  currency: z.string().length(3),
  method: z.enum(["bank_transfer", "mobile_money", "paypal", "other"]),
  payoutDetails: z.string().trim().min(3).max(500),
});

paymentRouter.post("/earnings/withdraw", requireCreatorIncomeEnabled, requireAuth, validateBody(withdrawSchema), async (req: Request, res: Response) => {
  const creatorId = (req as AuthedReq).currentUser.id;
  const { amount, currency, method, payoutDetails } = req.body as z.infer<typeof withdrawSchema>;
  const amountCents = toCents(amount);
  if (amountCents <= 0 || fromCents(amountCents) !== amount) {
    return res.status(400).json({ error: "amount_must_be_exact_cents" });
  }
  const cur = currency.toUpperCase();

  const result = await db.transaction(async (tx) => {
    // Serialize balance checks per creator so two requests cannot reserve
    // the same released earnings.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"withdraw:" + creatorId}))`);
    const balances = await getCreatorBalances(creatorId);
    const balance = balances.find((b) => b.currency === cur);
    if (!balance || balance.withdrawableCents < amountCents) {
      return { kind: "insufficient" as const, withdrawableCents: balance?.withdrawableCents ?? 0 };
    }
    const [created] = await tx.insert(creatorWithdrawRequestsTable).values({
      creatorId,
      amount: fromCents(amountCents),
      currency: cur,
      method,
      payoutDetails,
      status: "pending",
    }).returning();
    return { kind: "created" as const, request: created };
  });

  if (result.kind === "insufficient") {
    return res.status(400).json({ error: "insufficient_released_balance", withdrawableCents: result.withdrawableCents });
  }
  const admins = await db.select({ id: usersTable.id }).from(usersTable)
    .where(sql`${usersTable.role} IN ('admin', 'super_admin')`);
  await Promise.all(admins.map((admin) => notify({
    userId: admin.id,
    actorId: creatorId,
    type: "admin_alert",
    title: "Withdrawal request",
    message: `A creator requested a withdrawal of ${cur} ${fromCents(amountCents).toFixed(2)} via ${method}.`,
    url: "/admin",
  }))).catch(() => {});
  return res.status(201).json({ ok: true, request: { ...result.request, payoutDetails: undefined } });
});

// Admin withdrawal processing is deliberately NOT gated by
// creator_income_enabled: turning the feature off must not strand
// already-reserved funds that an admin still has to pay or reject.
paymentRouter.get("/earnings/withdrawals/admin", requirePermission("manage_payments"), async (req: Request, res: Response) => {
  const rawLimit = Number(req.query.limit);
  const rawOffset = Number(req.query.offset);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(200, rawLimit) : 100;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  if (status && !["pending", "approved", "paid", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  const requests = await db.select({
    id: creatorWithdrawRequestsTable.id,
    creatorId: creatorWithdrawRequestsTable.creatorId,
    creatorUsername: usersTable.username,
    creatorDisplayName: usersTable.displayName,
    amount: creatorWithdrawRequestsTable.amount,
    currency: creatorWithdrawRequestsTable.currency,
    method: creatorWithdrawRequestsTable.method,
    payoutDetails: creatorWithdrawRequestsTable.payoutDetails,
    status: creatorWithdrawRequestsTable.status,
    adminNote: creatorWithdrawRequestsTable.adminNote,
    reviewedBy: creatorWithdrawRequestsTable.reviewedBy,
    reviewedAt: creatorWithdrawRequestsTable.reviewedAt,
    paidAt: creatorWithdrawRequestsTable.paidAt,
    createdAt: creatorWithdrawRequestsTable.createdAt,
    updatedAt: creatorWithdrawRequestsTable.updatedAt,
  }).from(creatorWithdrawRequestsTable)
    .leftJoin(usersTable, eq(usersTable.id, creatorWithdrawRequestsTable.creatorId))
    .where(status ? eq(creatorWithdrawRequestsTable.status, status) : undefined)
    .orderBy(desc(creatorWithdrawRequestsTable.createdAt))
    .limit(limit)
    .offset(offset);
  return res.json({ requests, limit, offset });
});

const withdrawActionSchema = z.object({
  action: z.enum(["approved", "paid", "rejected"]),
  adminNote: z.string().max(500).optional(),
});

paymentRouter.patch(
  "/earnings/withdrawals/:id",
  requirePermission("manage_payments"),
  validateParams(z.object({ id: z.coerce.number().int().positive() })),
  validateBody(withdrawActionSchema),
  async (req: Request, res: Response) => {
    const adminId = (req as AuthedReq).currentUser.id;
    const id = Number(req.params.id);
    const { action, adminNote } = req.body as z.infer<typeof withdrawActionSchema>;
    const [existing] = await db.select().from(creatorWithdrawRequestsTable)
      .where(eq(creatorWithdrawRequestsTable.id, id));
    if (!existing) return res.status(404).json({ error: "withdraw_request_not_found" });
    if (!canTransitionWithdraw(existing.status, action)) {
      return res.status(409).json({ error: `cannot_move_withdrawal_from_${existing.status}_to_${action}` });
    }
    const now = new Date();
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(creatorWithdrawRequestsTable).set({
        status: action,
        adminNote: adminNote ?? existing.adminNote,
        reviewedBy: adminId,
        reviewedAt: now,
        paidAt: action === "paid" ? now : existing.paidAt,
        updatedAt: now,
      }).where(and(
        eq(creatorWithdrawRequestsTable.id, id),
        eq(creatorWithdrawRequestsTable.status, existing.status),
      )).returning();
      if (!row) return null;
      await tx.insert(adminLogsTable).values({
        adminId, action: `withdrawal_${action}`, targetType: "withdraw_request", targetId: id,
        details: JSON.stringify({
          creatorId: existing.creatorId, amount: existing.amount, currency: existing.currency,
          from: existing.status, adminNote: adminNote ?? null,
        }),
      });
      return row;
    });
    if (!updated) return res.status(409).json({ error: "withdrawal_already_processed" });

    const messages: Record<string, string> = {
      approved: `Your withdrawal of ${existing.currency} ${existing.amount.toFixed(2)} was approved and is being processed.`,
      paid: `Your withdrawal of ${existing.currency} ${existing.amount.toFixed(2)} has been paid.`,
      rejected: `Your withdrawal of ${existing.currency} ${existing.amount.toFixed(2)} was rejected${adminNote ? `: ${adminNote}` : ""}. The amount is back in your withdrawable balance.`,
    };
    await notify({
      userId: existing.creatorId,
      type: "withdrawal_update",
      title: "Withdrawal update",
      message: messages[action],
      url: "/workspace?tab=services",
    }).catch(() => {});
    return res.json({ ok: true, request: updated });
  },
);
