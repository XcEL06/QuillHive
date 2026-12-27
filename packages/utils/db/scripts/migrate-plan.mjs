/**
 * Pure migration planning (no DB access) so the deploy behaviour for every
 * database state is unit-testable.
 *
 * Emmanuel's production database was built with `drizzle-kit push` and later
 * migrations were applied by hand in a SQL editor (all except the large
 * 0054), so it has the schema but no drizzle.__drizzle_migrations records.
 * His instruction (2026-12-27): automatic migration SQL must start from
 * 0047. So an existing-schema database with no migration records is
 * baselined through 0046 (recorded, not executed — push already created
 * that schema) and 0047 onward actually executes. Every migration from
 * 0047 on is idempotent (enforced by check-migration-coverage.mjs), so
 * re-executing the ones he already ran by hand is a safe no-op, 0054 runs
 * for the first time, and drizzle records each one exactly once.
 */
export const BASELINE_THROUGH = "0046_referral_coin_rewards";
export const FIRST_AUTO_MIGRATION = "0047_remove_creator_mode";

/**
 * @param {{hasAppSchema: boolean, appliedCount: number,
 *          lastAppliedWhen: number|null,
 *          journal: {entries: Array<{tag: string, when: number}>}}} input
 * @returns {{baseline: string[], run: string[], reason: string}}
 *   baseline = tags to record as applied without executing;
 *   run = tags the drizzle migrator will execute (its rule: journal
 *   `when` greater than the last recorded `created_at`).
 */
export function planMigrations({ hasAppSchema, appliedCount, lastAppliedWhen, journal }) {
  const entries = journal.entries;
  if (hasAppSchema && appliedCount === 0) {
    const baseline = entries.filter((e) => e.tag <= BASELINE_THROUGH).map((e) => e.tag);
    const run = entries.filter((e) => e.tag > BASELINE_THROUGH).map((e) => e.tag);
    return {
      baseline,
      run,
      reason:
        "existing schema with no migration records (push-built / hand-applied): " +
        `baseline through ${BASELINE_THROUGH}, execute from ${FIRST_AUTO_MIGRATION}`,
    };
  }
  if (!hasAppSchema && appliedCount === 0) {
    return { baseline: [], run: entries.map((e) => e.tag), reason: "fresh database: execute all migrations" };
  }
  const last = lastAppliedWhen ?? 0;
  return {
    baseline: [],
    run: entries.filter((e) => e.when > last).map((e) => e.tag),
    reason: "migration records present: execute only entries newer than the last recorded migration",
  };
}
