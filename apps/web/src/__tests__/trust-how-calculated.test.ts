import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"];

const HOW_KEYS = [
  "howTitle", "howIntro",
  "howOutcomesDesc", "howConsistencyDesc", "howContentDesc",
  "howCommunityDesc", "howIdentityDesc",
  "howLevelsTitle", "howLevelsIntro",
  "howGateNewVoice", "howGateRising", "howGateEstablished",
  "howGateFeatured", "howGateLuminary", "howActiveWeekNote",
  "howDecayTitle", "howDecayDesc",
  "howAntiFarmTitle", "howAntiFarmDesc",
  "howHelpsTitle", "howHelps1", "howHelps2", "howHelps3",
  "howHurtsTitle", "howHurts1", "howHurts2", "howHurts3",
];

// Emmanuel: no Trust Score details/breakdown on the profile. The
// profile keeps the visibility-gated score/level badge plus a link to
// the Trust Score tab, where the breakdown and the plain explanation
// of how the score is calculated live.
describe("trust breakdown lives on /trust, not the profile", () => {
  it("profile shows badge + one owner link, never the panel", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).toContain("<TrustBadge badge={user.trustBadge}");
    expect(profile).not.toContain("TrustProfilePanel");
    expect(profile.match(/href="\/trust"/g)).toHaveLength(1);
    expect(profile).toContain("trust.openTrustScore");
  });

  it("Trust page keeps the breakdown panel and explains the score", () => {
    const page = read("src/pages/trust/TrustScore.tsx");
    expect(page).toContain("<TrustProfilePanel />");
    expect(page).toContain('data-testid="trust-how-calculated"');
    for (const key of HOW_KEYS) {
      expect(page, key).toContain(`trust.${key}`);
    }
    // Visibility controls still link to Settings Privacy.
    expect(page).toContain('href="/settings#privacy"');
  });

  it("pillar weights are 35/20/20/15/10 and sum to 100", () => {
    const page = read("src/pages/trust/TrustScore.tsx");
    const points = [...page.matchAll(/points: (\d+)/g)].map((m) => Number(m[1]));
    expect(points).toEqual([35, 20, 20, 15, 10]);
    expect(points.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("every how-calculated key exists, translated, in all locales", () => {
    for (const lang of LANGS) {
      const bundle = JSON.parse(read(`public/locales/${lang}.json`));
      for (const key of HOW_KEYS) {
        const value = bundle.trust?.[key];
        expect(typeof value, `${lang}:trust.${key}`).toBe("string");
        expect(value.trim(), `${lang}:trust.${key} empty`).not.toBe("");
      }
    }
    // Spot-check the explanation is not silently English everywhere.
    const en = JSON.parse(read("public/locales/en.json")).trust;
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const bundle = JSON.parse(read(`public/locales/${lang}.json`)).trust;
      expect(bundle.howTitle, `${lang} howTitle`).not.toBe(en.howTitle);
      expect(bundle.howAntiFarmDesc, `${lang} howAntiFarmDesc`).not.toBe(en.howAntiFarmDesc);
    }
  });
});
