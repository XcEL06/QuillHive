// Shared helpers for Cloudflare Pages Functions that prerender public,
// no-login pages (Library entries/index, public posts, public profiles)
// so search engines and link unfurlers see real content, title, meta,
// canonical and JSON-LD without executing the SPA. The SPA still boots
// on top for humans; the prerendered block is replaced by React.
//
// Privacy rule: these functions only ever render what the anonymous API
// returns. The API enforces public+approved (library), public visibility
// (posts) and profile visibility; a 404 from the API renders the plain
// shell with X-Robots-Tag: noindex so private/unapproved/missing items
// are never indexed as soft-404s.

export interface PagesContext {
  request: Request;
  env: { API_URL?: string; VITE_API_URL?: string };
  next: () => Promise<Response>;
  params: Record<string, string | string[]>;
}

export function apiOrigin(env: PagesContext["env"]): string {
  return (env.API_URL || env.VITE_API_URL || "https://quillhive.onrender.com")
    .replace(/\/api\/?$/i, "")
    .replace(/\/+$/, "");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function plainText(value: string): string {
  return value
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "X-QuillHive-Prerender": "1" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export interface SeoPage {
  title: string;
  description: string;
  canonical: string;
  image: string;
  ogType?: string;
  jsonLd?: unknown;
  /** Visible prerendered HTML placed inside #root; React replaces it. */
  bodyHtml: string;
  extraMeta?: string;
  robots?: string;
}

export async function renderSeoPage(ctx: PagesContext, page: SeoPage): Promise<Response> {
  const shell = await ctx.next();
  if (!shell.ok || !shell.headers.get("content-type")?.includes("text/html")) return shell;
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description.slice(0, 400));
  const canonical = escapeHtml(page.canonical);
  const image = escapeHtml(page.image);
  const jsonLd = page.jsonLd
    ? `\n    <script type="application/ld+json">${JSON.stringify(page.jsonLd).replace(/</g, "\\u003c")}</script>`
    : "";
  const metadata = `
    <meta name="description" content="${description}" />
    <meta name="robots" content="${escapeHtml(page.robots ?? "index, follow")}" />
    <link rel="canonical" href="${canonical}" />
    <meta property="og:site_name" content="QuillHive" />
    <meta property="og:type" content="${escapeHtml(page.ogType ?? "website")}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:url" content="${canonical}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${image}" />${page.extraMeta ?? ""}${jsonLd}`;
  let html = await shell.text();
  html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`);
  html = html.replace(/<meta\s+(?:name|property)=["'](?:description|keywords|robots|og:[^"']+|twitter:[^"']+)["'][^>]*>\s*/gi, "");
  html = html.replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, "");
  html = html.replace(/<\/head>/i, () => `${metadata}\n  </head>`);
  html = html.replace(/(<div id="root"[^>]*>)/i, (m) => `${m}${page.bodyHtml}`);
  const headers = new Headers(shell.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "public, max-age=60, s-maxage=300, stale-while-revalidate=600");
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("etag");
  return new Response(html, { status: shell.status, statusText: shell.statusText, headers });
}

/** Plain shell, explicitly not indexable (private/missing/unapproved). */
export async function renderNoindexShell(ctx: PagesContext): Promise<Response> {
  const shell = await ctx.next();
  const headers = new Headers(shell.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("cache-control", "private, no-store");
  return new Response(shell.body, { status: shell.status, statusText: shell.statusText, headers });
}

export function absoluteImage(raw: string | null | undefined, origin: string, api: string): string {
  if (!raw) return `${origin}/opengraph.jpg`;
  try {
    return new URL(raw, api).toString();
  } catch {
    return `${origin}/opengraph.jpg`;
  }
}
