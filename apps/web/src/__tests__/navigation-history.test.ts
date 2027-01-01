import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("back returns to previous page, not Home (Emmanuel 2027-01-01)", () => {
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

  it("records in-app visits and finds the previous page", async () => {
    const nav = await import("../lib/navigationHistory");
    expect(nav.hasInAppHistory("/workspace")).toBe(false);
    nav.recordNavigation("/");
    nav.recordNavigation("/workspace");
    nav.recordNavigation("/profile/ada");
    expect(nav.previousInAppPath("/profile/ada")).toBe("/workspace");
    expect(nav.hasInAppHistory("/profile/ada")).toBe(true);
    // Browser back to /workspace trims instead of duplicating.
    nav.recordNavigation("/workspace");
    expect(nav.previousInAppPath("/workspace")).toBe("/");
    // Duplicate consecutive entries are ignored.
    nav.recordNavigation("/workspace");
    expect(nav.previousInAppPath("/workspace")).toBe("/");
  });

  it("BackButton keys on in-app history, never document.referrer", () => {
    const back = read("src/components/ui/BackButton.tsx");
    expect(back).toContain("hasInAppHistory");
    expect(back).toContain("window.history.back()");
    expect(back).not.toContain("document.referrer");
  });

  it("App records every location and guard/legacy redirects replace history", () => {
    const app = read("src/App.tsx");
    expect(app).toContain("recordNavigation");
    // No push-redirects: back must not land on a redirect/guard again.
    expect(app).not.toMatch(/<Redirect (?!replace)/);
    expect(app).toContain("{ replace: true }");
  });

  it("Settings is not in the profile three-dot menu", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).not.toContain("All settings");
    expect(profile).toContain("Edit Profile");
    expect(profile).toContain("Trust Score");
  });
});
