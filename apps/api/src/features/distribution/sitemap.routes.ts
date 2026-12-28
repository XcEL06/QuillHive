import { Router, type IRouter, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { db } from "@workspace/db";
import { postsTable, usersTable, libraryEntriesTable, groupsTable } from "@workspace/db/schema";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { publicPostCondition } from "../posts/postVisibility";

const SITEMAP_LIMIT = 5000;

function originFor(req: Request): string {
  return getAppUrl();
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export const sitemapRouter: IRouter = Router();

sitemapRouter.get("/robots.txt", (req: Request, res: Response) => {
  const origin = originFor(req);
  const body = [
    "User-agent: *",
    "Allow: /",
    "Allow: /library",
    "Allow: /library/",
    "Disallow: /api/",
    "Disallow: /admin",
    "Disallow: /settings",
    "Disallow: /messages",
    "Disallow: /notifications",
    "Disallow: /onboarding",
    "Disallow: /write",
    "Disallow: /library/new",
    "Disallow: /saved",
    "Disallow: /drafts",
    "Disallow: /archive",
    "Disallow: /workspace",
    "Disallow: /income",
    "Disallow: /analytics",
    "Disallow: /ads",
    "Disallow: /promotions",
    "Disallow: /dashboard",
    "Disallow: /support",
    "Disallow: /login",
    "Disallow: /signup",
    "Disallow: /forgot-password",
    "Disallow: /reset-password",
    "Disallow: /verify-email",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");
  res.set("Content-Type", "text/plain; charset=utf-8");
  res.set("Cache-Control", "public, max-age=3600");
  res.send(body);
});

// Sitemap generation scans up to 3x SITEMAP_LIMIT rows; cache the rendered
// XML in memory so crawler hits do not repeat those queries every time.
const sitemapCache = new Map<string, { at: number; xml: string }>();
const SITEMAP_CACHE_MS = 30 * 60_000;

sitemapRouter.get("/sitemap.xml", async (req: Request, res: Response) => {
  const origin = originFor(req);
  const cached = sitemapCache.get(origin);
  if (cached && Date.now() - cached.at < SITEMAP_CACHE_MS) {
    res.set("Content-Type", "application/xml; charset=utf-8");
    res.set("Cache-Control", "public, max-age=1800");
    return res.send(cached.xml);
  }
  try {
    const posts = await db
      .select({ id: postsTable.id, updatedAt: postsTable.updatedAt })
      .from(postsTable)
      .where(publicPostCondition())
      .orderBy(desc(postsTable.updatedAt))
      .limit(SITEMAP_LIMIT);

    const users = await db
      .select({ username: usersTable.username, updatedAt: usersTable.id })
      .from(usersTable)
      .where(and(
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
        eq(usersTable.profileVisibility, "public"),
        eq(usersTable.showInSearch, true),
      ))
      .limit(SITEMAP_LIMIT);

    const staticPaths = ["/", "/explore", "/trending", "/library", "/about", "/contact", "/privacy", "/terms", "/content-policy", "/copyright", "/community-guidelines"];

    const urls: string[] = [];
    for (const p of staticPaths) {
      urls.push(`<url><loc>${escapeXml(`${origin}${p}`)}</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`);
    }
    for (const post of posts) {
      const last = post.updatedAt instanceof Date ? post.updatedAt.toISOString() : new Date().toISOString();
      urls.push(
        `<url><loc>${escapeXml(`${origin}/post/${post.id}`)}</loc><lastmod>${last}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`,
      );
    }
    for (const user of users) {
      urls.push(
        `<url><loc>${escapeXml(`${origin}/profile/${user.username}`)}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>`,
      );
    }

    // Library entries
    const libraryEntries = await db
      .select({
        slug: libraryEntriesTable.slug,
        updatedAt: libraryEntriesTable.updatedAt,
        isFeatured: libraryEntriesTable.isFeatured,
      })
      .from(libraryEntriesTable)
      .innerJoin(usersTable, eq(usersTable.id, libraryEntriesTable.authorId))
      .where(and(
        eq(libraryEntriesTable.isPublic, true),
        eq(libraryEntriesTable.isApproved, true),
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
      ))
      .orderBy(desc(libraryEntriesTable.publishedAt))
      .limit(SITEMAP_LIMIT);

    for (const e of libraryEntries) {
      const last = e.updatedAt instanceof Date ? e.updatedAt.toISOString().split("T")[0] : new Date().toISOString().split("T")[0];
      urls.push(`<url><loc>${escapeXml(`${origin}/library/${e.slug}`)}</loc><lastmod>${last}</lastmod><changefreq>monthly</changefreq><priority>${e.isFeatured ? "0.9" : "0.7"}</priority></url>`);
    }

    // Public groups only: private/secret/archived/deleted groups are
    // never listed for crawlers.
    const publicGroups = await db
      .select({ slug: groupsTable.slug, createdAt: groupsTable.createdAt })
      .from(groupsTable)
      .where(and(
        ne(groupsTable.privacy, "private"),
        ne(groupsTable.type, "secret"),
        eq(groupsTable.isArchived, false),
        eq(groupsTable.isDeleted, false),
        sql`${groupsTable.slug} <> ''`,
      ))
      .orderBy(desc(groupsTable.createdAt))
      .limit(SITEMAP_LIMIT);
    for (const group of publicGroups) {
      urls.push(
        `<url><loc>${escapeXml(`${origin}/g/${encodeURIComponent(group.slug)}`)}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>`,
      );
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>`;
    sitemapCache.set(origin, { at: Date.now(), xml });
    res.set("Content-Type", "application/xml; charset=utf-8");
    res.set("Cache-Control", "public, max-age=1800");
    res.send(xml);
  } catch {
    // A crawler-facing sitemap must not 500: serve the last good copy,
    // or at least the static public pages, so indexing never stalls.
    const stale = sitemapCache.get(origin);
    if (stale) {
      res.set("Content-Type", "application/xml; charset=utf-8");
      res.set("Cache-Control", "public, max-age=300");
      return res.send(stale.xml);
    }
    const fallbackPaths = ["/", "/explore", "/library", "/about", "/privacy", "/terms", "/content-policy", "/copyright"];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${fallbackPaths.map((path) => `<url><loc>${escapeXml(`${origin}${path}`)}</loc></url>`).join("\n")}\n</urlset>`;
    res.set("Content-Type", "application/xml; charset=utf-8");
    res.set("Cache-Control", "public, max-age=300");
    return res.send(xml);
  }
});
