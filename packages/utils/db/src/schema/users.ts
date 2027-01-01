import { pgTable, text, serial, timestamp, integer, boolean, real, date, index, uniqueIndex, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const usersTable = pgTable("users", {
  id: serial("id").primaryKey(),
  publicId: text("public_id").notNull().default(sql`gen_random_uuid()::text`),
  username: text("username").notNull().unique(),
  lastUsernameChangeAt: timestamp("last_username_change_at"),
  email: text("email").notNull().unique(),
  // Pending email change: the new address only becomes `email` after the
  // verification link sent to it is consumed (token stored hashed).
  pendingEmail: text("pending_email"),
  pendingEmailTokenHash: text("pending_email_token_hash"),
  pendingEmailExpiresAt: timestamp("pending_email_expires_at"),
  passwordHash: text("password_hash").notNull(),
  // False for OAuth-created accounts that never chose a password (their
  // passwordHash is random filler). Gates set-password vs change-password
  // and the last-login-method protection on unlinking OAuth/passkeys.
  hasPassword: boolean("has_password").notNull().default(true),
  authVersion: integer("auth_version").notNull().default(0),
  displayName: text("display_name").notNull(),
  dateOfBirth: date("date_of_birth", { mode: "string" }),
  bio: text("bio"),
  headline: text("headline"),
  avatarUrl: text("avatar_url"),
  coverUrl: text("cover_url"),
  website: text("website"),
  location: text("location"),
  country: text("country"),
  facebook: text("facebook"),
  linkedin: text("linkedin"),
  twitter: text("twitter"),
  instagram: text("instagram"),
  profileVisibility: text("profile_visibility").notNull().default("public"),
  // Trust Score display controls (owner-chosen; enforced server-side on
  // every payload that would otherwise expose another user's score/level).
  // trustScoreVisibility: public | followers | mutuals | private
  // trustScoreDisplay: score_level | level_only | hidden
  trustScoreVisibility: text("trust_score_visibility").notNull().default("public"),
  trustScoreDisplay: text("trust_score_display").notNull().default("score_level"),
  showEmail: boolean("show_email").notNull().default(false),
  showWebsite: boolean("show_website").notNull().default(true),
  showLocation: boolean("show_location").notNull().default(true),
  showPostsToEveryone: boolean("show_posts_to_everyone").notNull().default(true),
  allowMessagesFromAnyone: boolean("allow_messages_from_anyone").notNull().default(false),
  showInSearch: boolean("show_in_search").notNull().default(true),
  role: text("role").notNull().default("user"),
  lang: text("lang").notNull().default("en"),
  emailVerified: boolean("email_verified").notNull().default(false),
  isBanned: boolean("is_banned").notNull().default(false),
  bannedAt: timestamp("banned_at"),
  bannedUntil: timestamp("banned_until"),
  banReason: text("ban_reason"),
  isDeleted: boolean("is_deleted").notNull().default(false),
  deletedAt: timestamp("deleted_at"),
  isFeatured: boolean("is_featured").notNull().default(false),
  featuredUntil: timestamp("featured_until"),
  onboardingComplete: boolean("onboarding_complete").notNull().default(false),
  onboardingGoals: text("onboarding_goals"),
  identityType: text("identity_type"),
  signupIpHash: text("signup_ip_hash"),
  // ISO 3166-1 alpha-2 country at signup, from the edge geo header
  // (cf-ipcountry) when present. Aggregate admin analytics only —
  // never shown on profiles or exposed per-user outside admin.
  signupCountry: text("signup_country"),
  signupUserAgent: text("signup_user_agent"),
  lastKnownIPHash: text("last_known_ip_hash"),
  lastKnownCountry: text("last_known_country"),
  lastKnownTimezone: text("last_known_timezone"),
  locationIntegrityStatus: text("location_integrity_status").notNull().default("unknown"),
  locationRiskScore: integer("location_risk_score").notNull().default(0),
  visibilityPenalty: real("visibility_penalty").notNull().default(0),
  reachMultiplier: real("reach_multiplier").notNull().default(1.0),
  isPremium: boolean("is_premium").notNull().default(false),
  isOfficialAccount: boolean("is_official_account").notNull().default(false),
  /** True for AI-network persona accounts (also identifiable by the reserved @ai-agents.invalid email domain). */
  isAi: boolean("is_ai").notNull().default(false),
  hireMeEnabled: boolean("hire_me_enabled").notNull().default(false),
  // Display preference: user hid the sticky Sparks rail on Home.
  // localStorage mirrors it for instant paint; this is the cross-device copy.
  sparksRailHidden: boolean("sparks_rail_hidden").notNull().default(false),
  // Display preference: Settings text size (small | default | large |
  // extra-large). localStorage mirrors it for instant paint; this is
  // the cross-device copy. See apps/web/src/lib/textSizePref.ts.
  textSize: text("text_size").notNull().default("default"),
  emailDigestEnabled: boolean("email_digest_enabled").notNull().default(true),
  lastWeeklyDigestAt: timestamp("last_weekly_digest_at"),
  day3NurtureSentAt: timestamp("day3_nurture_sent_at"),
  day7NurtureSentAt: timestamp("day7_nurture_sent_at"),
  topicNotificationEnabled: boolean("topic_notification_enabled").notNull().default(true),
  notificationPrefs: jsonb("notification_prefs").$type<Record<string, { inApp: boolean; push: boolean; email: boolean }>>(),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  twoFactorSecret: text("two_factor_secret"),
  // SHA-256 hashes of single-use 2FA recovery codes; plaintext is shown
  // once at generation and never stored.
  twoFactorRecoveryCodeHashes: jsonb("two_factor_recovery_code_hashes").$type<string[]>(),
  // Quiet hours: push/email delivery is held during this local window
  // (in-app notifications still land). Times are "HH:MM" in the timezone.
  quietHoursEnabled: boolean("quiet_hours_enabled").notNull().default(false),
  quietHoursStart: text("quiet_hours_start").notNull().default("22:00"),
  quietHoursEnd: text("quiet_hours_end").notNull().default("07:00"),
  quietHoursTimezone: text("quiet_hours_timezone"),
  // Deactivation hides the account until the owner signs back in;
  // deletionScheduledAt is the end of the deletion grace period, after
  // which the account data is permanently deleted. Signing in before
  // then cancels both.
  deactivatedAt: timestamp("deactivated_at"),
  deletionScheduledAt: timestamp("deletion_scheduled_at"),
  passwordResetTokenHash: text("password_reset_token_hash"),
  passwordResetExpires: timestamp("password_reset_expires"),
  referralSource: text("referral_source"),
  referredBy: integer("referred_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  publicIdUnique: uniqueIndex("users_public_id_unique").on(t.publicId),
}));

export const followsTable = pgTable("follows", {
  id: serial("id").primaryKey(),
  followerId: integer("follower_id").notNull().references(() => usersTable.id),
  followingId: integer("following_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  idxFollowsFollowerId: index("idx_follows_follower_id").on(t.followerId),
  idxFollowsFollowingId: index("idx_follows_following_id").on(t.followingId),
  uniqFollowerFollowing: uniqueIndex("idx_follows_unique").on(t.followerId, t.followingId),
}));

export const emailVerificationTokensTable = pgTable("email_verification_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const blockedEmailAttemptsTable = pgTable("blocked_email_attempts", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(),
  domain: text("domain").notNull(),
  reason: text("reason").notNull(),
  reputationScore: integer("reputation_score").notNull(),
  ipHash: text("ip_hash"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const workHistoryTable = pgTable("work_history", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  title: text("title").notNull(),
  organization: text("organization").notNull(),
  startYear: integer("start_year").notNull(),
  endYear: integer("end_year"),
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const educationHistoryTable = pgTable("education_history", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  school: text("school").notNull(),
  degree: text("degree").notNull(),
  field: text("field"),
  startYear: integer("start_year").notNull(),
  endYear: integer("end_year"),
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const sessionsTable = pgTable("sessions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  tokenHash: text("token_hash").notNull().unique(),
  userAgent: text("user_agent"),
  ipHash: text("ip_hash"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const revokedTokensTable = pgTable("revoked_tokens", {
  id: serial("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  idxRevokedTokensExpiresAt: index("idx_revoked_tokens_expires_at").on(t.expiresAt),
}));

export const loginEventsTable = pgTable("login_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  ipHash: text("ip_hash"),
  userAgent: text("user_agent"),
  country: text("country"),
  timezone: text("timezone"),
  integrityStatus: text("integrity_status").notNull().default("normal"),
  riskScore: integer("risk_score").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertUserSchema = createInsertSchema(usersTable).omit({ id: true, publicId: true, createdAt: true, updatedAt: true });
export const insertFollowSchema = createInsertSchema(followsTable).omit({ id: true, createdAt: true });
export const insertWorkHistorySchema = createInsertSchema(workHistoryTable).omit({ id: true, createdAt: true });
export const insertEducationHistorySchema = createInsertSchema(educationHistoryTable).omit({ id: true, createdAt: true });
export const insertBlockedEmailAttemptSchema = createInsertSchema(blockedEmailAttemptsTable).omit({ id: true, createdAt: true });
export const insertSessionSchema = createInsertSchema(sessionsTable).omit({ id: true, createdAt: true });
export const insertLoginEventSchema = createInsertSchema(loginEventsTable).omit({ id: true, createdAt: true });

export type User = typeof usersTable.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type Follow = typeof followsTable.$inferSelect;
export type WorkHistory = typeof workHistoryTable.$inferSelect;
export type EducationHistory = typeof educationHistoryTable.$inferSelect;
export type BlockedEmailAttempt = typeof blockedEmailAttemptsTable.$inferSelect;
export type Session = typeof sessionsTable.$inferSelect;
export type LoginEvent = typeof loginEventsTable.$inferSelect;
