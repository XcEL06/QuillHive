import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FeatureUnavailable } from "@/App";

describe("feature-flag guard", () => {
  it("shows an unavailable message with a way onward instead of silently redirecting home", () => {
    const html = renderToStaticMarkup(<FeatureUnavailable />);
    expect(html).toContain("currently unavailable");
    expect(html).toContain('href="/explore"');
  });
});

describe("audit-fix locale keys", () => {
  const langs = ["en", "es", "ar", "fr", "de", "pt", "hi", "zh", "ja", "ko"];
  const required = [
    ["nav", "series"],
    ["nav", "carousel"],
    ["nav", "network"],
    ["nav", "workspace"],
    ["nav", "explore"],
    ["nav", "trending"],
    ["nav", "gallery"],
    ["network", "title"],
    ["network", "unfollow"],
    ["network", "loadError"],
    ["feature", "unavailableTitle"],
    ["maintenance", "title"],
    ["auth", "twoFactorTitle"],
    ["notFound", "heading"],
    ["payment", "complete"],
  ] as const;

  it("exist in all 10 locales", () => {
    for (const lang of langs) {
      const bundle = JSON.parse(
        readFileSync(join(process.cwd(), "public/locales", `${lang}.json`), "utf8"),
      );
      for (const [section, key] of required) {
        expect(bundle[section]?.[key], `${lang}.${section}.${key}`).toBeTruthy();
      }
      // Removed standalone surfaces have no nav labels left.
      expect(bundle.nav?.challenges).toBeUndefined();
      expect(bundle.nav?.jobs).toBeUndefined();
    }
  });
});
