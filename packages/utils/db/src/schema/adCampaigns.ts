import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

/**
 * Paid "Create Ad" campaigns: dedicated sponsored posts inserted into other
 * users' feeds. Deliberately separate from boost_requests (Boost = paid
 * reach for an existing post among its existing audience; an ad campaign is
 * its own creative shown to a wider/targeted audience).
 */
export interface AdTargeting {
  /** ISO country codes or country names, matched case-insensitively. Empty = everywhere. */
  countries: string[];
  /** Topic slugs/names the viewer follows. Empty = all topics. */
  topics: string[];
  audience: "everyone" | "followers" | "non_followers";
}

export const adCampaignsTable = pgTable("ad_campaigns", {
  id: serial("id").primaryKey(),
  advertiserId: integer("advertiser_id").notNull().references(() => usersTable.id),
  headline: text("headline").notNull(),
  body: text("body").notNull(),
  mediaUrl: text("media_url"),
  destinationUrl: text("destination_url").notNull(),
  callToAction: text("call_to_action").notNull().default("Learn more"),
  targeting: jsonb("targeting").$type<AdTargeting>().notNull(),
  budgetCents: integer("budget_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  durationDays: integer("duration_days").notNull(),
  /** Impression cap derived server-side from budget (see ad.logic CPM). */
  impressionCap: integer("impression_cap").notNull(),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  // draft | pending_payment | active | paused | suspended | completed |
  // rejected | expired. "suspended" = paid but ads_enabled is off (or was
  // off when payment verified); paid time does not burn while suspended.
  status: text("status").notNull().default("pending_payment"),
  paymentGateway: text("payment_gateway"),
  stripeSessionId: text("stripe_session_id"),
  flwTxRef: text("flw_tx_ref"),
  flwTransactionId: text("flw_transaction_id"),
  paidAmountCents: integer("paid_amount_cents"),
  startsAt: timestamp("starts_at"),
  endsAt: timestamp("ends_at"),
  pausedAt: timestamp("paused_at"),
  suspendedAt: timestamp("suspended_at"),
  // Pro-rata credit owed when a paid campaign is rejected/revoked by admin.
  refundCreditCents: integer("refund_credit_cents").notNull().default(0),
  refundStatus: text("refund_status"), // null | credit_owed | refunded
  reviewedBy: integer("reviewed_by").references(() => usersTable.id),
  reviewedAt: timestamp("reviewed_at"),
  adminNote: text("admin_note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  advertiserIdx: index("idx_ad_campaigns_advertiser").on(t.advertiserId),
  deliveryIdx: index("idx_ad_campaigns_delivery").on(t.status, t.endsAt),
  deliveryOrderIdx: index("idx_ad_campaigns_delivery_order").on(t.status, t.impressions, t.createdAt),
  flwTxRefUnique: uniqueIndex("ad_campaigns_flw_tx_ref_unique").on(t.flwTxRef),
  stripeSessionUnique: uniqueIndex("ad_campaigns_stripe_session_unique").on(t.stripeSessionId),
}));

/** One row per counted impression/click; unique dedupe key makes retries idempotent. */
export const adEventsTable = pgTable("ad_events", {
  id: serial("id").primaryKey(),
  campaignId: integer("campaign_id").notNull().references(() => adCampaignsTable.id, { onDelete: "cascade" }),
  viewerId: integer("viewer_id").notNull().references(() => usersTable.id),
  type: text("type").notNull(), // impression | click
  dedupeKey: text("dedupe_key").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  dedupeUnique: uniqueIndex("ad_events_dedupe_unique").on(t.campaignId, t.viewerId, t.type, t.dedupeKey),
  campaignIdx: index("idx_ad_events_campaign").on(t.campaignId),
}));

export type AdCampaign = typeof adCampaignsTable.$inferSelect;
export type AdEvent = typeof adEventsTable.$inferSelect;
