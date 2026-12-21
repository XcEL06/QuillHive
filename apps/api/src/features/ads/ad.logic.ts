/**
 * Pure Create Ad pricing / validation / targeting / lifecycle logic.
 * Kept free of DB and gateway calls so it is unit-testable.
 * Separate from Boost plans on purpose: an ad campaign buys feed
 * impressions for a dedicated sponsored post, priced by CPM.
 */
import type { AdTargeting } from "@workspace/db/schema";
import { isValidMediaUrl as isValidUploadedMediaUrl } from "../uploads/upload.logic";

export const AD_MIN_BUDGET_USD = 5;
export const AD_MAX_BUDGET_USD = 500;
export const AD_MIN_DURATION_DAYS = 1;
export const AD_MAX_DURATION_DAYS = 30;
/** Cost per 1,000 impressions, USD. Budget buys budget/CPM*1000 impressions. */
export const AD_CPM_USD = 5;

export function impressionCapForBudget(budgetCents: number): number {
  return Math.floor((budgetCents / 100 / AD_CPM_USD) * 1000);
}

// ── Country normalization ────────────────────────────────────────────────────
// Viewer country arrives in two incompatible formats: the profile setting
// stores a full name ("Nigeria", from the Settings select) while the
// login/IP country is an ISO code ("NG"). Advertisers type either form.
// Comparing them verbatim meant code-targeted ads never matched viewers who
// had set a profile country (and vice versa). Everything is canonicalized
// to the ISO alpha-2 code before comparison.
const COUNTRY_ALIASES: Record<string, string> = {
  uk: "gb",
  usa: "us",
  "united states of america": "us",
  uae: "ae",
  "south korea": "kr",
  "north korea": "kp",
  russia: "ru",
  vietnam: "vn",
  iran: "ir",
  syria: "sy",
  laos: "la",
  bolivia: "bo",
  venezuela: "ve",
  tanzania: "tz",
  moldova: "md",
  brunei: "bn",
  palestine: "ps",
  "czech republic": "cz",
  turkey: "tr",
  "ivory coast": "ci",
  "cape verde": "cv",
  swaziland: "sz",
  macedonia: "mk",
  "east timor": "tl",
};

let countryNameToCode: Map<string, string> | null = null;
let knownCountryCodes: Set<string> | null = null;
function buildCountryNameMap(): Map<string, string> {
  if (countryNameToCode) return countryNameToCode;
  const map = new Map<string, string>();
  try {
    const display = new Intl.DisplayNames(["en"], { type: "region" });
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        let name: string | undefined;
        try {
          name = display.of(code);
        } catch {
          continue;
        }
        // Unknown codes echo back ("XX") or say "Unknown Region" ("ZZ").
        if (!name || name === code || name === "Unknown Region") continue;
        const key = name.trim().toLowerCase();
        if (!map.has(key)) map.set(key, code.toLowerCase());
      }
    }
  } catch {
    // No ICU region data: alias map + raw codes still work.
  }
  // Historical region codes share display names with their modern
  // successors (DD and DE are both "Germany"); the modern code wins.
  const preferred: Record<string, string> = {
    germany: "de", benin: "bj", france: "fr", "burkina faso": "bf",
    myanmar: "mm", "myanmar (burma)": "mm", serbia: "rs", russia: "ru",
    "timor-leste": "tl", "united kingdom": "gb", vietnam: "vn",
    vanuatu: "vu", yemen: "ye", "congo - kinshasa": "cd",
    zimbabwe: "zw", "curaçao": "cw", curacao: "cw",
  };
  for (const [name, code] of Object.entries(preferred)) map.set(name, code);
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) map.set(alias, code);
  countryNameToCode = map;
  return map;
}

/** Historical ISO codes canonicalized to their modern successor. */
const HISTORICAL_CODES: Record<string, string> = {
  dd: "de", dy: "bj", fx: "fr", hv: "bf", bu: "mm", cs: "rs",
  su: "ru", tp: "tl", vd: "vn", nh: "vu", yd: "ye", yu: "rs",
  zr: "cd", rh: "zw", an: "cw",
};

/**
 * Canonical ISO alpha-2 code (lowercase) for a country code or English
 * country name, or null when unrecognizable. "UK" is accepted as GB.
 */
export function normalizeCountry(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return null;
  if (COUNTRY_ALIASES[cleaned]) return COUNTRY_ALIASES[cleaned];
  if (/^[a-z]{2}$/.test(cleaned)) {
    // Reject codes that are not real regions so a typo'd target fails
    // loudly at creation instead of silently never delivering.
    knownCountryCodes ??= new Set(buildCountryNameMap().values());
    const known = knownCountryCodes.has(cleaned) || cleaned in HISTORICAL_CODES;
    return known ? (HISTORICAL_CODES[cleaned] ?? cleaned) : null;
  }
  return buildCountryNameMap().get(cleaned) ?? null;
}

export interface CreateAdInput {
  headline?: unknown;
  body?: unknown;
  mediaUrl?: unknown;
  destinationUrl?: unknown;
  callToAction?: unknown;
  targeting?: unknown;
  budgetUsd?: unknown;
  durationDays?: unknown;
}

export interface ValidatedAd {
  headline: string;
  body: string;
  mediaUrl: string | null;
  destinationUrl: string;
  callToAction: string;
  targeting: AdTargeting;
  budgetCents: number;
  durationDays: number;
  impressionCap: number;
}

function cleanStringList(value: unknown, maxItems: number, maxLength: number): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const cleaned = item.trim().toLowerCase();
    if (!cleaned || cleaned.length > maxLength) return null;
    if (!out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  // IPv6 loopback / link-local / unique-local literals.
  return host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") && host.includes(":") || host.startsWith("fd") && host.includes(":");
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    // Credential-bearing and local/private destinations are phishing /
    // SSRF-bait in a paid placement shown to other users.
    if (url.username || url.password) return false;
    if (isPrivateOrLocalHost(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Media may be an uploaded file path (/api/file/<id>) or an http(s) URL. */
function isValidMediaUrl(value: string): boolean {
  return isValidUploadedMediaUrl(value);
}

export function validateCreateAd(input: CreateAdInput): { ok: true; value: ValidatedAd } | { ok: false; error: string } {
  const headline = typeof input.headline === "string" ? input.headline.trim() : "";
  if (headline.length < 3 || headline.length > 120) return { ok: false, error: "Headline must be 3-120 characters" };

  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (body.length < 3 || body.length > 500) return { ok: false, error: "Ad text must be 3-500 characters" };

  const destinationUrl = typeof input.destinationUrl === "string" ? input.destinationUrl.trim() : "";
  if (!isHttpUrl(destinationUrl) || destinationUrl.length > 2048) {
    return { ok: false, error: "Destination must be a valid public http(s) URL" };
  }

  let mediaUrl: string | null = null;
  if (input.mediaUrl !== undefined && input.mediaUrl !== null && input.mediaUrl !== "") {
    if (typeof input.mediaUrl !== "string" || !isValidMediaUrl(input.mediaUrl.trim()) || input.mediaUrl.length > 2048) {
      return { ok: false, error: "Media URL is invalid" };
    }
    mediaUrl = input.mediaUrl.trim();
  }

  let callToAction = "Learn more";
  if (input.callToAction !== undefined && input.callToAction !== null && input.callToAction !== "") {
    if (typeof input.callToAction !== "string" || input.callToAction.trim().length > 30) {
      return { ok: false, error: "Call to action must be at most 30 characters" };
    }
    callToAction = input.callToAction.trim() || "Learn more";
  }

  if (typeof input.budgetUsd !== "number" || !Number.isFinite(input.budgetUsd)
    || input.budgetUsd < AD_MIN_BUDGET_USD || input.budgetUsd > AD_MAX_BUDGET_USD) {
    return { ok: false, error: `Budget must be between $${AD_MIN_BUDGET_USD} and $${AD_MAX_BUDGET_USD}` };
  }
  const budgetCents = Math.round(input.budgetUsd * 100);
  // Reject sub-cent budgets instead of silently charging a rounded amount.
  if (Math.abs(input.budgetUsd * 100 - budgetCents) > 1e-6) {
    return { ok: false, error: "Budget must be a whole number of cents" };
  }

  if (typeof input.durationDays !== "number" || !Number.isInteger(input.durationDays)
    || input.durationDays < AD_MIN_DURATION_DAYS || input.durationDays > AD_MAX_DURATION_DAYS) {
    return { ok: false, error: `Duration must be ${AD_MIN_DURATION_DAYS}-${AD_MAX_DURATION_DAYS} days` };
  }
  const durationDays = input.durationDays;

  if (input.targeting !== undefined && input.targeting !== null
    && (typeof input.targeting !== "object" || Array.isArray(input.targeting))) {
    return { ok: false, error: "Targeting must be an object" };
  }
  const rawTargeting = (input.targeting ?? {}) as Record<string, unknown>;
  const rawCountries = cleanStringList(rawTargeting.countries, 20, 60);
  if (rawCountries === null) return { ok: false, error: "Targeting countries must be a list of up to 20 country codes/names" };
  const countries: string[] = [];
  for (const raw of rawCountries) {
    const code = normalizeCountry(raw);
    if (!code) return { ok: false, error: `Unrecognized targeting country: ${raw}` };
    if (!countries.includes(code)) countries.push(code);
  }
  const rawTopics = cleanStringList(rawTargeting.topics, 10, 60);
  if (rawTopics === null) return { ok: false, error: "Targeting topics must be a list of up to 10 topic slugs" };
  // Topic slugs use hyphens ("non-fiction"); accept spaces/underscores too.
  const topics = [...new Set(rawTopics.map((t) => t.replace(/[\s_]+/g, "-")))];
  const audience = rawTargeting.audience ?? "everyone";
  if (audience !== "everyone" && audience !== "followers" && audience !== "non_followers") {
    return { ok: false, error: "Audience must be everyone, followers, or non_followers" };
  }

  return {
    ok: true,
    value: {
      headline,
      body,
      mediaUrl,
      destinationUrl,
      callToAction,
      targeting: { countries, topics, audience },
      budgetCents,
      durationDays,
      impressionCap: impressionCapForBudget(budgetCents),
    },
  };
}

export interface ViewerContext {
  userId: number;
  /** Legacy single value; prefer `countries` (profile name + IP code). */
  country?: string | null;
  /** Every known country signal for the viewer (name and/or ISO code). */
  countries?: Array<string | null | undefined>;
  topicSlugs: string[];
  followingIds: Set<number>;
}

export interface DeliverableAd {
  advertiserId: number;
  status: string;
  startsAt: Date | null;
  endsAt: Date | null;
  impressions: number;
  impressionCap: number;
  targeting: AdTargeting;
}

function viewerCountryCodes(viewer: ViewerContext): Set<string> {
  const codes = new Set<string>();
  for (const value of [viewer.country, ...(viewer.countries ?? [])]) {
    const code = normalizeCountry(value);
    if (code) codes.add(code);
  }
  return codes;
}

/** Whether an ad may be shown to this viewer right now. */
export function isAdEligibleForViewer(ad: DeliverableAd, viewer: ViewerContext, now = new Date()): boolean {
  if (ad.status !== "active") return false;
  if (ad.advertiserId === viewer.userId) return false;
  // An active campaign without a paid window must never deliver/count:
  // null starts/ends would otherwise mean "runs forever".
  if (!ad.startsAt || ad.startsAt > now) return false;
  if (!ad.endsAt || ad.endsAt <= now) return false;
  if (ad.impressions >= ad.impressionCap) return false;

  const { countries, topics, audience } = ad.targeting ?? { countries: [], topics: [], audience: "everyone" as const };
  if (countries.length > 0) {
    const targetCodes = new Set(
      countries.map((c) => normalizeCountry(c)).filter((c): c is string => Boolean(c)),
    );
    // Legacy rows with unrecognizable countries match nobody rather than
    // everybody: the advertiser paid for a restricted audience.
    if (targetCodes.size === 0) return false;
    const viewerCodes = viewerCountryCodes(viewer);
    if (![...targetCodes].some((code) => viewerCodes.has(code))) return false;
  }
  if (topics.length > 0) {
    const viewerTopics = new Set(
      viewer.topicSlugs.map((t) => t.trim().toLowerCase().replace(/[\s_]+/g, "-")),
    );
    if (!topics.some((topic) => viewerTopics.has(topic.trim().toLowerCase().replace(/[\s_]+/g, "-")))) return false;
  }
  if (audience === "followers" && !viewer.followingIds.has(ad.advertiserId)) return false;
  if (audience === "non_followers" && viewer.followingIds.has(ad.advertiserId)) return false;
  return true;
}

/**
 * A click counts only with a counted impression for this viewer today
 * (proof the ad was actually delivered to them). It still counts if the
 * campaign has since hit its cap / expired / been paused or suspended —
 * the card was legitimately on screen — but never for the advertiser and
 * never after an admin rejection.
 */
export function isAdClickCountable(
  ad: { advertiserId: number; status: string },
  viewerId: number,
  hasImpressionToday: boolean,
): boolean {
  if (!hasImpressionToday) return false;
  if (ad.advertiserId === viewerId) return false;
  return ["active", "paused", "suspended", "completed"].includes(ad.status);
}

/** Impressions dedupe per viewer per UTC day; clicks per viewer per UTC hour. */
export function adEventDedupeKey(type: "impression" | "click", now = new Date()): string {
  return type === "impression" ? now.toISOString().slice(0, 10) : now.toISOString().slice(0, 13);
}

/** Verified payment must cover the campaign budget in USD. */
export function paymentCoversBudget(amountCents: number, currency: string, budgetCents: number): boolean {
  return (
    typeof currency === "string" &&
    currency.trim().toUpperCase() === "USD" &&
    Number.isInteger(amountCents) &&
    amountCents >= budgetCents
  );
}

/**
 * Status as the advertiser/admin should see it right now. An "active"
 * campaign past its end date or at its impression cap is completed even
 * before the hourly cleanup job rewrites the row. Paused/suspended
 * campaigns keep their status past the nominal end date: their paid time
 * is preserved and the end shifts on resume/unsuspend.
 */
export function effectiveAdStatus(
  ad: { status: string; endsAt: Date | null; impressions: number; impressionCap: number },
  now = new Date(),
): string {
  if (ad.status === "active" && ((ad.endsAt && ad.endsAt <= now) || ad.impressions >= ad.impressionCap)) {
    return "completed";
  }
  return ad.status;
}

export interface AdRefundInput {
  paidAmountCents: number | null;
  status: string;
  startsAt: Date | null;
  endsAt: Date | null;
  pausedAt?: Date | null;
  suspendedAt?: Date | null;
  impressions: number;
  impressionCap: number;
}

/**
 * Refund credit owed when an admin rejects/revokes a paid campaign.
 * Pro-rata on the *unused* share, taking the smaller of unused time and
 * unused impressions: an ad that already delivered 90% of its impressions
 * has consumed 90% of the value even if most of the window remains.
 * Paused/suspended time does not burn paid days, so the clock is read at
 * the moment of pausing/suspending, not at rejection.
 */
export function adRefundCreditCents(ad: AdRefundInput, now = new Date()): number {
  const paid = ad.paidAmountCents ?? 0;
  if (!Number.isFinite(paid) || paid <= 0) return 0;
  if (!ad.startsAt || !ad.endsAt) return paid; // paid but never started
  const effectiveNow =
    ad.status === "paused" && ad.pausedAt ? ad.pausedAt
    : ad.status === "suspended" && ad.suspendedAt ? ad.suspendedAt
    : now;
  const windowMs = ad.endsAt.getTime() - ad.startsAt.getTime();
  if (windowMs <= 0) return paid;
  if (effectiveNow.getTime() <= ad.startsAt.getTime()) return paid;
  const timeRemainingShare = Math.max(
    0,
    Math.min(1, (ad.endsAt.getTime() - effectiveNow.getTime()) / windowMs),
  );
  const impressionRemainingShare = ad.impressionCap > 0
    ? Math.max(0, Math.min(1, 1 - ad.impressions / ad.impressionCap))
    : 0;
  return Math.round(paid * Math.min(timeRemainingShare, impressionRemainingShare));
}

/**
 * End date after a suspension (ads_enabled turned back on). A campaign
 * paid for while ads were off never started: its full window starts now.
 * Otherwise the end shifts by the suspended duration so the platform
 * toggle never burns paid days.
 */
export function unsuspendedAdWindow(
  ad: { startsAt: Date | null; endsAt: Date | null; suspendedAt: Date | null; durationDays: number },
  now = new Date(),
): { startsAt: Date; endsAt: Date } {
  if (!ad.startsAt || !ad.endsAt) {
    return { startsAt: now, endsAt: new Date(now.getTime() + ad.durationDays * 86_400_000) };
  }
  const shift = ad.suspendedAt ? Math.max(0, now.getTime() - ad.suspendedAt.getTime()) : 0;
  return { startsAt: ad.startsAt, endsAt: new Date(ad.endsAt.getTime() + shift) };
}
