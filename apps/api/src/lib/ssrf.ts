import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// SSRF guard for server-side fetches of user-supplied URLs (outbound
// webhooks, link previews). A URL is only fetchable when it is http(s),
// carries no credentials, uses a standard port, and every address its
// hostname resolves to is a public address. Redirects are never followed
// blindly: callers either reject 3xx or re-validate each hop with
// assertPublicHttpUrl before following it.
//
// Residual risk (documented, best effort): DNS rebinding between the
// lookup here and the fetch's own resolution (TOCTOU). Fully closing it
// requires connecting to the validated IP with Host/SNI pinning, which
// fetch() does not expose; the short timeout + no-redirect policy bounds
// the impact.

function isPrivateIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return true;
  }
  const [a, b] = octets as [number, number, number, number];
  return (
    a === 0 || // "this host" / unspecified
    a === 10 || // private
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0) || // 192.0.0.0/24 + TEST-NET-1 is 192.0.2.0/24
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51) || // TEST-NET-2 (198.51.100.0/24)
    (a === 203 && b === 0) || // TEST-NET-3 (203.0.113.0/24)
    (a === 100 && b >= 64 && b <= 127) || // CGNAT shared address space
    a >= 224 // multicast (224/4) + reserved + broadcast
  );
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0] ?? "";
  if (normalized === "::" || normalized === "::1") return true;
  // IPv4-mapped / compatible addresses: check the embedded IPv4 part.
  const mapped = normalized.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped && (normalized.startsWith("::ffff:") || normalized.startsWith("::"))) {
    return isPrivateIpv4(mapped[1]!);
  }
  const firstHextet = parseInt(normalized.split(":")[0] || "0", 16);
  if (Number.isNaN(firstHextet)) return true;
  return (
    (firstHextet & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (firstHextet & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (firstHextet & 0xff00) === 0xff00 || // ff00::/8 multicast
    normalized.startsWith("2001:db8:") // documentation
  );
}

export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPrivateIpv4(address);
  if (version === 6) return isPrivateIpv6(address);
  return true; // Unparseable input is never trusted.
}

export class SsrfBlockedError extends Error {
  constructor(message = "URL is not allowed") {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

type LookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultLookup: LookupFn = (hostname) => lookup(hostname, { all: true });

/**
 * Validate a user-supplied URL for server-side fetching. Throws
 * SsrfBlockedError for anything non-public. `lookupFn` is injectable for
 * tests. Note: literal IP hostnames are checked directly without DNS.
 */
export async function assertPublicHttpUrl(
  rawUrl: string,
  lookupFn: LookupFn = defaultLookup,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfBlockedError("Only http(s) URLs are allowed");
  }
  if (url.username || url.password) {
    throw new SsrfBlockedError("URLs with credentials are not allowed");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new SsrfBlockedError("Only standard http(s) ports are allowed");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!hostname || hostname.toLowerCase() === "localhost" || hostname.toLowerCase().endsWith(".localhost")) {
    throw new SsrfBlockedError("Localhost URLs are not allowed");
  }
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new SsrfBlockedError("Private addresses are not allowed");
    return url;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new SsrfBlockedError("Hostname could not be resolved");
  }
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new SsrfBlockedError("Hostname resolves to a non-public address");
  }
  return url;
}
