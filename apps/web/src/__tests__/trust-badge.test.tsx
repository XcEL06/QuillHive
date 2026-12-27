import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TrustBadge } from "@/components/trust/TrustBadge";
import { CreatorLevelProgressPanel } from "@/components/trust/CreatorLevelBadge";
import { previewTrustBadge } from "@/components/trust/trustVisibilityPreview";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
}

describe("TrustBadge", () => {
  it("shows level and score for score+level display", () => {
    const html = render(
      <TrustBadge badge={{ uti: 62, creatorLevel: "established", tier: "normal" }} size="md" showNewVoice />,
    );
    expect(html).toContain("Established Creator");
    expect(html).toContain("62");
    expect(html).toContain('data-testid="trust-badge-established"');
  });

  it("level-only display shows the level with no number", () => {
    const html = render(
      <TrustBadge badge={{ uti: null, creatorLevel: "luminary", tier: null }} size="md" showNewVoice />,
    );
    expect(html).toContain("Luminary");
    expect(html).not.toContain('data-testid="trust-badge-score"');
  });

  it("renders nothing when the server withheld the badge", () => {
    expect(render(<TrustBadge badge={null} />)).toBe("");
    expect(render(<TrustBadge level={null} score={null} />)).toBe("");
  });

  it("hides New Voice on compact surfaces but shows it when asked (profile)", () => {
    const badge = { uti: 4, creatorLevel: "new_voice", tier: "restricted" };
    expect(render(<TrustBadge badge={badge} />)).toBe("");
    expect(render(<TrustBadge badge={badge} showNewVoice />)).toContain("New Voice");
  });

  it("accepts post-payload level/score props", () => {
    const html = render(<TrustBadge level="rising" score={41} />);
    expect(html).toContain("Rising Creator");
    expect(html).toContain("41");
  });
});

describe("CreatorLevelProgressPanel", () => {
  it("shows points to the next level using canonical thresholds", () => {
    const html = render(<CreatorLevelProgressPanel level="established" uti={62} />);
    expect(html).toContain("8 points to Featured Creator");
    expect(html).toContain("47% of the way there");
  });

  it("Rising starts at 30, not 35", () => {
    const html = render(<CreatorLevelProgressPanel level="new_voice" uti={15} />);
    expect(html).toContain("15 points to Rising Creator");
  });

  it("top level has no next-level prompt", () => {
    const html = render(<CreatorLevelProgressPanel level="luminary" uti={91} />);
    expect(html).toContain("highest creator level");
  });
});

describe("settings preview mirrors the server policy", () => {
  const own = { uti: 62, creatorLevel: "established" };

  it("public score+level is visible to every audience", () => {
    for (const audience of ["public", "follower", "mutual"] as const) {
      expect(previewTrustBadge("public", "score_level", audience, own)?.uti).toBe(62);
    }
  });

  it("followers/mutuals/private gate by audience", () => {
    expect(previewTrustBadge("followers", "score_level", "public", own)).toBeNull();
    expect(previewTrustBadge("followers", "score_level", "follower", own)).not.toBeNull();
    expect(previewTrustBadge("mutuals", "score_level", "follower", own)).toBeNull();
    expect(previewTrustBadge("mutuals", "score_level", "mutual", own)).not.toBeNull();
    expect(previewTrustBadge("private", "score_level", "mutual", own)).toBeNull();
  });

  it("level-only drops the number; hidden drops the badge", () => {
    expect(previewTrustBadge("public", "level_only", "public", own)).toEqual({
      uti: null,
      creatorLevel: "established",
      tier: null,
    });
    expect(previewTrustBadge("public", "hidden", "mutual", own)).toBeNull();
  });
});

describe("trust i18n keys exist in every locale", () => {
  const localesDir = join(process.cwd(), "public", "locales");
  const load = (lang: string) => JSON.parse(readFileSync(join(localesDir, `${lang}.json`), "utf8"));
  const flatten = (obj: Record<string, unknown>, prefix = ""): string[] =>
    Object.entries(obj).flatMap(([key, value]) =>
      value && typeof value === "object"
        ? flatten(value as Record<string, unknown>, `${prefix}${key}.`)
        : [`${prefix}${key}`],
    );

  it("trust and settings trust keys match English in all locales", () => {
    const en = load("en");
    const enTrustKeys = flatten(en.trust).sort();
    const enSettingsTrustKeys = Object.keys(en.settings).filter((k) => k.startsWith("trust")).sort();
    expect(enTrustKeys.length).toBeGreaterThan(20);
    expect(enSettingsTrustKeys.length).toBeGreaterThan(15);
    for (const lang of ["es", "ar", "fr", "de", "pt", "hi", "zh", "ja", "ko"]) {
      const bundle = load(lang);
      expect(flatten(bundle.trust).sort(), `${lang} trust`).toEqual(enTrustKeys);
      expect(
        Object.keys(bundle.settings).filter((k) => k.startsWith("trust")).sort(),
        `${lang} settings trust`,
      ).toEqual(enSettingsTrustKeys);
    }
  });
});
