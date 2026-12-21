import { describe, expect, it } from "vitest";
import { detectLanguage, shouldOfferTranslation } from "../features/translation/languageDetect";
import {
  canViewPostForTranslation,
  chunkText,
  htmlToPlainText,
  translationCacheKey,
} from "../features/translation/translate.service";

describe("language detection", () => {
  it("detects Latin-script languages by stopwords", () => {
    expect(detectLanguage("The quick brown fox and the dog are with us for this")?.lang).toBe("en");
    expect(detectLanguage("El zorro y el perro están con nosotros para este día porque es muy bueno")?.lang).toBe("es");
    expect(detectLanguage("Le renard et le chien sont avec nous pour cette journée parce que nous sommes là")?.lang).toBe("fr");
    expect(detectLanguage("Der Fuchs und der Hund sind mit uns für diesen Tag und wir haben sehr viel Freude")?.lang).toBe("de");
    expect(detectLanguage("A raposa e o cachorro estão com a gente para este dia porque é muito bom")?.lang).toBe("pt");
  });

  it("detects non-Latin scripts", () => {
    expect(detectLanguage("هذا نص طويل باللغة العربية للاختبار اليوم")?.lang).toBe("ar");
    expect(detectLanguage("यह हिंदी में एक लंबा वाक्य है आज के लिए")?.lang).toBe("hi");
    expect(detectLanguage("这是一个中文句子用来测试语言检测功能")?.lang).toBe("zh");
    expect(detectLanguage("これは日本語のテスト文章です今日は良い天気ですね")?.lang).toBe("ja");
    expect(detectLanguage("이것은 한국어 테스트 문장입니다 오늘 날씨가 좋습니다")?.lang).toBe("ko");
  });

  it("returns null for too-short or ambiguous text", () => {
    expect(detectLanguage("Hola")).toBeNull();
    expect(detectLanguage("ok thanks")).toBeNull();
    expect(detectLanguage("")).toBeNull();
    expect(detectLanguage("#hello @friend https://example.com")).toBeNull();
  });

  it("only offers translation when detected language differs from viewer's", () => {
    const spanish = "El zorro y el perro están con nosotros para este día porque es muy bueno";
    expect(shouldOfferTranslation(spanish, "en")?.lang).toBe("es");
    expect(shouldOfferTranslation(spanish, "es")).toBeNull();
    const english = "The quick brown fox and the dog are with us for this";
    expect(shouldOfferTranslation(english, "en")).toBeNull();
    expect(shouldOfferTranslation(english, "ja")?.lang).toBe("en");
  });
});

describe("translation cache key", () => {
  it("is stable per entity + target and changes when content is edited", () => {
    const a = translationCacheKey("post", 7, "Hola mundo", "en");
    expect(translationCacheKey("post", 7, "Hola mundo", "en")).toBe(a);
    expect(translationCacheKey("post", 7, "Hola mundo editado", "en")).not.toBe(a);
    expect(translationCacheKey("post", 7, "Hola mundo", "fr")).not.toBe(a);
    expect(translationCacheKey("comment", 7, "Hola mundo", "en")).not.toBe(a);
    expect(translationCacheKey("post", 8, "Hola mundo", "en")).not.toBe(a);
  });
});

describe("translation visibility gate", () => {
  const base = {
    authorId: 1,
    visibility: "public",
    groupId: null,
    isPublished: true,
    isDeleted: false,
    moderationHiddenAt: null,
  };
  const opts = { followsAuthor: false, isGroupMember: false, groupPrivacy: null, isAdmin: false };

  it("allows public posts and the author", () => {
    expect(canViewPostForTranslation(base, 2, opts)).toBe(true);
    expect(canViewPostForTranslation({ ...base, visibility: "private" }, 1, opts)).toBe(true);
  });

  it("blocks private, unpublished, deleted and moderation-hidden posts for others", () => {
    expect(canViewPostForTranslation({ ...base, visibility: "private" }, 2, opts)).toBe(false);
    expect(canViewPostForTranslation({ ...base, isPublished: false }, 2, opts)).toBe(false);
    expect(canViewPostForTranslation({ ...base, isDeleted: true }, 2, opts)).toBe(false);
    expect(canViewPostForTranslation({ ...base, moderationHiddenAt: new Date() }, 2, opts)).toBe(false);
  });

  it("requires following for followers-only posts", () => {
    const post = { ...base, visibility: "followers" };
    expect(canViewPostForTranslation(post, 2, opts)).toBe(false);
    expect(canViewPostForTranslation(post, 2, { ...opts, followsAuthor: true })).toBe(true);
  });

  it("requires membership for private-group posts", () => {
    const post = { ...base, groupId: 5 };
    expect(canViewPostForTranslation(post, 2, { ...opts, groupPrivacy: "private" })).toBe(false);
    expect(canViewPostForTranslation(post, 2, { ...opts, groupPrivacy: "private", isGroupMember: true })).toBe(true);
    expect(canViewPostForTranslation(post, 2, { ...opts, groupPrivacy: "open" })).toBe(true);
  });
});

describe("translation text handling", () => {
  it("converts HTML to plain text preserving paragraphs", () => {
    expect(htmlToPlainText("<p>Hola <b>mundo</b></p><p>Segunda línea<br>otra</p>"))
      .toBe("Hola mundo\n\nSegunda línea\notra");
  });

  it("chunks long text on paragraph boundaries", () => {
    const para = "palabra ".repeat(100).trim();
    const chunks = chunkText([para, para, para].join("\n\n"), 1000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(c => c.length <= 1000)).toBe(true);
    expect(chunkText("short", 1000)).toEqual(["short"]);
  });
});
