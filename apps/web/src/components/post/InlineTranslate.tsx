import { useEffect, useMemo, useRef, useState } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import { apiFetch, getApiErrorMessage } from '@/lib/api';
import { useI18n, useT } from '@/lib/i18n';
import { shouldOfferTranslation } from '@/lib/languageDetect';

// Shared across every post/comment: one cache + a small concurrency
// queue so auto-translating a whole feed never stampedes the free
// translation route (server also caches per entity+lang+hash).
const sharedCache = new Map<string, string>();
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
): InlineTranslation {
  const { lang } = useI18n();
  const t = useT();
  const detected = useMemo(
    () => shouldOfferTranslation(text ?? '', lang),
    [text, lang],
  );
  const [translatedText, setTranslatedText] = useState<string | null>(null);
  const [showTranslated, setShowTranslated] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const cacheRef = useRef<Map<string, string>>(sharedCache);
  const cacheKey = `${entityType}:${entityId}:${lang}`;

  // New entity or new viewer language: start from the original again, but
  // keep previously fetched translations in the local cache.
  useEffect(() => {
    setShowTranslated(false);
    setError(null);
    setDismissed(false);
    setTranslatedText(cacheRef.current.get(cacheKey) ?? null);
  }, [cacheKey]);

  // Auto-translate: content appears in the selected language without a
  // tap. Show original remains one tap away. Re-runs on language change
  // (cacheKey includes lang); unchanged content hits shared/server cache.
  const autoTriedRef = useRef<string>('');
  useEffect(() => {
    if (!detected || dismissed) return;
    if (autoTriedRef.current === cacheKey) return;
    autoTriedRef.current = cacheKey;
    void toggleRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, detected, dismissed]);

  const toggle = async () => {
    if (showTranslated) {
      setShowTranslated(false);
      return;
    }
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setTranslatedText(cached);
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
        skipped?: boolean;
      };
      if (data.skipped || !data.translatedText) {
        // Server detection disagrees with the client (same language or
        // undetectable): withdraw the option instead of erroring.
        setDismissed(true);
        return;
      }
      cacheRef.current.set(cacheKey, data.translatedText);
      setTranslatedText(data.translatedText);
      setShowTranslated(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('post.translationUnavailable', 'Translation unavailable'));
    } finally {
      setIsTranslating(false);
    }
  };

  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  return {
    offer: Boolean(detected) && !dismissed,
    detectedLang: detected?.lang ?? null,
    translatedText,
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
