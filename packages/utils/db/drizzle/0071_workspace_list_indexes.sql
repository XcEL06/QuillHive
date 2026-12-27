-- 0071: Workspace list indexes (Part B). Additive + idempotent only;
-- no data touched, nothing dropped. Supports SQL filtering/pagination
-- for opportunities (jobs), applications, talent and services lists.
-- NOTE for coordinator: journal entry intentionally not added here
-- (owned by the notifications/retention batch).

-- Public opportunities list: published/active/approved, newest first.
CREATE INDEX IF NOT EXISTS idx_jobs_public_created
  ON jobs (created_at DESC, id DESC)
  WHERE is_active = true AND is_approved = true AND moderation_status = 'published';
-- Owner management list (scope=mine) + author joins.
CREATE INDEX IF NOT EXISTS idx_jobs_author_created
  ON jobs (author_id, created_at DESC, id DESC);
-- Type/category filtered lists.
CREATE INDEX IF NOT EXISTS idx_jobs_type_category_created
  ON jobs (type, category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_expires_at ON jobs (expires_at);

-- Applications inbox: applicant view, owner-per-job view, status filter.
CREATE INDEX IF NOT EXISTS idx_opportunity_applications_applicant_created
  ON opportunity_applications (applicant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_opportunity_applications_job_status_created
  ON opportunity_applications (job_id, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_opportunity_applications_status_created
  ON opportunity_applications (status, created_at DESC);

-- Talent list: public + available/open, recently updated first.
CREATE INDEX IF NOT EXISTS idx_creator_availability_public_status_updated
  ON creator_availability (is_public, status, updated_at DESC);

-- Services list: active by category / inquiry rank; owner list.
CREATE INDEX IF NOT EXISTS idx_service_listings_active_category_inquiry
  ON service_listings (is_active, category, inquiry_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_listings_creator_created
  ON service_listings (creator_id, created_at DESC, id DESC);

-- Commissions inbox pagination (received/sent, newest first).
CREATE INDEX IF NOT EXISTS idx_commissions_to_creator_created
  ON commission_requests (to_creator_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_commissions_from_user_created
  ON commission_requests (from_user_id, created_at DESC, id DESC);
