import {
  absoluteImage, apiOrigin, escapeHtml, fetchJson, plainText,
  renderNoindexShell, renderSeoPage, type PagesContext,
} from "../_lib/seo";

interface Post {
  id: number; title?: string | null; content?: string; excerpt?: string | null;
  imageUrl?: string | null; createdAt?: string; updatedAt?: string;
  author?: { displayName?: string; username?: string } | null;
}

// Public posts only: the anonymous API call enforces published +
// public visibility, so private/followers-only/draft posts 404 here
// and render a noindex shell instead of leaking into search/OG.
export async function onRequestGet(ctx: PagesContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const id = url.pathname.slice("/post/".length);
  if (!/^\d+$/.test(id)) return ctx.next();
  const api = apiOrigin(ctx.env);
  const post = await fetchJson<Post>(`${api}/api/posts/${id}`);
  if (!post?.id) return renderNoindexShell(ctx);
  const text = plainText(post.content || "");
  const title = post.title || text.slice(0, 80) || "Post on QuillHive";
  const description = (post.excerpt || text).slice(0, 300) || "Read this post on QuillHive.";
  const authorName = post.author?.displayName || post.author?.username || "QuillHive creator";
  const pageUrl = `${url.origin}/post/${post.id}`;
  return renderSeoPage(ctx, {
    title: `${title} - QuillHive`,
    description,
    canonical: pageUrl,
    image: absoluteImage(post.imageUrl, url.origin, api),
    ogType: "article",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: title,
      description,
      url: pageUrl,
      mainEntityOfPage: pageUrl,
      isAccessibleForFree: true,
      ...(post.createdAt ? { datePublished: post.createdAt } : {}),
      ...(post.updatedAt ? { dateModified: post.updatedAt } : {}),
      author: { "@type": "Person", name: authorName },
      publisher: { "@type": "Organization", name: "QuillHive", url: url.origin },
    },
    bodyHtml: `<main><article><h1>${escapeHtml(title)}</h1><p>By ${escapeHtml(authorName)}</p><p>${escapeHtml(text.slice(0, 2000))}</p></article></main>`,
  });
}
