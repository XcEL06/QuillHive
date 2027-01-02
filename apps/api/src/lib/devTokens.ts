/**
 * Dev-only token exposure (password-reset / magic-link / email-verify
 * links returned in the API response so local development works without
 * a mail provider).
 *
 * This must be an exact `development` match. The previous
 * `NODE_ENV !== "production"` gate leaked live account-takeover links
 * from any deployment that forgot to set NODE_ENV, or set it to
 * "staging" / "test" / anything else: an unauthenticated caller could
 * request a reset/magic link for any account and read the token
 * straight out of the response.
 */
export function exposeDevTokens(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "development";
}
