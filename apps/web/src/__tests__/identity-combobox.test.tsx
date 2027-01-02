import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { IdentityCombobox } from "@/components/settings/IdentityCombobox";
import {
  IDENTITY_GROUPS,
  IDENTITY_LABEL_KEYS,
  IDENTITY_VALUES,
  filterIdentityGroups,
  identityLabel,
  identityOtherMatches,
  makeCustomIdentity,
  parseCustomIdentity,
} from "@/lib/identity";

const t = (_key: string, fallback?: string) => fallback ?? _key;
const LEGACY = [
  "everyone", "creator", "reader", "writer", "artist", "professional",
  "student", "builder", "hobbyist", "community", "other",
];

describe("identity values and groups", () => {
  it("keeps the 11 legacy values first, then a comprehensive grouped list", () => {
    expect(IDENTITY_VALUES.slice(0, 11)).toEqual(LEGACY);
    expect(IDENTITY_VALUES.length).toBeGreaterThanOrEqual(130);
    expect(new Set(IDENTITY_VALUES).size).toBe(IDENTITY_VALUES.length);
    for (const value of [
      "photographer", "software-developer", "entrepreneur", "radiographer",
      "teacher", "electrician", "police-officer", "freelancer",
    ]) {
      expect(IDENTITY_VALUES).toContain(value);
    }
  });

  it("puts every value except other in exactly one group", () => {
    const grouped = IDENTITY_GROUPS.flatMap((group) => group.values);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...grouped, "other"].sort()).toEqual([...IDENTITY_VALUES].sort());
    expect(IDENTITY_GROUPS.map((group) => group.id)).toEqual([
      "general", "creative", "technology", "business", "health",
      "education", "trades", "public", "life",
    ]);
  });

  it("labels every value and has a locale role key for each new value", () => {
    for (const value of IDENTITY_VALUES) {
      expect(IDENTITY_LABEL_KEYS[value].fallback.trim()).not.toBe("");
      expect(identityLabel(value, t)).toBe(IDENTITY_LABEL_KEYS[value].fallback);
    }
    for (const lang of ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"]) {
      const bundle = JSON.parse(
        readFileSync(join(process.cwd(), "public", "locales", `${lang}.json`), "utf8"),
      );
      expect(Object.keys(bundle.profile.identityRole)).toHaveLength(IDENTITY_VALUES.length - 11);
      expect(Object.keys(bundle.profile.identityGroup)).toHaveLength(IDENTITY_GROUPS.length);
      expect(bundle.settings.identitySearchPlaceholder).toBeTruthy();
      expect(bundle.settings.identityUseThis).toBeTruthy();
    }
  });
});

describe("identity search", () => {
  it("matches label, slug and group name", () => {
    const byLabel = filterIdentityGroups("radiographer", t);
    expect(byLabel.flatMap((g) => g.values)).toContain("radiographer");

    const bySlug = filterIdentityGroups("ui ux", t);
    expect(bySlug.flatMap((g) => g.values)).toContain("ui-ux-designer");

    const health = filterIdentityGroups("health", t);
    expect(health).toHaveLength(1);
    expect(health[0].id).toBe("health");
    expect(health[0].values).toContain("nurse");

    expect(filterIdentityGroups("", t)).toBe(IDENTITY_GROUPS);
    expect(filterIdentityGroups("zzzz-no-match", t)).toEqual([]);
  });

  it("shows the Other row only when it matches", () => {
    expect(identityOtherMatches("", t)).toBe(true);
    expect(identityOtherMatches("other", t)).toBe(true);
    expect(identityOtherMatches("custom", t)).toBe(true);
    expect(identityOtherMatches("nurse", t)).toBe(false);
  });
});

describe("custom Other identity", () => {
  it("stores trimmed text as other:<text>, capped at 60 chars", () => {
    expect(makeCustomIdentity("  Beekeeper  ")).toBe("other:Beekeeper");
    expect(makeCustomIdentity("   ")).toBeNull();
    expect(makeCustomIdentity("a".repeat(80))).toBe(`other:${"a".repeat(60)}`);
    expect(makeCustomIdentity("Bee\u0007keeper")).toBe("other:Bee keeper");
  });

  it("displays the custom text as the label", () => {
    expect(parseCustomIdentity("other:Beekeeper")).toBe("Beekeeper");
    expect(parseCustomIdentity("other:  Beekeeper ")).toBe("Beekeeper");
    expect(parseCustomIdentity("nurse")).toBeNull();
    expect(identityLabel("other:Beekeeper", t)).toBe("Beekeeper");
    expect(identityLabel("other", t)).toBe("Other");
  });

  it("displays unknown legacy values raw instead of hiding them", () => {
    expect(identityLabel("unknown-value", t)).toBe("unknown-value");
    expect(identityLabel(null, t)).toBeNull();
    expect(identityLabel("", t)).toBeNull();
  });
});

describe("IdentityCombobox trigger", () => {
  it("shows the selected profession, custom text, or placeholder", () => {
    expect(renderToStaticMarkup(<IdentityCombobox value="radiographer" onChange={() => {}} />))
      .toContain("Radiographer");
    expect(renderToStaticMarkup(<IdentityCombobox value="other:Beekeeper" onChange={() => {}} />))
      .toContain("Beekeeper");
    expect(renderToStaticMarkup(<IdentityCombobox value={null} onChange={() => {}} />))
      .toContain("Choose what fits you best");
    expect(renderToStaticMarkup(<IdentityCombobox value="legacy-thing" onChange={() => {}} />))
      .toContain("legacy-thing");
  });

  it("is a keyboard-focusable combobox button", () => {
    const html = renderToStaticMarkup(<IdentityCombobox value={null} onChange={() => {}} />);
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
  });
});
