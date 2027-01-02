import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const src = join(process.cwd(), "src");
const read = (rel: string) => readFileSync(join(src, rel), "utf8");
const count = (rel: string) => read(rel).match(/<BackButton\b/g)?.length ?? 0;

/**
 * One back arrow per necessary page, none on main tabs
 * (Emmanuel 2027-01-02). Counts above 1 are mutually exclusive
 * branches (error vs loaded, list vs detail, mobile detail vs list),
 * never two arrows on screen at once.
 */
const NECESSARY: Record<string, number> = {
  "pages/post/PostDetail.tsx": 2,
  "pages/profile/Profile.tsx": 1,
  "pages/profile/ProfileViewers.tsx": 1,
  "pages/settings/Settings.tsx": 2,
  "pages/workspace/OpportunityDetail.tsx": 1,
  "pages/workspace/RoomsPanel.tsx": 1,
  "pages/groups/Groups.tsx": 2,
  "pages/library/Library.tsx": 1,
  "pages/library/LibraryEntry.tsx": 1,
  "pages/library/AddToLibrary.tsx": 1,
  "pages/series/Series.tsx": 2,
  "pages/chains/ChainDiscover.tsx": 1,
  "pages/chains/ChainMine.tsx": 1,
  "pages/chains/ChainNew.tsx": 1,
  "pages/chains/ChainView.tsx": 2,
  "pages/chains/ChainAnalytics.tsx": 2,
  "pages/drafts/Drafts.tsx": 1,
  "pages/trust/TrustScore.tsx": 1,
  "pages/dashboard/CreatorDashboard.tsx": 1,
  "pages/promotions/PromotionsPage.tsx": 1,
  "pages/pricing/Pricing.tsx": 1,
  "pages/ads/CreateAd.tsx": 1,
  "pages/cv/CvBuilder.tsx": 1,
  "pages/messages/Messages.tsx": 2,
  "pages/notifications/Notifications.tsx": 1,
  "pages/search/Search.tsx": 1,
  "pages/explore/Explore.tsx": 1,
  "pages/topics/TopicFeed.tsx": 2,
  "pages/archive/Archive.tsx": 1,
  "pages/saved/Saved.tsx": 1,
  "pages/highlights/Highlights.tsx": 1,
  "pages/gallery/Gallery.tsx": 1,
  "pages/income/IncomePage.tsx": 1,
  "pages/collaboration/Inbox.tsx": 1,
  "pages/support/SupportHub.tsx": 1,
  "pages/upload/UploadCenter.tsx": 1,
  "pages/sparks/SparksArchive.tsx": 1,
  "pages/sparks/SparksNew.tsx": 1,
  "pages/polls/PollNew.tsx": 1,
  "pages/write/Write.tsx": 1,
  "pages/motion/Motion.tsx": 1,
  "pages/motion/MotionUpload.tsx": 1,
  "pages/carousel/CarouselGenerator.tsx": 1,
  "pages/portfolio/Portfolio.tsx": 2,
  "pages/payments/PaymentComplete.tsx": 1,
  "pages/invite/InvitePage.tsx": 1,
  "pages/not-found.tsx": 1,
  "pages/auth/ForgotPasswordPage.tsx": 1,
  "pages/auth/ResetPasswordPage.tsx": 1,
  "pages/auth/VerifyEmailPage.tsx": 1,
  "pages/auth/ConfirmEmailChangePage.tsx": 1,
  "pages/admin/components/AdminInspectDrawer.tsx": 1,
  "pages/legal/About.tsx": 1,
  "pages/legal/Terms.tsx": 1,
  "pages/legal/Privacy.tsx": 1,
  "pages/legal/Safety.tsx": 1,
  "pages/legal/Contact.tsx": 1,
  "pages/legal/ContentPolicy.tsx": 1,
  "pages/legal/CommunityGuidelines.tsx": 1,
  "pages/legal/CopyrightPolicy.tsx": 1,
};

const MAIN_TABS = [
  "pages/home/Home.tsx",
  "pages/network/Network.tsx",
  "pages/workspace/Workspace.tsx",
];

describe("exactly one back arrow (Emmanuel 2027-01-02)", () => {
  it("every necessary page uses the shared BackButton, once per branch", () => {
    for (const [rel, expected] of Object.entries(NECESSARY)) {
      expect(count(rel), rel).toBe(expected);
    }
  });

  it("main tab pages have no back arrow", () => {
    for (const rel of MAIN_TABS) expect(count(rel), rel).toBe(0);
    // Groups list is a main tab; its two BackButtons are the group
    // detail and members branches only.
    const groups = read("pages/groups/Groups.tsx");
    expect(groups).toContain('fallback="/groups"');
  });

  it("Admin keeps one distinct back-to-app arrow, no page BackButton", () => {
    const shell = read("pages/admin/components/AdminConsoleShell.tsx");
    expect(shell.match(/<ArrowLeft/g)?.length).toBe(1);
    expect(shell).toContain('t("admin.nav.backToApp", "Back to QuillHive")');
    expect(count("pages/admin/Admin.tsx")).toBe(0);
  });

  it("no ad-hoc back arrows or history.back outside the shared component", () => {
    // Pagination, carousel, calendar, previous-part and previous-spark
    // chevrons are not page back buttons. Admin shell is the distinct
    // back-to-app exit locked above.
    const allow = new Set([
      "components/ui/BackButton.tsx",
      "components/ui/carousel.tsx",
      "components/ui/calendar.tsx",
      "components/ui/pagination.tsx",
      "components/post/SeriesNavigation.tsx",
      "components/sparks/StoryViewer.tsx",
      "pages/admin/components/AdminConsoleShell.tsx",
      "pages/admin/components/AdminUsers.tsx",
      "pages/archive/Archive.tsx",
      "pages/saved/Saved.tsx",
      "pages/carousel/CarouselGenerator.tsx",
    ]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== "__tests__") walk(full);
        } else if (name.endsWith(".tsx")) {
          const rel = full.slice(src.length + 1);
          if (allow.has(rel)) continue;
          const body = readFileSync(full, "utf8");
          if (/\bArrowLeft\b|\bChevronLeft\b|history\.back\(\)|navigate\(-1\)/.test(body)) {
            offenders.push(rel);
          }
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });

  it("BackButton is one consistent, labelled, top-left style", () => {
    const back = read("components/ui/BackButton.tsx");
    expect(back).toContain("aria-label={text}");
    expect(back).toContain("title={text}");
    expect(back).toContain('t("common.back", "Back")');
    expect(back).toContain("min-h-11");
    expect(back).toContain("rtl:-scale-x-100");
  });
});

describe("back fallback: previous page, else sensible parent", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    });
    vi.resetModules();
  });

  it("deep link has no in-app history, so the fallback parent is used", async () => {
    const nav = await import("../lib/navigationHistory");
    expect(nav.hasInAppHistory("/post/123")).toBe(false);
    expect(nav.previousInAppPath("/post/123")).toBeNull();
    const back = read("components/ui/BackButton.tsx");
    // History first, fallback only when there is none.
    expect(back.indexOf("window.history.back()")).toBeLessThan(
      back.indexOf("navigate(fallback"),
    );
    expect(back).toContain('fallback = "/"');
  });

  it("in-app visit returns to the previous page, not the fallback", async () => {
    const nav = await import("../lib/navigationHistory");
    nav.recordNavigation("/groups");
    nav.recordNavigation("/g/poets");
    expect(nav.previousInAppPath("/g/poets")).toBe("/groups");
    expect(nav.hasInAppHistory("/g/poets")).toBe(true);
  });
});
