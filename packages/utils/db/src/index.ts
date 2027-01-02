import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import { resolveDatabaseConnection } from "./databaseSsl.mjs";

const { Pool } = pg;

const dbUrl = process.env.DATABASE_URL ?? "";
// Verified TLS: sslmode is stripped from the URL and the ssl config is
// passed explicitly (see databaseSsl.mjs, pg would otherwise let the
// connection string override it, and the old rejectUnauthorized:false
// left bare Neon URLs unauthenticated). Neon verifies against the
// system CA bundle; DATABASE_SSL_CA covers private-CA databases.
const resolvedDb = resolveDatabaseConnection(dbUrl);

// Pool sized for a single API instance on a free Neon project: enough
// concurrency for request bursts, small enough not to exhaust Neon's
// connection budget (use Neon's pooled "-pooler" connection string in
// production; see DEPLOY.md). DB_POOL_MAX overrides when scaling out.
// statement_timeout/query_timeout stop one runaway query holding a
// connection (and Neon compute) forever; 30s is far above normal queries.
const poolMax = Number(process.env.DB_POOL_MAX ?? 5);
export const pool = new Pool({
  ...(dbUrl ? { connectionString: resolvedDb.connectionString } : {}),
  ...(resolvedDb.ssl !== undefined ? { ssl: resolvedDb.ssl } : {}),
  max: Number.isFinite(poolMax) && poolMax > 0 ? Math.min(poolMax, 20) : 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  query_timeout: 30_000,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 60_000,
});

export const db = drizzle(pool, { schema });

/** Verify the database is reachable. Returns true on success, false on failure. */
export async function testConnection(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

/**
 * Boot-time reachability with backoff. Neon free compute can take a few
 * seconds to wake from scale-to-zero, and hosts restart containers during
 * deploys; one failed ping must not kill an otherwise healthy boot.
 * Bounded (default ~30s total) so a genuinely wrong DATABASE_URL still
 * fails the deploy loudly instead of hanging forever.
 */
export async function testConnectionWithRetry(
  attempts = 6,
  delayMs = 2_000,
  ping: () => Promise<boolean> = testConnection,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<boolean> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (await ping()) return true;
    if (attempt < attempts) await sleep(delayMs * attempt);
  }
  return false;
}

export * from "./schema";
export { resolveDatabaseConnection } from "./databaseSsl.mjs";
