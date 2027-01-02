import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const profile = readFileSync(join(process.cwd(), "src/pages/profile/Profile.tsx"), "utf8");

describe("Profile header/tabs redesign", () => {
  it("compact padded column at 360px, short cover, smaller avatar", () => {
    expect(profile).toContain("relative h-24 w-full overflow-hidden");
    expect(profile).toContain("md:h-36");
    expect(profile).toContain("-mt-10 max-w-3xl px-4");
    expect(profile).toContain("h-20 w-20");
    expect(profile).not.toContain("h-32 md:h-48");
    expect(profile).not.toContain("max-w-5xl");
  });

  it("name hierarchy without serif, inline stats, pill actions", () => {
    expect(profile).toContain('text-[22px] font-bold leading-tight tracking-tight');
    expect(profile).not.toContain("text-2xl font-serif");
    expect(profile).toContain("font-bold tabular-nums text-foreground");
    expect(profile).not.toContain("flex flex-col text-start");
    expect(profile).toContain("rounded-full px-4 text-sm font-semibold");
  });

  it("Trust badge appears once, by the name; no invite surface", () => {
    expect(profile.match(/<TrustBadge badge=\{user\.trustBadge\}/g)).toHaveLength(1);
    expect(profile).not.toContain("allows this level of Trust Score visibility");
    expect(profile.toLowerCase()).not.toContain("invite creator");
    expect(profile).not.toContain("InviteCreator");
  });

  it("pill tabs, and streak/achievements/reviews live in About, not above posts", () => {
    expect(profile).toContain("data-[state=active]:bg-primary");
    expect(profile).toContain("min-h-9 whitespace-nowrap rounded-full px-3.5");
    const tabs = profile.indexOf("<Tabs value={profileTab}");
    const about = profile.indexOf('value="about"');
    for (const marker of ["<WritingStreakWidget", "<ProfileAchievements", "<ReviewSection"]) {
      expect(profile.indexOf(marker)).toBeGreaterThan(about);
      expect(profile.indexOf(marker)).toBeGreaterThan(tabs);
    }
    // Posts tab renders rows directly, no stacked card spacing.
    expect(profile).toContain('<TabsContent value="posts" className="focus-visible:outline-none">');
  });
});
