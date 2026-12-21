import { describe, expect, it, vi } from "vitest";
import {
  TranslationUnavailableError,
  parseTranslateProviders,
  providerLanguageCode,
  segmentText,
  translateWithProviders,
  utf8ByteLength,
  type AnthropicTranslateDep,
} from "../features/translation/providers";

/**
 * Provider-chain tests. All network access is mocked — no live calls to
 * MyMemory, LibreTranslate or Anthropic.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function myMemoryOk(translatedText: string, responseStatus: number | string = 200) {
  return jsonResponse({
    responseData: { translatedText, match: 1 },
    responseStatus,
    quotaFinished: false,
  });
}

const QUOTA_TEXT =
  "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 12 HOURS";

function anthropicDep(
  impl: AnthropicTranslateDep["translateChunk"] = async (_s, chunk) => `anthropic:${chunk}`,
  configured = true,
): AnthropicTranslateDep {
  return { configured, translateChunk: vi.fn(impl) };
}

const noLog = () => undefined;

describe("parseTranslateProviders", () => {
  it("defaults to free providers first, Anthropic last", () => {
    expect(parseTranslateProviders(undefined, noLog)).toEqual([
      "mymemory",
      "libretranslate",
      "anthropic",
    ]);
    expect(parseTranslateProviders("", noLog)).toEqual([
      "mymemory",
      "libretranslate",
      "anthropic",
    ]);
  });

  it("parses a custom order, trims, lowercases and dedupes", () => {
    expect(parseTranslateProviders(" Anthropic , myMemory, anthropic ", noLog)).toEqual([
      "anthropic",
      "mymemory",
    ]);
  });

  it("ignores and logs invalid names", () => {
    const logWarn = vi.fn();
    expect(parseTranslateProviders("bogus,mymemory,google-translate", logWarn)).toEqual([
      "mymemory",
    ]);
    expect(logWarn).toHaveBeenCalledTimes(2);
    expect(logWarn.mock.calls[0][0]).toContain("bogus");
  });

  it("falls back to the default order when no name is valid", () => {
    const logWarn = vi.fn();
    expect(parseTranslateProviders("nope,nada", logWarn)).toEqual([
      "mymemory",
      "libretranslate",
      "anthropic",
    ]);
    expect(logWarn).toHaveBeenCalled();
  });
});

describe("providerLanguageCode", () => {
  it("maps zh to zh-CN for MyMemory only", () => {
    expect(providerLanguageCode("mymemory", "zh")).toBe("zh-CN");
    expect(providerLanguageCode("libretranslate", "zh")).toBe("zh");
    expect(providerLanguageCode("anthropic", "zh")).toBe("zh");
  });

  it("passes the other nine languages through unchanged", () => {
    for (const lang of ["en", "es", "ar", "fr", "de", "pt", "hi", "ja", "ko"]) {
      expect(providerLanguageCode("mymemory", lang)).toBe(lang);
      expect(providerLanguageCode("libretranslate", lang)).toBe(lang);
    }
  });
});

describe("segmentText", () => {
  it("reassembles exactly, preserving paragraph and line breaks", () => {
    const text = "First paragraph here. Second sentence!\n\nNew paragraph.\nSingle line break.";
    const { leadingWhitespace, segments } = segmentText(text, 30);
    expect(segments.every((s) => s.text.length <= 30)).toBe(true);
    const rebuilt =
      leadingWhitespace + segments.map((s) => s.text + s.separatorAfter).join("");
    expect(rebuilt).toBe(text);
  });

  it("respects a UTF-8 byte limit for CJK text", () => {
    const text = "这是一个中文句子用来测试分段功能是否正确工作。".repeat(10);
    const { segments } = segmentText(text, 500, utf8ByteLength);
    expect(segments.length).toBeGreaterThan(1);
    expect(segments.every((s) => utf8ByteLength(s.text) <= 500)).toBe(true);
    expect(segments.map((s) => s.text + s.separatorAfter).join("")).toBe(text);
  });

  it("hard-splits a single word longer than the limit", () => {
    const text = "a".repeat(1200);
    const { segments } = segmentText(text, 500);
    expect(segments.map((s) => s.text.length)).toEqual([500, 500, 200]);
  });
});

describe("translateWithProviders chain", () => {
  it("uses MyMemory first by default and does not call Anthropic", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk("Hola mundo"));
    const anthropic = anthropicDep();
    const result = await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, anthropic, logWarn: noLog },
    );
    expect(result).toEqual({ translatedText: "Hola mundo", provider: "mymemory" });
    expect(anthropic.translateChunk).not.toHaveBeenCalled();
    const url = new URL((fetchFn.mock.calls[0] as any)[0]);
    expect(url.origin + url.pathname).toBe("https://api.mymemory.translated.net/get");
    expect(url.searchParams.get("q")).toBe("Hello world");
    expect(url.searchParams.get("langpair")).toBe("en|es");
    expect(url.searchParams.get("de")).toBeNull();
  });

  it("sends MYMEMORY_EMAIL as de to raise the free quota", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk("Hola"));
    await translateWithProviders(
      { text: "Hello", sourceLang: "en", targetLang: "es" },
      { env: { MYMEMORY_EMAIL: "ops@example.com" }, fetchFn: fetchFn as any, logWarn: noLog },
    );
    const url = new URL((fetchFn.mock.calls[0] as any)[0]);
    expect(url.searchParams.get("de")).toBe("ops@example.com");
  });

  it("uses zh-CN in the MyMemory langpair", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk("你好世界"));
    await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "zh" },
      { env: {}, fetchFn: fetchFn as any, logWarn: noLog },
    );
    const url = new URL((fetchFn.mock.calls[0] as any)[0]);
    expect(url.searchParams.get("langpair")).toBe("en|zh-CN");
  });

  it("accepts a string responseStatus of \"200\"", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk("Hola", "200"));
    const result = await translateWithProviders(
      { text: "Hello", sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, logWarn: noLog },
    );
    expect(result.provider).toBe("mymemory");
  });

  it("falls through on MyMemory quota (responseStatus 429) to LibreTranslate", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("mymemory")) {
        return jsonResponse(
          { responseData: { translatedText: QUOTA_TEXT }, responseStatus: 429, quotaFinished: true },
          200,
        );
      }
      return jsonResponse({ translatedText: "Hola desde Libre" });
    });
    const anthropic = anthropicDep();
    const result = await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "es" },
      {
        env: { LIBRETRANSLATE_URL: "https://libre.example.com/" },
        fetchFn: fetchFn as any,
        anthropic,
        logWarn: noLog,
      },
    );
    expect(result).toEqual({ translatedText: "Hola desde Libre", provider: "libretranslate" });
    expect(result.translatedText).not.toContain("MYMEMORY WARNING");
    expect(anthropic.translateChunk).not.toHaveBeenCalled();
    // Trailing slash on the configured base URL is normalised.
    const libreCall = fetchFn.mock.calls.find(([u]: any) => String(u).includes("libre.example.com")) as any;
    expect(libreCall[0]).toBe("https://libre.example.com/translate");
    const body = JSON.parse(libreCall[1].body);
    expect(body).toMatchObject({ q: "Hello world", source: "en", target: "es", format: "text" });
    expect(body.api_key).toBeUndefined();
  });

  it("never returns quota text even when MyMemory reports status 200", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk(QUOTA_TEXT, 200));
    const anthropic = anthropicDep();
    const result = await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, anthropic, logWarn: noLog },
    );
    expect(result.provider).toBe("anthropic");
    expect(result.translatedText).toBe("anthropic:Hello world");
  });

  it("falls through on HTTP errors and network failures to Anthropic", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("mymemory")) return jsonResponse({ error: "nope" }, 500);
      throw new Error("ECONNREFUSED");
    });
    const anthropic = anthropicDep();
    const result = await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "fr" },
      {
        env: { LIBRETRANSLATE_URL: "https://libre.example.com", LIBRETRANSLATE_API_KEY: "k" },
        fetchFn: fetchFn as any,
        anthropic,
        logWarn: noLog,
      },
    );
    expect(result.provider).toBe("anthropic");
    expect(anthropic.translateChunk).toHaveBeenCalledTimes(1);
    const [system, chunk, , signal] = (anthropic.translateChunk as any).mock.calls[0];
    expect(system).toContain("French");
    expect(system).toContain("hashtags");
    expect(chunk).toBe("Hello world");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("only uses LibreTranslate when its URL is configured", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("offline");
    });
    const anthropic = anthropicDep(async (_s, chunk) => `ok:${chunk}`, false);
    await expect(
      translateWithProviders(
        { text: "Hello world", sourceLang: "en", targetLang: "es" },
        { env: {}, fetchFn: fetchFn as any, anthropic, logWarn: noLog },
      ),
    ).rejects.toBeInstanceOf(TranslationUnavailableError);
    // Only MyMemory was attempted over the network.
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String((fetchFn.mock.calls[0] as any)[0])).toContain("mymemory");
  });

  it("skips MyMemory when the source language is unknown; LibreTranslate uses auto", async () => {
    const fetchFn = vi.fn(async (url: string, init?: any) => {
      if (url.includes("mymemory")) throw new Error("must not be called");
      const body = JSON.parse(init.body);
      expect(body.source).toBe("auto");
      expect(body.target).toBe("zh");
      return jsonResponse({ translatedText: "你好" });
    });
    const result = await translateWithProviders(
      { text: "Bonjour le monde", sourceLang: null, targetLang: "zh" },
      {
        env: { LIBRETRANSLATE_URL: "https://libre.example.com" },
        fetchFn: fetchFn as any,
        logWarn: noLog,
      },
    );
    expect(result).toEqual({ translatedText: "你好", provider: "libretranslate" });
  });

  it("honours TRANSLATE_PROVIDERS order (Anthropic first when configured so)", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk("Hola"));
    const anthropic = anthropicDep();
    const result = await translateWithProviders(
      { text: "Hello", sourceLang: "en", targetLang: "es" },
      {
        env: { TRANSLATE_PROVIDERS: "anthropic,mymemory" },
        fetchFn: fetchFn as any,
        anthropic,
        logWarn: noLog,
      },
    );
    expect(result.provider).toBe("anthropic");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("throws TranslationUnavailableError with per-provider reasons when all fail", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: "down" }, 503));
    const anthropic = anthropicDep(async () => {
      throw new Error("Anthropic error: overloaded");
    });
    const err = await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "es" },
      {
        env: { LIBRETRANSLATE_URL: "https://libre.example.com" },
        fetchFn: fetchFn as any,
        anthropic,
        logWarn: noLog,
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(TranslationUnavailableError);
    expect(err.attempts.map((a: any) => a.provider)).toEqual([
      "mymemory",
      "libretranslate",
      "anthropic",
    ]);
  });

  it("times out a hanging provider and falls through", async () => {
    const fetchFn = vi.fn(
      (_url: string, init?: any) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const anthropic = anthropicDep();
    const result = await translateWithProviders(
      { text: "Hello world", sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, anthropic, timeoutMs: 50, logWarn: noLog },
    );
    expect(result.provider).toBe("anthropic");
  });
});

describe("chunking and token preservation", () => {
  it("chunks text over 500 bytes for MyMemory and reassembles with breaks intact", async () => {
    const sentence = "The quick brown fox jumps over the lazy dog near the river bank. ";
    const paragraph = sentence.repeat(12).trim(); // ~800 chars
    const text = `${paragraph}\n\nSecond paragraph with #QuillHive and @emmanuel and https://example.com/post today.`;
    const sentChunks: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      const q = new URL(url).searchParams.get("q") ?? "";
      sentChunks.push(q);
      // Deterministic pseudo-translation that preserves placeholders.
      return myMemoryOk(q.toUpperCase());
    });
    const result = await translateWithProviders(
      { text, sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, logWarn: noLog },
    );
    expect(sentChunks.length).toBeGreaterThan(1);
    for (const q of sentChunks) {
      expect(utf8ByteLength(q)).toBeLessThanOrEqual(500);
      // Protected tokens are never sent to the provider.
      expect(q).not.toContain("#QuillHive");
      expect(q).not.toContain("@emmanuel");
      expect(q).not.toContain("https://example.com/post");
    }
    // Paragraph break preserved; protected tokens restored byte-for-byte
    // (original case), surrounding text uppercased by the mock.
    expect(result.translatedText).toContain("\n\nSECOND PARAGRAPH WITH #QuillHive AND @emmanuel AND https://example.com/post TODAY.");
    expect(result.translatedText.startsWith("THE QUICK BROWN FOX")).toBe(true);
  });

  it("falls through when a provider drops a protected-token placeholder", async () => {
    const fetchFn = vi.fn(async () => myMemoryOk("Hola mundo sin tokens"));
    const anthropic = anthropicDep(async (_s, chunk) => `anthropic:${chunk}`);
    const result = await translateWithProviders(
      { text: "Hello world #QuillHive", sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, anthropic, logWarn: noLog },
    );
    expect(result.provider).toBe("anthropic");
    expect(result.translatedText).toContain("#QuillHive");
  });

  it("passes through a hashtag-only segment without calling a provider for it", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const q = new URL(url).searchParams.get("q") ?? "";
      return myMemoryOk(q.replace("Hello world", "Hola mundo"));
    });
    const result = await translateWithProviders(
      { text: "Hello world\n\n#QuillHive", sourceLang: "en", targetLang: "es" },
      { env: {}, fetchFn: fetchFn as any, logWarn: noLog },
    );
    expect(result.translatedText).toBe("Hola mundo\n\n#QuillHive");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
