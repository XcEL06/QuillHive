/**
 * Pure migration planning (no DB access) so the deploy behaviour for every
 * database state is unit-testable.
 *
 * Emmanuel's production database was built with `drizzle-kit push` and later
 * migrations were applied by hand in a SQL editor (all except the large
 * 0054), so it has the schema but its drizzle.__drizzle_migrations records
 * lag far behind it. The 2027-01-01 deploy proved the records are not
 * empty: they stop at 0001 while the schema already contains 0002's
 * messages.delivered_at and everything through at least 0046. Baselining
 * only when there are zero records therefore replayed 0002 and crashed on
 * "column delivered_at already exists".
 *
 * His instruction (2026-12-27): automatic migration SQL must start from
 * 0047. So whenever schema probes prove the database already has the
 * 0046-era schema — regardless of how few migration records exist — the
 * missing records through 0046 are baseline-recorded (not executed; push
 * already created that schema) and 0047 onward actually executes. Every
 * migration from 0047 on is idempotent (enforced by
 * check-migration-coverage.mjs), so re-executing the ones he already ran
 * by hand is a safe no-op, 0054 runs for the first time, and drizzle
 * records each one exactly once. Later deploys apply only newer entries.
 *
 * A genuinely partial database (records at 0001 and no later schema) has
 * none of the markers, so nothing is skipped: the migrator replays from
 * 0002 normally. A database with some markers but not enough to prove the
 * 0046-era schema is inconsistent — replaying would crash on the first
 * already-applied column and baselining could skip needed migrations —
 * so planning fails safe with a clear error instead of guessing.
 */
export const BASELINE_THROUGH = "0046_referral_coin_rewards";
export const FIRST_AUTO_MIGRATION = "0047_remove_creator_mode";

/**
 * Schema objects introduced by migrations at or before 0046, probed in
 * information_schema by migrate.mjs. `late` markers come from 0042-0045,
 * so their presence proves the schema is 0046-era, not merely post-0002.
 * Baselining requires several markers including at least one late one.
 */
export const SCHEMA_MARKERS = [
  { table: "messages", column: "delivered_at", introducedBy: "0002_message_receipts", late: false },
  { table: "messages", column: "seen_at", introducedBy: "0002_message_receipts", late: false },
  { table: "posts", column: "is_archived", introducedBy: "0042_post_archiving", late: true },
  { table: "posts", column: "archive_type", introducedBy: "0042_post_archiving", late: true },
  { table: "jobs", column: "fee_details", introducedBy: "0043_job_fee_details", late: true },
  { table: "users", column: "banned_until", introducedBy: "0045_temporary_account_restrictions", late: true },
  { table: "users", column: "ban_reason", introducedBy: "0045_temporary_account_restrictions", late: true },
];
export const MIN_MARKERS_TO_BASELINE = 3;

/**
 * @param {{hasAppSchema: boolean, appliedCount: number,
 *          lastAppliedWhen: number|null,
 *          markersFound?: string[],
 *          journal: {entries: Array<{tag: string, when: number}>}}} input
 *   markersFound = "table.column" names from SCHEMA_MARKERS present in DB.
 * @returns {{baseline: string[], run: string[], reason: string}}
 *   baseline = tags to record as applied without executing (only ones not
 *   already recorded); run = tags the drizzle migrator will execute (its
 *   rule: journal `when` greater than the last recorded `created_at`).
 */
export function planMigrations({ hasAppSchema, appliedCount, lastAppliedWhen, markersFound = [], journal }) {
  const entries = journal.entries;
  const baselineEntry = entries.find((e) => e.tag === BASELINE_THROUGH);
  const last = lastAppliedWhen ?? 0;
  const recordsLagBaseline = last < baselineEntry.when;

  if (!hasAppSchema && appliedCount === 0) {
    return { baseline: [], run: entries.map((e) => e.tag), reason: "fresh database: execute all migrations" };
  }

  if (hasAppSchema && recordsLagBaseline) {
    const found = SCHEMA_MARKERS.filter((m) => markersFound.includes(`${m.table}.${m.column}`));
    const lateFound = found.filter((m) => m.late);
    if (found.length >= MIN_MARKERS_TO_BASELINE && lateFound.length >= 1) {
      // Record only the missing entries through 0046; existing records
      // (production stops at 0001) stay untouched, nothing is duplicated.
      const baseline = entries
        .filter((e) => e.tag <= BASELINE_THROUGH && e.when > last)
        .map((e) => e.tag);
      const run = entries.filter((e) => e.tag > BASELINE_THROUGH).map((e) => e.tag);
      return {
        baseline,
        run,
        reason:
          `existing 0046-era schema proven by ${found.length}/${SCHEMA_MARKERS.length} markers ` +
          `(${found.map((m) => `${m.table}.${m.column}`).join(", ")}) but migration records ` +
          `lag behind (last recorded ${appliedCount === 0 ? "none" : `created_at=${last}`}): ` +
          `baseline-record missing entries through ${BASELINE_THROUGH}, execute from ${FIRST_AUTO_MIGRATION}`,
      };
    }
    if (found.length > 0 || appliedCount === 0) {
      // Some later schema exists (or an app schema with no records at all)
      // but not enough to prove 0046: replaying would crash on an
      // already-applied migration, baselining could skip needed ones.
      throw new Error(
        "Migration state is inconsistent and cannot be planned safely: " +
          `app schema present, ${appliedCount} migration record(s) (last created_at=${lastAppliedWhen}), ` +
          `but only ${found.length}/${SCHEMA_MARKERS.length} 0046-era schema markers found ` +
          `(${found.map((m) => `${m.table}.${m.column}`).join(", ") || "none"}; ` +
          `need >= ${MIN_MARKERS_TO_BASELINE} including a late marker from 0042-0045). ` +
          "Refusing to replay already-applied migrations or baseline-skip unproven ones. " +
          "Check whether this database is a partial restore; no data was changed.",
      );
    }
    // No markers at all: genuinely at the recorded point (e.g. records
    // through 0001, schema to match). Fall through to normal replay.
  }

  return {
    baseline: [],
    run: entries.filter((e) => e.when > last).map((e) => e.tag),
    reason: "migration records present: execute only entries newer than the last recorded migration",
  };
}
