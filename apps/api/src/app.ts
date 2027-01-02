import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { appUrl as getAppUrl } from "./lib/appUrl";
import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import pinoHttp from "pino-http";
import path from "path";
import { existsSync, readFileSync } from "fs";
import router from "./routes";
import { logger } from "./lib/logger";
import { rateLimit } from "./middleware/rateLimit";
import { securityHeaders } from "./middleware/securityHeaders";
import { sitemapRouter } from "./features/distribution/sitemap.routes";
import { rssRouter } from "./features/distribution/rss.routes";
import { activityPubRouter } from "./features/distribution/activitypub.routes";
import { db } from "@workspace/db";
import { groupsTable, groupSlugHistoryTable, postsTable, usersTable } from "@workspace/db/schema";
import { eq, and, isNull, ne } from "drizzle-orm";
import { emitEvent, recordRequest } from "./lib/events";
import { recordError, recordRequestForAnomaly } from "./lib/alertEngine";
import { getApiErrorMessage } from "./lib/api-errors";
import { validateBearerTokenState } from "./middleware/admin";
import { isAllowedOrigin } from "./lib/corsOrigins";
import { refreshCookieMiddleware } from "./lib/refreshCookie";
import { escapeHtmlAttr, escapeHtmlText, jsonForScript, safeHttpUrl } from "./lib/htmlEscape";
import { publicPostCondition } from "./features/posts/postVisibility";
import { maintenanceModeGate } from "./middleware/featureFlag";
import { captureError } from "./lib/sentry";

const app: Express = express();
app.disable('x-powered-by');

// Trust exactly one proxy hop in production so req.ip is the real client
// behind Render/Railway/Fly without trusting spoofable x-forwarded-for
// entries beyond that hop. Override with TRUST_PROXY_HOPS if the
// deployment topology changes.
if (process.env.NODE_ENV === "production") {
  const hops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? "1", 10);
  app.set("trust proxy", Number.isFinite(hops) && hops >= 0 ? hops : 1);
}

app.use(
  pinoHttp({
    logger,
    // Health checks (Render + keep-alive ping) would otherwise write a
    // log line every few minutes forever; they carry no signal.
    autoLogging: {
      ignore: (req) => req.url === "/api/healthz" || req.url === "/healthz",
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(securityHeaders);
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers["x-no-compression"]) return false;
      // Never gzip a Range response: it breaks byte-range semantics
      // and forces full re-downloads of media.
      if (req.headers.range) return false;
      return compression.filter(req, res);
    },
  }),
);
// Credentialed CORS only for configured app origins (see lib/corsOrigins).
// Preview subdomains are NOT trusted by default.
app.use(cors({
  origin: (origin, callback) => {
    if (isAllowedOrigin(origin)) callback(null, true);
    else callback(new Error("Not allowed by CORS"));
  },
  credentials: true,
}));
app.use(cookieParser());
app.use(rateLimit({ windowMs: 60_000, max: 300, prefix: "global" }));

// Body-size limits per route class: a small default JSON limit, with the
// large limit only on the upload endpoints (base64 media up to the 50 MB
// file cap). Previously every route accepted 70 MB pre-auth.
const jsonVerify = (req: express.Request & { rawBody?: Buffer }, _res: Response, buf: Buffer) => {
  if (req.url?.includes("/boost/webhook") || req.url?.includes("/boost/stripe/webhook") || req.url?.includes("/ads/stripe/webhook") || req.url?.includes("/payments/stripe/webhook")) {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  }
};
const defaultJsonParser = express.json({ limit: "1mb", verify: jsonVerify });
const uploadJsonParser = express.json({ limit: "70mb", verify: jsonVerify });
app.use((req, res, next) => {
  const isUploadPath = req.path === "/api/upload" || req.path === "/api/file";
  if (isUploadPath && req.method === "POST") {
    // Do not buffer tens of MB for unauthenticated callers.
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    return uploadJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: "100kb" }));
// Refresh token -> httpOnly cookie for browsers (see lib/refreshCookie).
// Must run after cookie/JSON parsing and before the router.
app.use(refreshCookieMiddleware);

// Local uploads are served only through GET /api/file/:id, which enforces
// private-category and pending-review access checks. The previous
// unauthenticated /uploads static mount bypassed those checks entirely.

// Request + anomaly counters (must run before routes)
app.use((req, _res, next) => {
  if (req.path.startsWith("/api")) {
    recordRequest();
    recordRequestForAnomaly();
  }
  next();
});

// Public feature flags - read-only, no auth required. Every flag is
// exposed so the web app never guesses a default the server disagrees
// with. No HTTP caching: an admin toggle must reflect on the next reload.
app.get("/api/features", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const { getAllFeatureFlags } = await import("./lib/featureFlags");
    return res.json(await getAllFeatureFlags());
  } catch {
    // Keep the public contract stable even when the settings table is
    // temporarily unavailable: serve the code defaults (maintenance and
    // creator earnings off, core creation on) rather than a partial map
    // the client would fill with its own guesses.
    const { DEFAULT_FEATURE_FLAGS } = await import("./lib/featureFlags");
    return res.json({ ...DEFAULT_FEATURE_FLAGS });
  }
});

app.use("/api", validateBearerTokenState);
app.use(maintenanceModeGate);
app.use("/api", router);
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Capture API errors → owner intelligence (after routes, before SPA)
app.use((err: Error & { statusCode?: number }, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.path.startsWith("/api")) return next(err);
  recordError();
  const status = err.statusCode || 500;
  if (status >= 500) {
    captureError(err, {
      tags: { source: "express", route: req.path },
      extra: { method: req.method, statusCode: status },
    });
    emitEvent({
      type: "SYSTEM_ERROR",
      severity: status >= 500 ? "high" : "medium",
      message: err.message?.slice(0, 200) || "Unhandled API error",
      metadata: {
        route: req.path,
        method: req.method,
        statusCode: status,
        errorName: err.name,
      },
    });
  }
  if (res.headersSent) return next(err);
  res.status(status).json({ error: getApiErrorMessage(status, err.message) });
});

// Public distribution endpoints served at the root for clean URLs
app.use(sitemapRouter);
app.use(rssRouter);
app.use(activityPubRouter);

const webDist = path.resolve(process.cwd(), "../web/dist");

// ── Dynamic OG meta injection for social sharing ──────────────────────────
// Only fires for real browser navigations (Accept: text/html), not API calls.
// Reads the built index.html and replaces placeholder meta tags with real data.
const getIndexHtml = (() => {
  let cached: string | null = null;
  return () => {
    if (!cached) {
      const indexPath = path.join(webDist, "index.html");
      if (existsSync(indexPath)) cached = readFileSync(indexPath, "utf-8");
    }
    return cached;
  };
})();

function injectOgMeta(html: string, meta: {
  title: string;
  description: string;
  image: string;
  url: string;
  /** Owner opted out of search indexing (showInSearch=false). */
  noindex?: boolean;
}): string {
  const fallbackImage = `${getAppUrl()}/opengraph.jpg`;
  const img = safeHttpUrl(meta.image, fallbackImage);
  const inject = `${meta.noindex ? '\n    <meta name="robots" content="noindex, nofollow" />' : ""}
    <meta property="og:title" content="${escapeHtmlAttr(meta.title)}" />
    <meta property="og:description" content="${escapeHtmlAttr(meta.description)}" />
    <meta property="og:image" content="${escapeHtmlAttr(img)}" />
    <meta property="og:url" content="${escapeHtmlAttr(meta.url)}" />
    <meta property="og:type" content="article" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtmlAttr(meta.title)}" />
    <meta name="twitter:description" content="${escapeHtmlAttr(meta.description)}" />
    <meta name="twitter:image" content="${escapeHtmlAttr(img)}" />`;
  return html.replace("</head>", inject + "\n  </head>");
}

app.get("/post/:id", async (req, res, next) => {
  if (!req.accepts("html")) return next();
  const html = getIndexHtml();
  if (!html) return next();
  try {
    const [post] = await db
      .select({
        title: postsTable.title,
        content: postsTable.content,
        excerpt: postsTable.excerpt,
        imageUrl: postsTable.imageUrl,
        authorName: usersTable.displayName,
      })
      .from(postsTable)
      .innerJoin(usersTable, eq(postsTable.authorId, usersTable.id))
      .where(and(
        eq(postsTable.id, Number(req.params.id)),
        publicPostCondition(),
      ));
    if (!post) return next();
    const origin = getAppUrl();
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    res.send(injectOgMeta(html, {
      title: post.title || "A post on QuillHive",
      description: (post.excerpt || (post.content ?? "").replace(/<[^>]+>/g, "").slice(0, 160)).trim(),
      image: post.imageUrl || "",
      url: `${origin}/post/${Number(req.params.id)}`,
    }));
  } catch {
    next();
  }
});


// ── Public group SEO (/g/:slug and /groups/:slug) ─────────────────────────
// Public groups only: private/secret/archived/deleted groups get the
// plain SPA shell with no group metadata in OG tags.
async function groupOgHandler(req: Request, res: Response, next: NextFunction) {
  if (!req.accepts("html")) return next();
  const html = getIndexHtml();
  if (!html) return next();
  try {
    const identifier = String(req.params.identifier ?? "");
    const numericId = /^\d+$/.test(identifier) ? Number(identifier) : null;
    let [group] = await db
      .select({
        name: groupsTable.name,
        slug: groupsTable.slug,
        description: groupsTable.description,
        avatarUrl: groupsTable.avatarUrl,
        iconImage: groupsTable.iconImage,
        coverUrl: groupsTable.coverUrl,
      })
      .from(groupsTable)
      .where(and(
        numericId !== null ? eq(groupsTable.id, numericId) : eq(groupsTable.slug, identifier.toLowerCase()),
        ne(groupsTable.privacy, "private"),
        ne(groupsTable.type, "secret"),
        eq(groupsTable.isArchived, false),
        eq(groupsTable.isDeleted, false),
      ))
      .limit(1);
    if (!group && numericId === null) {
      const [historical] = await db.select({ groupId: groupSlugHistoryTable.groupId })
        .from(groupSlugHistoryTable).where(eq(groupSlugHistoryTable.slug, identifier.toLowerCase()));
      if (historical) {
        [group] = await db.select({
          name: groupsTable.name, slug: groupsTable.slug, description: groupsTable.description,
          avatarUrl: groupsTable.avatarUrl, iconImage: groupsTable.iconImage, coverUrl: groupsTable.coverUrl,
        }).from(groupsTable).where(and(
          eq(groupsTable.id, historical.groupId),
          ne(groupsTable.privacy, "private"),
          ne(groupsTable.type, "secret"),
          eq(groupsTable.isArchived, false),
          eq(groupsTable.isDeleted, false),
        )).limit(1);
      }
    }
    if (!group) return next();
    const origin = getAppUrl();
    const pageUrl = `${origin}/g/${encodeURIComponent(group.slug)}`;
    const description = (group.description || `${group.name} on QuillHive.`).slice(0, 160);
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    return res.send(injectOgMeta(html, {
      title: `${group.name} - QuillHive`,
      description,
      image: group.coverUrl || group.avatarUrl || group.iconImage || "",
      url: pageUrl,
    }));
  } catch {
    return next();
  }
}
app.get("/g/:identifier", groupOgHandler);
app.get("/groups/:identifier", groupOgHandler);

app.get("/profile/:username", async (req, res, next) => {
  if (!req.accepts("html")) return next();
  const html = getIndexHtml();
  if (!html) return next();
  try {
    const [user] = await db
      .select({
        displayName: usersTable.displayName,
        bio: usersTable.bio,
        avatarUrl: usersTable.avatarUrl,
        showInSearch: usersTable.showInSearch,
      })
      .from(usersTable)
      .where(and(
        eq(usersTable.username, req.params.username),
        eq(usersTable.profileVisibility, "public"),
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
        isNull(usersTable.deactivatedAt),
      ));
    if (!user) return next();
    const origin = getAppUrl();
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    res.send(injectOgMeta(html, {
      title: `${user.displayName || req.params.username} on QuillHive`,
      description: (user.bio || `Discover ${user.displayName || req.params.username}'s work on QuillHive - where everyone grows, gets discovered, and finds real opportunities.`).slice(0, 160),
      image: user.avatarUrl || "",
      url: `${origin}/profile/${encodeURIComponent(req.params.username)}`,
      noindex: user.showInSearch === false,
    }));
  } catch {
    next();
  }
});

// ── Library entry SEO ─────────────────────────────────────────────────────────
app.get("/library/:slug", async (req, res, next) => {
  if (!req.accepts("html")) return next();
  const html = getIndexHtml();
  if (!html) return next();
  try {
    const { libraryEntriesTable: libTable } = await import("@workspace/db/schema");
    const { eq: _eq, and: _and } = await import("drizzle-orm");
    const [entry] = await db
      .select({
        title: libTable.title,
        summary: libTable.summary,
        thumbnailUrl: libTable.thumbnailUrl,
        schemaType: libTable.schemaType,
        contentType: libTable.contentType,
        tags: libTable.tags,
        publishedAt: libTable.publishedAt,
        updatedAt: libTable.updatedAt,
        slug: libTable.slug,
        authorName: usersTable.displayName,
        authorUsername: usersTable.username,
        authorAvatarUrl: usersTable.avatarUrl,
        authorProfileVisibility: usersTable.profileVisibility,
        authorShowInSearch: usersTable.showInSearch,
        authorIsDeleted: usersTable.isDeleted,
        authorIsBanned: usersTable.isBanned,
      })
      .from(libTable)
      .innerJoin(usersTable, _eq(usersTable.id, libTable.authorId))
      .where(
        _and(
          _eq(libTable.slug, req.params.slug),
          _eq(libTable.isPublic, true),
          _eq(libTable.isApproved, true),
        ),
      )
      .limit(1);
    if (!entry) return next();
    const origin = getAppUrl();
    const pageUrl = `${origin}/library/${encodeURIComponent(entry.slug)}`;
    const imageUrl = safeHttpUrl(entry.thumbnailUrl, `${origin}/opengraph.jpg`);
    const tags = Array.isArray(entry.tags) ? (entry.tags as string[]).join(", ") : "";
    const authorIsPublic = entry.authorProfileVisibility === "public" && !entry.authorIsDeleted && !entry.authorIsBanned;
    const authorName = authorIsPublic ? entry.authorName : "QuillHive member";
    const schemaOrg = jsonForScript({
      "@context": "https://schema.org",
      "@type": entry.schemaType ?? "Article",
      headline: entry.title,
      description: entry.summary,
      image: imageUrl,
      url: pageUrl,
      datePublished: entry.publishedAt,
      dateModified: entry.updatedAt,
      keywords: tags,
      author: {
        "@type": "Person",
        name: authorName,
        ...(authorIsPublic ? {
          url: `${origin}/u/${entry.authorUsername}`,
          image: safeHttpUrl(entry.authorAvatarUrl) || undefined,
        } : {}),
      },
      publisher: {
        "@type": "Organization",
        name: "QuillHive Library",
        url: `${origin}/library`,
        logo: { "@type": "ImageObject", url: `${origin}/images/logo-icon.png` },
      },
    });
    const inject = `
    <title>${escapeHtmlText(entry.title)} - QuillHive Library</title>
    <meta name="description" content="${escapeHtmlAttr(entry.summary)}" />
    <meta name="keywords" content="${escapeHtmlAttr(tags)}" />
    <meta name="author" content="${escapeHtmlAttr(authorName ?? "")}" />
    <meta name="robots" content="${authorIsPublic && entry.authorShowInSearch === false ? "noindex, nofollow" : "index, follow"}" />
    <link rel="canonical" href="${escapeHtmlAttr(pageUrl)}" />
    <meta property="og:title" content="${escapeHtmlAttr(entry.title)}" />
    <meta property="og:description" content="${escapeHtmlAttr(entry.summary)}" />
    <meta property="og:image" content="${escapeHtmlAttr(imageUrl)}" />
    <meta property="og:url" content="${escapeHtmlAttr(pageUrl)}" />
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="QuillHive Library" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtmlAttr(entry.title)}" />
    <meta name="twitter:description" content="${escapeHtmlAttr(entry.summary)}" />
    <meta name="twitter:image" content="${escapeHtmlAttr(imageUrl)}" />
    <script type="application/ld+json">${schemaOrg}</script>`;
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    return res.send(html.replace("</head>", inject + "\n  </head>"));
  } catch {
    return next();
  }
});

// ── Public profile SEO (/u/:username) ────────────────────────────────────────
app.get("/u/:username", async (req, res, next) => {
  if (!req.accepts("html")) return next();
  const html = getIndexHtml();
  if (!html) return next();
  try {
    const [user] = await db
      .select({
        displayName: usersTable.displayName,
        username: usersTable.username,
        bio: usersTable.bio,
        headline: usersTable.headline,
        avatarUrl: usersTable.avatarUrl,
        location: usersTable.location,
        country: usersTable.country,
        website: usersTable.website,
        showWebsite: usersTable.showWebsite,
        showLocation: usersTable.showLocation,
        showInSearch: usersTable.showInSearch,
      })
      .from(usersTable)
      .where(and(
        eq(usersTable.username, req.params.username),
        eq(usersTable.profileVisibility, "public"),
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
        isNull(usersTable.deactivatedAt),
      ))
      .limit(1);
    if (!user) return next();
    const origin = getAppUrl();
    const profileUrl = `${origin}/u/${encodeURIComponent(user.username)}`;
    const description = (
      user.bio ? user.bio.slice(0, 160) :
      user.headline ? user.headline :
      `${user.displayName}'s creative profile on QuillHive.`
    );
    const image = safeHttpUrl(user.avatarUrl, `${origin}/opengraph.jpg`);
    const personSchema = jsonForScript({
      "@context": "https://schema.org",
      "@type": "Person",
      name: user.displayName,
      url: profileUrl,
      image,
      description,
      ...(user.showWebsite && safeHttpUrl(user.website) ? { sameAs: [safeHttpUrl(user.website)] } : {}),
      ...(user.showLocation && (user.location || user.country)
        ? { homeLocation: { "@type": "Place", name: [user.location, user.country].filter(Boolean).join(", ") } }
        : {}),
      worksFor: { "@type": "Organization", name: "QuillHive", url: origin },
    });
    const inject = `
    <title>${escapeHtmlText(user.displayName ?? "")} (@${escapeHtmlText(user.username)}) - QuillHive</title>
    <meta name="description" content="${escapeHtmlAttr(description)}" />
    <meta name="robots" content="${user.showInSearch === false ? "noindex, nofollow" : "index, follow"}" />
    <link rel="canonical" href="${escapeHtmlAttr(profileUrl)}" />
    <meta property="og:title" content="${escapeHtmlAttr(`${user.displayName ?? ""} on QuillHive`)}" />
    <meta property="og:description" content="${escapeHtmlAttr(description)}" />
    <meta property="og:image" content="${escapeHtmlAttr(image)}" />
    <meta property="og:url" content="${escapeHtmlAttr(profileUrl)}" />
    <meta property="og:type" content="profile" />
    <meta property="og:site_name" content="QuillHive" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="${escapeHtmlAttr(`${user.displayName ?? ""} (@${user.username})`)}" />
    <meta name="twitter:description" content="${escapeHtmlAttr(description)}" />
    <meta name="twitter:image" content="${escapeHtmlAttr(image)}" />
    <script type="application/ld+json">${personSchema}</script>`;
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    return res.send(html.replace("</head>", inject + "\n  </head>"));
  } catch {
    return next();
  }
});
// ── End OG meta injection ──────────────────────────────────────────────────

if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.use((req, res, next) => {
    if (req.path.startsWith("/api")) {
      next();
      return;
    }
    res.sendFile(path.join(webDist, "index.html"));
  });
}

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  // Body-parser failures get stable client-facing shapes.
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large" });
  }
  if (err instanceof SyntaxError && "body" in err) {
    return res.status(400).json({ error: "Invalid JSON body" });
  }
  if (err?.message === "Not allowed by CORS") {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  logger.error({ err, path: req.path, method: req.method }, "Unhandled request error");
  const status = err.status || err.statusCode || 500;
  return res.status(status).json({
    error: status >= 500
      ? "Something went wrong on our end. Please try again."
      : (err.message || "Request failed"),
  });
});

export default app;
