import {
  apiOrigin, escapeHtml, fetchJson, renderSeoPage, type PagesContext,
} from "../_lib/seo";

interface EntrySummary {
  slug: string; title: string; summary: string;
  authorDisplayName?: string | null; authorUsername?: string;
}

// /library — public, no-login index of approved library entries.
// Prerenders crawlable links so search engines can discover every
// public topic page from here (and from sitemap.xml).
export async function onRequestGet(ctx: PagesContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const api = apiOrigin(ctx.env);
  const data = await fetchJson<{ entries?: EntrySummary[] }>(
    `${api}/api/library?limit=50&page=1`,
  );
  const entries = data?.entries ?? [];
  const items = entries.map((e) => {
    const href = `/library/${encodeURIComponent(e.slug)}`;
    const author = e.authorDisplayName || e.authorUsername || "";
    return `<li><a href="${href}">${escapeHtml(e.title)}</a><p>${escapeHtml(e.summary)}</p>${author ? `<p>By ${escapeHtml(author)}</p>` : ""}</li>`;
  }).join("");
  return renderSeoPage(ctx, {
    title: "QuillHive Library - Learn from public guides, articles and references",
    description: "Browse the QuillHive Library: free public articles, guides and references on writing, science, technology, business, art and more. No account needed to read.",
    canonical: `${url.origin}/library`,
    image: `${url.origin}/opengraph.jpg`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "QuillHive Library",
      url: `${url.origin}/library`,
      isAccessibleForFree: true,
      mainEntity: {
        "@type": "ItemList",
        itemListElement: entries.map((e, i) => ({
          "@type": "ListItem",
          position: i + 1,
          url: `${url.origin}/library/${encodeURIComponent(e.slug)}`,
          name: e.title,
        })),
      },
    },
    bodyHtml: `<main><h1>QuillHive Library</h1><p>Free public articles, guides and references. No account needed to read.</p>${items ? `<ul>${items}</ul>` : ""}</main>`,
  });
}
