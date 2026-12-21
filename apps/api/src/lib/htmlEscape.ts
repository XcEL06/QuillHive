// Shared HTML escaping for server-rendered surfaces (OG tags, embeds,
// email templates). Every user-controlled value interpolated into HTML
// must pass through one of these helpers.

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape a value for use inside a double-quoted HTML attribute. */
export function escapeHtmlAttr(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Escape a value for use as HTML text content. */
export function escapeHtmlText(value: unknown): string {
  return String(value ?? "").replace(/[&<>]/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/**
 * Serialize a value as JSON that is safe to embed inside a <script> tag.
 * Escapes `</script>` breakouts, `<!--`, and the U+2028/U+2029 line
 * separators that are valid in JSON strings but terminate JS strings in
 * older parsers.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Return the URL only if it is an absolute http(s) URL (or a root-relative
 * path when `allowRelative` is set); otherwise return the fallback.
 * Blocks javascript:/data:/vbscript: and protocol-relative URLs in
 * attributes such as og:image, embed <img src>, and profile links.
 */
export function safeHttpUrl(
  value: unknown,
  fallback = "",
  options: { allowRelative?: boolean } = {},
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (options.allowRelative && trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return fallback;
    return url.toString();
  } catch {
    return fallback;
  }
}
