import { createHash } from "crypto";

/** Convert stored post HTML to plain text, preserving paragraph breaks. */
export function htmlToPlainText(html: string): string {
  return (html ?? "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(p|div|li|h[1-6]|blockquote)\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Cache identity is per entity + target language + exact content, so an
 * edited post/comment produces a different key and is re-translated
 * instead of serving the stale translation.
 */
export function translationCacheKey(
  entityType: "post" | "comment",
  entityId: number,
  text: string,
  targetLang: string,
): string {
  return createHash("sha256")
    .update(`${entityType}:${entityId}:${contentHash(text)}:${targetLang}`)
    .digest("hex");
}

/**
 * Split long text on paragraph boundaries. Retained for compatibility;
 * provider calls now use segmentText in ./providers, which also preserves
 * the exact separators between chunks.
 */
export function chunkText(text: string, maxChars = 6000): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n\n+/)) {
    const piece = paragraph.trim();
    if (!piece) continue;
    if (piece.length > maxChars) {
      if (current) { chunks.push(current); current = ""; }
      for (let i = 0; i < piece.length; i += maxChars) {
        chunks.push(piece.slice(i, i + maxChars));
      }
      continue;
    }
    if (current && current.length + piece.length + 2 > maxChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [text];
}

export interface ViewablePost {
  authorId: number;
  visibility: string;
  groupId: number | null;
  isPublished: boolean;
  isDeleted: boolean;
  moderationHiddenAt: Date | string | null;
}

/**
 * Visibility gate for translation. Mirrors (and for non-Spark visibility,
 * tightens) the normal read path: a translation must never reveal content
 * the viewer could not read directly.
 */
export function canViewPostForTranslation(
  post: ViewablePost,
  viewerId: number,
  opts: { followsAuthor: boolean; isGroupMember: boolean; groupPrivacy: string | null; isAdmin: boolean },
): boolean {
  if (opts.isAdmin) return true;
  const isAuthor = post.authorId === viewerId;
  if (post.isDeleted || post.moderationHiddenAt) return isAuthor;
  if (!post.isPublished && !isAuthor) return false;
  if (post.visibility === "private" && !isAuthor) return false;
  if (post.visibility === "followers" && !isAuthor && !opts.followsAuthor) return false;
  if (post.groupId !== null && opts.groupPrivacy === "private" && !isAuthor && !opts.isGroupMember) {
    return false;
  }
  return true;
}

export const TRANSLATE_LANG_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", ar: "Arabic", fr: "French",
  de: "German", pt: "Portuguese", hi: "Hindi", zh: "Chinese (Simplified)",
  ja: "Japanese", ko: "Korean",
};

export function translationSystemPrompt(targetLang: string): string {
  return [
    `You are a professional translator. Translate the given text to ${TRANSLATE_LANG_NAMES[targetLang] ?? targetLang}.`,
    "Return ONLY the translated text, no explanations or metadata.",
    "Preserve line breaks and paragraph structure.",
    "Do not translate or alter hashtags, @mentions, or URLs.",
  ].join(" ");
}
