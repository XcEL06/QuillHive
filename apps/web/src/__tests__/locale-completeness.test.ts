import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every locale must carry exactly the English key set. The runtime merges
 * English underneath, so a missing key degrades silently to English UI,
 * this test is what makes that visible. Placeholders must also match, or
 * interpolation leaves raw {{vars}} on screen.
 */
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"];

function flatten(obj: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    const dotted = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(out, flatten(value as Record<string, unknown>, dotted));
    } else {
      out[dotted] = String(value);
    }
  }
  return out;
}

function load(lang: string): Record<string, string> {
  const raw = readFileSync(join(process.cwd(), "public", "locales", `${lang}.json`), "utf8");
  return flatten(JSON.parse(raw));
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
}

describe("locale completeness", () => {
  const en = load("en");

  it.each(LANGS.filter((l) => l !== "en"))("%s matches the English key set", (lang) => {
    const bundle = load(lang);
    const missing = Object.keys(en).filter((k) => !(k in bundle));
    const extra = Object.keys(bundle).filter((k) => !(k in en));
    expect(missing, `${lang} missing keys`).toEqual([]);
    expect(extra, `${lang} orphan keys`).toEqual([]);
  });

  // A value copied from English is untranslated UI. Only brands, proper
  // nouns, codes and placeholder-only strings may stay identical.
  const IDENTICAL_OK =
    /^(\{\{.*\}\}|[\d\s\W]+|https?:\/\/.*|[\w.-]+@[\w.-]+|QuillHive.*|Google|Apple|GitHub|Stripe|Flutterwave|WhatsApp|LinkedIn|Twitter.*|X \/ Twitter|DMCA|CC BY.*|POPULAR|Admin|Premium|Sparks|Series|Motion.*|Blog|Legal|Avatar|Error|Original|Normal|Total|Posts|Insights|Ideas|Spark|Motion|Article|Story|Jane Austen|DAU.*|Boost.*|.*QuillHive.*|.*CTR|.*Cookies.*|.*\bmin\b.*|.*Motion.*)$/;
  it.each(LANGS.filter((l) => l !== "en"))(
    "%s has no untranslated English values",
    (lang) => {
      const bundle = load(lang);
      const untranslated = Object.keys(en).filter(
        (k) =>
          bundle[k] === en[k] &&
          /[A-Za-z]{2}/.test(en[k]) &&
          !IDENTICAL_OK.test(en[k].trim()) &&
          // Short labels are often identical cognates/brands in a
          // language (Admin, Status, Blog); a full English sentence
          // left identical is untranslated UI.
          en[k].trim().split(/\s+/).length > 3,
      );
      expect(untranslated, `${lang} untranslated`).toEqual([]);
    },
  );

  it.each(LANGS)("%s placeholders match English and no value is empty", (lang) => {
    const bundle = load(lang);
    for (const [key, value] of Object.entries(bundle)) {
      expect(value.trim(), `${lang}:${key} empty`).not.toBe("");
      expect(placeholders(value), `${lang}:${key} placeholders`).toEqual(
        placeholders(en[key] ?? ""),
      );
    }
  });
});
