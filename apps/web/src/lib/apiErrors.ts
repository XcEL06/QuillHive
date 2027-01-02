/**
 * Turn API failures into words a person can act on.
 *
 * The API and the generated client can produce raw codes such as
 * "HTTP 403 Forbidden: feature_disabled", "404: Post not found" or a
 * bare snake_case error code. None of that may reach the screen: every
 * user-facing error goes through here first.
 */

type ErrorLike = {
  message?: unknown;
  status?: unknown;
  response?: { status?: unknown } | null;
  data?: { error?: unknown; message?: unknown } | null;
};

function asErrorLike(error: unknown): ErrorLike {
  return error && typeof error === "object" ? (error as ErrorLike) : {};
}

/** HTTP status carried by an ApiError, an apiRequest error, or its message. */
export function errorStatus(error: unknown): number | null {
  const like = asErrorLike(error);
  for (const candidate of [like.status, like.response?.status]) {
    if (typeof candidate === "number" && candidate >= 100 && candidate <= 599) {
      return candidate;
    }
  }
  const message = typeof like.message === "string" ? like.message : "";
  const match = /\bHTTP\s+(\d{3})\b/i.exec(message) ?? /^\s*(\d{3})\s*[:\-]/.exec(message);
  return match ? Number(match[1]) : null;
}

const CODE_MESSAGES: Record<string, string> = {
  feature_disabled: "This feature is not available right now.",
  post_creation_disabled: "Post creation is temporarily disabled.",
  quick_posts_disabled: "Quick posts are temporarily disabled.",
  polls_disabled: "Polls are temporarily disabled.",
  series_disabled: "Series are temporarily disabled.",
  unauthorized: "Please sign in and try again.",
  forbidden: "You do not have access to do that.",
  not_found: "That could not be found. It may have been deleted.",
  rate_limited: "Too many requests. Please wait a moment and try again.",
  too_many_requests: "Too many requests. Please wait a moment and try again.",
  passkey_origin_not_configured:
    "Passkeys are not set up for this site address. An admin needs to check the site address settings.",
  passkey_challenge_expired: "That passkey attempt expired. Start again.",
  passkey_already_registered: "This passkey is already registered.",
  passkey_unknown_credential:
    "This passkey is not registered on QuillHive. Sign in another way, then add it in Settings, Security.",
  passkey_reregister_required:
    "This passkey was registered before verification existed. Sign in another way, then remove and re-add it in Settings, Security.",
  origin_mismatch:
    "Passkeys are not set up for this site address. An admin needs to check the site address settings.",
  rp_id_mismatch:
    "Passkeys are not set up for this site address. An admin needs to check the site address settings.",
  challenge_mismatch: "That passkey attempt expired. Start again.",
  two_factor_invalid_code:
    "That code did not match. Check your authenticator app and that your device time is set automatically, or use a recovery code.",
  two_factor_invalid_challenge:
    "This sign-in challenge is invalid or expired. Sign in again.",
  two_factor_too_many_attempts:
    "Too many incorrect codes. Sign in again to request a new challenge.",
  two_factor_secret_unreadable:
    "Authenticator codes cannot be checked right now because the server encryption key changed. Use a recovery code, or contact an admin.",
  two_factor_setup_unavailable:
    "Authenticator setup is unavailable because the server encryption key is not configured. Contact an admin.",
  two_factor_setup_required:
    "Start authenticator setup first, then enter the code from your app.",
  two_factor_already_enabled:
    "Two-factor authentication is already enabled. Disable it before setting up a new secret.",
  two_factor_not_enabled: "Two-factor authentication is not enabled.",
  reauth_required: "Confirm it is you first, then try again.",
  reauth_failed: "That confirmation did not match. Check it and try again.",
  last_login_method:
    "This is your only way to sign in. Set a password or connect another account before removing it.",
};

function isRawCode(text: string): boolean {
  return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(text.trim());
}

/** A snake_case code as a sentence, never the code itself. */
export function humanizeErrorCode(code: string): string {
  const key = code.trim().toLowerCase();
  if (CODE_MESSAGES[key]) return CODE_MESSAGES[key];
  const words = key.replace(/_/g, " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
}

function cleanCandidate(raw: string): string {
  let text = raw.trim();
  // "HTTP 403 Forbidden: <detail>" and "403: <detail>" keep only the detail.
  text = text.replace(/^HTTP\s+\d{3}(?:\s+[A-Za-z ]+?)?\s*[:\-]\s*/i, "");
  text = text.replace(/^\d{3}\s*[:\-]\s*/, "");
  text = text.replace(/^request failed\s*\(HTTP\s+\d{3}\)\.?$/i, "");
  // A bare status line with no detail, such as "HTTP 503 Service
  // Unavailable", carries nothing for the user: drop it entirely.
  text = text.replace(/^HTTP\s+\d{3}(?:\s+[A-Za-z ]+)?\.?$/i, "");
  text = text.replace(/\s*\(HTTP\s+\d{3}\)\.?$/i, "");
  return text.trim();
}

/**
 * Human message for any thrown API/network error. Server sentences pass
 * through, codes and status prefixes never do, and anything unusable
 * (HTML, JSON, stack text, overlong bodies) becomes the fallback.
 */
export function humanizeErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  const like = asErrorLike(error);
  const dataMessage = typeof like.data?.message === "string" ? like.data.message : "";
  const dataError = typeof like.data?.error === "string" ? like.data.error : "";
  const ownMessage =
    typeof like.message === "string"
      ? like.message
      : typeof error === "string"
        ? error
        : "";

  // A human sentence in `message` beats a code in `error`.
  const candidates = [dataMessage, dataError, ownMessage];
  for (const candidate of candidates) {
    if (!candidate.trim()) continue;
    const cleaned = cleanCandidate(candidate);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (
      lower.includes("failed to fetch") ||
      lower.includes("networkerror") ||
      lower.includes("network request failed") ||
      lower === "load failed"
    ) {
      return "Could not reach QuillHive. Check your connection and try again.";
    }
    if (isRawCode(cleaned)) return humanizeErrorCode(cleaned);
    if (
      lower === "service unavailable" ||
      lower === "internal server error" ||
      lower === "bad gateway" ||
      lower === "gateway timeout"
    ) {
      continue;
    }
    if (lower === "too many requests") return CODE_MESSAGES.rate_limited;
    if (lower === "unauthorized") return CODE_MESSAGES.unauthorized;
    if (lower === "forbidden") return CODE_MESSAGES.forbidden;
    if (lower === "not found") return CODE_MESSAGES.not_found;
    // Raw bodies and internals are not user copy.
    if (
      cleaned.length > 200 ||
      cleaned.startsWith("<") ||
      cleaned.startsWith("{") ||
      cleaned.startsWith("[") ||
      /\bat\s+\w+\s+\(/.test(cleaned)
    ) {
      continue;
    }
    return cleaned;
  }

  const status = errorStatus(error);
  if (status === 401) return CODE_MESSAGES.unauthorized;
  if (status === 403) return CODE_MESSAGES.forbidden;
  if (status === 404) return CODE_MESSAGES.not_found;
  if (status === 429) return CODE_MESSAGES.rate_limited;
  if (status !== null && status >= 500) {
    return "QuillHive had a problem on our side. Please try again in a moment.";
  }
  return fallback;
}

export type PostLoadErrorKind =
  | "invalid-link"
  | "not-found"
  | "private"
  | "sign-in"
  | "rate-limited"
  | "network"
  | "server"
  | "unknown";

/**
 * Why a post page could not show the post. Note the API answers 404 for
 * deleted, private, unpublished and expired posts alike, so it never
 * confirms that a private post exists: "not-found" copy must cover both
 * deleted and private. A real 403, if one ever arrives, is "private".
 */
export function classifyPostLoadError(
  error: unknown,
  postId: number,
): { kind: PostLoadErrorKind; canRetry: boolean } {
  if (!Number.isInteger(postId) || postId <= 0) {
    return { kind: "invalid-link", canRetry: false };
  }
  const status = errorStatus(error);
  if (status === 404) return { kind: "not-found", canRetry: false };
  if (status === 403) return { kind: "private", canRetry: false };
  if (status === 401) return { kind: "sign-in", canRetry: false };
  if (status === 429) return { kind: "rate-limited", canRetry: true };
  if (status !== null && status >= 500) return { kind: "server", canRetry: true };
  if (status === null) {
    // No HTTP answer at all: offline, DNS, CORS or a dropped connection.
    return { kind: "network", canRetry: true };
  }
  return { kind: "unknown", canRetry: true };
}
