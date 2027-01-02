import { db } from "@workspace/db";
import { systemSettingsTable } from "@workspace/db/schema";

export const FEATURE_FLAG_KEYS = [
  "registration_open",
  "maintenance_mode",
  "post_creation_enabled",
  "quick_posts_enabled",
  "ai_tools_enabled",
  "polls_enabled",
  "motion_enabled",
  "chains_enabled",
  "series_enabled",
  "highlights_enabled",
  "gallery_enabled",
  "embed_enabled",
  "creator_income_enabled",
  "magic_link_enabled",
  "google_oauth_enabled",
  "github_oauth_enabled",
  "passkey_enabled",
  "referral_rewards_enabled",
  "referral_program_enabled",
  "quillhive_coins_enabled",
  "identity_verification_enabled",
  "phone_verification_enabled",
  "ads_enabled",
  "boost_enabled",
  "profile_cv_enabled",
  "profile_cv_premium_only",
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];

/**
 * Code defaults for every flag, used when no system_settings row exists
 * (fresh database, seed, public /api/features fallback). Core creation and
 * registration default on; everything opt-in defaults off. In particular
 * creator_income_enabled (ALL user earnings: income, paid services and
 * commissions, balances, withdrawals, hourly rates) is OFF until an admin
 * enables it. Skills, availability status/hours and skill endorsements
 * are not earnings and are NOT controlled by this flag.
 * Platform revenue (Boost, Create Ad) is not user earnings and is not
 * controlled by creator_income_enabled.
 */
export const DEFAULT_FEATURE_FLAGS: Record<FeatureFlagKey, boolean> = {
  registration_open: true,
  // Maintenance is an explicit opt-in state. A missing setting must not
  // take the public app offline.
  maintenance_mode: false,
  post_creation_enabled: true,
  quick_posts_enabled: true,
  ai_tools_enabled: false,
  polls_enabled: true,
  motion_enabled: false,
  chains_enabled: false,
  series_enabled: false,
  highlights_enabled: false,
  gallery_enabled: false,
  embed_enabled: false,
  creator_income_enabled: false,
  magic_link_enabled: false,
  google_oauth_enabled: false,
  github_oauth_enabled: false,
  passkey_enabled: false,
  referral_rewards_enabled: false,
  referral_program_enabled: false,
  quillhive_coins_enabled: false,
  identity_verification_enabled: false,
  phone_verification_enabled: false,
  ads_enabled: false,
  // Boost is platform revenue and was live before this flag existed:
  // default ON so adding the switch does not silently stop paid boosts.
  boost_enabled: true,
  profile_cv_enabled: false,
  profile_cv_premium_only: false,
};

const DEFAULT_FLAGS: Partial<Record<string, boolean>> = DEFAULT_FEATURE_FLAGS;

/**
 * Validate an admin feature-flag update. Values must be real booleans:
 * previously a string "false" was truthy and silently turned a flag ON,
 * and unknown keys were silently ignored while the API reported success.
 */
export function validateFeatureFlagUpdates(
  updates: unknown,
): { ok: true; updates: Partial<Record<FeatureFlagKey, boolean>> } | { ok: false; error: string } {
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
    return { ok: false, error: "Provide an object of feature flag updates." };
  }
  const entries = Object.entries(updates as Record<string, unknown>);
  if (entries.length === 0) {
    return { ok: false, error: "Provide at least one feature flag update." };
  }
  for (const [key, value] of entries) {
    if (!(FEATURE_FLAG_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: `Unsupported feature flag: ${key}` };
    }
    if (typeof value !== "boolean") {
      return { ok: false, error: `${key} must be true or false` };
    }
  }
  return { ok: true, updates: updates as Partial<Record<FeatureFlagKey, boolean>> };
}

interface CacheEntry {
  value: boolean;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const TTL_MS = 60_000;

export async function reloadFeatureFlags(): Promise<void> {
  const rows = await db.select().from(systemSettingsTable);
  cache.clear();
  const expiresAt = Date.now() + TTL_MS;
  for (const row of rows) {
    if ((FEATURE_FLAG_KEYS as readonly string[]).includes(row.key)) {
      cache.set(row.key, { value: row.value === "true", expiresAt });
    }
  }
}

export async function isFeatureEnabled(key: string): Promise<boolean> {
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const rows = await db.select().from(systemSettingsTable);
  const expiresAt = Date.now() + TTL_MS;

  for (const row of rows) {
    if ((FEATURE_FLAG_KEYS as readonly string[]).includes(row.key)) {
      cache.set(row.key, { value: row.value === "true", expiresAt });
    }
  }

  if (!cache.has(key)) {
    const defaultVal = DEFAULT_FLAGS[key] ?? true;
    cache.set(key, { value: defaultVal, expiresAt });
  }

  return cache.get(key)?.value ?? (DEFAULT_FLAGS[key] ?? true);
}

export async function getAllFeatureFlags(): Promise<Record<FeatureFlagKey, boolean>> {
  const rows = await db.select().from(systemSettingsTable);
  const map: Record<string, boolean> = {};
  for (const k of FEATURE_FLAG_KEYS) {
    map[k] = DEFAULT_FLAGS[k] ?? true;
  }
  for (const row of rows) {
    if ((FEATURE_FLAG_KEYS as readonly string[]).includes(row.key)) {
      map[row.key] = row.value === "true";
    }
  }
  return map as Record<FeatureFlagKey, boolean>;
}

export async function seedFeatureFlags(): Promise<void> {
  for (const key of FEATURE_FLAG_KEYS) {
    const defaultVal = DEFAULT_FLAGS[key] ?? true;
    await db
      .insert(systemSettingsTable)
      .values({ key, value: String(defaultVal) })
      .onConflictDoNothing();
  }
}

/**
 * Flags whose blast radius is platform-wide (auth providers, money,
 * maintenance, registration, advertising): only super admins may flip
 * them, even though admins may toggle ordinary feature flags.
 */
export const SUPER_ADMIN_ONLY_FEATURE_FLAGS: ReadonlySet<string> = new Set([
  "registration_open",
  "maintenance_mode",
  "creator_income_enabled",
  "magic_link_enabled",
  "google_oauth_enabled",
  "github_oauth_enabled",
  "passkey_enabled",
  "referral_program_enabled",
  "quillhive_coins_enabled",
  "identity_verification_enabled",
  "phone_verification_enabled",
  "ads_enabled",
  "boost_enabled",
  "profile_cv_enabled",
  "profile_cv_premium_only",
]);

export type FeatureFlagUpdateResult =
  | { ok: true; updates: Array<[FeatureFlagKey, boolean]> }
  | { ok: false; error: string };

/**
 * Validate a PATCH /admin/settings/features body strictly. Unknown keys
 * and non-boolean values are rejected (previously unknown keys were
 * silently ignored and truthy strings like "false" enabled the flag),
 * and nothing is applied unless the whole body is valid.
 */
export function parseFeatureFlagUpdates(body: unknown, actorRole: string): FeatureFlagUpdateResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Provide an object of feature flag updates." };
  }
  const entries = Object.entries(body as Record<string, unknown>);
  if (entries.length === 0) {
    return { ok: false, error: "Provide at least one feature flag update." };
  }
  const valid = FEATURE_FLAG_KEYS as readonly string[];
  const updates: Array<[FeatureFlagKey, boolean]> = [];
  for (const [key, value] of entries) {
    if (!valid.includes(key)) return { ok: false, error: `Unknown feature flag: ${key}` };
    if (typeof value !== "boolean") return { ok: false, error: `${key} must be a boolean` };
    if (SUPER_ADMIN_ONLY_FEATURE_FLAGS.has(key) && actorRole !== "super_admin") {
      return { ok: false, error: `Only the QuillHive team can change ${key}.` };
    }
    updates.push([key as FeatureFlagKey, value]);
  }
  return { ok: true, updates };
}
