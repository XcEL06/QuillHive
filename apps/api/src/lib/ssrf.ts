import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// SSRF guard for server-side fetches of user-supplied URLs (outbound
// webhooks, link previews). A URL is only fetchable when it is http(s),
// carries no credentials, uses a standard port, and every address its
// hostname resolves to is a public address. Redirects are never followed
// blindly: fetchPublicHttpUrl re-validates every hop (or, with
// maxRedirects: 0, refuses to follow at all).
//
// Residual risk (documented, best effort): DNS rebinding between the
// lookup here and the fetch's own resolution (TOCTOU). Fully closing it
// requires connecting to the validated IP with Host/SNI pinning, which
// fetch() does not expose; the short timeout + redirect policy bounds
// the impact.

function isPrivateIpv4Octets(octets: readonly number[]): boolean {
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return true;
  }
  const [a, b, c] = octets as [number, number, number, number];
  return (
    a === 0 || // "this host" / unspecified 0.0.0.0/8
    a === 10 || // private
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF special registry
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1 192.0.2.0/24
    (a === 192 && b === 88 && c === 99) || // deprecated 6to4 relay anycast
    (a === 198 && (b === 18 || b === 19)) || // benchmarking 198.18.0.0/15
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2 198.51.100.0/24
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3 203.0.113.0/24
    (a === 100 && b >= 64 && b <= 127) || // CGNAT shared address space
    a >= 224 // multicast (224/4) + reserved (240/4) + broadcast
  );
}

function isPrivateIpv4(address: string): boolean {
  return isPrivateIpv4Octets(address.split(".").map(Number));
}

/**
 * Parse an IPv6 address into its eight 16-bit groups, or null when it is
 * not a well-formed address. Handles "::" compression, an embedded
 * dotted-quad tail ("::ffff:127.0.0.1") and a zone id ("fe80::1%eth0").
 * This is what closes the hex-encoded mapped-address bypass:
 * "::ffff:7f00:1" is 127.0.0.1 even though no dotted quad appears.
 */
export function parseIpv6Groups(address: string): number[] | null {
  let rest = address.toLowerCase().split("%")[0] ?? "";
  if (!rest) return null;

  // Embedded IPv4 tail counts as the final two groups.
  const dotted = rest.match(/(\d+\.\d+\.\d+\.\d+)$/);
  let tailGroups: number[] = [];
  if (dotted) {
    const octets = dotted[1]!.split(".").map(Number);
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
    tailGroups = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    rest = rest.slice(0, rest.length - dotted[1]!.length);
    // Drop the separator colon, but keep "::" compression intact:
    // "::ffff:127.0.0.1" -> "::ffff", "::127.0.0.1" -> ":" (i.e. "::").
    if (rest.endsWith(":") && !rest.endsWith("::")) rest = rest.slice(0, -1);
    else if (rest === ":") rest = "::";
  }

  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const groups: number[] = [];
    for (const part of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      groups.push(parseInt(part, 16));
    }
    return groups;
  };

  const halves = rest.split("::");
  if (halves.length > 2) return null;
  let groups: number[] | null;
  if (halves.length === 2) {
    const left = parseSide(halves[0]!);
    const right = parseSide(halves[1]!);
    if (!left || !right) return null;
    const missing = 8 - tailGroups.length - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    groups = parseSide(rest);
    if (!groups) return null;
  }
  groups = [...groups, ...tailGroups];
  return groups.length === 8 ? groups : null;
}

function isPrivateIpv6(address: string): boolean {
  const g = parseIpv6Groups(address);
  if (!g) return true; // Unparseable input is never trusted.
  const [g0, g1] = g as [number, number, ...number[]];

  // Only global unicast 2000::/3 can be public. Everything outside it is
  // loopback/unspecified (::1, ::), IPv4-mapped and IPv4-compatible
  // (::ffff:0:0/96, ::/96, every encoding, dotted or hex), NAT64
  // (64:ff9b::/96, 64:ff9b:1::/48), discard-only (100::/64), unique
  // local (fc00::/7), link-local (fe80::/10), deprecated site-local
  // (fec0::/10), multicast (ff00::/8) or SRv6 SIDs (5f00::/16). None of
  // those is a legitimate webhook/link-preview target, and translation
  // forms must never be trusted to embed a "public-looking" IPv4.
  if ((g0 & 0xe000) !== 0x2000) return true;

  // Special-purpose ranges inside global unicast.
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation 2001:db8::/32
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true; // documentation 3fff::/20
  if (g0 === 0x2001 && g1 === 0x0002) return true; // benchmarking 2001:2::/48
  if (g0 === 0x2001 && g1 === 0x0000) return true; // Teredo 2001::/32 (embeds IPv4)
  if (g0 === 0x2001 && g1 >= 0x0010 && g1 <= 0x002f) return true; // ORCHID / ORCHIDv2
  if (g0 === 0x2002) {
    // 6to4 2002::/16 embeds the IPv4 relay/site address in groups 1-2;
    // a private embedded address is a private target.
    return isPrivateIpv4Octets([g1 >> 8, g1 & 0xff, g[2]! >> 8, g[2]! & 0xff]);
  }
  return false;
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

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local", // mDNS
  ".internal",
  ".home.arpa",
  ".invalid",
  ".test",
  ".example",
  ".onion",
];

/**
 * Validate a user-supplied URL for server-side fetching. Throws
 * SsrfBlockedError for anything non-public. `lookupFn` is injectable for
 * tests. Note: literal IP hostnames are checked directly without DNS.
 * The URL parser already canonicalises exotic IPv4 spellings
 * (0x7f000001, 2130706433, 0177.0.0.1, 127.1) to dotted quads, and IPv6
 * literals in every encoding are classified by parseIpv6Groups.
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
  // Strip brackets (IPv6 literal) and a trailing root dot
  // ("localhost." / "127.0.0.1." must not slip past the checks below).
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new SsrfBlockedError("Localhost URLs are not allowed");
  }
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new SsrfBlockedError("Private addresses are not allowed");
    return url;
  }
  if (!hostname.includes(".")) {
    // Single-label names only resolve via search domains / intranet DNS.
    throw new SsrfBlockedError("Hostname is not a public domain");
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

type FetchFn = (url: URL, init: RequestInit) => Promise<Response>;

/**
 * Fetch a user-supplied URL with the SSRF guard applied to the initial
 * URL and to every redirect hop. Redirects are followed manually (never
 * by fetch itself); with maxRedirects: 0 a 3xx response is returned
 * as-is for the caller to treat as a failure. Throws SsrfBlockedError
 * when any hop is non-public or the redirect budget is exceeded.
 */
export async function fetchPublicHttpUrl(
  rawUrl: string,
  init: RequestInit = {},
  opts: { maxRedirects?: number; lookupFn?: LookupFn; fetchFn?: FetchFn } = {},
): Promise<{ response: Response; url: URL }> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const fetchFn: FetchFn = opts.fetchFn ?? ((url, requestInit) => fetch(url, requestInit));
  let url = await assertPublicHttpUrl(rawUrl, opts.lookupFn);
  for (let hop = 0; ; hop += 1) {
    const response = await fetchFn(url, { ...init, redirect: "manual" });
    if (response.status < 300 || response.status >= 400) return { response, url };
    const location = response.headers.get("location");
    if (!location || maxRedirects === 0) return { response, url };
    if (hop >= maxRedirects) {
      throw new SsrfBlockedError("Too many redirects");
    }
    // Drain/cancel the redirect body so the connection is not held open.
    await response.body?.cancel().catch(() => {});
    url = await assertPublicHttpUrl(new URL(location, url).toString(), opts.lookupFn);
  }
}

/**
 * Read a response body as text, stopping at maxBytes instead of
 * buffering an unbounded body (a hostile webhook/link-preview target
 * must not be able to exhaust memory inside the timeout window).
 * Returns the text and whether it was truncated.
 */
export async function readResponseTextCapped(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, Math.max(0, maxBytes - total)));
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
}
