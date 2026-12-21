/**
 * Pure Create Ad pricing / validation / targeting logic.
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
    const cleaned = item.trim().toLowerCase().slice(0, maxLength);
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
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
    return { ok: false, error: "Destination must be a valid http(s) URL" };
  }

  let mediaUrl: string | null = null;
  if (input.mediaUrl !== undefined && input.mediaUrl !== null && input.mediaUrl !== "") {
    if (typeof input.mediaUrl !== "string" || !isValidMediaUrl(input.mediaUrl.trim()) || input.mediaUrl.length > 2048) {
      return { ok: false, error: "Media URL is invalid" };
    }
    mediaUrl = input.mediaUrl.trim();
  }

  const callToAction = typeof input.callToAction === "string" && input.callToAction.trim()
    ? input.callToAction.trim().slice(0, 30)
    : "Learn more";

  const budgetUsd = Number(input.budgetUsd);
  if (!Number.isFinite(budgetUsd) || budgetUsd < AD_MIN_BUDGET_USD || budgetUsd > AD_MAX_BUDGET_USD) {
    return { ok: false, error: `Budget must be between $${AD_MIN_BUDGET_USD} and $${AD_MAX_BUDGET_USD}` };
  }
  const budgetCents = Math.round(budgetUsd * 100);

  const durationDays = Number(input.durationDays);
  if (!Number.isInteger(durationDays) || durationDays < AD_MIN_DURATION_DAYS || durationDays > AD_MAX_DURATION_DAYS) {
    return { ok: false, error: `Duration must be ${AD_MIN_DURATION_DAYS}-${AD_MAX_DURATION_DAYS} days` };
  }

  const rawTargeting = (input.targeting ?? {}) as Record<string, unknown>;
  const countries = cleanStringList(rawTargeting.countries, 20, 60);
  if (countries === null) return { ok: false, error: "Targeting countries must be a list of up to 20 country codes/names" };
  const topics = cleanStringList(rawTargeting.topics, 10, 60);
  if (topics === null) return { ok: false, error: "Targeting topics must be a list of up to 10 topic slugs" };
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
  country: string | null;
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

/** Whether an ad may be shown to this viewer right now. */
export function isAdEligibleForViewer(ad: DeliverableAd, viewer: ViewerContext, now = new Date()): boolean {
  if (ad.status !== "active") return false;
  if (ad.advertiserId === viewer.userId) return false;
  if (ad.startsAt && ad.startsAt > now) return false;
  if (ad.endsAt && ad.endsAt <= now) return false;
  if (ad.impressions >= ad.impressionCap) return false;

  const { countries, topics, audience } = ad.targeting ?? { countries: [], topics: [], audience: "everyone" as const };
  if (countries.length > 0) {
    const viewerCountry = viewer.country?.trim().toLowerCase();
    if (!viewerCountry || !countries.includes(viewerCountry)) return false;
  }
  if (topics.length > 0) {
    const viewerTopics = new Set(viewer.topicSlugs.map((t) => t.toLowerCase()));
    if (!topics.some((topic) => viewerTopics.has(topic))) return false;
  }
  if (audience === "followers" && !viewer.followingIds.has(ad.advertiserId)) return false;
  if (audience === "non_followers" && viewer.followingIds.has(ad.advertiserId)) return false;
  return true;
}

/** Verified payment must cover the campaign budget in USD. */
export function paymentCoversBudget(amountCents: number, currency: string, budgetCents: number): boolean {
  return currency.toUpperCase() === "USD" && Number.isFinite(amountCents) && amountCents >= budgetCents;
}
