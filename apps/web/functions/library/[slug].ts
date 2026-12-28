import {
  absoluteImage, apiOrigin, escapeHtml, fetchJson, plainText,
  renderNoindexShell, renderSeoPage, type PagesContext,
} from "../_lib/seo";

interface LibraryEntry {
  slug: string; title: string; summary: string; body?: string | null;
  category?: string; thumbnailUrl?: string | null; schemaType?: string | null;
  tags?: string[]; license?: string; isPublic?: boolean;
  publishedAt?: string; updatedAt?: string;
  authorDisplayName?: string | null; authorUsername?: string;
}

const LICENSE_URLS: Record<string, string> = {
  cc_by: "https://creativecommons.org/licenses/by/4.0/",
  cc_by_sa: "https://creativecommons.org/licenses/by-sa/4.0/",
  cc_by_nc: "https://creativecommons.org/licenses/by-nc/4.0/",
  cc0: "https://creativecommons.org/publicdomain/zero/1.0/",
};

export async function onRequestGet(ctx: PagesContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  let slug: string;
  try { slug = decodeURIComponent(url.pathname.slice("/library/".length)); }
  catch { return ctx.next(); }
  if (!slug || slug.includes("/") || slug === "new") return ctx.next();

  const api = apiOrigin(ctx.env);
  const result = await fetchJson<{ entry?: LibraryEntry }>(
    `${api}/api/library/${encodeURIComponent(slug)}`,
  );
  const entry = result?.entry;
  // Defense in depth: never prerender/index anything not explicitly public.
  if (!entry?.title || !entry.summary || entry.isPublic === false) {
    return renderNoindexShell(ctx);
  }

  const pageUrl = `${url.origin}/library/${encodeURIComponent(entry.slug)}`;
  const description = entry.summary.slice(0, 400);
  const image = absoluteImage(entry.thumbnailUrl, url.origin, api);
  const authorName = entry.authorDisplayName || entry.authorUsername || "QuillHive creator";
  const bodyText = plainText(entry.body || entry.summary);
  const paragraphs = bodyText.split(/\n{2,}/).filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br />")}</p>`).join("");

  return renderSeoPage(ctx, {
    title: `${entry.title} - QuillHive Library`,
    description,
    canonical: pageUrl,
    image,
    ogType: "article",
    extraMeta: `
    <meta property="article:author" content="${escapeHtml(authorName)}" />${entry.publishedAt ? `
    <meta property="article:published_time" content="${escapeHtml(entry.publishedAt)}" />` : ""}${entry.updatedAt ? `
    <meta property="article:modified_time" content="${escapeHtml(entry.updatedAt)}" />` : ""}`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": entry.schemaType || "Article",
      headline: entry.title,
      description,
      image,
      url: pageUrl,
      mainEntityOfPage: pageUrl,
      isAccessibleForFree: true,
      inLanguage: "en",
      ...(entry.category ? { articleSection: entry.category.replace(/_/g, " ") } : {}),
      ...(entry.publishedAt ? { datePublished: entry.publishedAt } : {}),
      ...(entry.updatedAt ? { dateModified: entry.updatedAt } : {}),
      ...(entry.tags?.length ? { keywords: entry.tags.join(", ") } : {}),
      ...(entry.license && LICENSE_URLS[entry.license] ? { license: LICENSE_URLS[entry.license] } : {}),
      author: {
        "@type": "Person",
        name: authorName,
        ...(entry.authorUsername ? { url: `${url.origin}/profile/${encodeURIComponent(entry.authorUsername)}` } : {}),
      },
      publisher: { "@type": "Organization", name: "QuillHive", url: url.origin },
    },
    bodyHtml: `<main><article><h1>${escapeHtml(entry.title)}</h1><p>${escapeHtml(description)}</p><p>By ${escapeHtml(authorName)} · <a href="/library">QuillHive Library</a></p>${paragraphs}</article></main>`,
  });
}
