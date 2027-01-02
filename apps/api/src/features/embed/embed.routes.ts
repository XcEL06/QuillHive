import { Router } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { z } from "zod";
import { db } from "@workspace/db";
import { postsTable, usersTable } from "@workspace/db/schema";
import { eq, and } from "drizzle-orm";
import { validateParams } from "../../middleware/validate";
import { requireAuth } from "../../middleware/admin";
import { publicPostCondition } from "../posts/postVisibility";
import { escapeHtmlAttr, escapeHtmlText, safeHttpUrl } from "../../lib/htmlEscape";
import { fetchPublicHttpUrl, readResponseTextCapped } from "../../lib/ssrf";
import { rateLimit } from "../../middleware/rateLimit";

export const embedRouter = Router();

const linkPreviewQuery = z.object({ url: z.string().url().max(2048) });
const MAX_HTML_BYTES = 1_000_000;

function decodeHtml(value: string): string {
  return value
    .replace(/&#x([\da-f]+);?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, decimal: string) => String.fromCodePoint(parseInt(decimal, 10)))
    .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .trim();
}

function readMeta(html: string, property: string): string | null {
  const tagPattern = /<meta\b[^>]*>/gi;
  for (const tag of html.matchAll(tagPattern)) {
    const content = tag[0].match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
    const name = tag[0].match(/\b(?:property|name)\s*=\s*["']([^"']*)["']/i)?.[1]?.toLowerCase();
    if (name === property && content) return decodeHtml(content).slice(0, 500);
  }
  return null;
}

export async function fetchLinkPreview(rawUrl: string) {
  // Every hop (initial URL + each redirect) is SSRF-validated, including
  // IPv6-mapped/translation encodings of private addresses; the body is
  // read with a hard cap so a hostile page cannot exhaust memory.
  const { response, url } = await fetchPublicHttpUrl(
    rawUrl,
    {
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'QuillHiveLinkPreview/1.0' },
      signal: AbortSignal.timeout(5000),
    },
    { maxRedirects: 3 },
  );
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || !/(?:text\/html|application\/xhtml\+xml)/i.test(contentType)) {
    throw new Error('Unsupported page');
  }
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_HTML_BYTES) throw new Error('Page too large');
  const { text: html, truncated } = await readResponseTextCapped(response, MAX_HTML_BYTES);
  if (truncated) throw new Error('Page too large');
  const title = readMeta(html, 'og:title') || decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').slice(0, 200);
  const image = readMeta(html, 'og:image');
  const description = readMeta(html, 'og:description') || readMeta(html, 'description');
  // Only http(s) preview images may reach the client; a page must not be
  // able to smuggle javascript:/data: URLs into an <img>/link sink.
  let safeImage: string | null = null;
  if (image) {
    try {
      const resolved = new URL(image, url);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        safeImage = resolved.toString();
      }
    } catch { /* unusable og:image */ }
  }
  return {
    url: url.toString(),
    title: title || url.hostname,
    image: safeImage,
    description: description || null,
  };
}

embedRouter.get('/link-preview', requireAuth, rateLimit({ windowMs: 60_000, max: 30, prefix: "link-preview" }), async (req, res) => {
  const parsed = linkPreviewQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'A valid URL is required.' });
  try {
    return res.json(await fetchLinkPreview(parsed.data.url));
  } catch {
    return res.status(422).json({ error: 'Unable to preview this URL.' });
  }
});

const idParams = z.object({ id: z.coerce.number().int().positive() });

embedRouter.get("/:id", validateParams(idParams), async (req, res) => {
  const [post] = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      excerpt: postsTable.excerpt,
      content: postsTable.content,
      imageUrl: postsTable.imageUrl,
      createdAt: postsTable.createdAt,
      authorId: postsTable.authorId,
      authorName: usersTable.displayName,
      authorUsername: usersTable.username,
      authorAvatar: usersTable.avatarUrl,
    })
    .from(postsTable)
    .innerJoin(usersTable, eq(postsTable.authorId, usersTable.id))
    .where(and(eq(postsTable.id, Number(req.params.id)), publicPostCondition()));

  if (!post) return res.status(404).send("<p>Post not found</p>");

  const origin = getAppUrl();
  const postUrl = `${origin.replace(/\/+$/, "")}/post/${post.id}`;
  // Only http(s) media URLs may reach attributes; anything else
  // (javascript:, data:text/html, quote-breakout payloads) is dropped.
  const image = safeHttpUrl(post.imageUrl);
  const avatar = safeHttpUrl(post.authorAvatar);
  const excerpt = post.excerpt || post.content?.replace(/<[^>]+>/g, "").slice(0, 200) || "";
  const safeTitle = escapeHtmlText(post.title || "QuillHive Post");
  const safeExcerpt = escapeHtmlText(excerpt);
  const safeAuthor = escapeHtmlText(post.authorName || post.authorUsername);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${safeTitle} - QuillHive</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;background:#0f0f11;color:#e2e2e6;min-height:100vh;display:flex;align-items:center;justify-content:center}
.card{max-width:480px;width:100%;border:1px solid #27272a;border-radius:12px;overflow:hidden;background:#18181b}
.img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block}
.body{padding:16px}
.title{font-size:1.1rem;font-weight:700;line-height:1.3;margin-bottom:8px;color:#f4f4f5}
.excerpt{font-size:.875rem;color:#a1a1aa;line-height:1.5;margin-bottom:12px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.footer{display:flex;align-items:center;justify-content:space-between;font-size:.75rem;color:#71717a}
.author{display:flex;align-items:center;gap:6px}
.avatar{width:20px;height:20px;border-radius:50%;background:#3f3f46}
.btn{background:#8b5cf6;color:#fff;border:none;padding:6px 12px;border-radius:6px;font-size:.75rem;font-weight:600;cursor:pointer;text-decoration:none;display:inline-block}
.quillhive{font-weight:700;background:linear-gradient(135deg,#8b5cf6,#ec4899);-webkit-background-clip:text;-webkit-text-fill-color:transparent}
</style>
</head>
<body>
<div class="card">
${image ? `<img class="img" src="${escapeHtmlAttr(image)}" alt=""/>` : ""}
<div class="body">
<div class="title">${safeTitle}</div>
<div class="excerpt">${safeExcerpt}</div>
<div class="footer">
<div class="author">
${avatar ? `<img class="avatar" src="${escapeHtmlAttr(avatar)}" alt=""/>` : `<div class="avatar"></div>`}
<span>${safeAuthor}</span>
</div>
<a class="btn" href="${escapeHtmlAttr(postUrl)}" target="_blank" rel="noopener noreferrer">Read on <span class="quillhive">QuillHive</span></a>
</div>
</div>
</div>
</body>
</html>`;

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-Frame-Options", "ALLOWALL");
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; frame-ancestors *; base-uri 'none'");
  return res.send(html);
});

embedRouter.get("/:id/meta", validateParams(idParams), async (req, res) => {
  const [post] = await db
    .select({ id: postsTable.id, title: postsTable.title })
    .from(postsTable)
    .where(and(eq(postsTable.id, Number(req.params.id)), publicPostCondition()));
  if (!post) return res.status(404).json({ error: "Not found" });
  const origin = (getAppUrl()).replace(/\/+$/, "");
  const embedUrl = `${origin}/embed/${post.id}`;
  return res.json({
    iframe: `<iframe src="${escapeHtmlAttr(embedUrl)}" width="500" height="280" frameborder="0" scrolling="no" style="border-radius:12px;border:1px solid #27272a;overflow:hidden" allowfullscreen></iframe>`,
    url: embedUrl,
  });
});
