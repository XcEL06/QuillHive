import { useEffect, useMemo, useRef, useState } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import { apiFetch, getApiErrorMessage } from '@/lib/api';
import { useLang, useT } from '@/lib/i18n';
import { shouldOfferTranslation } from '@/lib/languageDetect';

// Shared across every post/comment: one cache + a small concurrency
// queue so auto-translating a whole feed never stampedes the free
// translation route (server also caches per entity+lang+hash).
const sharedCache = new Map<string, { text: string; title: string | null }>();
let activeRequests = 0;
const waiters: Array<() => void> = [];
async function withTranslationSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeRequests >= 3) await new Promise<void>(r => waiters.push(r));
  activeRequests += 1;
  try { return await fn(); }
  finally {
    activeRequests -= 1;
    waiters.shift()?.();
  }
}

export interface InlineTranslation {
  /** True when detected source language differs from the viewer's language. */
  offer: boolean;
  detectedLang: string | null;
  translatedText: string | null;
  translatedTitle: string | null;
  showTranslated: boolean;
  isTranslating: boolean;
  error: string | null;
  toggle: () => Promise<void>;
}

/**
 * Inline translation state for one post/comment.
 *
 * The Translate option is offered only when client-side detection says the
 * text is not in the viewer's selected app language. The server re-detects,
 * enforces visibility, and caches per entity + target language + content
 * hash, so toggling back and forth never refetches.
 */
export function useInlineTranslation(
  entityType: 'post' | 'comment',
  entityId: number,
  text: string,
  title?: string | null,
): InlineTranslation {
  const lang = useLang();
  const t = useT();
  const detected = useMemo(
    // Title counts: a feed card whose body is short/ambiguous still
    // translates when its title is clearly in another language.
    () => shouldOfferTranslation(`${title ?? ''}\n${text ?? ''}`, lang),
    [text, title, lang],
  );
  const [translatedText, setTranslatedText] = useState<string | null>(null);
  const [translatedTitle, setTranslatedTitle] = useState<string | null>(null);
  const [showTranslated, setShowTranslated] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const cacheRef = useRef(sharedCache);
  const cacheKey = `${entityType}:${entityId}:${lang}`;
  const currentKeyRef = useRef(cacheKey);
  currentKeyRef.current = cacheKey;

  // New entity or new viewer language: start from the original again, but
  // keep previously fetched translations in the local cache.
  useEffect(() => {
    setShowTranslated(false);
    setError(null);
    setDismissed(false);
    const cached = cacheRef.current.get(cacheKey);
    setTranslatedText(cached?.text ?? null);
    setTranslatedTitle(cached?.title ?? null);
  }, [cacheKey]);

  const fetchTranslation = async () => {
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setTranslatedText(cached.text);
      setTranslatedTitle(cached.title);
      setShowTranslated(true);
      return;
    }
    if (isTranslating) return;
    setIsTranslating(true);
    setError(null);
    try {
      const res = await withTranslationSlot(() => apiFetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType, entityId, targetLang: lang }),
      }));
      if (!res.ok) {
        throw new Error(await getApiErrorMessage(res, t('post.translationUnavailable', 'Translation unavailable')));
      }
      const data = await res.json() as {
        translatedText?: string;
        translatedTitle?: string | null;
        skipped?: boolean;
      };
      if (currentKeyRef.current !== cacheKey) return; // language changed mid-flight
      if (data.skipped || !data.translatedText) {
        // Server detection disagrees with the client (same language or
        // undetectable): withdraw the option instead of erroring.
        setDismissed(true);
        return;
      }
      const entry = { text: data.translatedText, title: data.translatedTitle ?? null };
      cacheRef.current.set(cacheKey, entry);
      setTranslatedText(entry.text);
      setTranslatedTitle(entry.title);
      setShowTranslated(true);
    } catch (err) {
      if (currentKeyRef.current !== cacheKey) return;
      setError(err instanceof Error ? err.message : t('post.translationUnavailable', 'Translation unavailable'));
    } finally {
      setIsTranslating(false);
    }
  };

  // Auto-translate: content appears in the selected language without a
  // tap. Show original remains one tap away. Re-runs on language change
  // (cacheKey includes lang); unchanged content hits shared/server cache.
  // This must call fetchTranslation directly, never toggle(): on a
  // language switch showTranslated is still true from the previous
  // language in this render, so toggle() would only hide the old
  // translation and the feed would stay in the original language.
  const autoTriedRef = useRef<string>('');
  useEffect(() => {
    if (!detected || dismissed) return;
    if (autoTriedRef.current === cacheKey) return;
    autoTriedRef.current = cacheKey;
    void fetchRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, detected, dismissed]);

  const toggle = async () => {
    if (showTranslated) {
      setShowTranslated(false);
      return;
    }
    await fetchTranslation();
  };

  const fetchRef = useRef(fetchTranslation);
  fetchRef.current = fetchTranslation;

  return {
    offer: Boolean(detected) && !dismissed,
    detectedLang: detected?.lang ?? null,
    translatedText,
    translatedTitle,
    showTranslated,
    isTranslating,
    error,
    toggle,
  };
}

export function InlineTranslateButton({
  translation,
  className = '',
}: {
  translation: InlineTranslation;
  className?: string;
}) {
  const t = useT();
  if (!translation.offer) return null;
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <button
        type="button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); void translation.toggle(); }}
        disabled={translation.isTranslating}
        aria-expanded={translation.showTranslated}
        className="flex items-center gap-1 text-xs font-medium text-primary/80 hover:text-primary transition-colors disabled:opacity-50"
      >
        {translation.isTranslating
          ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
          : <Languages className="w-3.5 h-3.5" />}
        {translation.isTranslating
          ? t('post.translating', 'Translating...')
          : translation.showTranslated
            ? t('post.showOriginal', 'Show original')
            : t('post.translate', 'Translate')}
      </button>
      {translation.error && (
        <span role="alert" className="text-xs text-destructive">{translation.error}</span>
      )}
    </span>
  );
}

/**
 * Self-contained variant for comments/replies: button plus the translation
 * shown inline below the original text.
 */
export function InlineTranslate({
  entityType,
  entityId,
  text,
  className = '',
}: {
  entityType: 'post' | 'comment';
  entityId: number;
  text: string;
  className?: string;
}) {
  const translation = useInlineTranslation(entityType, entityId, text);
  if (!translation.offer) return null;
  return (
    <div className={className}>
      {translation.showTranslated && translation.translatedText && (
        <p className="mt-1.5 text-sm text-foreground/90 whitespace-pre-wrap border-s-2 border-primary/30 ps-2.5">
          {translation.translatedText}
        </p>
      )}
      <InlineTranslateButton translation={translation} />
    </div>
  );
}
