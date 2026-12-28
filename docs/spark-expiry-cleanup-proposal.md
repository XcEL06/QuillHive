# Expired Sparks cleanup — proposal only (nothing enabled)

Status: **proposal**. No deletion is enabled by this document or by the
accompanying code. The hourly `expireOldSparks` job now only counts
expired Sparks and logs the number (`dryRun: true`).

## Current behaviour

- Sparks expire after 24h (`expiresAt`, or `createdAt` for legacy rows).
- Expired Sparks are already invisible on every read path via
  `visiblePostExpiryCondition` / `activeSparkCondition`, and the Spark
  viewer endpoint returns 404 for them. Retention is therefore purely a
  storage/cost decision, not a correctness or privacy one — except that
  the media files behind expired Sparks remain in object storage and
  stay fetchable by anyone holding the URL.
- Previously the hourly job soft-deleted expired rows (`isDeleted=true`).
  Soft-deleted rows still occupy storage, so that freed nothing while
  destroying the option to restore or audit. It is now disabled.

## What a real cleanup would need (per-table sign-off required)

1. **Retention window**: e.g. hard-delete Sparks 30 days after expiry
   (grace period for reports/moderation evidence and accidental-expiry
   disputes). Sparks with a pending report are excluded until resolved.
2. **Preview first**: a count query with the exact predicate, reported
   to Emmanuel, before any delete runs. The dry-run job already logs
   the expired count hourly; extend it to also log the count past the
   proposed retention window and the total attachment bytes.
3. **Delete order**: reuse `deletePostsPermanently` (the same child-row
   order as user-initiated deletion: comments, likes, shares, reposts,
   saves, topics, views, notifications, then the post) in small batches
   (e.g. 500/run) inside a transaction per batch.
4. **Media files**: attachment URLs live in JSON, not foreign keys, so
   orphan-file removal needs a reference-tracking sweep over
   `uploaded_files` (category `spark`) whose URL is no longer referenced
   by any live post, DM, or portfolio item. Deleting the post row alone
   does not free the bytes; deleting files first would break live media.
   Cloudinary/local deletion must happen only after the referencing
   rows are gone, and be idempotent.
5. **Exclusions**: never touch non-Spark posts, account/balance/money
   records, or Sparks under moderation hold. Saved/bookmarked expired
   Sparks already drop out of saved lists via `savedPostCondition`.
6. **Backup**: a database backup (Neon branch) before the first run,
   and the first run limited to a small batch with counts verified
   after.

## Decision needed from Emmanuel

- Retention window (suggested: 30 days after expiry).
- Whether media bytes are purged with the rows (suggested: yes, via the
  reference sweep, or storage keeps growing).
- Sign-off per table touched by `deletePostsPermanently` for Sparks.

Until then: count only, delete nothing.
