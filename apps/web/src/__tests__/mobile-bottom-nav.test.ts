import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// Emmanuel: mobile navigation down shown well. Profile is already
// in the dropdown and Notifications are in the top header, so
// neither duplicates in the bottom nav — Groups takes the slot.
describe("mobile bottom nav", () => {
  const layout = read("src/components/layout/AppLayout.tsx");
  const mobile = layout.slice(
    layout.indexOf("const MOBILE_PRIMARY"),
    layout.indexOf("export function AppLayout"),
  );

  it("is Home, Network, Create (centre), Groups, Workspace in order", () => {
    const hrefs = [...mobile.matchAll(/href: "([^"]+)"/g)].map(m => m[1]);
    expect(hrefs).toEqual([
      "/",
      "/network",
      "__create__",
      "/groups",
      "/workspace",
    ]);
    // Profile (dropdown only), Notifications (top header only)
    // and Explore (header search + account menu) have no slot.
    expect(mobile).not.toContain("__profile__");
    expect(mobile).not.toContain('"/notifications"');
    expect(mobile).not.toContain('"/explore"');
    expect(layout).toContain("<GlobalSearch />");
    const dropdown = layout.slice(
      layout.indexOf("<DropdownMenuContent"),
      layout.indexOf("</DropdownMenuContent>"),
    );
    expect(dropdown).not.toContain('href="/explore"');
    expect(dropdown).toContain("/profile/${user.username}");
    // Groups is in the bottom nav, so no duplicate dropdown entry.
    expect(dropdown).not.toContain('href="/groups"');
  });

  it("notifications bell sits beside Messages in top header only", () => {
    const header = layout.slice(
      layout.indexOf("{/* ── TOP HEADER ── */}"),
      layout.indexOf("{/* ── LAYOUT BODY ── */}"),
    );
    // Bell immediately before Messages icon, visible all widths.
    const bell = header.indexOf('href="/notifications"');
    const messages = header.indexOf('href="/messages"');
    expect(bell).toBeGreaterThan(-1);
    expect(messages).toBeGreaterThan(bell);
    expect(header.slice(bell, messages)).toContain("<Bell");
    expect(header.slice(bell, messages)).not.toContain("md:hidden");
    expect(header).toContain("unreadNotifCount > 9");
    // Not in account dropdown, not bottom nav, not desktop sidebar.
    const dropdown = layout.slice(
      layout.indexOf("<DropdownMenuContent"),
      layout.indexOf("</DropdownMenuContent>"),
    );
    expect(dropdown).not.toContain('href="/notifications"');
    expect(mobile).not.toContain('"/notifications"');
    const sidebar = layout.slice(
      layout.indexOf("const NAV_ITEMS"),
      layout.indexOf("const avatarUrl"),
    );
    expect(sidebar).not.toContain('"/notifications"');
  });

  it("every item shows icon + visible label, 48px target, safe area", () => {
    // No label suppression for Create (or any item).
    expect(layout).not.toContain("{!isCreate && (");
    expect(layout).toContain("min-h-11 min-w-0 flex-1");
    expect(layout).toContain("pb-safe");
    expect(layout).toContain('aria-current={active ? "page" : undefined}');
    for (const label of ["Home", "Circle", "Create", "Groups", "Workspace"]) {
      expect(mobile).toContain(`label: "${label}"`);
    }
  });

  it("no profile slot or profile resolution in bottom nav", () => {
    expect(layout).not.toContain("__profile__");
    expect(layout).not.toContain("isProfile");
    expect(layout).not.toContain("profileHref");
  });
});
