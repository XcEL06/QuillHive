import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth, requirePermission } from "../../middleware/admin";
import { validateBody, validateParams } from "../../middleware/validate";
import {
  initiatePayment,
  verifyTransaction,
  verifyWebhookSignature,
  isVerifyConfigured,
  isCheckoutConfigured,
  type Currency,
} from "./flutterwave.service";
import {
  constructStripeEvent,
  createServiceCheckoutSession,
  isStripeConfigured,
  retrieveCheckoutSession,
  retrievePaymentIntent,
} from "../boost/stripe.service";
import { logger } from "../../lib/logger";
import { db } from "@workspace/db";
import {
  adminLogsTable,
  usersTable,
  serviceListingsTable,
  commissionRequestsTable,
  creatorEarningsTable,
  creatorPaymentTransactionsTable,
  creatorWithdrawRequestsTable,
} from "@workspace/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireCreatorIncomeEnabled } from "../../middleware/creatorIncome";
import {
  canTransitionWithdraw,
  flutterwaveWebhookTarget,
  fromCents,
  generateTxRef,
  isAllowedRedirectUrl,
  majorFromStripeMinor,
  servicePaymentProvider,
  serviceProviderOptions,
  FLUTTERWAVE_SERVICE_CURRENCIES,
  STRIPE_SERVICE_CURRENCIES,
  toCents,
  type PaymentProvider,
} from "./money.logic";
import { flutterwaveErrorResponse, FlutterwaveError } from "./flutterwaveError";
import { flutterwaveDiagnostics, flutterwaveNotConfiguredMessage } from "./money.logic";
import { handleBoostFlutterwaveWebhook } from "../boost/boost.routes";
import { handleAdsFlutterwaveWebhook } from "../ads/ad.routes";
import { fulfilServicePayment, getCreatorBalances } from "./serviceFulfilment";
import { notify } from "../notifications/notification.service";
import { isFeatureEnabled } from "../../lib/featureFlags";

interface AuthedReq extends Request {
  currentUser: { id: number; email?: string; displayName?: string };
}

export const paymentRouter = Router();

/**
 * Provider availability for Workspace service checkout. Both providers
 * are reported honestly: a provider is only "configured" when checkout,
 * verification AND its webhook can all work (Flutterwave keys + webhook
 * hash; Stripe keys + workspace webhook secret). `configured`/`gateway`
 * are kept for older clients: gateway names the provider a checkout
 * with no explicit choice would use, or null when neither can take one.
 */
paymentRouter.get("/status", (_req, res) => {
  const flutterwave = isCheckoutConfigured();
  const stripe = isStripeConfigured("workspace");
  return res.json({
    configured: flutterwave || stripe,
    gateway: flutterwave ? "flutterwave" : stripe ? "stripe" : null,
    providers: {
      flutterwave: {
        configured: flutterwave,
        diagnostics: {
          problems: flutterwaveDiagnostics().problems,
          missingEnv: flutterwaveDiagnostics().workspaceMissingEnv,
        },
        currencies: FLUTTERWAVE_SERVICE_CURRENCIES,
        region: "Nigeria/Africa and international",
      },
      stripe: {
        configured: stripe,
        currencies: STRIPE_SERVICE_CURRENCIES,
        region: "International cards (USD/GBP/EUR service prices)",
      },
    },
    // Creator payout is manual admin processing for BOTH providers:
    // there is no Stripe Connect / Flutterwave payout automation, and
    // earnings are never auto-credited to a bank account.
    automatedPayouts: false,
    payoutMethod: "manual_admin_processing",
  });
});

const serviceCheckoutSchema = z.object({
  serviceListingId: z.number().int().positive(),
  redirectUrl: z.string().url(),
  // Buyer-chosen provider. Optional for older clients: with no choice,
  // Flutterwave is used when it can take the payment (the historical
  // behaviour), otherwise Stripe, never a dead checkout.
  provider: z.enum(["flutterwave", "stripe"]).optional(),
});
const SUPPORTED_SERVICE_CURRENCIES = FLUTTERWAVE_SERVICE_CURRENCIES;

paymentRouter.post("/service/initiate", requireCreatorIncomeEnabled, requireAuth, validateBody(serviceCheckoutSchema), async (req: Request, res: Response) => {
  const buyerId = (req as AuthedReq).currentUser.id;
  const { serviceListingId, redirectUrl, provider: requestedProvider } =
    req.body as z.infer<typeof serviceCheckoutSchema>;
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

  // Resolve the provider honestly BEFORE creating any payable reference:
  // an explicitly chosen provider that is unconfigured or does not take
  // this listing's currency is refused (no silent switch, no silent
  // currency conversion); with no choice, fall back to whichever
  // configured provider supports the currency.
  const options = serviceProviderOptions({
    flutterwaveConfigured: isCheckoutConfigured(),
    stripeConfigured: isStripeConfigured("workspace"),
    currency: listing.currency,
  });
  let provider: PaymentProvider;
  if (requestedProvider) {
    const option = options.find((o) => o.provider === requestedProvider)!;
    if (!option.available) {
      return res.status(option.reason === "not_configured" ? 503 : 400).json({
        error: option.reason === "not_configured"
          ? "payment_provider_not_configured"
          : "payment_provider_currency_not_supported",
        message: option.reason === "not_configured"
          ? requestedProvider === "flutterwave"
            ? flutterwaveNotConfiguredMessage(process.env, { includeEncryption: true })
            : "Card payments (Stripe) are not set up on QuillHive yet, so checkout cannot start. You have not been charged."
          : `This service is priced in ${listing.currency}, which ${requestedProvider === "stripe" ? "Stripe" : "Flutterwave"} checkout does not accept here. You have not been charged.`,
        provider: requestedProvider,
        currency: listing.currency,
        supportedCurrencies: option.currencies,
        providers: options,
      });
    }
    provider = requestedProvider;
  } else {
    const fallback = options.find((o) => o.available);
    if (!fallback) {
      return res.status(503).json({ error: "payment_gateway_not_configured", message: flutterwaveNotConfiguredMessage(process.env, { includeEncryption: true }), providers: options });
    }
    provider = fallback.provider;
  }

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

  // Stripe refs carry their provider in the prefix (see
  // servicePaymentProvider); Flutterwave refs keep the historical form.
  const txRef = generateTxRef(provider === "stripe" ? `QH-SVC-STRIPE-${buyerId}` : `QH-SVC-${buyerId}`);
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
    if (provider === "stripe") {
      const sep = redirectUrl.includes("?") ? "&" : "?";
      const session = await createServiceCheckoutSession({
        amountMajor: amount,
        currency: listing.currency,
        txRef,
        buyerId,
        creatorId: listing.creatorId,
        serviceListingId: listing.id,
        commissionRequestId: commissionId,
        title: listing.title,
        customerEmail: buyer.email,
        // Literal placeholder: Stripe substitutes the session id.
        successUrl: `${redirectUrl}${sep}stripe_session_id={CHECKOUT_SESSION_ID}&tx_ref=${encodeURIComponent(txRef)}`,
        cancelUrl: `${redirectUrl}${sep}payment_cancelled=1&tx_ref=${encodeURIComponent(txRef)}`,
      });
      if (!session.url) throw new Error("stripe_no_checkout_url");
      return res.json({ ok: true, link: session.url, txRef, provider });
    }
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
    return res.json({ ok: true, link: result.link, txRef: result.txRef, provider });
  } catch (err) {
    // Only this attempt failed; the commission stays payable via a retry.
    await db.update(creatorPaymentTransactionsTable).set({ status: "failed" }).where(eq(creatorPaymentTransactionsTable.txRef, txRef));
    logger.error({ err, buyerId, serviceListingId, provider }, "service_payment_initiate_failed");
    if (provider === "flutterwave") {
      const mapped = flutterwaveErrorResponse(err, "start checkout", "before_payment");
      return res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
    }
    return res.status(502).json({ error: "payment_initiate_failed", message: "Checkout could not be started. You have not been charged, please try again." });
  }
});

// The generic "pay any amount for nothing" endpoint is removed. Money may
// only move against a concrete purchase (service, boost, ad campaign).
paymentRouter.post("/initiate", requireAuth, async (_req: Request, res: Response) => {
  return res.status(410).json({ error: "generic_payment_endpoint_removed" });
});

const verifyParams = z.object({ transactionId: z.string().min(1) });

/**
 * Verify a transaction the caller owns (either provider). Previously any
 * signed-in user could read any Flutterwave transaction by id.
 */
paymentRouter.get(
  "/verify/:transactionId",
  requireAuth,
  validateParams(verifyParams),
  async (req: Request, res: Response) => {
    const userId = (req as AuthedReq).currentUser.id;
    const transactionId = req.params.transactionId as string;
    const [owned] = await db
      .select({ id: creatorPaymentTransactionsTable.id, txRef: creatorPaymentTransactionsTable.txRef })
      .from(creatorPaymentTransactionsTable)
      .where(and(
        eq(creatorPaymentTransactionsTable.buyerId, userId),
        eq(creatorPaymentTransactionsTable.transactionId, transactionId),
      ));
    if (!owned) return res.status(404).json({ error: "payment_not_found" });
    const provider = servicePaymentProvider(owned.txRef, transactionId);
    try {
      if (provider === "stripe") {
        if (!isStripeConfigured("workspace")) {
          return res.status(503).json({ error: "payment_gateway_not_configured", message: "Payments are not set up on QuillHive yet, so this payment cannot be verified right now. If you were charged, do not pay again, contact support." });
        }
        const intent = await retrievePaymentIntent(transactionId);
        return res.json({
          success: intent.status === "succeeded",
          amount: majorFromStripeMinor(intent.amount_received, intent.currency),
          currency: intent.currency.toUpperCase(),
          status: intent.status,
          txRef: intent.metadata?.txRef ?? owned.txRef,
          provider,
        });
      }
      if (!isVerifyConfigured()) return res.status(503).json({ error: "payment_gateway_not_configured", message: "Payments are not set up on QuillHive yet, so this payment cannot be verified right now. If you were charged, do not pay again, contact support." });
      const result = await verifyTransaction(transactionId);
      return res.json({
        success: result.success,
        amount: result.amount,
        currency: result.currency,
        status: result.status,
        txRef: result.txRef,
        provider,
      });
    } catch (err) {
      logger.error({ err, userId }, "payment_verify_failed");
      if (err instanceof FlutterwaveError) {
        const mapped = flutterwaveErrorResponse(err, "verify this payment", "after_payment");
        return res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
      }
      return res.status(502).json({ error: "payment_verify_failed", message: "We could not verify this payment yet. If you were charged, do not pay again, contact support." });
    }
  },
);

const serviceVerifySchema = z.object({
  transactionId: z.string().min(1).optional(),
  txRef: z.string().min(1),
  stripeSessionId: z.string().min(1).optional(),
});

// Not gated by creator_income_enabled: checkout initiation is blocked
// while earnings are off, so a verifiable transaction here was already
// paid for. Completing its fulfilment (like the webhooks below) holds
// the earnings pending instead of stranding a buyer who has already
// paid. Works for both providers; activation only after the gateway
// itself confirms amount + currency for exactly this tx_ref.
paymentRouter.get("/service/verify", requireAuth, async (req: Request, res: Response) => {
  const parsed = serviceVerifySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "txRef and transactionId (Flutterwave) or stripeSessionId (Stripe) are required" });
  const buyerId = (req as AuthedReq).currentUser.id;
  const [payment] = await db.select().from(creatorPaymentTransactionsTable).where(and(
    eq(creatorPaymentTransactionsTable.txRef, parsed.data.txRef),
    eq(creatorPaymentTransactionsTable.buyerId, buyerId),
  ));
  if (!payment) return res.status(404).json({ error: "payment_not_found" });
  const provider = servicePaymentProvider(payment.txRef, payment.transactionId);
  if (payment.status === "paid") {
    return res.json({ ok: true, status: "paid", creatorId: payment.creatorId, provider });
  }
  if (payment.status === "refund_owed" || payment.status === "refunded") {
    return res.json({ ok: true, status: "refund_owed", creatorId: payment.creatorId, provider });
  }

  try {
    let fulfilled;
    if (provider === "stripe" || parsed.data.stripeSessionId) {
      if (!parsed.data.stripeSessionId) {
        return res.status(400).json({ error: "stripeSessionId is required for Stripe payments" });
      }
      if (!isStripeConfigured("workspace")) {
        return res.status(503).json({ error: "payment_gateway_not_configured", message: "Payments are not set up on QuillHive yet, so this payment cannot be verified right now. If you were charged, do not pay again, contact support." });
      }
      const session = await retrieveCheckoutSession(parsed.data.stripeSessionId);
      // The session must name exactly this purchase and buyer; a paid
      // session for something else must never fulfil this row.
      if (
        session.metadata?.kind !== "service_purchase" ||
        session.metadata?.txRef !== payment.txRef ||
        session.metadata?.buyerId !== String(buyerId)
      ) {
        return res.status(400).json({ error: "payment_verification_failed" });
      }
      if (session.payment_status !== "paid") {
        return res.status(402).json({ error: "payment_not_complete" });
      }
      const reference = typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? session.id;
      fulfilled = await fulfilServicePayment({
        txRef: payment.txRef,
        transactionId: reference,
        amount: majorFromStripeMinor(session.amount_total ?? NaN, session.currency ?? ""),
        currency: (session.currency ?? "").toUpperCase(),
      });
    } else {
      if (!parsed.data.transactionId) {
        return res.status(400).json({ error: "transactionId is required for Flutterwave payments" });
      }
      if (!isVerifyConfigured()) return res.status(503).json({ error: "payment_gateway_not_configured", message: "Payments are not set up on QuillHive yet, so this payment cannot be verified right now. If you were charged, do not pay again, contact support." });
      const result = await verifyTransaction(parsed.data.transactionId);
      if (!result.success || result.txRef !== payment.txRef) {
        return res.status(400).json({ error: "payment_verification_failed" });
      }
      fulfilled = await fulfilServicePayment({
        txRef: payment.txRef,
        transactionId: parsed.data.transactionId,
        amount: result.amount,
        currency: result.currency,
      });
    }
    if (!fulfilled.ok) {
      return res.status(400).json({ error: "payment_verification_failed" });
    }
    return res.json({
      ok: true,
      status: fulfilled.status === "refund_owed" ? "refund_owed" : "paid",
      creatorId: payment.creatorId,
      provider,
    });
  } catch (err) {
    logger.error({ err, buyerId, txRef: payment.txRef, provider }, "service_payment_verify_failed");
    if (err instanceof FlutterwaveError) {
      const mapped = flutterwaveErrorResponse(err, "verify this payment", "after_payment");
      return res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
    }
    return res.status(502).json({ error: "payment_verify_failed", message: "We could not verify this payment yet. If you were charged, do not pay again, contact support." });
  }
});

/**
 * Flutterwave webhook: THE one dashboard webhook URL for the whole account
 * (Flutterwave allows a single URL per account). Authoritative fulfilment
 * path even if the buyer never returns; routed by tx_ref prefix to the
 * Workspace-service, Boost or Create-Ad handler (each re-verifies the
 * verif-hash and re-checks the charge with Flutterwave before fulfilling,
 * and each fulfilment is idempotent under webhook retries).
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
  const target = flutterwaveWebhookTarget(event.data.tx_ref);
  if (target === "boost") return handleBoostFlutterwaveWebhook(req, res);
  if (target === "ads") return handleAdsFlutterwaveWebhook(req, res);
  if (target !== "service") return res.json({ received: true, ignored: true });

  // The verif-hash only proves the sender knew the dashboard hash; the
  // payload amounts are never trusted. Without gateway credentials the
  // charge cannot be re-verified, so reject (503, so Flutterwave
  // retries once configured) instead of fulfilling from the payload.
  if (!isVerifyConfigured()) {
    return res.status(503).json({ error: "payment_gateway_not_configured" });
  }
  if (!event.data.id) {
    return res.status(400).json({ error: "payment_verification_failed" });
  }
  try {
    const transactionId = String(event.data.id);
    const verified = await verifyTransaction(transactionId);
    if (!verified.success || verified.txRef !== event.data.tx_ref) {
      return res.status(400).json({ error: "payment_verification_failed" });
    }
    const amount = verified.amount;
    const currency = verified.currency;
    if (amount == null || !currency) {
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


/**
 * Stripe webhook for Workspace service purchases: its OWN endpoint with
 * its OWN signing secret (STRIPE_WORKSPACE_WEBHOOK_SECRET), separate
 * from the Boost and Ads endpoints, Stripe secrets are per endpoint.
 * Signature is verified over the raw body; metadata must name a
 * service_purchase tx_ref, and amount/currency are re-checked against
 * the transaction row inside fulfilServicePayment before anything
 * activates. Idempotent: checkout-session, async-payment and
 * payment-intent events for one payment, plus webhook retries and the
 * buyer-return verify racing them, fulfil exactly once; a second
 * distinct payment for the same commission is recorded refund_owed.
 */
paymentRouter.post("/stripe/webhook", async (req: Request, res: Response) => {
  const signature = req.headers["stripe-signature"] as string | undefined;
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!signature || !rawBody || !isStripeConfigured("workspace")) {
    return res.status(503).json({ error: "Stripe webhook is not configured" });
  }
  let event;
  try {
    event = constructStripeEvent(rawBody, signature, "workspace");
  } catch {
    return res.status(400).json({ error: "Invalid Stripe webhook signature" });
  }

  const fulfilFromMetadata = async (
    metadata: Record<string, string> | null | undefined,
    amountMinor: number | null | undefined,
    currency: string | null | undefined,
    reference: string,
  ) => {
    if (metadata?.kind !== "service_purchase" || !metadata.txRef) {
      logger.warn({ eventType: event.type }, "stripe workspace webhook without service metadata; ignoring");
      return "ignored" as const;
    }
    const fulfilled = await fulfilServicePayment({
      txRef: metadata.txRef,
      transactionId: reference,
      amount: majorFromStripeMinor(amountMinor ?? NaN, currency ?? ""),
      currency: (currency ?? "").toUpperCase(),
    });
    if (!fulfilled.ok) {
      // Permanent mismatch (amount/currency/unknown ref): retrying the
      // same event can never fix it, so acknowledge and log loudly
      // instead of making Stripe retry for days. No activation happened.
      logger.warn(
        { txRef: metadata.txRef, status: fulfilled.status },
        "stripe workspace webhook payment does not match transaction row; not fulfilling",
      );
    }
    return fulfilled.status;
  };

  try {
    let status: string = "ignored";
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const session = event.data.object as import("stripe").default.Checkout.Session;
      if (session.payment_status === "paid") {
        const reference = typeof session.payment_intent === "string"
          ? session.payment_intent
          : session.payment_intent?.id ?? session.id;
        status = await fulfilFromMetadata(session.metadata, session.amount_total, session.currency, reference);
      }
    } else if (event.type === "payment_intent.succeeded") {
      const intent = event.data.object as import("stripe").default.PaymentIntent;
      status = await fulfilFromMetadata(intent.metadata, intent.amount_received, intent.currency, intent.id);
    }
    return res.json({ received: true, status });
  } catch (err) {
    logger.error({ err, eventType: event.type }, "stripe_workspace_webhook_failed");
    // 502 so Stripe retries instead of dropping the fulfilment.
    return res.status(502).json({ error: "webhook_processing_failed" });
  }
});

// ── Creator balance & withdrawals ───────────────────────────────────────────
// No automated payout provider is configured yet. Released earnings sit in
// the creator's QuillHive balance; a withdrawal request reserves funds and
// an admin pays out-of-band, then marks it paid. The UI must say exactly
// that, earnings are never "credited"/"paid" before release + payout.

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
    automatedPayouts: false,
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

// ── Admin: Workspace service refunds owed (both providers) ──────────────────
// Two kinds, one list: (1) earnings rows flipped to refund_owed when a
// paid commission is cancelled before completion; (2) duplicate-payment
// transactions recorded refund_owed by fulfilServicePayment. Either
// provider: the provider is derived from the transaction reference.
// There is NO automated gateway refund call (same honest state as Boost/
// Ad refund credits): admin refunds in the Flutterwave/Stripe dashboard,
// then marks it paid here, which notifies the buyer and closes the row.
// Deliberately NOT gated by creator_income_enabled, turning earnings
// off must not strand refunds already owed.
paymentRouter.get("/earnings/refunds/admin", requirePermission("manage_payments"), async (_req: Request, res: Response) => {
  const [earningRows, transactionRows] = await Promise.all([
    db.select({
      id: creatorEarningsTable.id,
      creatorId: creatorEarningsTable.creatorId,
      amount: creatorEarningsTable.grossAmount,
      currency: creatorEarningsTable.currency,
      status: creatorEarningsTable.status,
      paymentTransactionId: creatorEarningsTable.paymentTransactionId,
      commissionRequestId: creatorEarningsTable.commissionRequestId,
      createdAt: creatorEarningsTable.createdAt,
      buyerId: creatorPaymentTransactionsTable.buyerId,
      txRef: creatorPaymentTransactionsTable.txRef,
      transactionId: creatorPaymentTransactionsTable.transactionId,
    }).from(creatorEarningsTable)
      .leftJoin(
        creatorPaymentTransactionsTable,
        eq(creatorPaymentTransactionsTable.id, creatorEarningsTable.paymentTransactionId),
      )
      .where(eq(creatorEarningsTable.status, "refund_owed"))
      .orderBy(desc(creatorEarningsTable.createdAt))
      .limit(200),
    db.select().from(creatorPaymentTransactionsTable)
      .where(eq(creatorPaymentTransactionsTable.status, "refund_owed"))
      .orderBy(desc(creatorPaymentTransactionsTable.createdAt))
      .limit(200),
  ]);
  const refunds = [
    ...earningRows.map((row) => ({
      kind: "earning" as const,
      id: row.id,
      buyerId: row.buyerId,
      creatorId: row.creatorId,
      amount: row.amount,
      currency: row.currency,
      provider: servicePaymentProvider(row.txRef, row.transactionId),
      txRef: row.txRef,
      transactionId: row.transactionId,
      reason: "paid_commission_cancelled",
      createdAt: row.createdAt,
    })),
    ...transactionRows.map((row) => ({
      kind: "transaction" as const,
      id: row.id,
      buyerId: row.buyerId,
      creatorId: row.creatorId,
      amount: row.amount,
      currency: row.currency,
      provider: servicePaymentProvider(row.txRef, row.transactionId),
      txRef: row.txRef,
      transactionId: row.transactionId,
      reason: "duplicate_payment",
      createdAt: row.createdAt,
    })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  // Totals per currency, never summed across currencies.
  const totalsByCurrency: Record<string, number> = {};
  for (const refund of refunds) {
    const cur = refund.currency.toUpperCase();
    totalsByCurrency[cur] = (totalsByCurrency[cur] ?? 0) + toCents(refund.amount);
  }
  return res.json({ refunds, totalsByCurrencyCents: totalsByCurrency });
});

const refundActionSchema = z.object({ adminNote: z.string().max(500).optional() });

paymentRouter.patch(
  "/earnings/refunds/:kind/:id",
  requirePermission("manage_payments"),
  validateParams(z.object({
    kind: z.enum(["earning", "transaction"]),
    id: z.coerce.number().int().positive(),
  })),
  validateBody(refundActionSchema),
  async (req: Request, res: Response) => {
    const adminId = (req as AuthedReq).currentUser.id;
    const kind = req.params.kind as "earning" | "transaction";
    const id = Number(req.params.id);
    const { adminNote } = req.body as z.infer<typeof refundActionSchema>;

    // Resolve buyer/amount/provider first for the log + notification.
    let buyerId: number | null = null;
    let amount = 0;
    let currency = "USD";
    let provider: string = "unknown";
    if (kind === "earning") {
      const [row] = await db.select({
        amount: creatorEarningsTable.grossAmount,
        currency: creatorEarningsTable.currency,
        status: creatorEarningsTable.status,
        buyerId: creatorPaymentTransactionsTable.buyerId,
        txRef: creatorPaymentTransactionsTable.txRef,
        transactionId: creatorPaymentTransactionsTable.transactionId,
      }).from(creatorEarningsTable)
        .leftJoin(
          creatorPaymentTransactionsTable,
          eq(creatorPaymentTransactionsTable.id, creatorEarningsTable.paymentTransactionId),
        )
        .where(eq(creatorEarningsTable.id, id));
      if (!row) return res.status(404).json({ error: "refund_not_found" });
      if (row.status !== "refund_owed") return res.status(409).json({ error: "refund_not_owed" });
      buyerId = row.buyerId;
      amount = row.amount;
      currency = row.currency;
      provider = servicePaymentProvider(row.txRef, row.transactionId);
    } else {
      const [row] = await db.select().from(creatorPaymentTransactionsTable)
        .where(eq(creatorPaymentTransactionsTable.id, id));
      if (!row) return res.status(404).json({ error: "refund_not_found" });
      if (row.status !== "refund_owed") return res.status(409).json({ error: "refund_not_owed" });
      buyerId = row.buyerId;
      amount = row.amount;
      currency = row.currency;
      provider = servicePaymentProvider(row.txRef, row.transactionId);
    }

    const updated = await db.transaction(async (tx) => {
      const rows = kind === "earning"
        ? await tx.update(creatorEarningsTable)
            .set({ status: "refunded" })
            .where(and(
              eq(creatorEarningsTable.id, id),
              eq(creatorEarningsTable.status, "refund_owed"),
            ))
            .returning({ id: creatorEarningsTable.id })
        : await tx.update(creatorPaymentTransactionsTable)
            .set({ status: "refunded" })
            .where(and(
              eq(creatorPaymentTransactionsTable.id, id),
              eq(creatorPaymentTransactionsTable.status, "refund_owed"),
            ))
            .returning({ id: creatorPaymentTransactionsTable.id });
      if (rows.length === 0) return false;
      await tx.insert(adminLogsTable).values({
        adminId,
        action: "service_refund_paid",
        targetType: kind === "earning" ? "creator_earning" : "creator_payment_transaction",
        targetId: id,
        details: JSON.stringify({ buyerId, amount, currency, provider, adminNote: adminNote ?? null }),
      });
      return true;
    });
    if (!updated) return res.status(409).json({ error: "refund_already_processed" });

    if (buyerId) {
      await notify({
        userId: buyerId,
        type: "system",
        title: "Service refund paid",
        message: `Your refund of ${currency} ${fromCents(toCents(amount)).toFixed(2)} for a Workspace service has been paid.`,
        url: "/workspace?tab=collaborate",
      }).catch(() => {});
    }
    return res.json({ ok: true, kind, id, status: "refunded", provider });
  },
);
