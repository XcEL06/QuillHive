import { pgTable, serial, text, integer, real, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { inviteCodesTable } from "./inviteCodes";

/**
 * One row per signup that presented a referral code, including flagged
 * attempts (self-referral, same-network) that were NOT attributed, so
 * admins can review them and the same account can never be re-attributed
 * to a second inviter. users.referred_by is only set when
 * status is an attributed status (credited / rewards_disabled /
 * daily_cap / lifetime_cap).
 */
export const referralAttributionsTable = pgTable("referral_attributions", {
  id: serial("id").primaryKey(),
  inviterId: integer("inviter_id").notNull().references(() => usersTable.id),
  referredUserId: integer("referred_user_id").notNull().references(() => usersTable.id),
  inviteCodeId: integer("invite_code_id").references(() => inviteCodesTable.id),
  // credited | rewards_disabled | daily_cap | lifetime_cap |
  // flagged_self | flagged_same_network | inviter_unavailable | attributed (backfill)
  status: text("status").notNull(),
  rewardBonus: real("reward_bonus").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  referredUnique: uniqueIndex("referral_attributions_referred_unique").on(table.referredUserId),
  inviterIdx: index("referral_attributions_inviter_idx").on(table.inviterId, table.createdAt),
  statusIdx: index("referral_attributions_status_idx").on(table.status, table.createdAt),
}));

export type ReferralAttribution = typeof referralAttributionsTable.$inferSelect;
