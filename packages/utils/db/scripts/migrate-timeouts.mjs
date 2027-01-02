// Bounded waits for the deploy migrator. The 2027-01-01 hang: the old
// migrator blocked forever on pool.connect / pg_advisory_lock with no
// timeout and no log line, so Render's port scan timed out silently.
// Every wait here is finite and logged; a stuck deploy now fails fast
// with a named stage instead of hanging.
export function parseTimeoutMs(value, fallback, { min = 1000, max = 900000 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function migrateTimeouts(env = process.env) {
  return {
    // TCP + auth handshake to Neon.
    connectMs: parseTimeoutMs(env.MIGRATE_CONNECT_TIMEOUT_MS, 15000),
    // How long to wait for another migrator holding the advisory lock.
    advisoryWaitMs: parseTimeoutMs(env.MIGRATE_ADVISORY_WAIT_MS, 60000),
    // Postgres lock_timeout: waiting on a table/row lock held by the
    // still-running old instance.
    lockMs: parseTimeoutMs(env.MIGRATE_LOCK_TIMEOUT_MS, 30000),
    // Postgres statement_timeout per statement. Generous: 0054 is large.
    statementMs: parseTimeoutMs(env.MIGRATE_STATEMENT_TIMEOUT_MS, 300000),
  };
}

export async function acquireAdvisoryLock(client, { waitMs, retryMs = 2000, log = console.log, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const deadline = now() + waitMs;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const { rows } = await client.query(
      "SELECT pg_try_advisory_lock(hashtext('quillhive_db_migrate')) AS locked",
    );
    if (rows[0].locked) return attempt;
    if (now() >= deadline) {
      throw new Error(
        `Timed out after ${waitMs}ms waiting for the migration advisory lock. ` +
          "Another migrator (or a stuck previous deploy) holds it. " +
          "Check for a hung deploy instance, then redeploy.",
      );
    }
    log(`[migrate] advisory lock held by another migrator, retrying (attempt ${attempt})...`);
    await sleep(retryMs);
  }
}
