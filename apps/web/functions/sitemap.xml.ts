import { apiOrigin, type PagesContext } from "./_lib/seo";

// Dynamic sitemap (public posts, profiles, library topics) from the API,
// replacing the old _redirects proxy to a hard-coded API host. If the API
// is unreachable, fall through to the static sitemap.xml asset so
// crawlers always get a valid sitemap.
export async function onRequestGet(ctx: PagesContext): Promise<Response> {
  try {
    const res = await fetch(`${apiOrigin(ctx.env)}/sitemap.xml`, {
      headers: { Accept: "application/xml" },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const body = await res.text();
      if (body.includes("<urlset")) {
        return new Response(body, {
          headers: {
            "content-type": "application/xml; charset=utf-8",
            "cache-control": "public, max-age=1800, s-maxage=1800",
          },
        });
      }
    }
  } catch { /* fall through to static asset */ }
  return ctx.next();
}
