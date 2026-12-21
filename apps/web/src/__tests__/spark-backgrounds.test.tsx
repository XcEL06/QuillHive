import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SPARK_BACKGROUNDS, sparkBackgroundFor } from "@/components/sparks/sparkBackgrounds";
import { SparkBackgroundPicker } from "@/components/sparks/SparkBackgroundPicker";

function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("Spark background palette", () => {
  it("has unique keys and readable text on every gradient stop", () => {
    const keys = SPARK_BACKGROUNDS.map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThanOrEqual(10);
    for (const bg of SPARK_BACKGROUNDS) {
      const stops = bg.background.match(/#[0-9A-Fa-f]{6}/g) ?? [];
      expect(stops.length).toBeGreaterThanOrEqual(2);
      for (const stop of stops) {
        expect(contrast(stop, bg.textColor)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("resolves stored keys and falls back to default for null/unknown", () => {
    expect(sparkBackgroundFor("hive-ember")?.key).toBe("hive-ember");
    expect(sparkBackgroundFor(null)).toBeNull();
    expect(sparkBackgroundFor(undefined)).toBeNull();
    expect(sparkBackgroundFor("url(https://evil.example)")).toBeNull();
  });

  it("picker renders a radio group with preview in the chosen background", () => {
    const html = renderToStaticMarkup(
      <SparkBackgroundPicker value="parchment" onChange={() => {}} previewText="Hello hive" />,
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('value="parchment"');
    expect(html).toContain("checked");
    expect(html).toContain("Hello hive");
    expect(html).toContain("#F3E5C3");
    expect(html).toContain('aria-label="Default"');
  });

  it("picker default selection previews the classic black look", () => {
    const html = renderToStaticMarkup(
      <SparkBackgroundPicker value={null} onChange={() => {}} previewText="" />,
    );
    expect(html).toContain("background:#000000");
  });
});
