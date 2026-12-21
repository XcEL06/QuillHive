/**
 * Canonical public app origin.
 *
 * APP_URL is the one canonical env var. PUBLIC_APP_URL and FRONTEND_URL
 * are legacy aliases kept as fallbacks so existing deployments keep
 * working; if set, they must equal APP_URL. In production the fallback
 * is the real site origin — never localhost, which previously leaked
 * into canonical/OG/sitemap/email links when env was missing.
 */
export function appUrl(): string {
  const configured =
    process.env.APP_URL || process.env.PUBLIC_APP_URL || process.env.FRONTEND_URL;
  if (configured) return configured.replace(/\/+$/, "");
  return process.env.NODE_ENV === "production"
    ? "https://quillhive.pages.dev"
    : "http://localhost:5173";
}

/** All configured app origins (canonical + aliases), for allowlists. */
export function configuredAppOrigins(): string[] {
  return [process.env.APP_URL, process.env.PUBLIC_APP_URL, process.env.FRONTEND_URL]
    .filter((v): v is string => Boolean(v))
    .map((v) => v.replace(/\/+$/, ""));
}
