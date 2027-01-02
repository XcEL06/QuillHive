/**
 * Verified-TLS resolution for Postgres connections (app pool + migrator).
 *
 * Why not just pass `ssl: { rejectUnauthorized: true }` next to the
 * connection string? node-postgres merges the parsed connection string
 * OVER the explicit config, and pg-connection-string turns
 * `sslmode=require` into `ssl: {}`, silently discarding the explicit
 * setting. The previous code passed `rejectUnauthorized: false`, which
 * applied exactly when the URL had no sslmode (e.g. a bare Neon URL):
 * encrypted but unauthenticated, i.e. MITM-able.
 *
 * So: strip sslmode/ssl/uselibpqcompat from the URL we hand to pg and
 * return the ssl config explicitly, always verified:
 *
 *   sslmode=disable                    -> no TLS (explicit opt-out,
 *                                         for local/private-network DBs)
 *   sslmode=allow|prefer|require|
 *     verify-ca|verify-full|no-verify  -> TLS, certificate verified
 *                                         (no-verify is upgraded: an
 *                                         unverified mode is never
 *                                         honoured silently)
 *   (absent) + local host              -> no TLS (local dev)
 *   (absent) + any other host          -> TLS, certificate verified
 *                                         (covers Neon with or without
 *                                         sslmode, pgbouncer poolers,
 *                                         and remote hosts generally)
 *   anything else                      -> throw, naming no URL/secret
 *
 * Neon serves publicly-trusted certificates, so verification works
 * with the system CA bundle and needs no extra configuration. For a
 * private-CA database set DATABASE_SSL_CA to the CA certificate PEM
 * (literal \n escapes are accepted, for dashboard env editors).
 */

const VERIFIED_MODES = new Set([
  "allow",
  "prefer",
  "require",
  "verify-ca",
  "verify-full",
  "no-verify",
]);

function isLocalHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  );
}

/**
 * @param {string} connectionString DATABASE_URL (may be empty)
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ connectionString: string, ssl: false | { rejectUnauthorized: true, ca?: string } | undefined }}
 *   `ssl: undefined` means "no explicit config" (empty URL / local
 *   defaults); callers spread it only when defined.
 */
export function resolveDatabaseConnection(connectionString, env = process.env) {
  if (!connectionString) return { connectionString, ssl: undefined };

  let url;
  try {
    url = new URL(connectionString);
  } catch {
    // Not a URL we can reason about (e.g. libpq keyword form). Fail
    // closed rather than guessing at its TLS posture.
    throw new Error(
      "DATABASE_URL must be a postgres:// URL so its TLS mode can be verified.",
    );
  }

  const sslmode = url.searchParams.get("sslmode")?.toLowerCase() ?? null;
  const sslParam = url.searchParams.get("ssl")?.toLowerCase() ?? null;
  url.searchParams.delete("sslmode");
  url.searchParams.delete("ssl");
  url.searchParams.delete("uselibpqcompat");
  const cleanConnectionString = url.toString();

  let useTls;
  if (sslmode === "disable" || sslParam === "false") {
    useTls = false;
  } else if (sslmode !== null) {
    if (!VERIFIED_MODES.has(sslmode)) {
      throw new Error(
        `Unsupported DATABASE_URL sslmode "${sslmode}". Use sslmode=verify-full, or sslmode=disable for a local database.`,
      );
    }
    useTls = true;
  } else if (sslParam !== null) {
    // ssl=true / ssl=no-verify / ssl=1: TLS requested -> verified TLS.
    useTls = true;
  } else {
    useTls = !isLocalHost(url.hostname);
  }

  if (!useTls) return { connectionString: cleanConnectionString, ssl: false };

  const ca = env.DATABASE_SSL_CA?.trim()
    ? env.DATABASE_SSL_CA.replace(/\\n/g, "\n")
    : undefined;
  return {
    connectionString: cleanConnectionString,
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
  };
}
