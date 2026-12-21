import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("wouter", () => ({
  Redirect: () => null,
  useLocation: () => ["/admin", vi.fn()],
  useSearch: () => "",
  Link: () => null,
}));
vi.mock("@/store/auth", () => ({ useAuthStore: () => ({ user: null, logout: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { canViewAdminSection } from "@/pages/admin/Admin";
import type { AdminTabKey } from "@/pages/admin/components/AdminConsoleShell";

const ALL_SECTIONS: AdminTabKey[] = [
  "dashboard", "users", "referrals", "content", "groups", "opportunities",
  "revenue", "trust", "chains", "scheduled", "features", "settings",
  "monitoring", "languages", "support", "communications", "spamReview", "master",
];

describe("admin section visibility matrix", () => {
  it("moderators only see moderation surfaces their API permissions allow", () => {
    const visible = ALL_SECTIONS.filter((section) => canViewAdminSection("moderator", section));
    expect(visible).toEqual(["users", "content", "trust"]);
  });

  it("admins see everything except super-admin-only sections", () => {
    const hidden = ALL_SECTIONS.filter((section) => !canViewAdminSection("admin", section));
    expect(hidden).toEqual(["communications", "master"]);
  });

  it("super admins see everything and plain users nothing", () => {
    expect(ALL_SECTIONS.every((section) => canViewAdminSection("super_admin", section))).toBe(true);
    expect(ALL_SECTIONS.some((section) => canViewAdminSection("user", section))).toBe(false);
    expect(ALL_SECTIONS.some((section) => canViewAdminSection(undefined, section))).toBe(false);
  });
});

describe("admin nav i18n", () => {
  it("every locale defines the same admin.nav keys as English", () => {
    const localesDir = join(process.cwd(), "public", "locales");
    const en = JSON.parse(readFileSync(join(localesDir, "en.json"), "utf8"));
    const enKeys = Object.keys(en.admin.nav).sort();
    expect(enKeys.length).toBeGreaterThan(20);
    for (const lang of ["es", "ar", "fr", "de", "pt", "hi", "zh", "ja", "ko"]) {
      const bundle = JSON.parse(readFileSync(join(localesDir, `${lang}.json`), "utf8"));
      expect(Object.keys(bundle.admin.nav).sort(), lang).toEqual(enKeys);
      for (const key of enKeys) {
        expect(typeof bundle.admin.nav[key], `${lang}.${key}`).toBe("string");
        expect(bundle.admin.nav[key].length, `${lang}.${key}`).toBeGreaterThan(0);
      }
    }
  });
});
