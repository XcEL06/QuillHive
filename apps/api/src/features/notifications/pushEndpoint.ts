// Web Push endpoint validation.
//
// A push subscription endpoint is a URL this server later POSTs to
// (web-push), so accepting an arbitrary user-supplied endpoint is SSRF:
// https://169.254.169.254/…, https://internal-host/… etc. Real browser
// push services are a small known set, so endpoints are allowlisted by
// host. Self-hosted distributors (e.g. a UnifiedPush/ntfy instance) can
// be added by the operator via PUSH_ENDPOINT_ALLOWED_HOSTS (comma-
// separated exact hostnames), never by the subscribing user.

const ALLOWED_PUSH_HOSTS: ReadonlySet<string> = new Set([
  "fcm.googleapis.com", // Chrome / Chromium / Opera / Samsung Internet
  "updates.push.services.mozilla.com", // Firefox
  "push.services.mozilla.com",
  "web.push.apple.com", // Safari
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".push.services.mozilla.com",
  ".notify.windows.com", // Edge / WNS
  ".wns.windows.com",
];

function operatorAllowedHosts(env: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    (env.PUSH_ENDPOINT_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
      .filter(Boolean),
  );
}

export function isAllowedPushEndpoint(
  endpoint: unknown,
  env: NodeJS.ProcessEnv = process.env,
): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 2048) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  // A real subscription endpoint carries an unguessable token in its
  // path (or query, for WNS); a bare origin is not a subscription.
  if (url.pathname.length <= 1 && !url.search) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (ALLOWED_PUSH_HOSTS.has(host)) return true;
  if (ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  return operatorAllowedHosts(env).has(host);
}

/** Base64url key material of the right shape (p256dh: 65-byte point, auth: 16 bytes). */
export function isValidPushKeys(keys: { p256dh?: unknown; auth?: unknown }): boolean {
  const decode = (value: unknown): Buffer | null => {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
    try {
      return Buffer.from(value, "base64url");
    } catch {
      return null;
    }
  };
  const p256dh = decode(keys?.p256dh);
  const auth = decode(keys?.auth);
  return Boolean(
    p256dh && p256dh.length === 65 && p256dh[0] === 0x04 &&
    auth && auth.length >= 16 && auth.length <= 64,
  );
}
