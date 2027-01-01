import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const layout = read("src/components/layout/AppLayout.tsx");
const dropdown = layout.slice(layout.indexOf("DropdownMenuContent"));

describe("Emmanuel error list 6-15", () => {
  it("6/9/13/14: dropdown has Promotions, no Create Ad/CV/Invite/Support/Explore/Trending", () => {
    expect(dropdown).toContain('href="/promotions"');
    for (const gone of ['href="/ads"', 'href="/invite"', 'href="/support"', 'href="/cv"', 'href="/explore"', 'href="/trending"']) {
      expect(dropdown, gone).not.toContain(gone);
    }
    expect(dropdown).toContain('href="/settings"');
    expect(dropdown).toContain('href="/trust"');
  });

  it("8: Trust visibility controls live in Settings Privacy; Trust page links there", () => {
    const settings = read("src/pages/settings/Settings.tsx");
    expect(settings).toContain('data-testid="trust-visibility-settings"');
    expect(settings).toContain('data-testid="select-trust-visibility"');
    const trust = read("src/pages/trust/TrustScore.tsx");
    expect(trust).toContain('href="/settings#privacy"');
    expect(trust).not.toContain("SelectTrigger");
  });

  it("9: CV is profile three-dot Download/View, flag-respecting", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).toContain("Download / View CV");
    expect(profile).toContain("profileCvEnabled");
  });

  it("11: growth card treats error bodies as errors with retry, not data", () => {
    const card = read("src/components/dashboard/GrowthScoreCard.tsx");
    expect(card).toContain("loadError");
    expect(card).toContain("Retry");
    expect(card).toContain('typeof d.score !== "number"');
  });

  it("13: Invite + Support are Settings sections", () => {
    const settings = read("src/pages/settings/Settings.tsx");
    expect(settings).toContain("activeSection === 'invites'");
    expect(settings).toContain("activeSection === 'support'");
    expect(settings).toContain("Invite creators and track rewards");
  });

  it("14: Trending route redirects into Home feed; Explore tab on Home", () => {
    const app = read("src/App.tsx");
    expect(app).toContain('<Route path="/trending"><Redirect replace to="/" /></Route>');
    const home = read("src/pages/home/Home.tsx");
    expect(home.toLowerCase()).toContain("explore");
    expect(home.toLowerCase()).toContain("following");
  });

  it("15: global 360px safety in CSS and dropdown viewport cap", () => {
    const css = read("src/index.css");
    expect(css).toContain("overflow-wrap: break-word");
    expect(css).toContain("overflow-x: clip");
    const dd = read("src/components/ui/dropdown-menu.tsx");
    expect(dd).toContain("max-w-[calc(100vw-1rem)]");
    const button = read("src/components/ui/button.tsx");
    expect(button).toContain("whitespace-normal");
    expect(button).toContain("min-h-10");
  });
  it("16/18: post three-dot has Save/Unsave, no share types; action row has Share, no Save", () => {
    const menu = read("src/components/post/PostOptionsMenu.tsx");
    expect(menu).not.toContain("Share via");
    expect(menu).not.toContain("Copy Link");
    expect(menu).toContain("Unsave Post");
    const card = read("src/components/post/PostCard.tsx");
    expect(card).not.toContain("onClick={handleSave}");
    expect(card).toContain("button-share-");
  });

  it("17: inline comment composer under post, submit shows comment", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).toContain("submitInlineComment");
    expect(card).toContain("Write a comment");
    expect(card).toContain("Comments are turned off");
    expect(card).toContain("inlineComments.map");
  });
  it("19/20: auto-translate content + Sparks like/comment/report/delete/AI", () => {
    const tr = read("src/components/post/InlineTranslate.tsx");
    expect(tr).toContain("Auto-translate");
    expect(tr).toContain("sharedCache");
    expect(tr).toContain("Show original");
    const spark = read("src/components/sparks/StoryViewer.tsx");
    for (const k of ["toggleLike", "loadComments", "submitComment", "ReportDialog", "deleteSpark", "AiBadge", "deleteOwnComment"]) {
      expect(spark, k).toContain(k);
    }
  });
  it("21: Network tabs/counts/search/pagination/bio/follow-back/remove", () => {
    const net = read("src/pages/network/Network.tsx");
    for (const k of ["line-clamp-2", "mutualConnection", "Follow back", "removeFollower", "X-Total-Count", "role=\"tab\"", "Search people"]) {
      expect(net, k).toContain(k);
    }
  });
  it("22: Circle nav identity, floating bar, raised quill Create", () => {
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).toContain('label: "Circle"');
    expect(layout).toContain("rounded-2xl");
    expect(layout).toContain("ring-amber-400");
    expect(layout).toContain("<Feather");
    const net = read("src/pages/network/Network.tsx");
    expect(net).toContain('"My Circle"');
    expect(net.indexOf('"suggested", label')).toBeLessThan(net.indexOf('"following", label'));
  });
  it("23: Sparks original rail rings + viewer like/comments, no ignite/save UI", () => {
    const row = read("src/components/sparks/StoriesRow.tsx");
    expect(row).toContain("rounded-full p-[2px]");
    expect(row).toContain("/sparks/new");
    expect(row).toContain("/sparks/archive");
    expect(row).not.toContain("Daily prompt");
    const viewer = read("src/components/sparks/StoryViewer.tsx");
    expect(viewer).toContain("spark-like-");
    expect(viewer).toContain("loadComments");
    expect(viewer).not.toContain("spark-ignite-");
    expect(viewer).not.toContain("Keep on profile");
  });
});

