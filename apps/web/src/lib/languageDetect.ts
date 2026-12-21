/**
 * Lightweight language detection for the 10 supported app languages.
 *
 * Script-based for ar/hi/zh/ja/ko, stopword scoring for the Latin-script
 * languages (en/es/fr/de/pt). Deliberately conservative: short or ambiguous
 * text returns null so the UI does not offer Translate on text that is
 * probably already in the viewer's language.
 *
 * Keep in sync with apps/api/src/features/translation/languageDetect.ts (client decides
 * whether to show the Translate option; the server re-detects as the
 * authority before spending a translation call).
 */
export const SUPPORTED_TRANSLATE_LANGS = [
  "en", "es", "ar", "fr", "de", "pt", "hi", "zh", "ja", "ko",
] as const;
export type SupportedTranslateLang = (typeof SUPPORTED_TRANSLATE_LANGS)[number];

export interface DetectedLanguage {
  lang: SupportedTranslateLang;
  /** 0..1 rough confidence, for display/debug only. */
  confidence: number;
}

const STOPWORDS: Record<string, string[]> = {
  en: ["the", "and", "is", "are", "was", "were", "with", "for", "this", "that", "have", "from", "they", "will", "would", "there", "their", "what", "when", "your", "about", "because"],
  es: ["el", "los", "las", "una", "unos", "unas", "con", "para", "por", "que", "del", "este", "esta", "esto", "como", "pero", "sus", "les", "muy", "también", "porque", "cuando"],
  fr: ["le", "les", "des", "une", "est", "dans", "que", "pour", "pas", "sur", "plus", "par", "aux", "cette", "nous", "vous", "ils", "avec", "mais", "sont", "être", "aussi"],
  de: ["der", "die", "das", "und", "ist", "ein", "eine", "mit", "für", "auf", "den", "von", "nicht", "sich", "auch", "als", "ich", "wir", "aber", "haben", "werden", "sehr"],
  pt: ["os", "as", "um", "uma", "com", "para", "por", "que", "do", "da", "em", "este", "esta", "isso", "como", "mais", "mas", "são", "muito", "porque", "quando", "também"],
};

const SCRIPT_RANGES: Array<{ lang: SupportedTranslateLang; pattern: RegExp }> = [
  { lang: "ar", pattern: /[\u0600-\u06FF\u0750-\u077F]/g },
  { lang: "hi", pattern: /[\u0900-\u097F]/g },
  { lang: "ko", pattern: /[\uAC00-\uD7AF\u1100-\u11FF]/g },
  { lang: "ja", pattern: /[\u3040-\u30FF]/g },
  { lang: "zh", pattern: /[\u4E00-\u9FFF]/g },
];

/** Strip URLs, mentions and hashtags so they don't skew detection. */
export function stripNonLinguistic(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[@#][\p{L}\p{N}_]+/gu, " ")
    .replace(/<[^>]+>/g, " ");
}

export function detectLanguage(rawText: string): DetectedLanguage | null {
  const text = stripNonLinguistic(rawText ?? "");
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length < 8) return null;

  // Script detection: dominant non-Latin script wins. Kana presence means
  // Japanese even when kanji (Han) characters are also present.
  let bestScript: { lang: SupportedTranslateLang; count: number } | null = null;
  for (const { lang, pattern } of SCRIPT_RANGES) {
    const count = (text.match(pattern) ?? []).length;
    if (count > 0 && (!bestScript || count > bestScript.count)) {
      bestScript = { lang, count };
    }
  }
  if (bestScript && bestScript.count >= 8 && bestScript.count / letters.length >= 0.4) {
    return {
      lang: bestScript.lang,
      confidence: Math.min(1, bestScript.count / letters.length),
    };
  }
  if (bestScript && bestScript.count / letters.length >= 0.4) {
    // Mostly a non-Latin script but too little of it to be sure.
    return null;
  }

  // Latin-script languages need enough words to score stopwords reliably.
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  if (words.length < 4 || letters.length < 20) return null;

  const scores = Object.entries(STOPWORDS).map(([lang, stopwords]) => {
    const set = new Set(stopwords);
    const hits = words.filter((w) => set.has(w)).length;
    return { lang: lang as SupportedTranslateLang, hits };
  }).sort((a, b) => b.hits - a.hits);

  const [top, second] = scores;
  if (!top || top.hits < 2) return null;
  if (second && top.hits <= second.hits) return null; // ambiguous
  return {
    lang: top.lang,
    confidence: Math.min(1, top.hits / Math.max(4, words.length / 2)),
  };
}

/** Should a Translate option be offered for this text to this viewer? */
export function shouldOfferTranslation(
  text: string,
  viewerLang: string,
): DetectedLanguage | null {
  const detected = detectLanguage(text);
  if (!detected) return null;
  if (detected.lang === viewerLang) return null;
  return detected;
}
