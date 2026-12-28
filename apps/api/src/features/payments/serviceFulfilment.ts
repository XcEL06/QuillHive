import { db } from "@workspace/db";
import {
  commissionRequestsTable,
  creatorEarningsTable,
  creatorPaymentTransactionsTable,
  creatorWithdrawRequestsTable,
  incomeLogsTable,
} from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import { notify } from "../notifications/notification.service";
import { amountsMatch, fromCents, toCents, withdrawableCents } from "./money.logic";

export interface FulfilResult {
  ok: boolean;
  status: "paid" | "already_paid" | "not_found" | "mismatch" | "refund_owed";
  creatorId?: number;
  buyerId?: number;
  commissionRequestId?: number | null;
}

/**
 * Single idempotent fulfilment path for a paid service purchase, shared by
 * the Flutterwave and Stripe webhooks and the buyer-return verify endpoint. Fulfilment
 * must never depend on the buyer coming back to the site.
 *
 * Exactly once: the pending -> paid update is the claim; earnings, income
 * log, commission activation and notifications only happen for the caller
 * that wins it. Amount comparison is in integer cents so float32-stored
 * prices (19.99 -> 19.989999...) still verify.
 */
export async function fulfilServicePayment(input: {
  txRef: string;
  transactionId: string;
  amount: number;
  currency: string;
}): Promise<FulfilResult> {
  const [payment] = await db
    .select()
    .from(creatorPaymentTransactionsTable)
    .where(eq(creatorPaymentTransactionsTable.txRef, input.txRef));
  if (!payment) return { ok: false, status: "not_found" };
  if (payment.status === "paid" || payment.status === "refund_owed" || payment.status === "refunded") {
    // Idempotent re-delivery: a duplicate charge already recorded as a
    // refund owed (or settled) must not be recorded twice.
    if (payment.status !== "paid") {
      return {
        ok: true,
        status: "refund_owed",
        creatorId: payment.creatorId,
        buyerId: payment.buyerId,
        commissionRequestId: payment.commissionRequestId,
      };
    }
    return {
      ok: true,
      status: "already_paid",
      creatorId: payment.creatorId,
      buyerId: payment.buyerId,
      commissionRequestId: payment.commissionRequestId,
    };
  }
  if (
    payment.status !== "pending" ||
    !amountsMatch(input.amount, payment.amount) ||
    input.currency.toUpperCase() !== payment.currency.toUpperCase()
  ) {
    return { ok: false, status: "mismatch", creatorId: payment.creatorId, buyerId: payment.buyerId };
  }

  // A second payment reference for the same commission (re-initiated
  // checkout) must not fulfil twice: if another transaction already paid
  // for this commission, this one is a duplicate charge to refund, not a
  // second fulfilment.
  if (payment.commissionRequestId) {
    const siblings = await db
      .select({ id: creatorPaymentTransactionsTable.id, status: creatorPaymentTransactionsTable.status })
      .from(creatorPaymentTransactionsTable)
      .where(eq(creatorPaymentTransactionsTable.commissionRequestId, payment.commissionRequestId));
    if (siblings.some((row) => row.id !== payment.id && row.status === "paid")) {
      // Record the duplicate charge as a refund owed to the buyer (admin
      // settles it in Admin -> Revenue, either provider), instead of
      // silently keeping a second payment for one purchase. The
      // pending -> refund_owed update is the claim, so webhook retries
      // and verify-return racing each other record it exactly once.
      const [marked] = await db
        .update(creatorPaymentTransactionsTable)
        .set({ status: "refund_owed", transactionId: input.transactionId, paidAt: new Date() })
        .where(and(
          eq(creatorPaymentTransactionsTable.id, payment.id),
          eq(creatorPaymentTransactionsTable.status, "pending"),
        ))
        .returning({ id: creatorPaymentTransactionsTable.id });
      if (marked) {
        await notify({
          userId: payment.buyerId,
          type: "system",
          title: "Duplicate payment — refund owed",
          message: `You paid twice for the same service (${payment.currency} ${fromCents(toCents(payment.amount)).toFixed(2)}). The duplicate is recorded as a refund owed to you; contact support if it is not settled.`,
          url: "/workspace?tab=collaborate",
        }).catch(() => {});
      }
      return {
        ok: true,
        status: "refund_owed",
        creatorId: payment.creatorId,
        buyerId: payment.buyerId,
        commissionRequestId: payment.commissionRequestId,
      };
    }
  }

  const paidAt = new Date();
  const amount = fromCents(toCents(payment.amount));
  const claimed = await db.transaction(async (tx) => {
    const [marked] = await tx
      .update(creatorPaymentTransactionsTable)
      .set({ status: "paid", transactionId: input.transactionId, paidAt })
      .where(
        and(
          eq(creatorPaymentTransactionsTable.id, payment.id),
          eq(creatorPaymentTransactionsTable.status, "pending"),
        ),
      )
      .returning({ id: creatorPaymentTransactionsTable.id });
    if (!marked) return false;

    if (payment.commissionRequestId) {
      await tx
        .update(commissionRequestsTable)
        .set({ status: "accepted", respondedAt: paidAt, updatedAt: paidAt })
        .where(
          and(
            eq(commissionRequestsTable.id, payment.commissionRequestId),
            eq(commissionRequestsTable.status, "payment_pending"),
          ),
        );
    }
    // Earnings stay "pending" until the work is completed and released;
    // the creator has NOT been credited yet at this point.
    await tx
      .insert(creatorEarningsTable)
      .values({
        creatorId: payment.creatorId,
        source: "service_purchase",
        sourceId: payment.commissionRequestId ?? payment.serviceListingId,
        paymentTransactionId: payment.id,
        commissionRequestId: payment.commissionRequestId,
        grossAmount: amount,
        platformFee: 0,
        netAmount: amount,
        currency: payment.currency,
        status: "pending",
      })
      .onConflictDoNothing({ target: creatorEarningsTable.paymentTransactionId });
    await tx.insert(incomeLogsTable).values({
      userId: payment.creatorId,
      amount,
      currency: payment.currency,
      source: "service_purchase",
      description: `Service purchase ${payment.txRef} (pending release until completion)`,
      date: paidAt,
    });
    return true;
  });

  if (!claimed) {
    return {
      ok: true,
      status: "already_paid",
      creatorId: payment.creatorId,
      buyerId: payment.buyerId,
      commissionRequestId: payment.commissionRequestId,
    };
  }

  await Promise.all([
    notify({
      userId: payment.creatorId,
      actorId: payment.buyerId,
      type: "commission_request",
      title: "Paid service purchase",
      message: `A buyer paid ${payment.currency} ${amount.toFixed(2)} for your service. Earnings are recorded as pending in QuillHive's ledger (no third-party escrow) and move to your available balance when the work is completed; payout is processed manually.`,
      url: "/workspace?tab=collaborate",
    }),
    notify({
      userId: payment.buyerId,
      type: "system",
      title: "Purchase confirmed",
      message: `Your payment of ${payment.currency} ${amount.toFixed(2)} was confirmed. The creator can now begin your service.`,
      url: "/workspace?tab=collaborate",
    }),
  ]).catch(() => {});

  return {
    ok: true,
    status: "paid",
    creatorId: payment.creatorId,
    buyerId: payment.buyerId,
    commissionRequestId: payment.commissionRequestId,
  };
}

/** Release pending earnings for a completed commission into the balance. */
export async function releaseEarningsForCommission(commissionRequestId: number): Promise<number> {
  const now = new Date();
  const released = await db
    .update(creatorEarningsTable)
    .set({ status: "available", releasedAt: now })
    .where(
      and(
        eq(creatorEarningsTable.commissionRequestId, commissionRequestId),
        eq(creatorEarningsTable.status, "pending"),
      ),
    )
    .returning({ id: creatorEarningsTable.id, creatorId: creatorEarningsTable.creatorId, netAmount: creatorEarningsTable.netAmount, currency: creatorEarningsTable.currency });
  for (const row of released) {
    await notify({
      userId: row.creatorId,
      type: "withdrawal_update",
      title: "Earnings released",
      message: `${row.currency} ${fromCents(toCents(row.netAmount)).toFixed(2)} was released to your QuillHive balance and can be withdrawn.`,
      url: "/workspace?tab=services",
    }).catch(() => {});
  }
  return released.length;
}

export interface CreatorBalance {
  currency: string;
  pendingCents: number;
  availableCents: number;
  withdrawableCents: number;
  reservedCents: number;
}

/** Per-currency balance; currencies are never summed together. */
export async function getCreatorBalances(creatorId: number): Promise<CreatorBalance[]> {
  const [earnings, withdrawals] = await Promise.all([
    db.select().from(creatorEarningsTable).where(eq(creatorEarningsTable.creatorId, creatorId)),
    db
      .select()
      .from(creatorWithdrawRequestsTable)
      .where(eq(creatorWithdrawRequestsTable.creatorId, creatorId)),
  ]);
  const currencies = new Set<string>([
    ...earnings.map((e) => e.currency.toUpperCase()),
    ...withdrawals.map((w) => w.currency.toUpperCase()),
  ]);
  return [...currencies].sort().map((currency) => {
    const inCurrency = earnings.filter((e) => e.currency.toUpperCase() === currency);
    const pendingCents = inCurrency
      .filter((e) => e.status === "pending")
      .reduce((sum, e) => sum + toCents(e.netAmount), 0);
    const availableCents = inCurrency
      .filter((e) => e.status === "available")
      .reduce((sum, e) => sum + toCents(e.netAmount), 0);
    const withdrawable = withdrawableCents(earnings, withdrawals, currency);
    return {
      currency,
      pendingCents,
      availableCents,
      withdrawableCents: withdrawable,
      reservedCents: availableCents - withdrawable,
    };
  });
}
