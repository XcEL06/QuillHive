/**
 * Pure helpers for auth/onboarding guard rules, unit tested without a
 * database.
 */

/**
 * Turnstile is enforced whenever it is configured in production.
 * Omitting the token must not bypass the check — that made the whole
 * bot gate opt-in for scripted signups.
 */
export function turnstileRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" && Boolean(env.TURNSTILE_SECRET_KEY);
}

/** True for a Postgres unique-violation (SQLSTATE 23505), unwrapping causes. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    if ((current as { code?: unknown }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * One generic conflict response for registration, whether the email or
 * the username collided (including a lost insert race). Distinct
 * "email registered" / "username taken" replies let anyone enumerate
 * which emails hold accounts.
 */
export const REGISTER_CONFLICT = {
  status: 409,
  body: {
    error: "An account with these details may already exist. Try signing in, or use a different email or username.",
  },
} as const;

/**
 * Bound an onboarding string list: strings only, trimmed, length
 * capped, de-duplicated (case-insensitive), count capped. Onboarding
 * payloads previously stored arbitrary JSON entries unbounded.
 */
export function sanitizeOnboardingList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim().slice(0, maxLength);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= maxItems) break;
  }
  return result;
}

export const ONBOARDING_CAPS = {
  goals: { maxItems: 10, maxLength: 60 },
  interests: { maxItems: 20, maxLength: 60 },
  displayNameMaxLength: 120,
} as const;
