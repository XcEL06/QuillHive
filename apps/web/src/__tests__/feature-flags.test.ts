import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_FEATURE_FLAGS, resolveFeatureFlag } from "@/lib/features";

describe("web feature flag defaults", () => {
  it("creator earnings and opt-in features default off, core creation on", () => {
    expect(DEFAULT_FEATURE_FLAGS.creator_income_enabled).toBe(false);
    expect(DEFAULT_FEATURE_FLAGS.maintenance_mode).toBe(false);
    for (const key of [
      "ai_tools_enabled", "motion_enabled", "chains_enabled", "series_enabled",
      "highlights_enabled", "gallery_enabled", "embed_enabled", "magic_link_enabled",
      "google_oauth_enabled", "github_oauth_enabled", "passkey_enabled",
      "referral_rewards_enabled", "referral_program_enabled", "quillhive_coins_enabled",
      "identity_verification_enabled", "phone_verification_enabled", "ads_enabled",
      "profile_cv_enabled", "profile_cv_premium_only",
    ]) {
      expect(DEFAULT_FEATURE_FLAGS[key], key).toBe(false);
    }
    for (const key of ["registration_open", "post_creation_enabled", "quick_posts_enabled", "polls_enabled", "boost_enabled"]) {
      expect(DEFAULT_FEATURE_FLAGS[key], key).toBe(true);
    }
    expect(Object.keys(DEFAULT_FEATURE_FLAGS)).toHaveLength(26);
  });

  it("server values win over defaults in both directions", () => {
    expect(resolveFeatureFlag({ creator_income_enabled: true }, "creator_income_enabled")).toBe(true);
    expect(resolveFeatureFlag({ post_creation_enabled: false }, "post_creation_enabled")).toBe(false);
    expect(resolveFeatureFlag({}, "creator_income_enabled")).toBe(false);
    expect(resolveFeatureFlag({}, "gallery_enabled")).toBe(false);
  });
});

describe("earnings/ads/referral UI gating", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("hides Services tab while earnings off; Create Ad/Invite not in dropdown", () => {
    expect(read("src/pages/workspace/Workspace.tsx")).toContain('creatorIncomeEnabled || section.value !== "services"');
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).not.toContain('href="/ads"');
    expect(layout).not.toContain('href="/invite"');
    // /invite redirects to the Settings invites section, which is
    // referral-flag gated there.
    expect(read("src/App.tsx")).toContain('<Route path="/invite"><Redirect replace to="/settings#invites" /></Route>');
    expect(read("src/pages/settings/Settings.tsx")).toContain("useFeature('referral_program_enabled')");
    expect(read("src/App.tsx")).toContain('flag="creator_income_enabled"');
  });

  it("Create Ad form is unavailable while ads are off but My Ads remains", () => {
    const page = read("src/pages/ads/CreateAd.tsx");
    expect(page).toContain("!adsEnabled");
    expect(page).toContain("adsEnabled && (");
    expect(page).toContain('My ads');
  });

  it("earn copy and income section follow the earnings toggle", () => {
    expect(read("src/pages/auth/Auth.tsx")).toContain("creatorIncomeEnabled");
    expect(read("src/pages/promotions/PromotionsPage.tsx")).toContain("{creatorIncomeEnabled && (");
  });

  it("admin flags page documents every flag", () => {
    const page = read("src/pages/admin/components/AdminFeatureFlags.tsx");
    for (const key of Object.keys(DEFAULT_FEATURE_FLAGS)) {
      expect(page, key).toContain(`${key}:`);
    }
  });
});
