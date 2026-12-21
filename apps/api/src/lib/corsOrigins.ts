// Shared CORS origin policy for the HTTP API and Socket.IO.
//
// Previously every *.quillhive.pages.dev preview subdomain was trusted
// with credentials, so any preview deployment (including ones built from
// unreviewed branches) could make credentialed requests as a signed-in
// user. Now only the configured app origins and the production Pages
// origin are trusted; extra origins must be listed explicitly in
// CORS_ALLOWED_ORIGINS (comma-separated exact origins).

function configuredOrigins(): Set<string> {
  const origins = new Set<string>(["https://quillhive.pages.dev"]);
  for (const value of [
    process.env.APP_URL,
    process.env.PUBLIC_APP_URL,
    process.env.FRONTEND_URL,
  ]) {
    if (!value) continue;
    try {
      origins.add(new URL(value).origin);
    } catch {
      // Ignore malformed env values rather than trusting them verbatim.
    }
  }
  for (const value of (process.env.CORS_ALLOWED_ORIGINS ?? "").split(",")) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed entries.
    }
  }
  return origins;
}

export function isAllowedOrigin(origin: string | undefined | null): boolean {
  if (!origin) return true; // Non-browser clients send no Origin header.
  if (configuredOrigins().has(origin)) return true;
  if (process.env.NODE_ENV !== "production") {
    return (
      /^https?:\/\/[^/]*\.replit\.dev$/.test(origin) ||
      /^https?:\/\/[^/]*\.repl\.co$/.test(origin) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    );
  }
  return false;
}
