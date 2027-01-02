import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("safe restore plan (original Dec 10 behaviour reference)", () => {
  it("Edit Profile lives on profile button + three-dot, not header dropdown", () => {
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).not.toContain('href="/settings#profile"');
    expect(layout).toContain("nav.myProfile");
    const profile = read("src/pages/profile/Profile.tsx");
    // profile button + three-dot menu item
    expect(profile.match(/\/settings#profile/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("desktop dropdown does not duplicate sidebar Trending/Library/Saved/Archive/Studio; Groups is bottom-nav only on mobile", () => {
    const layout = read("src/components/layout/AppLayout.tsx");
    for (const href of ["/library", "/saved", "/archive", "/motion"]) {
      expect(layout).toMatch(new RegExp(`className="md:hidden">\\s*<Link href="${href}"`));
    }
    // Groups lives in the mobile bottom nav (MOBILE_PRIMARY), not dropdown.
    expect(layout).not.toMatch(/className="md:hidden">\s*<Link href="\/groups"/);
    expect(layout).toContain('href: "/groups"');
  });

  it("/ads is canonical, /ads/new redirects", () => {
    const app = read("src/App.tsx");
    expect(app).toContain('<Route path="/ads/new"><Redirect replace to="/ads" /></Route>');
    // Create Ad removed from dropdown; Promotions covers Boost+Ads.
    expect(read("src/components/layout/AppLayout.tsx")).not.toContain('href="/ads"');
    expect(read("src/components/layout/AppLayout.tsx")).toContain('href="/promotions"');
  });

  it("featured slots have a Home consumer again", () => {
    expect(read("src/pages/home/Home.tsx")).toContain("<FeaturedHero />");
    expect(read("src/components/FeaturedHero.tsx")).toContain("/api/featured");
  });

  it("growth panels are not earnings-gated", () => {
    const dash = read("src/pages/dashboard/CreatorDashboard.tsx");
    expect(dash).toContain("<GrowthScoreCard />");
    expect(dash).not.toContain("creatorIncomeEnabled && <GrowthScoreCard");
    expect(dash).not.toContain("creatorIncomeEnabled && <OpportunityPanel");
    expect(dash).not.toContain("creatorIncomeEnabled && <OpportunitySignals");
  });

  it("appreciation taxonomy UI removed; reactions remain", () => {
    // Emmanuel: no Inspiring/Beautiful/Insightful-style appreciation
    // picker on posts or post detail. Reactions stay; the appreciations
    // API/data are preserved (no deletion) for trust scoring.
    expect(existsSync(join(process.cwd(), "src/components/post/AppreciationPicker.tsx"))).toBe(false);
    const postCard = read("src/components/post/PostCard.tsx");
    expect(postCard).not.toContain("AppreciationPicker");
    expect(postCard).toContain("<ReactionPicker");
    const detail = read("src/pages/post/PostDetail.tsx");
    expect(detail).not.toContain("AppreciationPicker");
    expect(detail).not.toMatch(/appreciat/i);
    expect(detail).toContain("<ReactionPicker");
  });

  it("no inline Spark composer on Home; Sparks rail plus opens creation", () => {
    // Emmanuel: the plus button on the Sparks rail is enough.
    expect(existsSync(join(process.cwd(), "src/components/sparks/InlineSparkComposer.tsx"))).toBe(false);
    const home = read("src/pages/home/Home.tsx");
    expect(home).not.toContain("InlineSparkComposer");
    expect(home).toContain("<SparksRail");
    // SparksRail renders StoriesRow, whose plus ("Add spark") button
    // navigates to the spark creation route.
    expect(read("src/components/sparks/SparksRail.tsx")).toContain("<StoriesRow");
    const row = read("src/components/sparks/StoriesRow.tsx");
    expect(row).toContain('sparks.create');
    expect(row).toContain('onClick={() => navigate("/sparks/new")}');
    expect(read("src/App.tsx")).toContain('<Route path="/sparks/new">');
  });

  it("profile three-dot labels are unambiguous", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    // Trust Score is not duplicated in the profile three-dot. The
    // profile keeps only the badge plus one owner link to /trust;
    // the breakdown panel lives on the Trust Score page, not here.
    expect(profile.match(/href="\/trust"/g)).toHaveLength(1);
    expect(profile).not.toContain("TrustProfilePanel");
    // Emmanuel 2027-01-01: Settings does not belong in the profile
    // three-dot menu (it lives in the account dropdown).
    expect(profile).not.toContain("All settings");
    expect(profile).toContain("Edit Profile");
  });

  it("Trust Score links lead to /trust, never the profile", () => {
    // Emmanuel: "Trust score still leads to profile".
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).not.toContain("#trust");
    expect(layout).not.toMatch(/profile\/\$\{user\.username\}#trust/);
    // One Trust Score link in the layout: the account dropdown item
    // (the level chip is a plain label, not a second link).
    expect(layout.match(/href="\/trust"/g)).toHaveLength(1);
    const app = read("src/App.tsx");
    expect(app).toContain('<Route path="/trust">');
    expect(app).toContain("<AuthGuard><TrustScore /></AuthGuard>");
    expect(app).toContain('<Route path="/trust/me"><Redirect replace to="/trust" /></Route>');
    const page = read("src/pages/trust/TrustScore.tsx");
    expect(page).toContain("<TrustProfilePanel");
    // Visibility controls primary home is Settings Privacy.
    expect(page).toContain('href="/settings#privacy"');
    expect(read("src/pages/settings/Settings.tsx")).toContain("trustScoreVisibility");
    // Profile badge link + dashboard card link out to /trust too.
    expect(read("src/pages/profile/Profile.tsx")).toContain('href="/trust"');
    expect(read("src/pages/dashboard/CreatorDashboard.tsx")).toContain('href="/trust"');
    expect(read("src/pages/profile/Profile.tsx")).not.toContain("#trust");
  });

  it("Network is main nav (sidebar + mobile), never the profile dropdown", () => {
    // Emmanuel: "network is found in the drop down profile".
    const layout = read("src/components/layout/AppLayout.tsx");
    const dropdown = layout.slice(
      layout.indexOf("<DropdownMenuContent"),
      layout.indexOf("</DropdownMenuContent>"),
    );
    expect(dropdown).not.toContain("/network");
    expect(dropdown).not.toContain("nav.network");
    // Sidebar NAV_ITEMS and mobile MOBILE_PRIMARY both carry Network.
    expect(layout.match(/href: "\/network"/g)?.length).toBe(2);
  });
});
