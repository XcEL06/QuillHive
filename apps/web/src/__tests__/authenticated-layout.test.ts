import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { layoutForAuth } from "../components/layout/PublicLayout";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// Emmanuel: a page with "Request Boost" took him out of his account
// into another page showing the (public) footer. Root cause: the
// dashboard Request Boost button links to /pricing, and Pricing (like
// every legal page) rendered PublicLayout unconditionally — public
// header + Footer, no app nav — even for a signed-in user.
describe("authenticated users never get the public layout/footer", () => {
  it("layout decision: signed-in -> app shell, resolving -> no chrome, guest -> public", () => {
    expect(layoutForAuth("authenticated", { id: 1 })).toBe("app");
    expect(layoutForAuth("authenticated", null)).toBe("app");
    // Session retained through a transient check failure stays in-app.
    expect(layoutForAuth("unavailable", { id: 1 })).toBe("app");
    // No public footer flash while the session resolves.
    expect(layoutForAuth("unknown", null)).toBe("pending");
    expect(layoutForAuth("unauthenticated", null)).toBe("public");
    expect(layoutForAuth("unavailable", null)).toBe("public");
  });

  it("PublicLayout renders AppLayout (no Footer) for signed-in users", () => {
    const layout = read("src/components/layout/PublicLayout.tsx");
    expect(layout).toContain('if (layout === "app") return <AppLayout>{children}</AppLayout>');
    // Footer exists only in the guest branch, after the app/pending returns.
    expect(layout.indexOf("<Footer />")).toBeGreaterThan(layout.indexOf('layout === "pending"'));
    // The app shell itself never renders the public footer.
    expect(read("src/components/layout/AppLayout.tsx")).not.toContain("<Footer");
  });

  it("Request Boost flow stays in-app: dashboard -> /pricing inside the auth-aware layout, with Back", () => {
    const dashboard = read("src/pages/dashboard/CreatorDashboard.tsx");
    expect(dashboard).toContain('dashboard.requestBoost');
    expect(dashboard).toContain('<Link href="/pricing">');
    const pricing = read("src/pages/pricing/Pricing.tsx");
    expect(pricing).toContain("<PublicLayout>");
    expect(pricing).toContain('<BackButton fallback="/promotions" />');
    // Promotions itself is already inside AppLayout with a Back button.
    const promotions = read("src/pages/promotions/PromotionsPage.tsx");
    expect(promotions).toContain("<AppLayout>");
    expect(promotions).toContain("<BackButton");
  });

  it("every public/legal page goes through the auth-aware PublicLayout", () => {
    for (const page of [
      "About", "Contact", "ContentPolicy", "CopyrightPolicy",
      "CommunityGuidelines", "Privacy", "Safety", "Terms",
    ]) {
      expect(read(`src/pages/legal/${page}.tsx`), page).toContain("<PublicLayout>");
    }
    // 404 too: signed-in keeps the app shell, guest gets the public one.
    expect(read("src/pages/not-found.tsx")).toContain("<PublicLayout>");
  });

  it("previously bare authenticated pages now render inside AppLayout", () => {
    expect(read("src/pages/trust/TrustScore.tsx")).toContain("<AppLayout>");
    const cv = read("src/pages/cv/CvBuilder.tsx");
    // disabled / error / loading / main returns all stay in-app
    expect(cv.match(/<AppLayout>/g)?.length).toBeGreaterThanOrEqual(4);
    // Switched-off feature (e.g. /promotions with boost off) stays in-app.
    const app = read("src/App.tsx");
    expect(app).toContain("user ? <LazyAppLayout>{body}</LazyAppLayout> : body");
  });

  it("no full-page internal navigations in boost/dashboard/routing files", () => {
    for (const file of [
      "src/pages/pricing/Pricing.tsx",
      "src/pages/promotions/PromotionsPage.tsx",
      "src/pages/dashboard/CreatorDashboard.tsx",
    ]) {
      const src = read(file);
      expect(src, file).not.toMatch(/<a\s[^>]*href="\//);
      expect(src, file).not.toMatch(/window\.location\.href\s*=\s*[`"]\//);
    }
    // App.tsx's one internal anchor intercepts the click for SPA nav.
    const app = read("src/App.tsx");
    expect(app).toContain('window.history.pushState(null, "", "/explore")');
    expect(app).not.toMatch(/window\.location\.href\s*=\s*[`"]\//);
  });
});
