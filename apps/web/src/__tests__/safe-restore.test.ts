import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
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

  it("desktop dropdown does not duplicate sidebar Trending/Groups/Library/Saved/Archive/Studio", () => {
    const layout = read("src/components/layout/AppLayout.tsx");
    for (const href of ["/trending", "/groups", "/library", "/saved", "/archive", "/motion"]) {
      expect(layout).toMatch(new RegExp(`className="md:hidden">\\s*<Link href="${href}"`));
    }
  });

  it("/ads is canonical, /ads/new redirects", () => {
    const app = read("src/App.tsx");
    expect(app).toContain('<Route path="/ads/new"><Redirect to="/ads" /></Route>');
    expect(read("src/components/layout/AppLayout.tsx")).toContain('href="/ads"');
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

  it("appreciation taxonomy restored alongside reactions", () => {
    const picker = read("src/components/post/AppreciationPicker.tsx");
    for (const label of ["Inspiring", "Beautiful", "Insightful", "Brave", "Masterpiece", "Helpful", "Energizing", "Heartfelt"]) {
      expect(picker).toContain(label);
    }
    expect(read("src/components/post/PostCard.tsx")).toContain("<AppreciationPicker");
  });

  it("inline Spark composer restored on Home, flag-gated", () => {
    expect(read("src/pages/home/Home.tsx")).toContain("<InlineSparkComposer");
    const composer = read("src/components/sparks/InlineSparkComposer.tsx");
    expect(composer).toContain("quick_posts_enabled");
    expect(composer).toContain("type: 'spark'");
  });

  it("profile three-dot labels are unambiguous", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).toContain("Trust Score visibility");
    expect(profile).toContain("All settings");
  });
});
