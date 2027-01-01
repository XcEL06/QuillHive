import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TEXT_SIZES,
  TEXT_SIZE_SCALES,
  isTextSize,
  readLocalTextSize,
  resolveTextSize,
  writeLocalTextSize,
} from "@/lib/textSizePref";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
}

describe("text size options", () => {
  it("offers Small/Default/Large/Extra large with monotonic scales around 1", () => {
    expect(TEXT_SIZES).toEqual(["small", "default", "large", "extra-large"]);
    expect(TEXT_SIZE_SCALES.default).toBe(1);
    expect(TEXT_SIZE_SCALES.small).toBeLessThan(1);
    expect(TEXT_SIZE_SCALES.large).toBeGreaterThan(1);
    expect(TEXT_SIZE_SCALES["extra-large"]).toBeGreaterThan(TEXT_SIZE_SCALES.large);
    expect(isTextSize("huge")).toBe(false);
    expect(isTextSize(undefined)).toBe(false);
  });
});

describe("text size local persistence", () => {
  it("round-trips value, owner and synced flag", () => {
    const storage = fakeStorage();
    writeLocalTextSize({ value: "large", userId: 7, synced: true }, storage);
    expect(readLocalTextSize(storage)).toEqual({ value: "large", userId: 7, synced: true });
  });

  it("tolerates plain-string and corrupt records", () => {
    expect(readLocalTextSize(fakeStorage({ qh_text_size: "small" })))
      .toEqual({ value: "small", userId: null, synced: false });
    expect(readLocalTextSize(fakeStorage({ qh_text_size: "{nope" }))).toBeNull();
    expect(readLocalTextSize(fakeStorage({ qh_text_size: '{"value":"huge"}' }))).toBeNull();
    expect(readLocalTextSize(fakeStorage())).toBeNull();
  });
});

describe("text size account reconciliation", () => {
  it("fresh device adopts the account copy and mirrors it locally", () => {
    const r = resolveTextSize(null, "extra-large", 7);
    expect(r.value).toBe("extra-large");
    expect(r.mirrorToLocal).toEqual({ value: "extra-large", userId: 7, synced: true });
    expect(r.saveToAccount).toBeNull();
  });

  it("a size changed on another device wins over a synced local copy", () => {
    const r = resolveTextSize({ value: "default", userId: 7, synced: true }, "large", 7);
    expect(r.value).toBe("large");
    expect(r.mirrorToLocal?.value).toBe("large");
  });

  it("an unsynced local choice stands and is re-saved to the account", () => {
    const r = resolveTextSize({ value: "small", userId: 7, synced: false }, "large", 7);
    expect(r.value).toBe("small");
    expect(r.saveToAccount).toBe("small");
    expect(r.mirrorToLocal).toBeNull();
  });

  it("in-sync state is a no-op", () => {
    const r = resolveTextSize({ value: "large", userId: 7, synced: true }, "large", 7);
    expect(r).toEqual({ value: "large", mirrorToLocal: null, saveToAccount: null });
  });

  it("another user's local record never overwrites this account", () => {
    const r = resolveTextSize({ value: "small", userId: 9, synced: false }, "default", 7);
    expect(r.value).toBe("default");
    expect(r.saveToAccount).toBeNull();
  });

  it("missing/invalid account copy keeps the device choice", () => {
    expect(resolveTextSize({ value: "large", userId: 7, synced: true }, undefined, 7).value)
      .toBe("large");
    expect(resolveTextSize(null, "huge", 7).value).toBe("default");
  });
});

describe("text size global scaling (CSS)", () => {
  const css = read("src/index.css");

  it("scales the root font size as a percentage of the browser preference", () => {
    expect(css).toContain("font-size: calc(100% * var(--qh-text-scale));");
    for (const size of TEXT_SIZES) {
      expect(css).toContain(`html[data-text-size="${size}"]`);
      expect(css).toContain(`--qh-text-scale: ${TEXT_SIZE_SCALES[size]};`);
    }
  });

  it("fixed-px text utilities scale too (badges, bubbles, nav labels)", () => {
    for (const px of [8, 9, 10, 11, 13, 15, 28]) {
      expect(css).toContain(
        `html[data-text-size] [class~="text-[${px}px]"] { font-size: calc(${px}px * var(--qh-text-scale)); }`,
      );
    }
  });

  it("body base text is rem-based so it follows the scale", () => {
    expect(css).toContain("text-[0.9375rem]");
    expect(css).not.toContain("text-[15px] leading-normal");
  });

  it("large sizes wrap bottom-nav labels instead of clipping them", () => {
    expect(css).toContain('html[data-text-size="extra-large"] .qh-bottom-nav-label');
    expect(read("src/components/layout/AppLayout.tsx")).toContain("qh-bottom-nav-label");
  });

  it("mobile inputs keep the 16px iOS floor and grow with the setting", () => {
    expect(css).toContain("font-size: max(16px, calc(16px * var(--qh-text-scale, 1))) !important;");
  });
});

describe("text size wiring", () => {
  it("applies pre-paint from localStorage (no flash of default size)", () => {
    const init = read("public/theme-init.js");
    expect(init).toContain("qh_text_size");
    expect(init).toContain("document.documentElement.dataset.textSize");
  });

  it("store applies immediately, persists locally and saves to the account", () => {
    const hook = read("src/hooks/use-text-size.ts");
    expect(hook).toContain("document.documentElement.dataset.textSize = value");
    expect(hook).toContain("writeLocalTextSize({ value, userId: userId ?? null, synced: userId == null })");
    expect(hook).toContain("'/api/users/me/settings'");
    expect(hook).toContain("body: JSON.stringify({ textSize: value })");
  });

  it("App reconciles the account copy after sign-in", () => {
    const app = read("src/App.tsx");
    expect(app).toContain("reconcileTextSize(accountTextSize, accountUserId)");
  });

  it("Settings Appearance offers the four sizes with a live preview", () => {
    const settings = read("src/pages/settings/Settings.tsx");
    expect(settings).toContain("role=\"radiogroup\"");
    expect(settings).toContain("settings.textSizePreviewSample");
    expect(settings).toContain("aria-live=\"polite\"");
    expect(settings).toContain("handleTextSize");
  });
});
