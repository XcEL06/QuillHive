import Stripe from "stripe";
import { firstEnvValue, stripeMinorUnits } from "../payments/money.logic";

let stripeClient: Stripe | null = null;

function getStripeClient(): Stripe {
  const secretKey = firstEnvValue(process.env, ["STRIPE_SECRET_KEY"]);
  if (!secretKey) throw new Error("stripe_not_configured");
  if (!stripeClient) stripeClient = new Stripe(secretKey, { timeout: 10_000, maxNetworkRetries: 1 });
  return stripeClient;
}

/**
 * Stripe generates a UNIQUE signing secret per webhook endpoint (and per
 * test/live mode). Boost, Ads and Workspace services are three endpoints,
 * so each needs its own secret: STRIPE_BOOST_WEBHOOK_SECRET /
 * STRIPE_ADS_WEBHOOK_SECRET / STRIPE_WORKSPACE_WEBHOOK_SECRET.
 * STRIPE_WEBHOOK_SECRET remains as a fallback for a single-endpoint setup
 * (e.g. `stripe listen` in local test mode, which prints its own secret).
 * With only the generic secret set for multiple dashboard endpoints, all
 * but one endpoint's events would always fail signature verification.
 */
export type StripeWebhookKind = "boost" | "ads" | "workspace";

export function stripeWebhookSecret(
  kind: StripeWebhookKind,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const specificName = kind === "boost"
    ? "STRIPE_BOOST_WEBHOOK_SECRET"
    : kind === "ads"
      ? "STRIPE_ADS_WEBHOOK_SECRET"
      : "STRIPE_WORKSPACE_WEBHOOK_SECRET";
  return firstEnvValue(env, [specificName, "STRIPE_WEBHOOK_SECRET"]);
}

export function isStripeConfigured(
  kind: StripeWebhookKind = "boost",
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    firstEnvValue(env, ["STRIPE_SECRET_KEY"]) &&
    stripeWebhookSecret(kind, env) &&
    firstEnvValue(env, ["STRIPE_PUBLISHABLE_KEY"]),
  );
}

export function getStripePublishableKey(): string | null {
  return firstEnvValue(process.env, ["STRIPE_PUBLISHABLE_KEY"]) ?? null;
}

export async function createBoostCheckoutSession(opts: {
  amountUsd: number;
  plan: string;
  planLabel: string;
  durationHours: number;
  postId: number;
  userId: number;
  boostRequestId: number;
  customerEmail: string;
  customerName: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<Stripe.Checkout.Session> {
  if (!isStripeConfigured("boost")) throw new Error("stripe_not_configured");

  const stripe = getStripeClient();
  const metadata = {
    boostRequestId: String(opts.boostRequestId),
    postId: String(opts.postId),
    userId: String(opts.userId),
    plan: opts.plan,
    durationHours: String(opts.durationHours),
  };

  return stripe.checkout.sessions.create({
    mode: "payment",
    customer_email: opts.customerEmail,
    client_reference_id: `qh-boost-${opts.boostRequestId}`,
    line_items: [{
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: stripeMinorUnits(opts.amountUsd, "USD"),
        product_data: {
          name: opts.planLabel,
          description: `${opts.durationHours} hour QuillHive post boost for ${opts.customerName}`,
        },
      },
    }],
    metadata,
    payment_intent_data: { metadata },
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
  }, { idempotencyKey: `qh-boost-checkout-${opts.boostRequestId}` });
}

export async function retrieveCheckoutSession(sessionId: string): Promise<Stripe.Checkout.Session> {
  if (!firstEnvValue(process.env, ["STRIPE_SECRET_KEY"])) throw new Error("stripe_not_configured");
  return getStripeClient().checkout.sessions.retrieve(sessionId);
}

export function constructStripeEvent(
  rawBody: Buffer | string,
  signature: string,
  kind: StripeWebhookKind = "boost",
): Stripe.Event {
  const webhookSecret = stripeWebhookSecret(kind);
  if (!webhookSecret) throw new Error("stripe_not_configured");
  return getStripeClient().webhooks.constructEvent(rawBody, signature, webhookSecret);
}

/** Stripe Checkout for a Create Ad campaign (separate from Boost records). */
export async function createAdCheckoutSession(opts: {
  amountUsd: number;
  adCampaignId: number;
  userId: number;
  headline: string;
  durationDays: number;
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<Stripe.Checkout.Session> {
  if (!isStripeConfigured("ads")) throw new Error("stripe_not_configured");
  const metadata = {
    adCampaignId: String(opts.adCampaignId),
    userId: String(opts.userId),
    kind: "ad_campaign",
  };
  return getStripeClient().checkout.sessions.create({
    mode: "payment",
    customer_email: opts.customerEmail,
    client_reference_id: `qh-ad-${opts.adCampaignId}`,
    line_items: [{
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: stripeMinorUnits(opts.amountUsd, "USD"),
        product_data: {
          name: `QuillHive Ad: ${opts.headline.slice(0, 80)}`,
          description: `${opts.durationDays} day sponsored post campaign on QuillHive`,
        },
      },
    }],
    metadata,
    payment_intent_data: { metadata },
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
  });
}

export async function retrievePaymentIntent(intentId: string): Promise<Stripe.PaymentIntent> {
  if (!firstEnvValue(process.env, ["STRIPE_SECRET_KEY"])) throw new Error("stripe_not_configured");
  return getStripeClient().paymentIntents.retrieve(intentId);
}

/**
 * Stripe Checkout for a Workspace service purchase, the Stripe parity
 * path for what was Flutterwave-only. Metadata carries the tx_ref minted
 * for the creator_payment_transactions row so webhook and buyer-return
 * verification fulfil exactly that row (amount/currency are re-checked
 * against the row in fulfilServicePayment; metadata alone never fulfils).
 * The tx_ref is unique per checkout attempt, so it doubles as the Stripe
 * idempotency key: a retried create returns the same session instead of
 * a second payable one. No Stripe Connect / destination charge: funds
 * land in the platform account exactly like Flutterwave, and creator
 * payout stays the existing manual admin process (never faked).
 */
export async function createServiceCheckoutSession(opts: {
  amountMajor: number;
  currency: string;
  txRef: string;
  buyerId: number;
  creatorId: number;
  serviceListingId: number;
  commissionRequestId: number;
  title: string;
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<Stripe.Checkout.Session> {
  if (!isStripeConfigured("workspace")) throw new Error("stripe_not_configured");
  const metadata = {
    kind: "service_purchase",
    txRef: opts.txRef,
    buyerId: String(opts.buyerId),
    creatorId: String(opts.creatorId),
    serviceListingId: String(opts.serviceListingId),
    commissionRequestId: String(opts.commissionRequestId),
  };
  return getStripeClient().checkout.sessions.create({
    mode: "payment",
    customer_email: opts.customerEmail,
    client_reference_id: opts.txRef,
    line_items: [{
      quantity: 1,
      price_data: {
        currency: opts.currency.toLowerCase(),
        unit_amount: stripeMinorUnits(opts.amountMajor, opts.currency),
        product_data: {
          name: `QuillHive service: ${opts.title.slice(0, 80)}`,
          description: "Workspace service purchase on QuillHive. Buyer pays QuillHive through the gateway. Creator earnings stay pending in QuillHive's ledger (not third-party escrow) until completion.",
        },
      },
    }],
    metadata,
    payment_intent_data: { metadata },
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
  }, { idempotencyKey: opts.txRef });
}
