import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Emmanuel 2027-01-02: remove Portfolio from the user profile everywhere
// visible, and restore the thicker post separator. Portfolio data, the
// direct route and Gallery stay untouched underneath.
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("no Portfolio on profile surfaces", () => {
  it("profile header has no Portfolio link", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).not.toContain("/portfolio/");
    expect(profile).not.toContain("viewPortfolio");
  });

  it("Motion author row has no Portfolio button", () => {
    expect(read("src/pages/motion/Motion.tsx")).not.toContain("/portfolio/");
  });

  it("creator dashboard has no Portfolio Views card", () => {
    const hq = read("src/components/profile/CreatorMomentumHQ.tsx");
    expect(hq).not.toContain("portfolioViews");
    expect(hq).not.toContain("Portfolio Views");
  });

  it("portfolio data route is preserved", () => {
    expect(read("src/App.tsx")).toContain('path="/portfolio/:username"');
  });
});

describe("post action active states", () => {
  it("like/repost/comment/share change colour only, no pill background", () => {
    const card = read("src/components/post/PostCard.tsx");
    const footer = card.slice(card.indexOf("Action row"));
    expect(footer).not.toContain("bg-rose-500/10");
    expect(footer).not.toContain("bg-primary/10");
    expect(footer).toContain("optimisticLiked\n                      ? 'text-rose-500'");
    expect(footer).toContain("post.isReposted\n                  ? 'text-primary'");
  });
});

describe("post separator", () => {
  it("post rows use the thicker divider", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).toContain("border-b-2 border-border py-3.5");
    expect(card).not.toContain("border-b border-border/60 py-3.5");
  });
});
