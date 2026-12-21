-- 0054: schema repair / baseline completion (idempotent).
-- Generated from the Drizzle schema (drizzle-kit export) on 2026-12-21.
-- History: production was built with `drizzle-kit push`, so 37 schema tables
-- and many columns were created by no migration and a fresh database could
-- not be rebuilt from migrations alone. This migration creates every schema
-- table/column/index/FK that is missing and is a no-op where push already
-- created them. It never drops or rewrites existing data:
--   * CREATE TABLE / ADD COLUMN / CREATE INDEX all use IF NOT EXISTS.
--   * Columns added to pre-existing tables are added nullable when they have
--     no safe default, so existing rows are preserved.
--   * Foreign keys are added validated on empty tables and NOT VALID on
--     populated tables (enforced for new writes; historical rows untouched).
--   * An index that cannot be built over existing duplicate values is
--     skipped with a NOTICE instead of failing the deploy.
-- Challenges/Collections tables are intentionally absent (removed feature;
-- see 0057). Money columns are created as numeric(14,2) here; converting
-- pre-existing float columns is 0055.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "blocked_email_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"domain" text NOT NULL,
	"reason" text NOT NULL,
	"reputation_score" integer NOT NULL,
	"ip_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "education_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"school" text NOT NULL,
	"degree" text NOT NULL,
	"field" text,
	"start_year" integer NOT NULL,
	"end_year" integer,
	"description" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_verification_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "follows" (
	"id" serial PRIMARY KEY NOT NULL,
	"follower_id" integer NOT NULL,
	"following_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "login_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"ip_hash" text,
	"user_agent" text,
	"country" text,
	"timezone" text,
	"integrity_status" text DEFAULT 'normal' NOT NULL,
	"risk_score" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "revoked_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "revoked_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"token_hash" text NOT NULL,
	"user_agent" text,
	"ip_hash" text,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"public_id" text DEFAULT gen_random_uuid()::text NOT NULL,
	"username" text NOT NULL,
	"last_username_change_at" timestamp,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"auth_version" integer DEFAULT 0 NOT NULL,
	"display_name" text NOT NULL,
	"date_of_birth" date,
	"bio" text,
	"headline" text,
	"avatar_url" text,
	"cover_url" text,
	"website" text,
	"location" text,
	"country" text,
	"facebook" text,
	"linkedin" text,
	"twitter" text,
	"instagram" text,
	"profile_visibility" text DEFAULT 'public' NOT NULL,
	"show_email" boolean DEFAULT false NOT NULL,
	"show_website" boolean DEFAULT true NOT NULL,
	"show_location" boolean DEFAULT true NOT NULL,
	"show_posts_to_everyone" boolean DEFAULT true NOT NULL,
	"allow_messages_from_anyone" boolean DEFAULT false NOT NULL,
	"show_in_search" boolean DEFAULT true NOT NULL,
	"role" text DEFAULT 'user' NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"is_banned" boolean DEFAULT false NOT NULL,
	"banned_at" timestamp,
	"banned_until" timestamp,
	"ban_reason" text,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp,
	"is_featured" boolean DEFAULT false NOT NULL,
	"featured_until" timestamp,
	"onboarding_complete" boolean DEFAULT false NOT NULL,
	"onboarding_goals" text,
	"identity_type" text,
	"signup_ip_hash" text,
	"signup_user_agent" text,
	"last_known_ip_hash" text,
	"last_known_country" text,
	"last_known_timezone" text,
	"location_integrity_status" text DEFAULT 'unknown' NOT NULL,
	"location_risk_score" integer DEFAULT 0 NOT NULL,
	"visibility_penalty" real DEFAULT 0 NOT NULL,
	"reach_multiplier" real DEFAULT 1 NOT NULL,
	"is_premium" boolean DEFAULT false NOT NULL,
	"is_official_account" boolean DEFAULT false NOT NULL,
	"is_ai" boolean DEFAULT false NOT NULL,
	"hire_me_enabled" boolean DEFAULT false NOT NULL,
	"email_digest_enabled" boolean DEFAULT true NOT NULL,
	"last_weekly_digest_at" timestamp,
	"day3_nurture_sent_at" timestamp,
	"day7_nurture_sent_at" timestamp,
	"topic_notification_enabled" boolean DEFAULT true NOT NULL,
	"notification_prefs" jsonb,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"two_factor_secret" text,
	"password_reset_token_hash" text,
	"password_reset_expires" timestamp,
	"referral_source" text,
	"referred_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "work_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"title" text NOT NULL,
	"organization" text NOT NULL,
	"start_year" integer NOT NULL,
	"end_year" integer,
	"description" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "comment_likes" (
	"id" serial PRIMARY KEY NOT NULL,
	"comment_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "comments" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"author_id" integer NOT NULL,
	"content" text NOT NULL,
	"parent_comment_id" integer,
	"depth" integer DEFAULT 0 NOT NULL,
	"reply_count" integer DEFAULT 0 NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "likes" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"reaction_type" text DEFAULT 'like' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_shares" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"user_id" integer,
	"source" text,
	"click_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"public_id" text DEFAULT gen_random_uuid()::text NOT NULL,
	"author_id" integer NOT NULL,
	"title" text,
	"title_a" text,
	"title_b" text,
	"title_a_clicks" integer DEFAULT 0 NOT NULL,
	"title_b_clicks" integer DEFAULT 0 NOT NULL,
	"ab_selected_title" text,
	"ab_locked_at" timestamp,
	"content" text NOT NULL,
	"excerpt" text,
	"type" text DEFAULT 'post' NOT NULL,
	"image_url" text,
	"external_url" text,
	"attachments" text DEFAULT '[]' NOT NULL,
	"tags" text DEFAULT '[]' NOT NULL,
	"is_published" boolean DEFAULT true NOT NULL,
	"comments_enabled" boolean DEFAULT true NOT NULL,
	"likes_enabled" boolean DEFAULT true NOT NULL,
	"reposts_enabled" boolean DEFAULT true NOT NULL,
	"sharing_enabled" boolean DEFAULT true NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"spark_background" text,
	"scheduled_at" timestamp,
	"expires_at" timestamp,
	"viewed_by" jsonb DEFAULT '[]'::jsonb,
	"is_highlight" boolean DEFAULT false NOT NULL,
	"content_warning" text,
	"content_tags" text DEFAULT '[]' NOT NULL,
	"ai_text_score" real,
	"fingerprint" text,
	"series_id" integer,
	"series_order" integer,
	"group_id" integer,
	"share_click_count" integer DEFAULT 0 NOT NULL,
	"edited_count" integer DEFAULT 0 NOT NULL,
	"is_sponsored" boolean DEFAULT false NOT NULL,
	"sponsor_name" text,
	"sponsor_logo_url" text,
	"sponsor_url" text,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp,
	"moderation_hidden_at" timestamp,
	"moderation_previous_is_published" boolean,
	"distribution_limited" boolean DEFAULT false NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"archive_type" text DEFAULT 'owner' NOT NULL,
	"is_official_post" boolean DEFAULT false NOT NULL,
	"post_category" text,
	"official_post_priority" integer DEFAULT 0 NOT NULL,
	"cta_buttons" jsonb,
	"official_target_audience" text,
	"official_language" text,
	"challenge_hashtag" text,
	"challenge_ends_at" timestamp,
	"challenge_reward_text" text,
	"featured_creator_id" integer,
	"quoted_post_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reposts" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "saved_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_participants" (
	"id" serial PRIMARY KEY NOT NULL,
	"conversation_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"unread_count" integer DEFAULT 0 NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversations" (
	"id" serial PRIMARY KEY NOT NULL,
	"is_group" boolean DEFAULT false NOT NULL,
	"group_name" text,
	"opportunity_id" integer,
	"context_type" text,
	"context_id" integer,
	"request_status" text DEFAULT 'accepted' NOT NULL,
	"request_recipient_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"conversation_id" integer NOT NULL,
	"sender_id" integer NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"delivered_at" timestamp,
	"seen_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_payment_proposals" (
	"id" serial PRIMARY KEY NOT NULL,
	"conversation_id" integer NOT NULL,
	"proposer_id" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"note" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_activity_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"actor_id" integer,
	"action" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_bans" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"banned_by" integer NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_invites" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"invited_by_user_id" integer NOT NULL,
	"invite_code" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_join_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewed_by" integer,
	"reviewed_at" timestamp,
	"screening_answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"review_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	"muted_until" timestamp,
	"trust_score_at_join" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_pinned_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"pinned_by" integer NOT NULL,
	"pinned_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_post_details" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"group_id" integer NOT NULL,
	"type" text DEFAULT 'discussion' NOT NULL,
	"poll" jsonb,
	"question" jsonb,
	"opportunity_id" integer,
	"opportunity_snapshot" jsonb,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"is_announcement" boolean DEFAULT false NOT NULL,
	"comments_enabled" boolean DEFAULT true NOT NULL,
	"approval_status" text DEFAULT 'approved' NOT NULL,
	"approval_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "groups" (
	"id" serial PRIMARY KEY NOT NULL,
	"public_id" text DEFAULT gen_random_uuid()::text NOT NULL,
	"slug" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"icon_image" text,
	"cover_image" text,
	"avatar_url" text,
	"cover_url" text,
	"category" text DEFAULT 'general' NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"creator_id" integer NOT NULL,
	"privacy" text DEFAULT 'open' NOT NULL,
	"type" text DEFAULT 'public' NOT NULL,
	"rules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_announcement_only" boolean DEFAULT false NOT NULL,
	"require_approval_first_three" boolean DEFAULT false NOT NULL,
	"require_approval_all" boolean DEFAULT false NOT NULL,
	"min_join_reputation" real,
	"min_post_reputation" real,
	"min_review_bypass_reputation" real,
	"announcement_policy" text DEFAULT 'admins' NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"features" jsonb DEFAULT '{"eventsEnabled":false}'::jsonb NOT NULL,
	"is_verified" boolean DEFAULT false NOT NULL,
	"is_promoted" boolean DEFAULT false NOT NULL,
	"promoted_until" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"author_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"type" text DEFAULT 'job' NOT NULL,
	"skills" text DEFAULT '[]' NOT NULL,
	"compensation" text,
	"fee_details" text,
	"remote" boolean DEFAULT true NOT NULL,
	"location" text,
	"is_paid" boolean DEFAULT false NOT NULL,
	"budget" numeric(14, 2),
	"company_name" text,
	"apply_url" text,
	"apply_email" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_approved" boolean DEFAULT true NOT NULL,
	"moderation_status" text DEFAULT 'published' NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"featured_until" timestamp,
	"view_count" integer DEFAULT 0 NOT NULL,
	"click_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp,
	"category" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opportunity_applications" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer NOT NULL,
	"applicant_id" integer NOT NULL,
	"message" text,
	"proposed_budget" numeric(14, 2),
	"proposed_currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"completion_requested_by_id" integer,
	"completed_at" timestamp,
	"conversation_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"type" text NOT NULL,
	"actor_id" integer,
	"post_id" integer,
	"group_id" integer,
	"url" text,
	"message" text NOT NULL,
	"title" text,
	"group_count" integer DEFAULT 1,
	"is_read" boolean DEFAULT false NOT NULL,
	"category" text DEFAULT 'social' NOT NULL,
	"digest_group" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "appreciations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "moderation_strikes" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"report_id" integer,
	"reason" text NOT NULL,
	"severity" integer DEFAULT 1 NOT NULL,
	"issued_by" integer,
	"expires_at" timestamp,
	"acknowledged_at" timestamp,
	"appeal_text" text,
	"appeal_status" text DEFAULT 'none' NOT NULL,
	"appealed_at" timestamp,
	"appeal_reviewed_by" integer,
	"appeal_reviewed_at" timestamp,
	"appeal_review_note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"reporter_id" integer NOT NULL,
	"target_type" text NOT NULL,
	"target_id" integer NOT NULL,
	"reason" text NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"resolved_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "admin_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"admin_id" integer NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" integer,
	"details" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "system_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "system_settings_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "portfolio_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"media_url" text NOT NULL,
	"evidence_url" text,
	"category" text DEFAULT 'general' NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"skills" text DEFAULT '[]' NOT NULL,
	"links" text DEFAULT '[]' NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"is_available_for_hire" boolean DEFAULT false NOT NULL,
	"available_for" text DEFAULT '[]' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "creator_profiles_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "collaboration_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"sender_id" integer NOT NULL,
	"receiver_id" integer NOT NULL,
	"message" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "collaboration_rooms" (
	"id" serial PRIMARY KEY NOT NULL,
	"public_id" text DEFAULT gen_random_uuid()::text NOT NULL,
	"request_id" integer,
	"opportunity_application_id" integer,
	"created_by_id" integer NOT NULL,
	"title" text NOT NULL,
	"brief" text DEFAULT '' NOT NULL,
	"split_suggestion" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "push_subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_used_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "achievements" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"icon" text DEFAULT 'Award' NOT NULL,
	"category" text DEFAULT 'milestone' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_achievements" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"achievement_id" integer NOT NULL,
	"unlocked_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "writing_activity" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"write_date" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "writing_streaks" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"current_streak" integer DEFAULT 0 NOT NULL,
	"longest_streak" integer DEFAULT 0 NOT NULL,
	"last_write_date" text,
	"total_days_written" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_views" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"viewer_id" integer,
	"ip_hash" text NOT NULL,
	"user_agent" text,
	"country" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "uploaded_files" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer,
	"original_name" text NOT NULL,
	"storage_path" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"category" text DEFAULT 'general' NOT NULL,
	"moderation_status" text DEFAULT 'approved' NOT NULL,
	"thumbnail_path" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "safety_preferences" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"muted_words" text DEFAULT '[]' NOT NULL,
	"blocked_user_ids" text DEFAULT '[]' NOT NULL,
	"content_filter" text DEFAULT 'standard' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"message" text NOT NULL,
	"file_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_tickets" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"subject" text NOT NULL,
	"category" text DEFAULT 'general' NOT NULL,
	"severity" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "behavior_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"severity" integer DEFAULT 1 NOT NULL,
	"details" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_trust_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"retention_score" real DEFAULT 0 NOT NULL,
	"save_rate" real DEFAULT 0 NOT NULL,
	"deep_engagement_rate" real DEFAULT 0 NOT NULL,
	"thought_spread" real DEFAULT 0 NOT NULL,
	"cis_score" real DEFAULT 0 NOT NULL,
	"longevity_score" real DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "post_trust_scores_post_id_unique" UNIQUE("post_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reputation_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"type" text NOT NULL,
	"score_change" real DEFAULT 0 NOT NULL,
	"reason" text NOT NULL,
	"event_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_trust_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"cvs" real DEFAULT 0 NOT NULL,
	"bcs" real DEFAULT 0 NOT NULL,
	"cts" real DEFAULT 0 NOT NULL,
	"avg_cis" real DEFAULT 0 NOT NULL,
	"uti" real DEFAULT 0 NOT NULL,
	"is_disputed" boolean DEFAULT false NOT NULL,
	"dispute_reason" text,
	"dispute_review_note" text,
	"disputed_at" timestamp,
	"visibility_multiplier" real DEFAULT 0.3 NOT NULL,
	"tier" text DEFAULT 'restricted' NOT NULL,
	"creator_level" text DEFAULT 'new_voice' NOT NULL,
	"level_updated_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_trust_scores_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_topics" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"topic_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "post_topics_post_id_topic_id_unique" UNIQUE("post_id","topic_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "topic_follows" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"topic_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "topic_follows_user_id_topic_id_unique" UNIQUE("user_id","topic_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "topics" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"icon_name" text,
	"post_count" integer DEFAULT 0 NOT NULL,
	"follower_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "topics_name_unique" UNIQUE("name"),
	CONSTRAINT "topics_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mentions" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer,
	"mentioned_user_id" integer NOT NULL,
	"mentioning_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "translation_cache" (
	"id" serial PRIMARY KEY NOT NULL,
	"original_hash" text NOT NULL,
	"source_lang" text DEFAULT 'en' NOT NULL,
	"target_lang" text NOT NULL,
	"translated_text" text NOT NULL,
	"hit_count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "series_follows" (
	"id" serial PRIMARY KEY NOT NULL,
	"series_id" integer NOT NULL,
	"follower_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "series" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"cover_image" text,
	"slug" text NOT NULL,
	"post_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "income_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"source" text NOT NULL,
	"description" text,
	"date" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"editor_id" integer NOT NULL,
	"title" text,
	"content" text NOT NULL,
	"excerpt" text,
	"change_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reading_progress" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"percent" real DEFAULT 0 NOT NULL,
	"read_time_ms" integer DEFAULT 0 NOT NULL,
	"last_read_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "poll_options" (
	"id" serial PRIMARY KEY NOT NULL,
	"poll_id" integer NOT NULL,
	"label" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"vote_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "poll_votes" (
	"id" serial PRIMARY KEY NOT NULL,
	"poll_id" integer NOT NULL,
	"option_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "polls" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"author_id" integer NOT NULL,
	"question" text NOT NULL,
	"allow_multiple" boolean DEFAULT false NOT NULL,
	"closes_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_fingerprints" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"shingle" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reading_activity" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"read_date" date NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reading_streaks" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"current_streak" integer DEFAULT 0 NOT NULL,
	"longest_streak" integer DEFAULT 0 NOT NULL,
	"last_read_date" date,
	"total_days_read" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "moderation_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"trigger_type" text NOT NULL,
	"threshold_value" real NOT NULL,
	"window_minutes" integer DEFAULT 60 NOT NULL,
	"action" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "admin_notes" (
	"id" serial PRIMARY KEY NOT NULL,
	"admin_id" integer NOT NULL,
	"target_type" text NOT NULL,
	"target_id" integer NOT NULL,
	"note" text NOT NULL,
	"is_internal" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "api_keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"key_prefix" text NOT NULL,
	"scopes" text DEFAULT '[]' NOT NULL,
	"rate_limit_per_minute" integer DEFAULT 60 NOT NULL,
	"last_used_at" timestamp,
	"revoked_at" timestamp,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
	"id" serial PRIMARY KEY NOT NULL,
	"webhook_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"payload" text NOT NULL,
	"response_status" integer,
	"response_body" text,
	"attempted_at" timestamp DEFAULT now() NOT NULL,
	"succeeded" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhooks" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"url" text NOT NULL,
	"secret" text NOT NULL,
	"events" text DEFAULT '[]' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"last_delivery_at" timestamp,
	"last_success_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invite_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"created_by" integer NOT NULL,
	"used_by" integer,
	"used_at" timestamp,
	"expires_at" timestamp,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "invite_codes_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "featured_slots" (
	"id" serial PRIMARY KEY NOT NULL,
	"slot_key" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" integer NOT NULL,
	"title" text,
	"description" text,
	"image_url" text,
	"link_url" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"assigned_by" integer,
	"starts_at" timestamp DEFAULT now() NOT NULL,
	"ends_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "featured_slots_slot_key_unique" UNIQUE("slot_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "login_email_challenges" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"auth_version" integer NOT NULL,
	"code_hash" text NOT NULL,
	"nonce" text NOT NULL,
	"ip_hash" text NOT NULL,
	"user_agent" text,
	"country" text,
	"timezone" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "magic_link_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"ip_hash" text,
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"email" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "passkeys" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"counter" integer DEFAULT 0 NOT NULL,
	"transports" text,
	"device_name" text,
	"last_used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "passkeys_credential_id_unique" UNIQUE("credential_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "boost_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"plan" text NOT NULL,
	"duration_hours" integer NOT NULL,
	"reach_multiplier" real DEFAULT 1 NOT NULL,
	"placement_priority" integer DEFAULT 0 NOT NULL,
	"targeting" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"admin_note" text,
	"granted_by_admin_id" integer,
	"reviewed_by" integer,
	"reviewed_at" timestamp,
	"boost_starts_at" timestamp,
	"boost_ends_at" timestamp,
	"stripe_session_id" text,
	"flw_tx_ref" text,
	"flw_transaction_id" text,
	"paid_amount_cents" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "commission_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"from_user_id" integer NOT NULL,
	"to_creator_id" integer NOT NULL,
	"service_listing_id" integer,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"budget" numeric(14, 2),
	"currency" text DEFAULT 'USD' NOT NULL,
	"deadline" timestamp,
	"status" text DEFAULT 'pending' NOT NULL,
	"creator_response" text,
	"responded_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_availability" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"available_for" text DEFAULT '[]' NOT NULL,
	"hours_per_week" integer,
	"rate_per_hour" numeric(14, 2),
	"currency" text DEFAULT 'USD' NOT NULL,
	"timezone" text,
	"public_note" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "creator_availability_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_earnings" (
	"id" serial PRIMARY KEY NOT NULL,
	"creator_id" integer NOT NULL,
	"source" text NOT NULL,
	"source_id" integer,
	"gross_amount" numeric(14, 2) NOT NULL,
	"platform_fee" numeric(14, 2) DEFAULT 0 NOT NULL,
	"net_amount" numeric(14, 2) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"settled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_payment_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"buyer_id" integer NOT NULL,
	"creator_id" integer NOT NULL,
	"service_listing_id" integer,
	"commission_request_id" integer,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"tx_ref" text NOT NULL,
	"transaction_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"paid_at" timestamp,
	CONSTRAINT "creator_payment_transactions_tx_ref_unique" UNIQUE("tx_ref"),
	CONSTRAINT "creator_payment_transactions_transaction_id_unique" UNIQUE("transaction_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_subscription_plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"creator_id" integer NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"price_monthly" numeric(14, 2) DEFAULT 0 NOT NULL,
	"price_yearly" numeric(14, 2),
	"currency" text DEFAULT 'USD' NOT NULL,
	"perks" text DEFAULT '[]' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"subscriber_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"subscriber_id" integer NOT NULL,
	"creator_id" integer NOT NULL,
	"plan_id" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"renews_at" timestamp,
	"cancelled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_tips" (
	"id" serial PRIMARY KEY NOT NULL,
	"from_user_id" integer,
	"to_creator_id" integer NOT NULL,
	"post_id" integer,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"message" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "paid_post_access" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"granted_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "service_listings" (
	"id" serial PRIMARY KEY NOT NULL,
	"creator_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"deliverables" text DEFAULT '[]' NOT NULL,
	"pricing_model" text DEFAULT 'fixed' NOT NULL,
	"price_from" numeric(14, 2),
	"price_to" numeric(14, 2),
	"currency" text DEFAULT 'USD' NOT NULL,
	"delivery_days" integer,
	"portfolio_urls" text DEFAULT '[]' NOT NULL,
	"skills" text DEFAULT '[]' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"inquiry_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "skill_endorsements" (
	"id" serial PRIMARY KEY NOT NULL,
	"from_user_id" integer NOT NULL,
	"to_user_id" integer NOT NULL,
	"skill" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "creator_similarity" (
	"id" serial PRIMARY KEY NOT NULL,
	"creator_a_id" integer NOT NULL,
	"creator_b_id" integer NOT NULL,
	"similarity_score" real DEFAULT 0 NOT NULL,
	"shared_topic_ids" text DEFAULT '[]' NOT NULL,
	"audience_overlap" real DEFAULT 0 NOT NULL,
	"style_score" real DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_creator_affinity" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"creator_id" integer NOT NULL,
	"read_count" integer DEFAULT 0 NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"comment_count" integer DEFAULT 0 NOT NULL,
	"save_count" integer DEFAULT 0 NOT NULL,
	"affinity_score" real DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_taste_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"top_topic_ids" text DEFAULT '[]' NOT NULL,
	"preferred_content_types" text DEFAULT '[]' NOT NULL,
	"avg_read_depth" real DEFAULT 0 NOT NULL,
	"avg_session_length" integer DEFAULT 0 NOT NULL,
	"creator_affinities" text DEFAULT '{}' NOT NULL,
	"diversity_score" real DEFAULT 0.5 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_taste_profiles_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_topic_affinity" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"topic_id" integer NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"read_depth_total" real DEFAULT 0 NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"save_count" integer DEFAULT 0 NOT NULL,
	"comment_count" integer DEFAULT 0 NOT NULL,
	"affinity_score" real DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "library_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"author_id" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"body" text,
	"category" text DEFAULT 'open_reference' NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"content_type" text DEFAULT 'article' NOT NULL,
	"media_url" text,
	"thumbnail_url" text,
	"external_url" text,
	"license" text DEFAULT 'cc_by' NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL,
	"is_approved" boolean DEFAULT true NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"save_count" integer DEFAULT 0 NOT NULL,
	"download_count" integer DEFAULT 0 NOT NULL,
	"schema_type" text DEFAULT 'Article' NOT NULL,
	"published_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "library_entries_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "library_saves" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"entry_id" integer NOT NULL,
	"saved_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chain_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"post_id" integer NOT NULL,
	"author_id" integer NOT NULL,
	"position" integer NOT NULL,
	"added_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chains" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"creator_id" integer NOT NULL,
	"prompt" text,
	"max_entries" integer DEFAULT 10,
	"is_complete" boolean DEFAULT false,
	"is_public" boolean DEFAULT true,
	"cover_image" text,
	"category" text,
	"total_views" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "profile_views" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_user_id" integer NOT NULL,
	"viewer_user_id" integer,
	"viewed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "muted_users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "muted_users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"muter_id" integer NOT NULL,
	"muted_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "muted_users_muter_id_muted_id_unique" UNIQUE("muter_id","muted_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "spam_review_flags" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"rule_key" text NOT NULL,
	"reason" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decision" text,
	"reviewed_by" integer,
	"reviewed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "coin_ledger" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"amount" integer NOT NULL,
	"source" text NOT NULL,
	"basis" text NOT NULL,
	"reason" text NOT NULL,
	"admin_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "coin_ledger_amount_positive" CHECK ("coin_ledger"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ad_campaigns" (
	"id" serial PRIMARY KEY NOT NULL,
	"advertiser_id" integer NOT NULL,
	"headline" text NOT NULL,
	"body" text NOT NULL,
	"media_url" text,
	"destination_url" text NOT NULL,
	"call_to_action" text DEFAULT 'Learn more' NOT NULL,
	"targeting" jsonb NOT NULL,
	"budget_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"duration_days" integer NOT NULL,
	"impression_cap" integer NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending_payment' NOT NULL,
	"payment_gateway" text,
	"stripe_session_id" text,
	"flw_tx_ref" text,
	"flw_transaction_id" text,
	"paid_amount_cents" integer,
	"starts_at" timestamp,
	"ends_at" timestamp,
	"reviewed_by" integer,
	"reviewed_at" timestamp,
	"admin_note" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ad_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"campaign_id" integer NOT NULL,
	"viewer_id" integer NOT NULL,
	"type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "email" text;
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "domain" text;
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "reputation_score" integer;
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "ip_hash" text;
--> statement-breakpoint
ALTER TABLE "blocked_email_attempts" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "school" text;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "degree" text;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "field" text;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "start_year" integer;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "end_year" integer;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "education_history" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN IF NOT EXISTS "token_hash" text;
--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN IF NOT EXISTS "used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "follows" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "follows" ADD COLUMN IF NOT EXISTS "follower_id" integer;
--> statement-breakpoint
ALTER TABLE "follows" ADD COLUMN IF NOT EXISTS "following_id" integer;
--> statement-breakpoint
ALTER TABLE "follows" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "ip_hash" text;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "country" text;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "timezone" text;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "integrity_status" text DEFAULT 'normal' NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "risk_score" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_events" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "revoked_tokens" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "revoked_tokens" ADD COLUMN IF NOT EXISTS "token_hash" text;
--> statement-breakpoint
ALTER TABLE "revoked_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "revoked_tokens" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "token_hash" text;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "ip_hash" text;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "public_id" text DEFAULT gen_random_uuid()::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "username" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_username_change_at" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_hash" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "auth_version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "display_name" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "date_of_birth" date;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "bio" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "headline" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar_url" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "cover_url" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "website" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "location" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "country" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "facebook" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "linkedin" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "twitter" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "instagram" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "profile_visibility" text DEFAULT 'public' NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "show_email" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "show_website" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "show_location" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "show_posts_to_everyone" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "allow_messages_from_anyone" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "show_in_search" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'user' NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "lang" text DEFAULT 'en' NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_banned" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "banned_at" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "banned_until" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "ban_reason" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_deleted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_featured" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "featured_until" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "onboarding_complete" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "onboarding_goals" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "identity_type" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "signup_ip_hash" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "signup_user_agent" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_known_ip_hash" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_known_country" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_known_timezone" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "location_integrity_status" text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "location_risk_score" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "visibility_penalty" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reach_multiplier" real DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_premium" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_official_account" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_ai" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "hire_me_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_digest_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_weekly_digest_at" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "day3_nurture_sent_at" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "day7_nurture_sent_at" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "topic_notification_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "notification_prefs" jsonb;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_secret" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_reset_token_hash" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_reset_expires" timestamp;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "referral_source" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "referred_by" integer;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "organization" text;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "start_year" integer;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "end_year" integer;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "work_history" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "comment_likes" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "comment_likes" ADD COLUMN IF NOT EXISTS "comment_id" integer;
--> statement-breakpoint
ALTER TABLE "comment_likes" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "comment_likes" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "author_id" integer;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "content" text;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "parent_comment_id" integer;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "depth" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "reply_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "like_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "reaction_type" text DEFAULT 'like' NOT NULL;
--> statement-breakpoint
ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_shares" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_shares" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "post_shares" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "post_shares" ADD COLUMN IF NOT EXISTS "source" text;
--> statement-breakpoint
ALTER TABLE "post_shares" ADD COLUMN IF NOT EXISTS "click_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_shares" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "public_id" text DEFAULT gen_random_uuid()::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "author_id" integer;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "title_a" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "title_b" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "title_a_clicks" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "title_b_clicks" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "ab_selected_title" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "ab_locked_at" timestamp;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "content" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "excerpt" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'post' NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "image_url" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "external_url" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "attachments" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "tags" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "is_published" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "comments_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "likes_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "reposts_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "sharing_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'public' NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "spark_background" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "scheduled_at" timestamp;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "viewed_by" jsonb DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "is_highlight" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "content_warning" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "content_tags" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "ai_text_score" real;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "fingerprint" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "series_id" integer;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "series_order" integer;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "share_click_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "edited_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "is_sponsored" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "sponsor_name" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "sponsor_logo_url" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "sponsor_url" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "is_deleted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "moderation_hidden_at" timestamp;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "moderation_previous_is_published" boolean;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "distribution_limited" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "is_archived" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "archive_type" text DEFAULT 'owner' NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "is_official_post" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "post_category" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "official_post_priority" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "cta_buttons" jsonb;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "official_target_audience" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "official_language" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "challenge_hashtag" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "challenge_ends_at" timestamp;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "challenge_reward_text" text;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "featured_creator_id" integer;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "quoted_post_id" integer;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reposts" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "reposts" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "reposts" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "reposts" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "saved_posts" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "saved_posts" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "saved_posts" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "saved_posts" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD COLUMN IF NOT EXISTS "conversation_id" integer;
--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD COLUMN IF NOT EXISTS "unread_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD COLUMN IF NOT EXISTS "joined_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "is_group" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "group_name" text;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "opportunity_id" integer;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "context_type" text;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "context_id" integer;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "request_status" text DEFAULT 'accepted' NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "request_recipient_id" integer;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "conversation_id" integer;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "sender_id" integer;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "content" text;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "delivered_at" timestamp;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "seen_at" timestamp;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "conversation_id" integer;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "proposer_id" integer;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "amount" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "note" text;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'proposed' NOT NULL;
--> statement-breakpoint
ALTER TABLE "conversation_payment_proposals" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_activity_logs" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_activity_logs" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_activity_logs" ADD COLUMN IF NOT EXISTS "actor_id" integer;
--> statement-breakpoint
ALTER TABLE "group_activity_logs" ADD COLUMN IF NOT EXISTS "action" text;
--> statement-breakpoint
ALTER TABLE "group_activity_logs" ADD COLUMN IF NOT EXISTS "details" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_activity_logs" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_bans" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_bans" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_bans" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "group_bans" ADD COLUMN IF NOT EXISTS "banned_by" integer;
--> statement-breakpoint
ALTER TABLE "group_bans" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "group_bans" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "invited_by_user_id" integer;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "invite_code" text;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_invites" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "reviewed_by" integer;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "screening_answers" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "review_reason" text;
--> statement-breakpoint
ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'member' NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "joined_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "muted_until" timestamp;
--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN IF NOT EXISTS "trust_score_at_join" integer;
--> statement-breakpoint
ALTER TABLE "group_pinned_posts" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_pinned_posts" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_pinned_posts" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "group_pinned_posts" ADD COLUMN IF NOT EXISTS "pinned_by" integer;
--> statement-breakpoint
ALTER TABLE "group_pinned_posts" ADD COLUMN IF NOT EXISTS "pinned_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'discussion' NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "poll" jsonb;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "question" jsonb;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "opportunity_id" integer;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "opportunity_snapshot" jsonb;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "is_pinned" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "is_announcement" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "comments_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "approval_status" text DEFAULT 'approved' NOT NULL;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "approval_reason" text;
--> statement-breakpoint
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "public_id" text DEFAULT gen_random_uuid()::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "slug" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "icon_image" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "cover_image" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "avatar_url" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "cover_url" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'general' NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "tags" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "privacy" text DEFAULT 'open' NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'public' NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "rules" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_announcement_only" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "require_approval_first_three" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "require_approval_all" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "min_join_reputation" real;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "min_post_reputation" real;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "min_review_bypass_reputation" real;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "announcement_policy" text DEFAULT 'admins' NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_archived" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_deleted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "features" jsonb DEFAULT '{"eventsEnabled":false}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_verified" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_promoted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "promoted_until" timestamp;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "author_id" integer;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'job' NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "skills" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "compensation" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "fee_details" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "remote" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "location" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "is_paid" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "budget" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "company_name" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "apply_url" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "apply_email" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "is_approved" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "moderation_status" text DEFAULT 'published' NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "is_featured" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "featured_until" timestamp;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "view_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "click_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "category" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "job_id" integer;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "applicant_id" integer;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "message" text;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "proposed_budget" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "proposed_currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "completion_requested_by_id" integer;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "completed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "conversation_id" integer;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "opportunity_applications" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "type" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "actor_id" integer;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "group_id" integer;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "url" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "message" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "group_count" integer DEFAULT 1;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "is_read" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'social' NOT NULL;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "digest_group" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "appreciations" ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
--> statement-breakpoint
ALTER TABLE "appreciations" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "appreciations" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "appreciations" ADD COLUMN IF NOT EXISTS "type" text;
--> statement-breakpoint
ALTER TABLE "appreciations" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "appreciations" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "report_id" integer;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "severity" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "issued_by" integer;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "acknowledged_at" timestamp;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "appeal_text" text;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "appeal_status" text DEFAULT 'none' NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "appealed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "appeal_reviewed_by" integer;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "appeal_reviewed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "appeal_review_note" text;
--> statement-breakpoint
ALTER TABLE "moderation_strikes" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "reporter_id" integer;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "target_type" text;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "target_id" integer;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'other' NOT NULL;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "priority" text DEFAULT 'normal' NOT NULL;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "resolved_by" integer;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "resolved_at" timestamp;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "admin_id" integer;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "action" text;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "target_type" text;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "target_id" integer;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "details" text;
--> statement-breakpoint
ALTER TABLE "admin_logs" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN IF NOT EXISTS "key" text;
--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN IF NOT EXISTS "value" text;
--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "media_url" text;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "evidence_url" text;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'general' NOT NULL;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'public' NOT NULL;
--> statement-breakpoint
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "skills" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "links" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "verified" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "is_available_for_hire" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "available_for" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "sender_id" integer;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "receiver_id" integer;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "message" text;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_requests" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "public_id" text DEFAULT gen_random_uuid()::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "request_id" integer;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "opportunity_application_id" integer;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "created_by_id" integer;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "brief" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "split_suggestion" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "collaboration_rooms" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "endpoint" text;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "p256dh" text;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "auth" text;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "last_used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "key" text;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "icon" text DEFAULT 'Award' NOT NULL;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'milestone' NOT NULL;
--> statement-breakpoint
ALTER TABLE "achievements" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_achievements" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_achievements" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "user_achievements" ADD COLUMN IF NOT EXISTS "achievement_id" integer;
--> statement-breakpoint
ALTER TABLE "user_achievements" ADD COLUMN IF NOT EXISTS "unlocked_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "writing_activity" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "writing_activity" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "writing_activity" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "writing_activity" ADD COLUMN IF NOT EXISTS "write_date" text;
--> statement-breakpoint
ALTER TABLE "writing_activity" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "writing_streaks" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "writing_streaks" ADD COLUMN IF NOT EXISTS "current_streak" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "writing_streaks" ADD COLUMN IF NOT EXISTS "longest_streak" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "writing_streaks" ADD COLUMN IF NOT EXISTS "last_write_date" text;
--> statement-breakpoint
ALTER TABLE "writing_streaks" ADD COLUMN IF NOT EXISTS "total_days_written" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "writing_streaks" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "viewer_id" integer;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "ip_hash" text;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "country" text;
--> statement-breakpoint
ALTER TABLE "post_views" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "owner_id" integer;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "original_name" text;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "storage_path" text;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "mime_type" text;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "size_bytes" integer;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'general' NOT NULL;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "moderation_status" text DEFAULT 'approved' NOT NULL;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "thumbnail_path" text;
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "safety_preferences" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "safety_preferences" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "safety_preferences" ADD COLUMN IF NOT EXISTS "muted_words" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "safety_preferences" ADD COLUMN IF NOT EXISTS "blocked_user_ids" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "safety_preferences" ADD COLUMN IF NOT EXISTS "content_filter" text DEFAULT 'standard' NOT NULL;
--> statement-breakpoint
ALTER TABLE "safety_preferences" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN IF NOT EXISTS "ticket_id" integer;
--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN IF NOT EXISTS "message" text;
--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN IF NOT EXISTS "file_id" integer;
--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "subject" text;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'general' NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "severity" text DEFAULT 'normal' NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'open' NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "behavior_events" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "behavior_events" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "behavior_events" ADD COLUMN IF NOT EXISTS "event_type" text;
--> statement-breakpoint
ALTER TABLE "behavior_events" ADD COLUMN IF NOT EXISTS "severity" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "behavior_events" ADD COLUMN IF NOT EXISTS "details" text;
--> statement-breakpoint
ALTER TABLE "behavior_events" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "retention_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "save_rate" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "deep_engagement_rate" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "thought_spread" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "cis_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "longevity_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_trust_scores" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "type" text;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "score_change" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "event_key" text;
--> statement-breakpoint
ALTER TABLE "reputation_events" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "cvs" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "bcs" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "cts" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "avg_cis" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "uti" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "is_disputed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "dispute_reason" text;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "dispute_review_note" text;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "disputed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "visibility_multiplier" real DEFAULT 0.3 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "tier" text DEFAULT 'restricted' NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "creator_level" text DEFAULT 'new_voice' NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "level_updated_at" timestamp DEFAULT now();
--> statement-breakpoint
ALTER TABLE "user_trust_scores" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_topics" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_topics" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "post_topics" ADD COLUMN IF NOT EXISTS "topic_id" integer;
--> statement-breakpoint
ALTER TABLE "post_topics" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "topic_follows" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "topic_follows" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "topic_follows" ADD COLUMN IF NOT EXISTS "topic_id" integer;
--> statement-breakpoint
ALTER TABLE "topic_follows" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "slug" text;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "icon_name" text;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "post_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "follower_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "mentioned_user_id" integer;
--> statement-breakpoint
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "mentioning_user_id" integer;
--> statement-breakpoint
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "original_hash" text;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "source_lang" text DEFAULT 'en' NOT NULL;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "target_lang" text;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "translated_text" text;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "hit_count" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "translation_cache" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "series_follows" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "series_follows" ADD COLUMN IF NOT EXISTS "series_id" integer;
--> statement-breakpoint
ALTER TABLE "series_follows" ADD COLUMN IF NOT EXISTS "follower_id" integer;
--> statement-breakpoint
ALTER TABLE "series_follows" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "cover_image" text;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "slug" text;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "post_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "amount" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "source" text;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "date" timestamp;
--> statement-breakpoint
ALTER TABLE "income_logs" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "editor_id" integer;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "content" text;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "excerpt" text;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "change_reason" text;
--> statement-breakpoint
ALTER TABLE "post_versions" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "percent" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "read_time_ms" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "last_read_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "poll_options" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "poll_options" ADD COLUMN IF NOT EXISTS "poll_id" integer;
--> statement-breakpoint
ALTER TABLE "poll_options" ADD COLUMN IF NOT EXISTS "label" text;
--> statement-breakpoint
ALTER TABLE "poll_options" ADD COLUMN IF NOT EXISTS "position" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "poll_options" ADD COLUMN IF NOT EXISTS "vote_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "poll_votes" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "poll_votes" ADD COLUMN IF NOT EXISTS "poll_id" integer;
--> statement-breakpoint
ALTER TABLE "poll_votes" ADD COLUMN IF NOT EXISTS "option_id" integer;
--> statement-breakpoint
ALTER TABLE "poll_votes" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "poll_votes" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "author_id" integer;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "question" text;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "allow_multiple" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "closes_at" timestamp;
--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_fingerprints" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "post_fingerprints" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "post_fingerprints" ADD COLUMN IF NOT EXISTS "shingle" text;
--> statement-breakpoint
ALTER TABLE "post_fingerprints" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_activity" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_activity" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "reading_activity" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "reading_activity" ADD COLUMN IF NOT EXISTS "read_date" date;
--> statement-breakpoint
ALTER TABLE "reading_activity" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "current_streak" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "longest_streak" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "last_read_date" date;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "total_days_read" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "reading_streaks" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "trigger_type" text;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "threshold_value" real;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "window_minutes" integer DEFAULT 60 NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "action" text;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "created_by" integer;
--> statement-breakpoint
ALTER TABLE "moderation_rules" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "admin_id" integer;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "target_type" text;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "target_id" integer;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "note" text;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "is_internal" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "admin_notes" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_hash" text;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_prefix" text;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "scopes" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "rate_limit_per_minute" integer DEFAULT 60 NOT NULL;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "last_used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "webhook_id" integer;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "event_type" text;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "payload" text;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "response_status" integer;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "response_body" text;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "attempted_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "succeeded" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "url" text;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "secret" text;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "events" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "failure_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "last_delivery_at" timestamp;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "last_success_at" timestamp;
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "code" text;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "created_by" integer;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "used_by" integer;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "invite_codes" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "slot_key" text;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "target_type" text;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "target_id" integer;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "image_url" text;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "link_url" text;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "assigned_by" integer;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "starts_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "ends_at" timestamp;
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "auth_version" integer;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "code_hash" text;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "nonce" text;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "ip_hash" text;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "country" text;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "timezone" text;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "login_email_challenges" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "email" text;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "token_hash" text;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "ip_hash" text;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "provider" text;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "provider_account_id" text;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "email" text;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "is_primary" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "oauth_accounts" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "credential_id" text;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "public_key" text;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "counter" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "transports" text;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "device_name" text;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "last_used_at" timestamp;
--> statement-breakpoint
ALTER TABLE "passkeys" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "plan" text;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "duration_hours" integer;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "reach_multiplier" real DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "placement_priority" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "targeting" jsonb;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "admin_note" text;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "granted_by_admin_id" integer;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "reviewed_by" integer;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "boost_starts_at" timestamp;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "boost_ends_at" timestamp;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "stripe_session_id" text;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "flw_tx_ref" text;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "flw_transaction_id" text;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "paid_amount_cents" integer;
--> statement-breakpoint
ALTER TABLE "boost_requests" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "from_user_id" integer;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "to_creator_id" integer;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "service_listing_id" integer;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "budget" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "deadline" timestamp;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "creator_response" text;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "responded_at" timestamp;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_requests" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'available' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "available_for" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "hours_per_week" integer;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "rate_per_hour" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "timezone" text;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "public_note" text;
--> statement-breakpoint
ALTER TABLE "creator_availability" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "source" text;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "source_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "gross_amount" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "platform_fee" numeric(14, 2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "net_amount" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "settled_at" timestamp;
--> statement-breakpoint
ALTER TABLE "creator_earnings" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "buyer_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "service_listing_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "commission_request_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "amount" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "tx_ref" text;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "transaction_id" text;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_payment_transactions" ADD COLUMN IF NOT EXISTS "paid_at" timestamp;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "name" text;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "price_monthly" numeric(14, 2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "price_yearly" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "perks" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "subscriber_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscription_plans" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "subscriber_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "plan_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "started_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "renews_at" timestamp;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamp;
--> statement-breakpoint
ALTER TABLE "creator_subscriptions" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "from_user_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "to_creator_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "amount" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "message" text;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_tips" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "paid_post_access" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "paid_post_access" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "paid_post_access" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "paid_post_access" ADD COLUMN IF NOT EXISTS "granted_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "paid_post_access" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "category" text;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "deliverables" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "pricing_model" text DEFAULT 'fixed' NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "price_from" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "price_to" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "delivery_days" integer;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "portfolio_urls" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "skills" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "view_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "inquiry_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "service_listings" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "skill_endorsements" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "skill_endorsements" ADD COLUMN IF NOT EXISTS "from_user_id" integer;
--> statement-breakpoint
ALTER TABLE "skill_endorsements" ADD COLUMN IF NOT EXISTS "to_user_id" integer;
--> statement-breakpoint
ALTER TABLE "skill_endorsements" ADD COLUMN IF NOT EXISTS "skill" text;
--> statement-breakpoint
ALTER TABLE "skill_endorsements" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "creator_a_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "creator_b_id" integer;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "similarity_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "shared_topic_ids" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "audience_overlap" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "style_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_similarity" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "read_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "like_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "comment_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "save_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "affinity_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_creator_affinity" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "top_topic_ids" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "preferred_content_types" text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "avg_read_depth" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "avg_session_length" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "creator_affinities" text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "diversity_score" real DEFAULT 0.5 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_taste_profiles" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "topic_id" integer;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "view_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "read_depth_total" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "like_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "save_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "comment_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "affinity_score" real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_topic_affinity" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "slug" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "author_id" integer;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "summary" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "body" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'open_reference' NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "tags" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "content_type" text DEFAULT 'article' NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "media_url" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "thumbnail_url" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "external_url" text;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "license" text DEFAULT 'cc_by' NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "is_approved" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "is_featured" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "view_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "save_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "download_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "schema_type" text DEFAULT 'Article' NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "published_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_saves" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "library_saves" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "library_saves" ADD COLUMN IF NOT EXISTS "entry_id" integer;
--> statement-breakpoint
ALTER TABLE "library_saves" ADD COLUMN IF NOT EXISTS "saved_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "chain_id" integer;
--> statement-breakpoint
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "post_id" integer;
--> statement-breakpoint
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "author_id" integer;
--> statement-breakpoint
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "position" integer;
--> statement-breakpoint
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "added_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "title" text;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "creator_id" integer;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "prompt" text;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "max_entries" integer DEFAULT 10;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "is_complete" boolean DEFAULT false;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT true;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "cover_image" text;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "category" text;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "total_views" integer DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "profile_views" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "profile_views" ADD COLUMN IF NOT EXISTS "profile_user_id" integer;
--> statement-breakpoint
ALTER TABLE "profile_views" ADD COLUMN IF NOT EXISTS "viewer_user_id" integer;
--> statement-breakpoint
ALTER TABLE "profile_views" ADD COLUMN IF NOT EXISTS "viewed_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "muted_users" ADD COLUMN IF NOT EXISTS "id" integer GENERATED ALWAYS AS IDENTITY (sequence name "muted_users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);
--> statement-breakpoint
ALTER TABLE "muted_users" ADD COLUMN IF NOT EXISTS "muter_id" integer;
--> statement-breakpoint
ALTER TABLE "muted_users" ADD COLUMN IF NOT EXISTS "muted_id" integer;
--> statement-breakpoint
ALTER TABLE "muted_users" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "rule_key" text;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "decision" text;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "reviewed_by" integer;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "spam_review_flags" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "user_id" integer;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "amount" integer;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "source" text;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "basis" text;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "reason" text;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "admin_id" integer;
--> statement-breakpoint
ALTER TABLE "coin_ledger" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "advertiser_id" integer;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "headline" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "body" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "media_url" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "destination_url" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "call_to_action" text DEFAULT 'Learn more' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "targeting" jsonb;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "budget_cents" integer;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "duration_days" integer;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "impression_cap" integer;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "impressions" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "clicks" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending_payment' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "payment_gateway" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "stripe_session_id" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "flw_tx_ref" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "flw_transaction_id" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "paid_amount_cents" integer;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "starts_at" timestamp;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "ends_at" timestamp;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "reviewed_by" integer;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "admin_note" text;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_events" ADD COLUMN IF NOT EXISTS "id" serial NOT NULL;
--> statement-breakpoint
ALTER TABLE "ad_events" ADD COLUMN IF NOT EXISTS "campaign_id" integer;
--> statement-breakpoint
ALTER TABLE "ad_events" ADD COLUMN IF NOT EXISTS "viewer_id" integer;
--> statement-breakpoint
ALTER TABLE "ad_events" ADD COLUMN IF NOT EXISTS "type" text;
--> statement-breakpoint
ALTER TABLE "ad_events" ADD COLUMN IF NOT EXISTS "dedupe_key" text;
--> statement-breakpoint
ALTER TABLE "ad_events" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'education_history_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "education_history" LIMIT 1) THEN
      ALTER TABLE "education_history" ADD CONSTRAINT "education_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "education_history" ADD CONSTRAINT "education_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_verification_tokens_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "email_verification_tokens" LIMIT 1) THEN
      ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'follows_follower_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "follows" LIMIT 1) THEN
      ALTER TABLE "follows" ADD CONSTRAINT "follows_follower_id_users_id_fk" FOREIGN KEY ("follower_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "follows" ADD CONSTRAINT "follows_follower_id_users_id_fk" FOREIGN KEY ("follower_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'follows_following_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "follows" LIMIT 1) THEN
      ALTER TABLE "follows" ADD CONSTRAINT "follows_following_id_users_id_fk" FOREIGN KEY ("following_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "follows" ADD CONSTRAINT "follows_following_id_users_id_fk" FOREIGN KEY ("following_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'login_events_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "login_events" LIMIT 1) THEN
      ALTER TABLE "login_events" ADD CONSTRAINT "login_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "login_events" ADD CONSTRAINT "login_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "sessions" LIMIT 1) THEN
      ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_history_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "work_history" LIMIT 1) THEN
      ALTER TABLE "work_history" ADD CONSTRAINT "work_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "work_history" ADD CONSTRAINT "work_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comment_likes_comment_id_comments_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "comment_likes" LIMIT 1) THEN
      ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comment_likes_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "comment_likes" LIMIT 1) THEN
      ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comments_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "comments" LIMIT 1) THEN
      ALTER TABLE "comments" ADD CONSTRAINT "comments_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "comments" ADD CONSTRAINT "comments_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comments_author_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "comments" LIMIT 1) THEN
      ALTER TABLE "comments" ADD CONSTRAINT "comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "comments" ADD CONSTRAINT "comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'likes_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "likes" LIMIT 1) THEN
      ALTER TABLE "likes" ADD CONSTRAINT "likes_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "likes" ADD CONSTRAINT "likes_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'likes_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "likes" LIMIT 1) THEN
      ALTER TABLE "likes" ADD CONSTRAINT "likes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "likes" ADD CONSTRAINT "likes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_shares_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_shares" LIMIT 1) THEN
      ALTER TABLE "post_shares" ADD CONSTRAINT "post_shares_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_shares" ADD CONSTRAINT "post_shares_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_shares_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_shares" LIMIT 1) THEN
      ALTER TABLE "post_shares" ADD CONSTRAINT "post_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_shares" ADD CONSTRAINT "post_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'posts_author_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "posts" LIMIT 1) THEN
      ALTER TABLE "posts" ADD CONSTRAINT "posts_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "posts" ADD CONSTRAINT "posts_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'posts_quoted_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "posts" LIMIT 1) THEN
      ALTER TABLE "posts" ADD CONSTRAINT "posts_quoted_post_id_posts_id_fk" FOREIGN KEY ("quoted_post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "posts" ADD CONSTRAINT "posts_quoted_post_id_posts_id_fk" FOREIGN KEY ("quoted_post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reposts_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reposts" LIMIT 1) THEN
      ALTER TABLE "reposts" ADD CONSTRAINT "reposts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reposts" ADD CONSTRAINT "reposts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reposts_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reposts" LIMIT 1) THEN
      ALTER TABLE "reposts" ADD CONSTRAINT "reposts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reposts" ADD CONSTRAINT "reposts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'saved_posts_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "saved_posts" LIMIT 1) THEN
      ALTER TABLE "saved_posts" ADD CONSTRAINT "saved_posts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "saved_posts" ADD CONSTRAINT "saved_posts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'saved_posts_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "saved_posts" LIMIT 1) THEN
      ALTER TABLE "saved_posts" ADD CONSTRAINT "saved_posts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "saved_posts" ADD CONSTRAINT "saved_posts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_participants_conversation_id_conversations_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "conversation_participants" LIMIT 1) THEN
      ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_participants_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "conversation_participants" LIMIT 1) THEN
      ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_request_recipient_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "conversations" LIMIT 1) THEN
      ALTER TABLE "conversations" ADD CONSTRAINT "conversations_request_recipient_id_users_id_fk" FOREIGN KEY ("request_recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "conversations" ADD CONSTRAINT "conversations_request_recipient_id_users_id_fk" FOREIGN KEY ("request_recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_conversation_id_conversations_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "messages" LIMIT 1) THEN
      ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_sender_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "messages" LIMIT 1) THEN
      ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_payment_proposals_conversation_id_conversations_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "conversation_payment_proposals" LIMIT 1) THEN
      ALTER TABLE "conversation_payment_proposals" ADD CONSTRAINT "conversation_payment_proposals_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "conversation_payment_proposals" ADD CONSTRAINT "conversation_payment_proposals_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_payment_proposals_proposer_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "conversation_payment_proposals" LIMIT 1) THEN
      ALTER TABLE "conversation_payment_proposals" ADD CONSTRAINT "conversation_payment_proposals_proposer_id_users_id_fk" FOREIGN KEY ("proposer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "conversation_payment_proposals" ADD CONSTRAINT "conversation_payment_proposals_proposer_id_users_id_fk" FOREIGN KEY ("proposer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_activity_logs_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_activity_logs" LIMIT 1) THEN
      ALTER TABLE "group_activity_logs" ADD CONSTRAINT "group_activity_logs_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_activity_logs" ADD CONSTRAINT "group_activity_logs_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_activity_logs_actor_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_activity_logs" LIMIT 1) THEN
      ALTER TABLE "group_activity_logs" ADD CONSTRAINT "group_activity_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_activity_logs" ADD CONSTRAINT "group_activity_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_bans_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_bans" LIMIT 1) THEN
      ALTER TABLE "group_bans" ADD CONSTRAINT "group_bans_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_bans" ADD CONSTRAINT "group_bans_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_bans_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_bans" LIMIT 1) THEN
      ALTER TABLE "group_bans" ADD CONSTRAINT "group_bans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_bans" ADD CONSTRAINT "group_bans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_bans_banned_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_bans" LIMIT 1) THEN
      ALTER TABLE "group_bans" ADD CONSTRAINT "group_bans_banned_by_users_id_fk" FOREIGN KEY ("banned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_bans" ADD CONSTRAINT "group_bans_banned_by_users_id_fk" FOREIGN KEY ("banned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_invites_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_invites" LIMIT 1) THEN
      ALTER TABLE "group_invites" ADD CONSTRAINT "group_invites_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_invites" ADD CONSTRAINT "group_invites_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_invites_invited_by_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_invites" LIMIT 1) THEN
      ALTER TABLE "group_invites" ADD CONSTRAINT "group_invites_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_invites" ADD CONSTRAINT "group_invites_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_join_requests_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_join_requests" LIMIT 1) THEN
      ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_join_requests_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_join_requests" LIMIT 1) THEN
      ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_join_requests_reviewed_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_join_requests" LIMIT 1) THEN
      ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_members_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_members" LIMIT 1) THEN
      ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_members_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_members" LIMIT 1) THEN
      ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_pinned_posts_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_pinned_posts" LIMIT 1) THEN
      ALTER TABLE "group_pinned_posts" ADD CONSTRAINT "group_pinned_posts_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_pinned_posts" ADD CONSTRAINT "group_pinned_posts_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_pinned_posts_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_pinned_posts" LIMIT 1) THEN
      ALTER TABLE "group_pinned_posts" ADD CONSTRAINT "group_pinned_posts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_pinned_posts" ADD CONSTRAINT "group_pinned_posts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_pinned_posts_pinned_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_pinned_posts" LIMIT 1) THEN
      ALTER TABLE "group_pinned_posts" ADD CONSTRAINT "group_pinned_posts_pinned_by_users_id_fk" FOREIGN KEY ("pinned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_pinned_posts" ADD CONSTRAINT "group_pinned_posts_pinned_by_users_id_fk" FOREIGN KEY ("pinned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_post_details_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_post_details" LIMIT 1) THEN
      ALTER TABLE "group_post_details" ADD CONSTRAINT "group_post_details_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_post_details" ADD CONSTRAINT "group_post_details_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_post_details_group_id_groups_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "group_post_details" LIMIT 1) THEN
      ALTER TABLE "group_post_details" ADD CONSTRAINT "group_post_details_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "group_post_details" ADD CONSTRAINT "group_post_details_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'groups_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "groups" LIMIT 1) THEN
      ALTER TABLE "groups" ADD CONSTRAINT "groups_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "groups" ADD CONSTRAINT "groups_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_author_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "jobs" LIMIT 1) THEN
      ALTER TABLE "jobs" ADD CONSTRAINT "jobs_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "jobs" ADD CONSTRAINT "jobs_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunity_applications_job_id_jobs_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "opportunity_applications" LIMIT 1) THEN
      ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunity_applications_applicant_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "opportunity_applications" LIMIT 1) THEN
      ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_applicant_id_users_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_applicant_id_users_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunity_applications_completion_requested_by_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "opportunity_applications" LIMIT 1) THEN
      ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_completion_requested_by_id_users_id_fk" FOREIGN KEY ("completion_requested_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_completion_requested_by_id_users_id_fk" FOREIGN KEY ("completion_requested_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "notifications" LIMIT 1) THEN
      ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_actor_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "notifications" LIMIT 1) THEN
      ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appreciations_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "appreciations" LIMIT 1) THEN
      ALTER TABLE "appreciations" ADD CONSTRAINT "appreciations_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "appreciations" ADD CONSTRAINT "appreciations_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appreciations_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "appreciations" LIMIT 1) THEN
      ALTER TABLE "appreciations" ADD CONSTRAINT "appreciations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "appreciations" ADD CONSTRAINT "appreciations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'moderation_strikes_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "moderation_strikes" LIMIT 1) THEN
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'moderation_strikes_report_id_reports_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "moderation_strikes" LIMIT 1) THEN
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'moderation_strikes_issued_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "moderation_strikes" LIMIT 1) THEN
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'moderation_strikes_appeal_reviewed_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "moderation_strikes" LIMIT 1) THEN
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_appeal_reviewed_by_users_id_fk" FOREIGN KEY ("appeal_reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "moderation_strikes" ADD CONSTRAINT "moderation_strikes_appeal_reviewed_by_users_id_fk" FOREIGN KEY ("appeal_reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_reporter_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reports" LIMIT 1) THEN
      ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_resolved_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reports" LIMIT 1) THEN
      ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_logs_admin_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "admin_logs" LIMIT 1) THEN
      ALTER TABLE "admin_logs" ADD CONSTRAINT "admin_logs_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "admin_logs" ADD CONSTRAINT "admin_logs_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portfolio_items_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "portfolio_items" LIMIT 1) THEN
      ALTER TABLE "portfolio_items" ADD CONSTRAINT "portfolio_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "portfolio_items" ADD CONSTRAINT "portfolio_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_profiles_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_profiles" LIMIT 1) THEN
      ALTER TABLE "creator_profiles" ADD CONSTRAINT "creator_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_profiles" ADD CONSTRAINT "creator_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collaboration_requests_sender_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "collaboration_requests" LIMIT 1) THEN
      ALTER TABLE "collaboration_requests" ADD CONSTRAINT "collaboration_requests_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "collaboration_requests" ADD CONSTRAINT "collaboration_requests_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collaboration_requests_receiver_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "collaboration_requests" LIMIT 1) THEN
      ALTER TABLE "collaboration_requests" ADD CONSTRAINT "collaboration_requests_receiver_id_users_id_fk" FOREIGN KEY ("receiver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "collaboration_requests" ADD CONSTRAINT "collaboration_requests_receiver_id_users_id_fk" FOREIGN KEY ("receiver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collaboration_rooms_request_id_collaboration_requests_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "collaboration_rooms" LIMIT 1) THEN
      ALTER TABLE "collaboration_rooms" ADD CONSTRAINT "collaboration_rooms_request_id_collaboration_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."collaboration_requests"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "collaboration_rooms" ADD CONSTRAINT "collaboration_rooms_request_id_collaboration_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."collaboration_requests"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collaboration_rooms_opportunity_application_id_opportunity_applications_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "collaboration_rooms" LIMIT 1) THEN
      ALTER TABLE "collaboration_rooms" ADD CONSTRAINT "collaboration_rooms_opportunity_application_id_opportunity_applications_id_fk" FOREIGN KEY ("opportunity_application_id") REFERENCES "public"."opportunity_applications"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "collaboration_rooms" ADD CONSTRAINT "collaboration_rooms_opportunity_application_id_opportunity_applications_id_fk" FOREIGN KEY ("opportunity_application_id") REFERENCES "public"."opportunity_applications"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collaboration_rooms_created_by_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "collaboration_rooms" LIMIT 1) THEN
      ALTER TABLE "collaboration_rooms" ADD CONSTRAINT "collaboration_rooms_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "collaboration_rooms" ADD CONSTRAINT "collaboration_rooms_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'push_subscriptions_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "push_subscriptions" LIMIT 1) THEN
      ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_achievements_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_achievements" LIMIT 1) THEN
      ALTER TABLE "user_achievements" ADD CONSTRAINT "user_achievements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_achievements" ADD CONSTRAINT "user_achievements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_achievements_achievement_id_achievements_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_achievements" LIMIT 1) THEN
      ALTER TABLE "user_achievements" ADD CONSTRAINT "user_achievements_achievement_id_achievements_id_fk" FOREIGN KEY ("achievement_id") REFERENCES "public"."achievements"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_achievements" ADD CONSTRAINT "user_achievements_achievement_id_achievements_id_fk" FOREIGN KEY ("achievement_id") REFERENCES "public"."achievements"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_activity_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "writing_activity" LIMIT 1) THEN
      ALTER TABLE "writing_activity" ADD CONSTRAINT "writing_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "writing_activity" ADD CONSTRAINT "writing_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_activity_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "writing_activity" LIMIT 1) THEN
      ALTER TABLE "writing_activity" ADD CONSTRAINT "writing_activity_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "writing_activity" ADD CONSTRAINT "writing_activity_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_streaks_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "writing_streaks" LIMIT 1) THEN
      ALTER TABLE "writing_streaks" ADD CONSTRAINT "writing_streaks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "writing_streaks" ADD CONSTRAINT "writing_streaks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_views_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_views" LIMIT 1) THEN
      ALTER TABLE "post_views" ADD CONSTRAINT "post_views_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_views" ADD CONSTRAINT "post_views_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_views_viewer_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_views" LIMIT 1) THEN
      ALTER TABLE "post_views" ADD CONSTRAINT "post_views_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_views" ADD CONSTRAINT "post_views_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uploaded_files_owner_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "uploaded_files" LIMIT 1) THEN
      ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'safety_preferences_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "safety_preferences" LIMIT 1) THEN
      ALTER TABLE "safety_preferences" ADD CONSTRAINT "safety_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "safety_preferences" ADD CONSTRAINT "safety_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_messages_ticket_id_support_tickets_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "support_messages" LIMIT 1) THEN
      ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_messages_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "support_messages" LIMIT 1) THEN
      ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_messages_file_id_uploaded_files_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "support_messages" LIMIT 1) THEN
      ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_file_id_uploaded_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_file_id_uploaded_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_tickets_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "support_tickets" LIMIT 1) THEN
      ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'behavior_events_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "behavior_events" LIMIT 1) THEN
      ALTER TABLE "behavior_events" ADD CONSTRAINT "behavior_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "behavior_events" ADD CONSTRAINT "behavior_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_trust_scores_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_trust_scores" LIMIT 1) THEN
      ALTER TABLE "post_trust_scores" ADD CONSTRAINT "post_trust_scores_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_trust_scores" ADD CONSTRAINT "post_trust_scores_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reputation_events_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reputation_events" LIMIT 1) THEN
      ALTER TABLE "reputation_events" ADD CONSTRAINT "reputation_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reputation_events" ADD CONSTRAINT "reputation_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_trust_scores_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_trust_scores" LIMIT 1) THEN
      ALTER TABLE "user_trust_scores" ADD CONSTRAINT "user_trust_scores_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_trust_scores" ADD CONSTRAINT "user_trust_scores_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_topics_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_topics" LIMIT 1) THEN
      ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_topics_topic_id_topics_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_topics" LIMIT 1) THEN
      ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'topic_follows_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "topic_follows" LIMIT 1) THEN
      ALTER TABLE "topic_follows" ADD CONSTRAINT "topic_follows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "topic_follows" ADD CONSTRAINT "topic_follows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'topic_follows_topic_id_topics_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "topic_follows" LIMIT 1) THEN
      ALTER TABLE "topic_follows" ADD CONSTRAINT "topic_follows_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "topic_follows" ADD CONSTRAINT "topic_follows_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mentions_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "mentions" LIMIT 1) THEN
      ALTER TABLE "mentions" ADD CONSTRAINT "mentions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "mentions" ADD CONSTRAINT "mentions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mentions_mentioned_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "mentions" LIMIT 1) THEN
      ALTER TABLE "mentions" ADD CONSTRAINT "mentions_mentioned_user_id_users_id_fk" FOREIGN KEY ("mentioned_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "mentions" ADD CONSTRAINT "mentions_mentioned_user_id_users_id_fk" FOREIGN KEY ("mentioned_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mentions_mentioning_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "mentions" LIMIT 1) THEN
      ALTER TABLE "mentions" ADD CONSTRAINT "mentions_mentioning_user_id_users_id_fk" FOREIGN KEY ("mentioning_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "mentions" ADD CONSTRAINT "mentions_mentioning_user_id_users_id_fk" FOREIGN KEY ("mentioning_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'series_follows_series_id_series_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "series_follows" LIMIT 1) THEN
      ALTER TABLE "series_follows" ADD CONSTRAINT "series_follows_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "series_follows" ADD CONSTRAINT "series_follows_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'series_follows_follower_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "series_follows" LIMIT 1) THEN
      ALTER TABLE "series_follows" ADD CONSTRAINT "series_follows_follower_id_users_id_fk" FOREIGN KEY ("follower_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "series_follows" ADD CONSTRAINT "series_follows_follower_id_users_id_fk" FOREIGN KEY ("follower_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'series_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "series" LIMIT 1) THEN
      ALTER TABLE "series" ADD CONSTRAINT "series_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "series" ADD CONSTRAINT "series_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'income_logs_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "income_logs" LIMIT 1) THEN
      ALTER TABLE "income_logs" ADD CONSTRAINT "income_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "income_logs" ADD CONSTRAINT "income_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_versions_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_versions" LIMIT 1) THEN
      ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_versions_editor_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_versions" LIMIT 1) THEN
      ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_editor_id_users_id_fk" FOREIGN KEY ("editor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_editor_id_users_id_fk" FOREIGN KEY ("editor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reading_progress_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reading_progress" LIMIT 1) THEN
      ALTER TABLE "reading_progress" ADD CONSTRAINT "reading_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reading_progress" ADD CONSTRAINT "reading_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reading_progress_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reading_progress" LIMIT 1) THEN
      ALTER TABLE "reading_progress" ADD CONSTRAINT "reading_progress_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reading_progress" ADD CONSTRAINT "reading_progress_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'poll_options_poll_id_polls_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "poll_options" LIMIT 1) THEN
      ALTER TABLE "poll_options" ADD CONSTRAINT "poll_options_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "poll_options" ADD CONSTRAINT "poll_options_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'poll_votes_poll_id_polls_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "poll_votes" LIMIT 1) THEN
      ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'poll_votes_option_id_poll_options_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "poll_votes" LIMIT 1) THEN
      ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_option_id_poll_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."poll_options"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_option_id_poll_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."poll_options"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'poll_votes_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "poll_votes" LIMIT 1) THEN
      ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'polls_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "polls" LIMIT 1) THEN
      ALTER TABLE "polls" ADD CONSTRAINT "polls_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "polls" ADD CONSTRAINT "polls_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'polls_author_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "polls" LIMIT 1) THEN
      ALTER TABLE "polls" ADD CONSTRAINT "polls_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "polls" ADD CONSTRAINT "polls_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'post_fingerprints_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "post_fingerprints" LIMIT 1) THEN
      ALTER TABLE "post_fingerprints" ADD CONSTRAINT "post_fingerprints_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "post_fingerprints" ADD CONSTRAINT "post_fingerprints_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reading_activity_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reading_activity" LIMIT 1) THEN
      ALTER TABLE "reading_activity" ADD CONSTRAINT "reading_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reading_activity" ADD CONSTRAINT "reading_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reading_streaks_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "reading_streaks" LIMIT 1) THEN
      ALTER TABLE "reading_streaks" ADD CONSTRAINT "reading_streaks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "reading_streaks" ADD CONSTRAINT "reading_streaks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'moderation_rules_created_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "moderation_rules" LIMIT 1) THEN
      ALTER TABLE "moderation_rules" ADD CONSTRAINT "moderation_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "moderation_rules" ADD CONSTRAINT "moderation_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_notes_admin_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "admin_notes" LIMIT 1) THEN
      ALTER TABLE "admin_notes" ADD CONSTRAINT "admin_notes_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "admin_notes" ADD CONSTRAINT "admin_notes_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "api_keys" LIMIT 1) THEN
      ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhook_deliveries_webhook_id_webhooks_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "webhook_deliveries" LIMIT 1) THEN
      ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhooks_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "webhooks" LIMIT 1) THEN
      ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invite_codes_created_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "invite_codes" LIMIT 1) THEN
      ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invite_codes_used_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "invite_codes" LIMIT 1) THEN
      ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'featured_slots_assigned_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "featured_slots" LIMIT 1) THEN
      ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'login_email_challenges_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "login_email_challenges" LIMIT 1) THEN
      ALTER TABLE "login_email_challenges" ADD CONSTRAINT "login_email_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "login_email_challenges" ADD CONSTRAINT "login_email_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'oauth_accounts_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "oauth_accounts" LIMIT 1) THEN
      ALTER TABLE "oauth_accounts" ADD CONSTRAINT "oauth_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "oauth_accounts" ADD CONSTRAINT "oauth_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'passkeys_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "passkeys" LIMIT 1) THEN
      ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'boost_requests_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "boost_requests" LIMIT 1) THEN
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'boost_requests_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "boost_requests" LIMIT 1) THEN
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'boost_requests_granted_by_admin_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "boost_requests" LIMIT 1) THEN
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_granted_by_admin_id_users_id_fk" FOREIGN KEY ("granted_by_admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_granted_by_admin_id_users_id_fk" FOREIGN KEY ("granted_by_admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'boost_requests_reviewed_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "boost_requests" LIMIT 1) THEN
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "boost_requests" ADD CONSTRAINT "boost_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commission_requests_from_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "commission_requests" LIMIT 1) THEN
      ALTER TABLE "commission_requests" ADD CONSTRAINT "commission_requests_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "commission_requests" ADD CONSTRAINT "commission_requests_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commission_requests_to_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "commission_requests" LIMIT 1) THEN
      ALTER TABLE "commission_requests" ADD CONSTRAINT "commission_requests_to_creator_id_users_id_fk" FOREIGN KEY ("to_creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "commission_requests" ADD CONSTRAINT "commission_requests_to_creator_id_users_id_fk" FOREIGN KEY ("to_creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commission_requests_service_listing_id_service_listings_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "commission_requests" LIMIT 1) THEN
      ALTER TABLE "commission_requests" ADD CONSTRAINT "commission_requests_service_listing_id_service_listings_id_fk" FOREIGN KEY ("service_listing_id") REFERENCES "public"."service_listings"("id") ON DELETE set null ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "commission_requests" ADD CONSTRAINT "commission_requests_service_listing_id_service_listings_id_fk" FOREIGN KEY ("service_listing_id") REFERENCES "public"."service_listings"("id") ON DELETE set null ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_availability_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_availability" LIMIT 1) THEN
      ALTER TABLE "creator_availability" ADD CONSTRAINT "creator_availability_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_availability" ADD CONSTRAINT "creator_availability_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_earnings_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_earnings" LIMIT 1) THEN
      ALTER TABLE "creator_earnings" ADD CONSTRAINT "creator_earnings_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_earnings" ADD CONSTRAINT "creator_earnings_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_payment_transactions_buyer_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_payment_transactions" LIMIT 1) THEN
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_payment_transactions_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_payment_transactions" LIMIT 1) THEN
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_payment_transactions_service_listing_id_service_listings_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_payment_transactions" LIMIT 1) THEN
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_service_listing_id_service_listings_id_fk" FOREIGN KEY ("service_listing_id") REFERENCES "public"."service_listings"("id") ON DELETE set null ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_service_listing_id_service_listings_id_fk" FOREIGN KEY ("service_listing_id") REFERENCES "public"."service_listings"("id") ON DELETE set null ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_payment_transactions_commission_request_id_commission_requests_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_payment_transactions" LIMIT 1) THEN
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_commission_request_id_commission_requests_id_fk" FOREIGN KEY ("commission_request_id") REFERENCES "public"."commission_requests"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_payment_transactions" ADD CONSTRAINT "creator_payment_transactions_commission_request_id_commission_requests_id_fk" FOREIGN KEY ("commission_request_id") REFERENCES "public"."commission_requests"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_subscription_plans_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_subscription_plans" LIMIT 1) THEN
      ALTER TABLE "creator_subscription_plans" ADD CONSTRAINT "creator_subscription_plans_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_subscription_plans" ADD CONSTRAINT "creator_subscription_plans_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_subscriptions_subscriber_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_subscriptions" LIMIT 1) THEN
      ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_subscriber_id_users_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_subscriber_id_users_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_subscriptions_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_subscriptions" LIMIT 1) THEN
      ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_subscriptions_plan_id_creator_subscription_plans_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_subscriptions" LIMIT 1) THEN
      ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_plan_id_creator_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."creator_subscription_plans"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_plan_id_creator_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."creator_subscription_plans"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_tips_from_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_tips" LIMIT 1) THEN
      ALTER TABLE "creator_tips" ADD CONSTRAINT "creator_tips_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_tips" ADD CONSTRAINT "creator_tips_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_tips_to_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_tips" LIMIT 1) THEN
      ALTER TABLE "creator_tips" ADD CONSTRAINT "creator_tips_to_creator_id_users_id_fk" FOREIGN KEY ("to_creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_tips" ADD CONSTRAINT "creator_tips_to_creator_id_users_id_fk" FOREIGN KEY ("to_creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_tips_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_tips" LIMIT 1) THEN
      ALTER TABLE "creator_tips" ADD CONSTRAINT "creator_tips_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_tips" ADD CONSTRAINT "creator_tips_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'paid_post_access_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "paid_post_access" LIMIT 1) THEN
      ALTER TABLE "paid_post_access" ADD CONSTRAINT "paid_post_access_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "paid_post_access" ADD CONSTRAINT "paid_post_access_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'paid_post_access_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "paid_post_access" LIMIT 1) THEN
      ALTER TABLE "paid_post_access" ADD CONSTRAINT "paid_post_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "paid_post_access" ADD CONSTRAINT "paid_post_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_listings_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "service_listings" LIMIT 1) THEN
      ALTER TABLE "service_listings" ADD CONSTRAINT "service_listings_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "service_listings" ADD CONSTRAINT "service_listings_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'skill_endorsements_from_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "skill_endorsements" LIMIT 1) THEN
      ALTER TABLE "skill_endorsements" ADD CONSTRAINT "skill_endorsements_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "skill_endorsements" ADD CONSTRAINT "skill_endorsements_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'skill_endorsements_to_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "skill_endorsements" LIMIT 1) THEN
      ALTER TABLE "skill_endorsements" ADD CONSTRAINT "skill_endorsements_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "skill_endorsements" ADD CONSTRAINT "skill_endorsements_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_similarity_creator_a_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_similarity" LIMIT 1) THEN
      ALTER TABLE "creator_similarity" ADD CONSTRAINT "creator_similarity_creator_a_id_users_id_fk" FOREIGN KEY ("creator_a_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_similarity" ADD CONSTRAINT "creator_similarity_creator_a_id_users_id_fk" FOREIGN KEY ("creator_a_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'creator_similarity_creator_b_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "creator_similarity" LIMIT 1) THEN
      ALTER TABLE "creator_similarity" ADD CONSTRAINT "creator_similarity_creator_b_id_users_id_fk" FOREIGN KEY ("creator_b_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "creator_similarity" ADD CONSTRAINT "creator_similarity_creator_b_id_users_id_fk" FOREIGN KEY ("creator_b_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_creator_affinity_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_creator_affinity" LIMIT 1) THEN
      ALTER TABLE "user_creator_affinity" ADD CONSTRAINT "user_creator_affinity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_creator_affinity" ADD CONSTRAINT "user_creator_affinity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_creator_affinity_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_creator_affinity" LIMIT 1) THEN
      ALTER TABLE "user_creator_affinity" ADD CONSTRAINT "user_creator_affinity_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_creator_affinity" ADD CONSTRAINT "user_creator_affinity_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_taste_profiles_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_taste_profiles" LIMIT 1) THEN
      ALTER TABLE "user_taste_profiles" ADD CONSTRAINT "user_taste_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_taste_profiles" ADD CONSTRAINT "user_taste_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_topic_affinity_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_topic_affinity" LIMIT 1) THEN
      ALTER TABLE "user_topic_affinity" ADD CONSTRAINT "user_topic_affinity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_topic_affinity" ADD CONSTRAINT "user_topic_affinity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_topic_affinity_topic_id_topics_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "user_topic_affinity" LIMIT 1) THEN
      ALTER TABLE "user_topic_affinity" ADD CONSTRAINT "user_topic_affinity_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "user_topic_affinity" ADD CONSTRAINT "user_topic_affinity_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_entries_author_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "library_entries" LIMIT 1) THEN
      ALTER TABLE "library_entries" ADD CONSTRAINT "library_entries_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "library_entries" ADD CONSTRAINT "library_entries_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_saves_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "library_saves" LIMIT 1) THEN
      ALTER TABLE "library_saves" ADD CONSTRAINT "library_saves_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "library_saves" ADD CONSTRAINT "library_saves_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_saves_entry_id_library_entries_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "library_saves" LIMIT 1) THEN
      ALTER TABLE "library_saves" ADD CONSTRAINT "library_saves_entry_id_library_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."library_entries"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "library_saves" ADD CONSTRAINT "library_saves_entry_id_library_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."library_entries"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chain_entries_chain_id_chains_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "chain_entries" LIMIT 1) THEN
      ALTER TABLE "chain_entries" ADD CONSTRAINT "chain_entries_chain_id_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."chains"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "chain_entries" ADD CONSTRAINT "chain_entries_chain_id_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."chains"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chain_entries_post_id_posts_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "chain_entries" LIMIT 1) THEN
      ALTER TABLE "chain_entries" ADD CONSTRAINT "chain_entries_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "chain_entries" ADD CONSTRAINT "chain_entries_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chain_entries_author_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "chain_entries" LIMIT 1) THEN
      ALTER TABLE "chain_entries" ADD CONSTRAINT "chain_entries_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "chain_entries" ADD CONSTRAINT "chain_entries_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chains_creator_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "chains" LIMIT 1) THEN
      ALTER TABLE "chains" ADD CONSTRAINT "chains_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "chains" ADD CONSTRAINT "chains_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_views_profile_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "profile_views" LIMIT 1) THEN
      ALTER TABLE "profile_views" ADD CONSTRAINT "profile_views_profile_user_id_users_id_fk" FOREIGN KEY ("profile_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "profile_views" ADD CONSTRAINT "profile_views_profile_user_id_users_id_fk" FOREIGN KEY ("profile_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_views_viewer_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "profile_views" LIMIT 1) THEN
      ALTER TABLE "profile_views" ADD CONSTRAINT "profile_views_viewer_user_id_users_id_fk" FOREIGN KEY ("viewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "profile_views" ADD CONSTRAINT "profile_views_viewer_user_id_users_id_fk" FOREIGN KEY ("viewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'muted_users_muter_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "muted_users" LIMIT 1) THEN
      ALTER TABLE "muted_users" ADD CONSTRAINT "muted_users_muter_id_users_id_fk" FOREIGN KEY ("muter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "muted_users" ADD CONSTRAINT "muted_users_muter_id_users_id_fk" FOREIGN KEY ("muter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'muted_users_muted_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "muted_users" LIMIT 1) THEN
      ALTER TABLE "muted_users" ADD CONSTRAINT "muted_users_muted_id_users_id_fk" FOREIGN KEY ("muted_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "muted_users" ADD CONSTRAINT "muted_users_muted_id_users_id_fk" FOREIGN KEY ("muted_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'spam_review_flags_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "spam_review_flags" LIMIT 1) THEN
      ALTER TABLE "spam_review_flags" ADD CONSTRAINT "spam_review_flags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "spam_review_flags" ADD CONSTRAINT "spam_review_flags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'spam_review_flags_reviewed_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "spam_review_flags" LIMIT 1) THEN
      ALTER TABLE "spam_review_flags" ADD CONSTRAINT "spam_review_flags_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "spam_review_flags" ADD CONSTRAINT "spam_review_flags_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coin_ledger_user_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "coin_ledger" LIMIT 1) THEN
      ALTER TABLE "coin_ledger" ADD CONSTRAINT "coin_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "coin_ledger" ADD CONSTRAINT "coin_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coin_ledger_admin_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "coin_ledger" LIMIT 1) THEN
      ALTER TABLE "coin_ledger" ADD CONSTRAINT "coin_ledger_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "coin_ledger" ADD CONSTRAINT "coin_ledger_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ad_campaigns_advertiser_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "ad_campaigns" LIMIT 1) THEN
      ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_advertiser_id_users_id_fk" FOREIGN KEY ("advertiser_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_advertiser_id_users_id_fk" FOREIGN KEY ("advertiser_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ad_campaigns_reviewed_by_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "ad_campaigns" LIMIT 1) THEN
      ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ad_events_campaign_id_ad_campaigns_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "ad_events" LIMIT 1) THEN
      ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_campaign_id_ad_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."ad_campaigns"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_campaign_id_ad_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."ad_campaigns"("id") ON DELETE cascade ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ad_events_viewer_id_users_id_fk') THEN
    IF EXISTS (SELECT 1 FROM "ad_events" LIMIT 1) THEN
      ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action NOT VALID;
    ELSE
      ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
    END IF;
  END IF;
END
$fk$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_follows_follower_id" ON "follows" USING btree ("follower_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_follows_following_id" ON "follows" USING btree ("following_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_follows_unique" ON "follows" USING btree ("follower_id","following_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_revoked_tokens_expires_at" ON "revoked_tokens" USING btree ("expires_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "users_public_id_unique" ON "users" USING btree ("public_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_comment_likes_comment_id" ON "comment_likes" USING btree ("comment_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_comment_likes_user_id" ON "comment_likes" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_comments_post_id" ON "comments" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_comments_author_id" ON "comments" USING btree ("author_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_likes_post_id" ON "likes" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_likes_user_id" ON "likes" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "likes_user_post_unique" ON "likes" USING btree ("post_id","user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_post_shares_post_id" ON "post_shares" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_author_id" ON "posts" USING btree ("author_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_created_at" ON "posts" USING btree ("created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_is_published" ON "posts" USING btree ("is_published");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_is_deleted" ON "posts" USING btree ("is_deleted");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_distribution_limited" ON "posts" USING btree ("distribution_limited");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_type" ON "posts" USING btree ("type");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_group_id" ON "posts" USING btree ("group_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_posts_scheduled_at" ON "posts" USING btree ("scheduled_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "posts_public_id_unique" ON "posts" USING btree ("public_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_reposts_post_id" ON "reposts" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_reposts_user_id" ON "reposts" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "reposts_user_post_unique" ON "reposts" USING btree ("post_id","user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_saved_posts_user_id" ON "saved_posts" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_saved_posts_post_id" ON "saved_posts" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "saved_posts_user_post_unique" ON "saved_posts" USING btree ("user_id","post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "group_activity_logs_group_created_idx" ON "group_activity_logs" USING btree ("group_id","created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "group_bans_group_user_unique" ON "group_bans" USING btree ("group_id","user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "group_invites_code_unique" ON "group_invites" USING btree ("invite_code");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "group_invites_group_status_idx" ON "group_invites" USING btree ("group_id","status");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "group_join_requests_group_user_unique" ON "group_join_requests" USING btree ("group_id","user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "group_members_group_user_unique" ON "group_members" USING btree ("group_id","user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "group_members_group_status_idx" ON "group_members" USING btree ("group_id","status");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "group_post_details_post_unique" ON "group_post_details" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "group_post_details_group_created_idx" ON "group_post_details" USING btree ("group_id","created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "groups_slug_unique" ON "groups" USING btree ("slug");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "groups_public_id_unique" ON "groups" USING btree ("public_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "opportunity_applications_job_applicant_unique" ON "opportunity_applications" USING btree ("job_id","applicant_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_notifications_user_id" ON "notifications" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_notifications_is_read" ON "notifications" USING btree ("is_read");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_notifications_created_at" ON "notifications" USING btree ("created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_notifications_user_unread_created" ON "notifications" USING btree ("user_id","is_read","created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_birthday_notifications_user_year" ON "notifications" USING btree ("user_id","digest_group") WHERE "notifications"."type" = 'birthday';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "collaboration_rooms_request_unique" ON "collaboration_rooms" USING btree ("request_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "collaboration_rooms_opportunity_application_unique" ON "collaboration_rooms" USING btree ("opportunity_application_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "collaboration_rooms_public_id_unique" ON "collaboration_rooms" USING btree ("public_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_endpoint_unique" ON "push_subscriptions" USING btree ("endpoint");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "achievements_key_unique" ON "achievements" USING btree ("key");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "user_achievements_user_achievement_unique" ON "user_achievements" USING btree ("user_id","achievement_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "writing_activity_user_post_date_unique" ON "writing_activity" USING btree ("user_id","post_id","write_date");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "series_follows_series_follower_unique" ON "series_follows" USING btree ("series_id","follower_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "reading_progress_user_post_idx" ON "reading_progress" USING btree ("user_id","post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "poll_votes_unique_idx" ON "poll_votes" USING btree ("poll_id","user_id","option_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "post_fingerprints_shingle_idx" ON "post_fingerprints" USING btree ("shingle");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "post_fingerprints_post_idx" ON "post_fingerprints" USING btree ("post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "reading_activity_user_date_idx" ON "reading_activity" USING btree ("user_id","read_date");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "reading_streaks_user_idx" ON "reading_streaks" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "invite_codes_one_active_reusable_per_user" ON "invite_codes" USING btree ("created_by") WHERE "invite_codes"."expires_at" IS NULL AND "invite_codes"."is_active" = true;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_login_email_challenges_user_expiry" ON "login_email_challenges" USING btree ("user_id","expires_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "boost_requests_flw_tx_ref_unique" ON "boost_requests" USING btree ("flw_tx_ref");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_commissions_to_creator" ON "commission_requests" USING btree ("to_creator_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_commissions_from_user" ON "commission_requests" USING btree ("from_user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_commissions_status" ON "commission_requests" USING btree ("status");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_availability_user" ON "creator_availability" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_availability_status" ON "creator_availability" USING btree ("status");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_creator_payment_buyer" ON "creator_payment_transactions" USING btree ("buyer_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_creator_payment_creator" ON "creator_payment_transactions" USING btree ("creator_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_creator_payment_status" ON "creator_payment_transactions" USING btree ("status");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "creator_sub_unique" ON "creator_subscriptions" USING btree ("subscriber_id","creator_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "paid_post_access_unique" ON "paid_post_access" USING btree ("post_id","user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_service_listings_creator_id" ON "service_listings" USING btree ("creator_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_service_listings_active" ON "service_listings" USING btree ("is_active");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "skill_endorsement_unique" ON "skill_endorsements" USING btree ("from_user_id","to_user_id","skill");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_endorsements_to_user" ON "skill_endorsements" USING btree ("to_user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_endorsements_to_user_skill" ON "skill_endorsements" USING btree ("to_user_id","skill");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_endorsements_from_user" ON "skill_endorsements" USING btree ("from_user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "creator_similarity_unique" ON "creator_similarity" USING btree ("creator_a_id","creator_b_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "user_creator_affinity_unique" ON "user_creator_affinity" USING btree ("user_id","creator_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "user_topic_affinity_unique" ON "user_topic_affinity" USING btree ("user_id","topic_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_user_topic_affinity_user" ON "user_topic_affinity" USING btree ("user_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_user_topic_affinity_score" ON "user_topic_affinity" USING btree ("affinity_score");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_library_author" ON "library_entries" USING btree ("author_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_library_category" ON "library_entries" USING btree ("category");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_library_public" ON "library_entries" USING btree ("is_public");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_library_featured" ON "library_entries" USING btree ("is_featured");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_library_slug" ON "library_entries" USING btree ("slug");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "idx_library_saves_unique" ON "library_saves" USING btree ("user_id","entry_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "chain_entries_chain_post_idx" ON "chain_entries" USING btree ("chain_id","post_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_chain_entries_chain_id" ON "chain_entries" USING btree ("chain_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_chain_entries_author_id" ON "chain_entries" USING btree ("author_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_chains_creator_id" ON "chains" USING btree ("creator_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_chains_is_public" ON "chains" USING btree ("is_public");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_chains_is_complete" ON "chains" USING btree ("is_complete");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "spam_review_flags_user_rule_unique" ON "spam_review_flags" USING btree ("user_id","rule_key");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "spam_review_flags_status_created_idx" ON "spam_review_flags" USING btree ("status","created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "coin_ledger_user_created_at_idx" ON "coin_ledger" USING btree ("user_id","created_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "coin_ledger_admin_id_idx" ON "coin_ledger" USING btree ("admin_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_advertiser" ON "ad_campaigns" USING btree ("advertiser_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_delivery" ON "ad_campaigns" USING btree ("status","ends_at");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "ad_campaigns_flw_tx_ref_unique" ON "ad_campaigns" USING btree ("flw_tx_ref");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "ad_campaigns_stripe_session_unique" ON "ad_campaigns" USING btree ("stripe_session_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "ad_events_dedupe_unique" ON "ad_events" USING btree ("campaign_id","viewer_id","type","dedupe_key");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
DO $idx$
BEGIN
  CREATE INDEX IF NOT EXISTS "idx_ad_events_campaign" ON "ad_events" USING btree ("campaign_id");
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Skipped index (existing data conflicts): %', SQLERRM;
END
$idx$;
--> statement-breakpoint
-- Manual addition: 0050 made notifications.actor_id nullable for system
-- notifications. ADD COLUMN above cannot change nullability of a pre-existing
-- column, and a push-built database baselined past 0050 (see
-- scripts/migrate.mjs) must still get this. Idempotent.
DO $actor$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'notifications'
      AND column_name = 'actor_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE "notifications" ALTER COLUMN "actor_id" DROP NOT NULL;
  END IF;
END
$actor$;
--> statement-breakpoint
-- AI-network plugin state (previously created only by the plugin at runtime,
-- so it existed in no migration). version = optimistic-concurrency guard.
CREATE TABLE IF NOT EXISTS "ai_network_state" (
  "id" integer PRIMARY KEY,
  "data" text NOT NULL,
  "version" bigint NOT NULL DEFAULT 0,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "ai_network_state" ADD COLUMN IF NOT EXISTS "version" bigint NOT NULL DEFAULT 0;
