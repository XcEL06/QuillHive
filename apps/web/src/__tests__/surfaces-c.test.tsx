import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { TrustBadge } from "@/components/trust/TrustBadge";
import { mergeUniquePosts, feedHasMore } from "@/lib/feedPagination";
import { filterSavedPosts, savedPostTypes } from "@/lib/savedPosts";
import { filterSuggestedCreators } from "@/lib/suggestedCreators";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const render = (node: React.ReactNode) =>
  renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

describe("home feed pagination", () => {
  it("dedupes overlapping ranked pages by id", () => {
    const merged = mergeUniquePosts([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }, { id: 3 }]);
    expect(merged.posts.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(merged.added).toBe(1);
  });

  it("stops on short pages and all-duplicate pages", () => {
    expect(feedHasMore(20, 20, 20)).toBe(true);
    expect(feedHasMore(7, 7, 20)).toBe(false);
    expect(feedHasMore(20, 0, 20)).toBe(false);
    expect(feedHasMore(0, 0, 20)).toBe(false);
  });

  it("wires Load More for both tabs and keeps ads off empty feeds", () => {
    const home = read("src/pages/home/Home.tsx");
    expect(home).toContain("feed=following&limit=${FEED_PAGE_LIMIT}&page=${page}");
    expect(home).toContain("type=algorithmic&limit=${FEED_PAGE_LIMIT}&page=${page}");
    expect(home).toContain("home.loadMore");
    expect(home).not.toContain("displayPosts.length === 0 && trailingSponsoredAds");
    // Pill only where the count endpoint is truthful (Explore).
    expect(home).toContain("feedSource === 'explore' && newPostsAvailable > 0");
  });
});

describe("AI badge disclosure", () => {
  it("resolves every payload shape and tolerates absence", () => {
    expect(resolveIsAi({ isAi: true })).toBe(true);
    expect(resolveIsAi({ authorIsAi: true })).toBe(true);
    expect(resolveIsAi({ author: { isAi: true } })).toBe(true);
    expect(resolveIsAi({ trustBadge: { isAi: true } })).toBe(true);
    expect(resolveIsAi({ author: { username: "x" } })).toBe(false);
    expect(resolveIsAi(null, undefined, {})).toBe(false);
  });

  it("renders only for AI accounts", () => {
    expect(render(<AiBadge isAi />)).toContain('data-testid="ai-badge"');
    expect(render(<AiBadge isAi={false} />)).toBe("");
    expect(render(<AiBadge />)).toBe("");
  });

  it("shows through TrustBadge even when level is hidden or withheld", () => {
    // New Voice is hidden on compact surfaces; AI label must remain.
    expect(render(<TrustBadge badge={{ uti: 2, creatorLevel: "new_voice", tier: "restricted", isAi: true }} />))
      .toContain('data-testid="ai-badge"');
    // Score/level withheld by owner privacy; AI label must remain.
    expect(render(<TrustBadge badge={null} isAi />)).toContain('data-testid="ai-badge"');
    expect(render(<TrustBadge badge={null} />)).toBe("");
  });

  it("is wired into Home/Sparks/Network/Search/Talent/Jobs/Services cards", () => {
    for (const file of [
      "src/components/post/PostCard.tsx",
      "src/components/sparks/StoriesRow.tsx",
      "src/components/sparks/StoryViewer.tsx",
      "src/pages/network/Network.tsx",
      "src/pages/search/Search.tsx",
      "src/pages/workspace/TalentPanel.tsx",
      "src/pages/workspace/JobsPanel.tsx",
      "src/pages/workspace/ServicesPanel.tsx",
    ]) {
      expect(read(file), file).toContain("AiBadge");
    }
  });
});

describe("mute/block card hiding", () => {
  it("mute hides the card and block hides every author card", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).toContain("quillhive:author-blocked");
    expect(card).toContain("addEventListener('quillhive:author-blocked'");
    const muteBlock = card.slice(card.indexOf("case 'mute'"), card.indexOf("case 'block'"));
    expect(muteBlock).toContain("setIsHidden(true)");
  });
});

describe("suggested creators filtering", () => {
  it("drops self, duplicates, followed and malformed rows", () => {
    const rows = [
      { id: 1, username: "me", displayName: "Me" },
      { id: 2, username: "a", displayName: "A" },
      { id: 2, username: "a", displayName: "A again" },
      { id: 3, username: "b", displayName: "B", isFollowing: true },
      { id: 4, username: "", displayName: "No name" },
      { id: 5, username: "c", displayName: "C" },
    ];
    expect(filterSuggestedCreators(rows, { id: 1, username: "me" }).map((r) => r.id)).toEqual([2, 5]);
  });

  it("checks res.ok before trusting the payload", () => {
    const home = read("src/pages/home/Home.tsx");
    expect(home).toContain("if (!res.ok) throw new Error(`HTTP ${res.status}`)");
    expect(home).toContain("home.suggestedLoadError");
  });
});

describe("saved search/filter/sort", () => {
  const posts = [
    { id: 1, type: "article", title: "Hive notes", content: "<p>Bees</p>", createdAt: "2026-01-02", likesCount: 3, commentsCount: 9, author: { displayName: "Ada", username: "ada" } },
    { id: 2, type: "poem", title: "Rain", content: "soft rain", createdAt: "2026-01-03", likesCount: 10, commentsCount: 1, author: { displayName: "Bo", username: "bo" } },
    { id: 3, type: "article", title: "Deep work", content: "focus", createdAt: "2026-01-01", likesCount: 5, commentsCount: 5, author: { displayName: "Ada", username: "ada" } },
  ];

  it("searches title/content/author, filters type, sorts", () => {
    expect(filterSavedPosts(posts, { query: "ada" }).map((p) => p.id)).toEqual([1, 3]);
    expect(filterSavedPosts(posts, { query: "bees" }).map((p) => p.id)).toEqual([1]);
    expect(filterSavedPosts(posts, { type: "poem" }).map((p) => p.id)).toEqual([2]);
    expect(filterSavedPosts(posts, { sort: "most_liked" }).map((p) => p.id)).toEqual([2, 3, 1]);
    expect(filterSavedPosts(posts, { sort: "oldest" }).map((p) => p.id)).toEqual([3, 1, 2]);
    expect(savedPostTypes(posts)).toEqual(["article", "poem"]);
  });

  it("bookmark exists on post detail but not in the Sparks viewer", () => {
    expect(read("src/pages/post/PostDetail.tsx")).toContain("button-bookmark-post");
    const viewer = read("src/components/sparks/StoryViewer.tsx");
    expect(viewer).not.toContain("spark-bookmark-");
    expect(viewer).not.toContain("spark-share-");
  });
});

describe("route + dropdown gating", () => {
  it("StudioRoute gates /motion and /motion/upload", () => {
    const app = read("src/App.tsx");
    expect(app).toContain("<StudioRoute><Motion /></StudioRoute>");
    expect(app).toContain("<StudioRoute><MotionUpload /></StudioRoute>");
  });

  it("dropdown has Trust, Income, theme (CV in profile three-dot); Edit Profile NOT in dropdown (profile button + three-dot only)", () => {
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).not.toContain('href="/cv"');
    expect(read("src/pages/profile/Profile.tsx")).toContain("Download / View CV");
    expect(layout).toContain('href="/trust"');
    expect(layout).not.toContain("#trust");
    expect(layout).toContain('creatorIncomeEnabled && (');
    expect(layout).toContain('href="/income"');
    expect(layout).not.toContain('href="/settings#profile"');
    expect(layout).toContain('nav.myProfile');
    expect(layout).toContain("onClick={toggleTheme}");
    expect(layout).not.toContain('href="/trending"');
    // Groups is in the mobile bottom nav, not the dropdown.
    expect(layout).toContain('href: "/groups"');
  });

  it("new-user chip uses creator level, never Restricted", () => {
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).toContain("trustLevelLabel(t, trustInfo.creatorLevel)");
    expect(layout).not.toContain('t("nav.restricted"');
  });

  it("trending has error retry and preserves viewer like-state", () => {
    const trending = read("src/pages/trending/Trending.tsx");
    expect(trending).toContain("trending.loadErrorTitle");
    expect(trending).toContain("void fetchTrending()");
    expect(trending).toContain("user?.id");
  });
});

describe("PWA manifest + install prompt", () => {
  it("manifest icons exist at declared sizes", () => {
    const manifest = JSON.parse(read("public/manifest.json"));
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    const sizes = manifest.icons.map((icon: any) => `${icon.src}:${icon.sizes}:${icon.purpose}`);
    expect(sizes).toContain("/images/logo-icon-192.png:192x192:any");
    expect(sizes).toContain("/images/logo-icon.png:512x512:any");
    for (const icon of manifest.icons) {
      expect(readFileSync(join(process.cwd(), "public", icon.src)).length).toBeGreaterThan(0);
    }
  });

  it("dismissal persists including native-dialog dismissal, no standalone nag", () => {
    const banner = read("src/components/PwaInstallBanner.tsx");
    expect(banner).toContain("qh_pwa_dismissed");
    expect(banner).toContain("display-mode: standalone");
    expect(banner).toContain("appinstalled");
    expect(banner).toContain("persistDismissed()");
  });
});

describe("onboarding + profile surfaces", () => {
  it("onboarding uses real topics with search and filtered suggestions", () => {
    const onboarding = read("src/pages/onboarding/Onboarding.tsx");
    expect(onboarding).toContain("apiFetch('/api/topics'");
    expect(onboarding).toContain("visibleTopics");
    expect(onboarding).toContain("filterSuggestedCreators");
    expect(onboarding).toContain("if (!res.ok) throw new Error");
  });

  it("profile shows streak and achievements when data exists", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).toContain("WritingStreakWidget");
    expect(profile).toContain("ProfileAchievements");
    expect(read("src/components/profile/ProfileAchievements.tsx")).toContain("/api/achievements/user/");
  });
});
