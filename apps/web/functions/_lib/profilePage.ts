import {
  absoluteImage, apiOrigin, escapeHtml, fetchJson,
  renderNoindexShell, renderSeoPage, type PagesContext,
} from "./seo";

interface ProfileResponse {
  user?: {
    username: string; displayName?: string; bio?: string | null;
    headline?: string | null; avatarUrl?: string | null;
    profileVisibility?: string; showInSearch?: boolean;
  };
}

// Shared by /profile/:username (canonical) and /u/:username (alias).
// The anonymous API enforces profile visibility; users who opted out
// of search (showInSearch=false) still get share previews but are
// served noindex and are absent from the sitemap.
export async function profilePage(ctx: PagesContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const username = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "");
  if (!username) return ctx.next();
  const api = apiOrigin(ctx.env);
  const data = await fetchJson<ProfileResponse>(
    `${api}/api/users/${encodeURIComponent(username)}`,
  );
  const user = data?.user;
  if (!user?.username) return renderNoindexShell(ctx);
  const name = user.displayName || user.username;
  const description = (user.bio || user.headline ||
    `Discover ${name}'s work on QuillHive - where everyone grows, gets discovered, and finds real opportunities.`).slice(0, 300);
  const canonical = `${url.origin}/profile/${encodeURIComponent(user.username)}`;
  const indexable = user.profileVisibility === "public" && user.showInSearch !== false;
  return renderSeoPage(ctx, {
    title: `${name} (@${user.username}) - QuillHive`,
    description,
    canonical,
    image: absoluteImage(user.avatarUrl, url.origin, api),
    ogType: "profile",
    robots: indexable ? "index, follow" : "noindex, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      url: canonical,
      mainEntity: {
        "@type": "Person",
        name,
        alternateName: `@${user.username}`,
        description,
        url: canonical,
      },
    },
    bodyHtml: `<main><h1>${escapeHtml(name)}</h1><p>@${escapeHtml(user.username)}</p><p>${escapeHtml(description)}</p></main>`,
  });
}
