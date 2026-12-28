-- 0078: Indexed full-text search for posts. Additive + idempotent; no data
-- deleted. Measured locally (2,000 seeded posts, PGlite): /api/search
-- computed to_tsvector over full post content twice per row per query
-- (WHERE + ts_rank) with no index — p50 11.2s at concurrency 10 while
-- /api/feed on the same database was p50 25ms.
--
-- A STORED generated column keeps the weighted vector (title A, excerpt B,
-- content C — same weights the search service ranked with) maintained by
-- Postgres itself on every insert/update, and the GIN index makes the
-- @@ match an index scan instead of a full-table tsvector computation.
-- Storage cost is roughly the lexeme set per post; acceptable against the
-- Neon free tier at current scale, and it replaces repeated compute burn
-- on every search.
ALTER TABLE posts
  ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(excerpt, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(content, '')), 'C')
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_posts_search_vector
  ON posts USING GIN (search_vector);
