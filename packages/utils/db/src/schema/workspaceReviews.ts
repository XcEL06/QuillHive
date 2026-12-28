import { check, index, integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

/**
 * Workspace ratings & reviews (2026-12-28).
 *
 * A review exists only for a verified, completed transaction:
 *  - transactionType "application": opportunity_applications.id, status
 *    "completed" (parties: applicant <-> job author)
 *  - transactionType "commission": commission_requests.id, status
 *    "completed" (parties: client <-> creator; a service order)
 *  - transactionType "collaboration_room": collaboration_rooms.id, status
 *    "completed" (parties from the underlying request/application)
 * One review per transaction per party is enforced by the unique index
 * below; eligibility (party membership, completion, self/AI exclusion)
 * is enforced server-side in features/reviews. Reviews carry no money
 * and work whether or not creator earnings are enabled.
 * status: "visible" | "hidden" (admin soft-hide; row is never deleted
 * by moderation, so aggregates/trust can exclude it honestly).
 */
export const workspaceReviewsTable = pgTable("workspace_reviews", {
  id: serial("id").primaryKey(),
  reviewerId: integer("reviewer_id").notNull().references(() => usersTable.id),
  revieweeId: integer("reviewee_id").notNull().references(() => usersTable.id),
  transactionType: text("transaction_type").notNull(),
  transactionId: integer("transaction_id").notNull(),
  stars: integer("stars").notNull(),
  body: text("body").notNull().default(""),
  status: text("status").notNull().default("visible"),
  hiddenById: integer("hidden_by_id").references(() => usersTable.id),
  hiddenAt: timestamp("hidden_at"),
  hiddenReason: text("hidden_reason"),
  editedAt: timestamp("edited_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  onePerParty: uniqueIndex("workspace_reviews_one_per_party_unique")
    .on(t.reviewerId, t.transactionType, t.transactionId),
  revieweeIdx: index("workspace_reviews_reviewee_status_created_idx")
    .on(t.revieweeId, t.status, t.createdAt),
  reviewerIdx: index("workspace_reviews_reviewer_created_idx")
    .on(t.reviewerId, t.createdAt),
  starsCheck: check("workspace_reviews_stars_check", sql`${t.stars} >= 1 AND ${t.stars} <= 5`),
  notSelfCheck: check("workspace_reviews_not_self_check", sql`${t.reviewerId} <> ${t.revieweeId}`),
  typeCheck: check(
    "workspace_reviews_type_check",
    sql`${t.transactionType} IN ('application', 'commission', 'collaboration_room')`,
  ),
}));

export type WorkspaceReview = typeof workspaceReviewsTable.$inferSelect;
