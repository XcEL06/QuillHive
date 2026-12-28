import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SparksRailView } from "@/components/sparks/SparksRail";
import {
  readLocalSparksRailHidden,
  resolveSparksRailHidden,
  sparksRailStorageKey,
  writeLocalSparksRailHidden,
} from "@/lib/sparksRailPref";

const labels = { hideLabel: "Hide Sparks", showLabel: "Show Sparks", hiddenLabel: "Sparks hidden" };

describe("SparksRailView (sticky rail + hide/unhide)", () => {
  it("expanded: sticky under the h-16 header, below header/menus, blurred, with a 40px hide toggle", () => {
    const html = renderToStaticMarkup(
      <SparksRailView hidden={false} onToggle={() => {}} {...labels}>
        <div>rail-content</div>
      </SparksRailView>,
    );
    // Sticky at the header's bottom edge; z-30 < header/bottom-nav z-40
    // and menus z-50, so posts scroll under it but chrome stays above.
    expect(html).toContain("sticky");
    expect(html).toContain("top-16");
    expect(html).toContain("z-30");
    expect(html).not.toContain("z-40");
    expect(html).not.toContain("z-50");
    // Posts scroll under cleanly: near-solid blurred background, and
    // the rail bleeds to the container edges on mobile and desktop.
    expect(html).toContain("bg-background/95");
    expect(html).toContain("backdrop-blur");
    expect(html).toContain("-mx-4");
    expect(html).toContain("sm:-mx-6");
    // Rail content + accessible hide control.
    expect(html).toContain("rail-content");
    expect(html).toContain('aria-label="Hide Sparks"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("h-10 w-10");
    expect(html).toContain("motion-reduce:transition-none");
    expect(html).not.toContain("Sparks hidden");
  });

  it("collapsed: slim sticky bar with unhide control, rail content gone", () => {
    const html = renderToStaticMarkup(
      <SparksRailView hidden onToggle={() => {}} {...labels}>
        <div>rail-content</div>
      </SparksRailView>,
    );
    expect(html).toContain("sticky");
    expect(html).toContain("top-16");
    expect(html).toContain("z-30");
    expect(html).toContain("h-11");
    expect(html).toContain("Sparks hidden");
    expect(html).toContain('aria-label="Show Sparks"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("h-10 w-10");
    expect(html).not.toContain("rail-content");
  });
});

describe("sparks rail preference persistence", () => {
  function fakeStorage() {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
  }

  it("localStorage is per-user and round-trips", () => {
    const storage = fakeStorage();
    expect(readLocalSparksRailHidden(7, storage)).toBeNull();
    writeLocalSparksRailHidden(7, true, storage);
    expect(storage.map.get(sparksRailStorageKey(7))).toBe("1");
    expect(readLocalSparksRailHidden(7, storage)).toBe(true);
    expect(readLocalSparksRailHidden(8, storage)).toBeNull();
    writeLocalSparksRailHidden(7, false, storage);
    expect(readLocalSparksRailHidden(7, storage)).toBe(false);
  });

  it("storage failures degrade to the account value, never throw", () => {
    const broken = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    };
    expect(readLocalSparksRailHidden(7, broken)).toBeNull();
    expect(() => writeLocalSparksRailHidden(7, true, broken)).not.toThrow();
  });

  it("resolution: local wins and re-saves on disagreement; account adopted on a fresh device", () => {
    // Fresh device, account says hidden -> hide + mirror locally.
    expect(resolveSparksRailHidden(null, true)).toEqual({
      hidden: true, mirrorToLocal: true, saveToAccount: null,
    });
    // Local choice the account never received -> keep it, re-save.
    expect(resolveSparksRailHidden(true, false)).toEqual({
      hidden: true, mirrorToLocal: null, saveToAccount: true,
    });
    expect(resolveSparksRailHidden(false, true)).toEqual({
      hidden: false, mirrorToLocal: null, saveToAccount: false,
    });
    // Agreement / no data -> shown by default, nothing to sync.
    expect(resolveSparksRailHidden(true, true)).toEqual({
      hidden: true, mirrorToLocal: null, saveToAccount: null,
    });
    expect(resolveSparksRailHidden(null, undefined)).toEqual({
      hidden: false, mirrorToLocal: null, saveToAccount: null,
    });
  });
});

describe("SparksRail wiring", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

  it("quick_posts_enabled off renders neither rail nor collapsed bar", () => {
    const src = read("src/components/sparks/SparksRail.tsx");
    expect(src).toContain('useFeature("quick_posts_enabled")');
    expect(src).toContain("if (!quickPostsEnabled) return null;");
    // The gate sits before the view is returned, so the collapsed bar
    // and toggle are covered too, not just StoriesRow.
    expect(src.indexOf("if (!quickPostsEnabled) return null;"))
      .toBeLessThan(src.indexOf("<SparksRailView"));
  });

  it("persists to localStorage immediately and to the account settings endpoint", () => {
    const src = read("src/components/sparks/SparksRail.tsx");
    expect(src).toContain("writeLocalSparksRailHidden(userId, next)");
    expect(src).toContain('apiFetch("/api/users/me/settings"');
    expect(src).toContain("sparksRailHidden: value");
    // No scroll listeners / extra polling added by the rail itself.
    expect(src).not.toContain("addEventListener");
    expect(src).not.toContain("setInterval");
  });

  it("Home mounts the rail and keeps the new-posts pill below it", () => {
    const home = read("src/pages/home/Home.tsx");
    expect(home).toContain("<SparksRail");
    expect(home).toContain("onHiddenChange={setSparksRailHidden}");
    expect(home).toContain("top-[calc(4rem+5.75rem)]");
    expect(home).toContain("top-[calc(4rem+3.25rem)]");
    // The old z-50 sticky wrapper (above the header) is gone.
    expect(home).not.toContain("sticky top-16 z-50");
  });

  it("own expired Sparks archive entry (slice G) is preserved in the rail", () => {
    const row = read("src/components/sparks/StoriesRow.tsx");
    expect(row).toContain("/sparks/archive");
    expect(row).toContain("Your expired Sparks archive");
  });
});
