// Passkey (WebAuthn) relying-party configuration and diagnostics.
//
// The browser enforces the core rule before our server ever sees a
// credential: the RP ID must be a registrable-domain suffix of the page
// origin. For https://quillhive.pages.dev the RP ID must be
// quillhive.pages.dev (pages.dev is a public suffix, so "pages.dev"
// itself is rejected). For a custom domain such as
// https://app.example.com the RP ID may be app.example.com or
// example.com, and that origin must be in the allowed-origins list.
//
// Previously rpId() preferred the legacy PUBLIC_APP_URL alias and fell
// back to "localhost" with an empty origin list when env was missing in
// production, so registration died in the browser with a raw
// SecurityError and no hint. This module derives one consistent config
// (APP_URL canonical, same production fallback as lib/appUrl) and
// reports human diagnostics for Admin. Origins and hostnames are not
// secret, so they may be shown; no secret values are ever included.

export interface PasskeyConfig {
  rpId: string;
  rpName: string;
  allowedOrigins: string[];
  allowLocalhostOrigin: boolean;
  requireUserVerification: boolean;
  /** "ok" when passkeys can work on every allowed origin. */
  status: "ok" | "warning" | "error";
  /** Blocking problems: passkeys cannot work until these are fixed. */
  problems: string[];
  /** Non-blocking notes an admin should still fix. */
  warnings: string[];
}

const PRODUCTION_FALLBACK_ORIGIN = "https://quillhive.pages.dev";
const DEVELOPMENT_FALLBACK_ORIGIN = "http://localhost:5173";

// Common public suffixes where the suffix itself can never be an RP ID.
// Not a full public-suffix list; the browser remains the final judge.
const PUBLIC_SUFFIXES = new Set([
  "pages.dev",
  "workers.dev",
  "github.io",
  "gitlab.io",
  "vercel.app",
  "netlify.app",
  "onrender.com",
  "herokuapp.com",
  "appspot.com",
  "firebaseapp.com",
  "web.app",
  "r2.dev",
]);

function isLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

/** True when rpId is the hostname itself or a parent domain of it. */
export function rpIdMatchesHostname(rpId: string, hostname: string): boolean {
  const rp = rpId.toLowerCase().replace(/\.$/, "");
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === rp || host.endsWith(`.${rp}`);
}

/**
 * Normalize a PASSKEY_RP_ID value. Admins commonly paste a full URL
 * ("https://quillhive.pages.dev/") or host:port; the browser needs a
 * bare hostname, so accept and correct those forms.
 */
export function normalizeRpId(value: string | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  if (!trimmed) return null;
  let host = trimmed;
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname;
    } catch {
      return null;
    }
  } else {
    host = host.split("/")[0]!.split(":")[0]!;
  }
  host = host.replace(/\.$/, "");
  if (!host || /\s/.test(host)) return null;
  if (isLocalHostname(host)) return host;
  // Bare hostname with at least one dot (or a single-label intranet host
  // is rejected: browsers require a registrable domain outside localhost).
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) {
    return null;
  }
  return host;
}

/**
 * Normalize an origin env value. Accepts full origins, URLs with paths
 * (path dropped), and bare hostnames (https assumed, http for
 * localhost). Returns null for anything unusable.
 */
export function normalizeOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const withScheme = trimmed.includes("://")
    ? trimmed
    : `${isLocalHostname(trimmed.split(/[/:]/)[0]!.toLowerCase()) ? "http" : "https"}://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function passkeyConfig(env: NodeJS.ProcessEnv = process.env): PasskeyConfig {
  const problems: string[] = [];
  const warnings: string[] = [];
  const production = env.NODE_ENV === "production";

  const canonical = normalizeOrigin(env.APP_URL);
  const aliases = [normalizeOrigin(env.PUBLIC_APP_URL), normalizeOrigin(env.FRONTEND_URL)]
    .filter((v): v is string => Boolean(v));
  const extra = (env.PASSKEY_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((v) => normalizeOrigin(v))
    .filter((v): v is string => Boolean(v));

  const origins = new Set<string>();
  if (canonical) origins.add(canonical);
  for (const origin of [...aliases, ...extra]) origins.add(origin);

  if (origins.size === 0) {
    origins.add(production ? PRODUCTION_FALLBACK_ORIGIN : DEVELOPMENT_FALLBACK_ORIGIN);
    warnings.push(
      production
        ? `APP_URL is not set on the API service, so passkeys assume ${PRODUCTION_FALLBACK_ORIGIN}. Set APP_URL to the public web origin (and PASSKEY_ALLOWED_ORIGINS if a custom domain also serves the site), then redeploy.`
        : "APP_URL is not set, so passkeys assume the local development origin. Set APP_URL if the web app runs elsewhere.",
    );
  }
  if (canonical && aliases.some((alias) => alias !== canonical)) {
    warnings.push(
      "PUBLIC_APP_URL or FRONTEND_URL points at a different origin than APP_URL. APP_URL is canonical for passkeys; set the aliases to the same value or delete them.",
    );
  }

  const rawRpId = env.PASSKEY_RP_ID?.trim();
  let rpId = normalizeRpId(rawRpId);
  if (rawRpId && !rpId) {
    problems.push(
      "PASSKEY_RP_ID is not a valid hostname. Set it to the site hostname with no scheme or port, for example quillhive.pages.dev, or delete it so it is derived from APP_URL.",
    );
  }
  if (rawRpId && rpId && rawRpId.toLowerCase() !== rpId) {
    warnings.push(
      `PASSKEY_RP_ID was corrected to ${rpId}. It must be a bare hostname with no scheme, port or path.`,
    );
  }
  if (!rpId) {
    const basis = canonical ?? [...origins][0]!;
    rpId = new URL(basis).hostname;
  }

  if (PUBLIC_SUFFIXES.has(rpId)) {
    problems.push(
      `PASSKEY_RP_ID (${rpId}) is a public suffix, so browsers reject it. Use the full site hostname instead, for example quillhive.pages.dev.`,
    );
  }
  if (production && isLocalHostname(rpId)) {
    problems.push(
      "The passkey domain resolved to localhost in production, so passkeys cannot work on the live site. Set APP_URL to the public web origin or PASSKEY_RP_ID to the site hostname, then redeploy.",
    );
  }

  const allowedOrigins = [...origins];
  const usable = allowedOrigins.filter((origin) => {
    const url = new URL(origin);
    if (url.protocol !== "https:" && !isLocalHostname(url.hostname)) return false;
    return rpIdMatchesHostname(rpId!, url.hostname);
  });
  for (const origin of allowedOrigins) {
    const url = new URL(origin);
    if (url.protocol !== "https:" && !isLocalHostname(url.hostname)) {
      problems.push(
        `Passkeys need HTTPS, but ${origin} is plain HTTP. Point APP_URL at the HTTPS origin.`,
      );
    } else if (!rpIdMatchesHostname(rpId, url.hostname)) {
      const line =
        `Passkeys cannot work on ${origin} because the passkey domain is ${rpId}, ` +
        `which is not that site's domain or a parent of it. Set PASSKEY_RP_ID to ${url.hostname} ` +
        `or a parent domain of it (existing passkeys are tied to ${rpId} and would need re-adding), ` +
        "or remove that origin.";
      if (origin === canonical) problems.push(line);
      else warnings.push(line);
    }
  }
  if (usable.length === 0 && problems.length === 0) {
    problems.push(
      `No allowed origin matches the passkey domain ${rpId}, so browsers will refuse passkey registration and sign-in. Check APP_URL, PASSKEY_RP_ID and PASSKEY_ALLOWED_ORIGINS.`,
    );
  }

  return {
    rpId,
    rpName: env.BRAND_NAME?.trim() || "QuillHive",
    allowedOrigins,
    // Exact development only: a staging or unset NODE_ENV must not
    // accept localhost WebAuthn origins.
    allowLocalhostOrigin: env.NODE_ENV === "development",
    requireUserVerification: env.PASSKEY_REQUIRE_USER_VERIFICATION === "1",
    status: problems.length > 0 ? "error" : warnings.length > 0 ? "warning" : "ok",
    problems,
    warnings,
  };
}

/**
 * Check the browser Origin of an options request against the config.
 * Returns a human problem line when this origin can never complete a
 * passkey ceremony, so the UI can explain instead of surfacing the
 * browser's raw SecurityError. A missing Origin header is not a
 * problem (non-browser clients); the signed clientDataJSON origin is
 * still verified at register/authenticate time.
 */
export function passkeyOriginProblem(
  config: PasskeyConfig,
  requestOrigin: string | undefined,
): string | null {
  if (!requestOrigin) return null;
  const origin = normalizeOrigin(requestOrigin);
  if (!origin) return null;
  const url = new URL(origin);
  if (config.allowLocalhostOrigin && isLocalHostname(url.hostname)) return null;
  if (config.allowedOrigins.includes(origin) && rpIdMatchesHostname(config.rpId, url.hostname)) {
    return null;
  }
  if (!rpIdMatchesHostname(config.rpId, url.hostname)) {
    return (
      `Passkeys are set up for ${config.rpId}, so they cannot be used on ${url.hostname}. ` +
      "An admin needs to set APP_URL (and PASSKEY_RP_ID if used) to this site's domain on the API service, then redeploy."
    );
  }
  return (
    `This site address (${origin}) is not in the passkey allowlist. ` +
    "An admin needs to add it to PASSKEY_ALLOWED_ORIGINS on the API service (comma separated), then redeploy."
  );
}
