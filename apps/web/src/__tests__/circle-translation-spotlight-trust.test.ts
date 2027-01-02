import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"];

// Emmanuel screenshot: Suggestions / People you follow / People who
// follow you overlapped into one joined line, headline repeated as bio,
// Follow buttons oversized, page still said My Network on deploy.
describe("My Circle tabs and rows", () => {
  const page = read("src/pages/network/Network.tsx");

  it("tabs scroll at natural width instead of squashing into each other", () => {
    expect(page).toContain("overflow-x-auto");
    expect(page).toContain("min-w-max flex-none");
    expect(page).not.toContain("min-h-11 flex-1 shrink-0 whitespace-nowrap");
  });

  it("is My Circle, dedupes headline/bio, compact Follow", () => {
    expect(page).toContain('"My Circle"');
    expect(page).not.toContain("My Network");
    expect(page).toContain("headlineDuplicatesBio");
    expect(page).toContain('className="shrink-0 rounded-full px-3"');
    expect(page).not.toContain('className="min-h-11 shrink-0 rounded-lg"');
  });

  it("tab labels are short and every Circle key exists in all locales", () => {
    for (const lang of LANGS) {
      const bundle = JSON.parse(read(`public/locales/${lang}.json`));
      expect(bundle.network.title, lang).toBeTruthy();
      expect(bundle.network.followingTitle.length, lang).toBeLessThan(20);
      expect(bundle.network.followersTitle.length, lang).toBeLessThan(20);
      for (const key of ["suggestionsTab", "searchPlaceholder", "followBack", "reasonTopic"]) {
        expect(bundle.network[key], `${lang}:${key}`).toBeTruthy();
      }
      for (const key of ["groupOwner", "groupPost", "openPost", "pinned", "poll", "question", "signInToComment"]) {
        expect(bundle.post[key], `${lang}:post.${key}`).toBeTruthy();
      }
    }
    const en = JSON.parse(read("public/locales/en.json"));
    expect(en.network.title).toBe("My Circle");
    expect(en.network.followingTitle).toBe("Following");
    expect(en.network.followersTitle).toBe("Followers");
    expect(en.nav.network).toBe("Circle");
  });
});

// Emmanuel: translation not working for home/feed. Root causes: auto
// effect called toggle() while showTranslated was still true from the
// previous language, and post titles were never translated.
describe("feed translation on language switch", () => {
  it("auto-translate fetches directly, never via toggle", () => {
    const hook = read("src/components/post/InlineTranslate.tsx");
    expect(hook).toContain("void fetchRef.current()");
    expect(hook).not.toContain("void toggleRef.current()");
    expect(hook).toContain("translatedTitle");
    expect(hook).toContain("currentKeyRef");
  });

  it("feed card and post page pass and show the translated title", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).toContain("post.content || post.excerpt || '', post.title");
    expect(card).toContain("showTranslated && translatedTitle ? translatedTitle");
    const detail = read("src/pages/post/PostDetail.tsx");
    expect(detail).toContain("post?.content ?? '', post?.title");
    expect(detail).toContain("translation.translatedTitle");
  });
});

// Spotlight already exists as the top Boost plan; the pricing page had
// a second fake Creator Spotlight product with undeliverable perks.
describe("one Spotlight only", () => {
  it("pricing has Boost Spotlight and no Creator Spotlight section", () => {
    const pricing = read("src/pages/pricing/Pricing.tsx");
    expect(pricing).toContain("key: 'spotlight'");
    expect(pricing).not.toContain("Creator Spotlight");
    expect(pricing).not.toContain("Request Slot");
    expect(pricing).not.toContain("Profile Boost");
    expect(pricing).not.toContain("boost_request");
    expect(pricing).toContain("category: 'billing'");
  });
});

// Emmanuel: Trust calculation words shifted right, unreadable. Nested
// page padding plus card padding squeezed the column; main combined
// w-full with the sidebar margin and overflowed.
describe("Trust Score page layout", () => {
  it("no nested horizontal padding, wraps anywhere, start aligned", () => {
    const page = read("src/pages/trust/TrustScore.tsx");
    expect(page).toContain("min-w-0 max-w-2xl py-6 text-start [overflow-wrap:anywhere]");
    expect(page).not.toContain("max-w-2xl px-4 py-6");
    expect(page).toContain("p-4 sm:p-5");
    const panel = read("src/components/trust/TrustProfilePanel.tsx");
    expect(panel).toContain("ps-4");
    expect(panel).not.toContain("pl-4");
    const layout = read("src/components/layout/AppLayout.tsx");
    expect(layout).toContain("min-w-0 flex-1 md:ms-56");
    expect(layout).not.toContain("min-h-[calc(100vh-4rem)] w-full");
  });
});
