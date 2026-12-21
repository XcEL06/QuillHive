import { pgTable, serial, integer, text, timestamp, real, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { postsTable } from "./posts";

export const boostRequestsTable = pgTable("boost_requests", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  postId: integer("post_id").notNull().references(() => postsTable.id, { onDelete: "cascade" }),
  plan: text("plan").notNull(),
  durationHours: integer("duration_hours").notNull(),
  reachMultiplier: real("reach_multiplier").notNull().default(1),
  placementPriority: integer("placement_priority").notNull().default(0),
  targeting: jsonb("targeting").$type<Record<string, unknown> | null>(),
  status: text("status").notNull().default("pending"),
  adminNote: text("admin_note"),
  grantedByAdminId: integer("granted_by_admin_id").references(() => usersTable.id),
  reviewedBy: integer("reviewed_by").references(() => usersTable.id),
  reviewedAt: timestamp("reviewed_at"),
  boostStartsAt: timestamp("boost_starts_at"),
  boostEndsAt: timestamp("boost_ends_at"),
  stripeSessionId: text("stripe_session_id"),
  flwTxRef: text("flw_tx_ref"),
  flwTransactionId: text("flw_transaction_id"),
  paidAmountCents: integer("paid_amount_cents"),
  refundCreditCents: integer("refund_credit_cents").notNull().default(0),
  refundStatus: text("refund_status"), // null | credit_owed | refunded
  pausedAt: timestamp("paused_at"),
  // Canonical gateway reference of the last payment processed for this row
  // (Flutterwave flw_ref / Stripe payment_intent id). A repeat callback with
  // the same reference is an idempotent no-op; a different reference is a
  // distinct payment and must deliver time or a refund credit.
  paymentReference: text("payment_reference"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  transactionRefUnique: uniqueIndex("boost_requests_flw_tx_ref_unique").on(t.flwTxRef),
  postStatusEndsIdx: index("idx_boost_requests_post_status_ends").on(t.postId, t.status, t.boostEndsAt),
  statusEndsIdx: index("idx_boost_requests_status_ends").on(t.status, t.boostEndsAt),
}));

export type BoostRequest = typeof boostRequestsTable.$inferSelect;
