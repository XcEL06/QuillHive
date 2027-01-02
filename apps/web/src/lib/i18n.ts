import { create } from 'zustand';
import { apiFetch } from './api';

export const SUPPORTED_LANGS = [
  { code: 'en', name: 'English', dir: 'ltr' as const },
  { code: 'es', name: 'Español', dir: 'ltr' as const },
  { code: 'ar', name: 'العربية', dir: 'rtl' as const },
  { code: 'fr', name: 'Français', dir: 'ltr' as const },
  { code: 'de', name: 'Deutsch', dir: 'ltr' as const },
  { code: 'pt', name: 'Português', dir: 'ltr' as const },
  { code: 'hi', name: 'हिन्दी', dir: 'ltr' as const },
  { code: 'zh', name: '中文', dir: 'ltr' as const },
  { code: 'ja', name: '日本語', dir: 'ltr' as const },
  { code: 'ko', name: '한국어', dir: 'ltr' as const },
];

const RTL_LANGS = ['ar'];
const STORAGE_KEY = 'qh_lang';
const DEFAULT_LANG = 'en';

type Translations = Record<string, unknown>;
export type TranslateVars = Record<string, string | number>;
export type TranslateFn = {
  (key: string, fallback?: string, vars?: TranslateVars): string;
  (key: string, vars: TranslateVars): string;
};

function getNestedValue(obj: Translations, key: string): string | undefined {
  const parts = key.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'string' && current.length > 0 ? current : undefined;
}

/** Last-resort label so a missing key never renders as a raw dotted key. */
function humanizeKey(key: string): string {
  const last = key.split('.').pop() ?? key;
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

function interpolate(template: string, vars?: TranslateVars): string {
  if (!vars) return template;
  return template.replace(/\{\{?\s*(\w+)\s*\}?\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

function makeT(): TranslateFn {
  // Reads the CURRENT store state at call time (so a t captured in an
  // async handler before a language switch still translates into the new
  // language), while each language gets a fresh function identity so
  // zustand subscribers re-render. See applyLang.
  const t = ((key: string, fallback?: string | TranslateVars, vars?: TranslateVars): string => {
    const { translations, fallbackTranslations } = useI18n.getState();
    const fallbackText = typeof fallback === 'string' ? fallback : undefined;
    const values = typeof fallback === 'object' ? fallback : vars;
    const raw =
      getNestedValue(translations, key) ??
      getNestedValue(fallbackTranslations, key) ??
      fallbackText ??
      humanizeKey(key);
    return interpolate(raw, values);
  }) as TranslateFn;
  return t;
}

/**
 * Fetch one locale bundle. Returns null on failure (instead of silently
 * substituting English) so callers can surface the problem while still
 * falling back to the English bundle for rendering.
 */
async function loadLocale(lang: string): Promise<Translations | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`/locales/${lang}.json`, { signal: controller.signal });
    if (!res.ok) throw new Error(`Failed to load locale ${lang} (HTTP ${res.status})`);
    return (await res.json()) as Translations;
  } catch (error) {
    console.error('[i18n] Failed to load locale', lang, error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function detectBrowserLang(): string {
  if (typeof navigator === 'undefined') return DEFAULT_LANG;
  const supported = SUPPORTED_LANGS.map(l => l.code);
  const nav = navigator.language || navigator.languages?.[0] || DEFAULT_LANG;
  const code = nav.split('-')[0].toLowerCase();
  return supported.includes(code) ? code : DEFAULT_LANG;
}

function detectStoredLang(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && SUPPORTED_LANGS.some(l => l.code === stored)) return stored;
  } catch {
    /* storage unavailable (private mode / non-browser) */
  }
  return detectBrowserLang();
}

function applyDocumentDir(lang: string) {
  if (typeof document === 'undefined') return;
  document.documentElement.dir = RTL_LANGS.includes(lang) ? 'rtl' : 'ltr';
  document.documentElement.lang = lang;
}

function mergeTranslations(base: Translations, localized: Translations): Translations {
  const result: Translations = { ...localized };
  for (const [key, value] of Object.entries(base)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const child = result[key];
      result[key] = mergeTranslations(
        value as Translations,
        child && typeof child === 'object' && !Array.isArray(child) ? (child as Translations) : {},
      );
    } else if (!(key in result) || result[key] === '') {
      result[key] = value;
    }
  }
  return result;
}

export interface I18nStore {
  lang: string;
  dir: 'ltr' | 'rtl';
  translations: Translations;
  fallbackTranslations: Translations;
  isLoaded: boolean;
  /** Last locale-load / backend-sync failure, for surfacing in the UI. */
  error: string | null;
  /**
   * Apply a language immediately (localStorage + document dir + re-render).
   * When saveToBackend is true the preference is also PUT to
   * /api/user/language; that request failing REJECTS (the local change
   * stays applied) so callers can tell the user it did not sync instead
   * of failing silently.
   */
  setLang: (lang: string, saveToBackend?: boolean) => Promise<void>;
  t: TranslateFn;
  init: () => Promise<void>;
}

let fallbackCache: Translations = {};
let fallbackPromise: Promise<Translations> | null = null;
let initPromise: Promise<void> | null = null;
/**
 * Monotonic generation of language requests. A slow locale fetch (or the
 * startup init) must never overwrite a newer explicit choice, e.g. the
 * backend language applied after login while init() is still in flight.
 */
let langGeneration = 0;

function ensureFallback(): Promise<Translations> {
  if (Object.keys(fallbackCache).length > 0) return Promise.resolve(fallbackCache);
  fallbackPromise ??= loadLocale(DEFAULT_LANG).then(loaded => {
    fallbackCache = loaded ?? {};
    if (!loaded) fallbackPromise = null; // allow a later retry
    return fallbackCache;
  });
  return fallbackPromise;
}

export const useI18n = create<I18nStore>((set, get) => {
  const applyLang = (lang: string, translations: Translations, error: string | null) => {
    const dir = RTL_LANGS.includes(lang) ? ('rtl' as const) : ('ltr' as const);
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* ignore */
    }
    applyDocumentDir(lang);
    set({
      lang,
      dir,
      translations,
      fallbackTranslations: fallbackCache,
      isLoaded: true,
      error,
      // CRITICAL: a NEW t identity per language. Previously t was created
      // once and never changed, so zustand's selector equality meant every
      // component using only useT() (the majority) never re-rendered when
      // the language changed, the UI stayed in the old language until a
      // full reload, and even then only keyed strings updated.
      t: makeT(),
    });
  };

  const loadAndApply = async (lang: string, generation: number): Promise<void> => {
    await ensureFallback();
    let translations: Translations;
    let error: string | null = null;
    if (lang === DEFAULT_LANG) {
      translations = fallbackCache;
    } else {
      const localized = await loadLocale(lang);
      if (localized) {
        // English merged underneath: any key missing from the locale
        // renders in English, never as a raw key.
        translations = mergeTranslations(fallbackCache, localized);
      } else {
        translations = fallbackCache;
        error = makeT()("ui.couldNotLoadTheTranslationsShowing", "Could not load the {{v1}} translations; showing English instead.", { v1: lang });
      }
    }
    if (generation !== langGeneration) return; // superseded by a newer choice
    applyLang(lang, translations, error);
  };

  return {
    lang: DEFAULT_LANG,
    dir: 'ltr',
    translations: {},
    fallbackTranslations: {},
    isLoaded: false,
    error: null,
    t: makeT(),

    setLang: async (lang: string, saveToBackend = false) => {
      const validLang = SUPPORTED_LANGS.some(l => l.code === lang) ? lang : DEFAULT_LANG;
      const generation = ++langGeneration;
      await loadAndApply(validLang, generation);
      if (get().error) throw new Error(get().error as string);

      if (saveToBackend) {
        // apiFetch does NOT throw on HTTP errors, so check res.ok
        // explicitly, previously a 401/500 here was swallowed and the
        // preference silently never reached the backend.
        const res = await apiFetch('/api/user/language', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lang: validLang }),
        });
        if (!res.ok) {
          const detail = await res
            .json()
            .then((body: any) => body?.error || body?.message)
            .catch(() => undefined);
          const message = detail || `Could not save your language preference (HTTP ${res.status}).`;
          set({ error: message });
          throw new Error(message);
        }
      }
    },

    init: () => {
      // Single-flight, and never clobbers an explicit setLang() that
      // happened while init was loading (generation check in loadAndApply).
      initPromise ??= (async () => {
        const generation = langGeneration;
        await loadAndApply(detectStoredLang(), generation);
      })().finally(() => {
        initPromise = null;
      });
      return initPromise;
    },
  };
});

/**
 * Translation function for components. Subscribes to lang/translations in
 * addition to t so the component re-renders on every language change even
 * if t identity handling changes again.
 */
export function useT(): TranslateFn {
  const t = useI18n(state => state.t);
  // Subscriptions that force a re-render when the language changes.
  useI18n(state => state.lang);
  useI18n(state => state.translations);
  return t;
}

export function useLang() {
  return useI18n(state => state.lang);
}

export function useDir() {
  return useI18n(state => state.dir);
}

export function isRTL(lang: string): boolean {
  return RTL_LANGS.includes(lang);
}

/** Locale-aware number formatting using the active UI language. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  try {
    return new Intl.NumberFormat(useI18n.getState().lang, options).format(value);
  } catch {
    return value.toLocaleString();
  }
}

/** Locale-aware date formatting using the active UI language. */
export function formatDate(
  value: string | number | Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(useI18n.getState().lang, options).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

export function detectLanguage(text: string): string {
  if (!text || text.trim().length === 0) return 'en';

  const arabicPattern = /[\u0600-\u06FF]/;
  const chinesePattern = /[\u4E00-\u9FFF]/;
  const japanesePattern = /[\u3040-\u30FF]/;
  const koreanPattern = /[\uAC00-\uD7AF]/;
  const devanagariPattern = /[\u0900-\u097F]/;

  if (arabicPattern.test(text)) return 'ar';
  if (japanesePattern.test(text)) return 'ja';
  if (koreanPattern.test(text)) return 'ko';
  if (chinesePattern.test(text)) return 'zh';
  if (devanagariPattern.test(text)) return 'hi';

  const lower = text.toLowerCase();
  const germanWords = /\b(und|der|die|das|ist|ich|nicht|mit|von|zu|den|für|auf|in|es|ein)\b/g;
  const frenchWords = /\b(le|la|les|un|une|des|est|et|en|que|qui|dans|ce|je|il|pas|au|du)\b/g;
  const spanishWords = /\b(el|la|los|las|un|una|es|en|que|de|y|se|del|por|con|no|una|su|para)\b/g;
  const portugueseWords = /\b(o|a|os|as|um|uma|é|em|que|de|e|se|do|da|por|com|não|sua|para)\b/g;

  const scores: Record<string, number> = {
    de: (lower.match(germanWords) || []).length,
    fr: (lower.match(frenchWords) || []).length,
    es: (lower.match(spanishWords) || []).length,
    pt: (lower.match(portugueseWords) || []).length,
  };

  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] > 2) return best[0];

  return 'en';
}
