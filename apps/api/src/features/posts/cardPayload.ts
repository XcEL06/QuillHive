export const CARD_CONTENT_LIMIT = 1200;

/**
 * Card payloads carry a truncated body: a 50k-char article must not
 * ship in full on every feed/explore/saved card. Detail reads keep the
 * full content; lists truncate. Truncation is flagged so the client
 * links to the post instead of expanding inline into silently cut text.
 */
export function truncateCardContent(post: any): any {
  const content = typeof post?.content === "string" ? post.content : "";
  if (content.length <= CARD_CONTENT_LIMIT) {
    return { ...post, contentTruncated: false };
  }
  const cut = content.slice(0, CARD_CONTENT_LIMIT);
  const boundary = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
  return {
    ...post,
    content: `${(boundary > CARD_CONTENT_LIMIT * 0.6 ? cut.slice(0, boundary) : cut).trimEnd()}…`,
    excerpt: post.excerpt ?? cut.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 280),
    contentTruncated: true,
  };
}
