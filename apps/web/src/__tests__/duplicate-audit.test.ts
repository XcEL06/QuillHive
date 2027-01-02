import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// Emmanuel: no duplicated features, one clear entry each.
describe("duplicate audit locks", () => {
  const layout = read("src/components/layout/AppLayout.tsx");
  const dropdown = layout.slice(
    layout.indexOf("<DropdownMenuContent"),
    layout.indexOf("</DropdownMenuContent>"),
  );

  it("account dropdown has no bottom-nav duplicates", () => {
    for (const href of ['href="/"', 'href="/network"', 'href="/groups"', 'href="/workspace"', "__create__"]) {
      expect(dropdown).not.toContain(href);
    }
  });

  it("dropdown has no Explore/Trending/Create Ads/Invite/Support/CV duplicates", () => {
    for (const href of ['href="/explore"', 'href="/trending"', 'href="/ads', 'href="/invite', 'href="/support', 'href="/cv']) {
      expect(dropdown).not.toContain(href);
    }
  });

  it("Trust and theme appear once in the dropdown", () => {
    expect(dropdown.match(/href="\/trust"/g)).toHaveLength(1);
    expect(layout.match(/onClick=\{toggleTheme\}/g)).toHaveLength(1);
  });

  it("sidebar is desktop-only so it cannot duplicate the mobile bottom nav", () => {
    expect(layout).toContain('className="hidden md:flex flex-col fixed');
    expect(layout).toContain('className="md:hidden fixed bottom-1');
  });

  it("mobile-only dropdown items do not duplicate the desktop sidebar", () => {
    for (const href of ["/library", "/saved", "/archive", "/motion"]) {
      const idx = dropdown.indexOf(`href="${href}"`);
      expect(idx).toBeGreaterThan(-1);
      expect(dropdown.slice(Math.max(0, idx - 120), idx)).toContain("md:hidden");
    }
  });

  it("Notifications and Messages live in the header only", () => {
    expect(dropdown).not.toContain('href="/notifications"');
    expect(dropdown).not.toContain('href="/messages"');
    expect(layout).not.toContain('href: "/notifications"');
    expect(layout).not.toContain('href: "/messages"');
  });
});

describe("duplicate audit locks: one clear entry each", () => {
  const layout = read("src/components/layout/AppLayout.tsx");

  it("sidebar has no Explore (Home tab) or Exchange (Workspace tab)", () => {
    expect(layout).not.toContain('href: "/explore"');
    expect(layout).not.toContain("tab=collaborate");
    expect(layout).not.toContain("nav.exchange");
    expect(layout).toContain('href: "/"');
    expect(layout).toContain('href: "/workspace"');
  });

  it("Spark creation is rail-plus only", () => {
    const selector = read("src/components/compose/CreateTypeSelector.tsx");
    expect(selector).not.toContain("/sparks/new");
    expect(selector).not.toContain("create.spark");
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).not.toContain("shareSpark");
    expect(profile).not.toContain("/write?type=spark");
    expect(read("src/components/sparks/StoriesRow.tsx")).toContain('navigate("/sparks/new")');
  });

  it("CreatorDashboard keeps OpportunityPanel only", () => {
    const dash = read("src/pages/dashboard/CreatorDashboard.tsx");
    expect(dash).toContain("<OpportunityPanel />");
    expect(dash).not.toContain("OpportunitySignals");
  });

  it("Services links to Talent for availability instead of a second editor", () => {
    const services = read("src/pages/workspace/ServicesPanel.tsx");
    expect(services).not.toContain("/api/users/me/availability");
    expect(services).toContain('href="/workspace?tab=talent"');
    expect(read("src/pages/workspace/TalentPanel.tsx")).toContain("/api/users/me/availability");
  });

  it("Jobs best matches are excluded from the main list", () => {
    const jobs = read("src/pages/workspace/JobsPanel.tsx");
    expect(jobs).toContain("jobs.filter(job => !matchedIds.has(job.id))");
    expect(jobs).toContain("onMatches(shown.map(j => j.id))");
  });

  it("Explore recommended excludes featured creators", () => {
    const explore = read("src/pages/explore/Explore.tsx");
    expect(explore).toContain("recommended.filter(creator => !featuredIds.has(creator.id))");
    expect(explore).toContain("{visibleRecommended.map(creator => (");
  });

  it("ShareSheet has no Repost duplicate; action row keeps it", () => {
    const sheet = read("src/components/post/ShareSheet.tsx");
    expect(sheet).not.toContain("button-share-repost");
    expect(sheet).not.toContain("repostingEnabled");
    expect(read("src/components/post/PostCard.tsx")).toContain("post.undoRepost");
  });

  it("PostCard owner Boost footer is gone; dropdown Boost stays", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).not.toContain("boostToGrowFaster");
    expect(card).not.toContain("first24hBoost");
    expect(read("src/components/post/PostOptionsMenu.tsx")).toContain("ui.boostPost");
  });

  it("/invite redirects to Settings invites; dead Trending/Inbox imports are gone", () => {
    const app = read("src/App.tsx");
    expect(app).toContain('<Route path="/invite"><Redirect replace to="/settings#invites" /></Route>');
    expect(app).not.toContain("InvitePage");
    expect(app).not.toContain("pages/trending/Trending");
    expect(app).not.toContain("collaboration/Inbox");
    expect(read("src/pages/settings/Settings.tsx")).toContain("activeSection === 'invites'");
  });

  it("profile Collaborate goes to the Workspace tab, not Collab Inbox", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).toContain('href="/workspace?tab=collaborate"');
    expect(profile).toContain("workspace.tabCollaborate");
    expect(profile).not.toContain("collabInbox");
    expect(profile).not.toContain('href="/inbox"');
  });

  it("profile three-dot: no standalone Copy link or Trust Score; Share, QR, Edit stay, Trust is badge + link", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    // Copy link survives only inside the QR dialog.
    expect(profile.match(/Copy link/g)).toHaveLength(1);
    expect(profile).toContain("profile.shareProfile");
    expect(profile).toContain("Profile code");
    // Exactly one Trust Score link (beside the badge, owner only);
    // the breakdown panel is not on the profile.
    expect(profile.match(/href="\/trust"/g)).toHaveLength(1);
    expect(profile).not.toContain("TrustProfilePanel");
    // Edit Profile button + three-dot (Emmanuel approved).
    expect(profile.match(/\/settings#profile/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("Admin: retention/country on Dashboard only; spam/banned lists out of Trust", () => {
    expect(read("src/pages/admin/components/AdminMonitoring.tsx")).not.toContain("AdminRetention");
    expect(read("src/pages/admin/components/AdminInsights.tsx")).not.toContain("country-stats");
    const dash = read("src/pages/admin/components/AdminDashboard.tsx");
    expect(dash).toContain("/api/admin/retention");
    expect(dash).toContain("signupsByCountry");
    const trust = read("src/pages/admin/components/AdminTrust.tsx");
    expect(trust).not.toContain("spamFlags");
    expect(trust).not.toContain("bannedUsers");
    expect(read("src/pages/admin/Admin.tsx")).toContain("AdminSpamReview");
  });

  it("Sparks rail archive is labelled Sparks archive", () => {
    const row = read("src/components/sparks/StoriesRow.tsx");
    expect(row).toContain('t("nav.sparksArchive", "Sparks archive")');
    expect(row).not.toContain('t("nav.archive"');
  });
});
