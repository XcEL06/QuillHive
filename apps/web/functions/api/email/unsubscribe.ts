import { apiOrigin, type PagesContext } from "../../_lib/seo";

// Emailed unsubscribe links point at the canonical app origin
// (APP_URL/api/email/unsubscribe). Pages has no /api proxy, so without
// this function those links landed on the SPA and never unsubscribed
// anyone. Proxy GET (link click) and POST (RFC 8058 one-click) to the API.
async function proxy(ctx: PagesContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const target = `${apiOrigin(ctx.env)}/api/email/unsubscribe${url.search}`;
  try {
    const res = await fetch(target, {
      method: ctx.request.method,
      headers: { "content-type": ctx.request.headers.get("content-type") ?? "application/x-www-form-urlencoded" },
      body: ctx.request.method === "POST" ? await ctx.request.text() : undefined,
      signal: AbortSignal.timeout(5000),
    });
    return new Response(res.body, {
      status: res.status,
      headers: {
        "content-type": res.headers.get("content-type") ?? "text/html; charset=utf-8",
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex, nofollow",
      },
    });
  } catch {
    return new Response(
      "<h1>Something went wrong</h1><p>We could not process your unsubscribe right now. Please try the link again, or turn off weekly emails in QuillHive Settings.</p>",
      { status: 502, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" } },
    );
  }
}

export const onRequestGet = proxy;
export const onRequestPost = proxy;
