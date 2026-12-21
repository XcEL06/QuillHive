import { logger } from "../../lib/logger";
import { translationSystemPrompt } from "./translate.service";

/**
 * Ordered translation provider chain: free providers first, Anthropic last.
 *
 *   1. MyMemory      — free, no key. ~5,000 chars/day anonymous,
 *                      ~50,000/day when MYMEMORY_EMAIL is set (sent as `de`).
 *                      Each request's `q` is capped at 500 bytes, so text is
 *                      segmented well under that (see segmentText).
 *   2. LibreTranslate — only when LIBRETRANSLATE_URL is configured
 *                      (self-hosted or a public instance); optional
 *                      LIBRETRANSLATE_API_KEY.
 *   3. Anthropic     — the pre-existing implementation, injected by the
 *                      caller (routes/ai.ts `callAnthropic`) so there is a
 *                      single Anthropic client; only attempted when the
 *                      caller reports it configured (API key present).
 *
 * Order is configurable via TRANSLATE_PROVIDERS (comma-separated, e.g.
 * "mymemory,libretranslate,anthropic"). Unknown names are ignored and
 * logged; an empty/unusable value falls back to the default order.
 *
 * Every provider attempt is bounded by a per-request timeout
 * (TRANSLATE_PROVIDER_TIMEOUT_MS, default 8s). Any failure — HTTP error,
 * rate limit, quota exhaustion, timeout, malformed/empty result — falls
 * through to the next provider. A provider either translates the whole
 * text or fails; partial results from different providers are never mixed.
 * TranslationUnavailableError is thrown only when every configured
 * provider failed or none was configured/usable.
 *
 * Caching is the caller's job and happens before this chain is invoked,
 * so a cache hit calls no provider.
 */

export type TranslateProviderName = "mymemory" | "libretranslate" | "anthropic";

export const DEFAULT_TRANSLATE_PROVIDERS: readonly TranslateProviderName[] = [
  "mymemory",
  "libretranslate",
  "anthropic",
];

const KNOWN_PROVIDERS = new Set<string>(DEFAULT_TRANSLATE_PROVIDERS);

export interface AnthropicTranslateDep {
  /** True when an Anthropic API key is configured on the server. */
  configured: boolean;
  /** Existing Anthropic caller (routes/ai.ts callAnthropic). */
  translateChunk: (
    systemPrompt: string,
    chunk: string,
    maxTokens: number,
    signal: AbortSignal,
  ) => Promise<string>;
}

export interface TranslateProviderDeps {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  anthropic?: AnthropicTranslateDep;
  /** Overrides TRANSLATE_PROVIDER_TIMEOUT_MS (mainly for tests). */
  timeoutMs?: number;
  logWarn?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface TranslateInput {
  text: string;
  /** Detected source language, or null/undefined when unknown. */
  sourceLang?: string | null;
  targetLang: string;
}

export interface TranslateResult {
  translatedText: string;
  provider: TranslateProviderName;
}

export interface ProviderAttemptFailure {
  provider: TranslateProviderName;
  reason: string;
}

export class TranslationUnavailableError extends Error {
  readonly attempts: ProviderAttemptFailure[];
  constructor(attempts: ProviderAttemptFailure[]) {
    super(
      attempts.length
        ? `All translation providers failed: ${attempts.map((a) => `${a.provider} (${a.reason})`).join("; ")}`
        : "No translation provider is configured",
    );
    this.name = "TranslationUnavailableError";
    this.attempts = attempts;
  }
}

class ProviderError extends Error {}

/** Parse TRANSLATE_PROVIDERS; invalid names are ignored and logged. */
export function parseTranslateProviders(
  raw: string | undefined,
  logWarn: TranslateProviderDeps["logWarn"] = (msg, meta) => logger.warn(meta ?? {}, msg),
): TranslateProviderName[] {
  if (!raw || !raw.trim()) return [...DEFAULT_TRANSLATE_PROVIDERS];
  const parsed: TranslateProviderName[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim().toLowerCase();
    if (!name) continue;
    if (!KNOWN_PROVIDERS.has(name)) {
      logWarn(`Ignoring unknown translation provider in TRANSLATE_PROVIDERS: ${name}`, {
        provider: name,
      });
      continue;
    }
    if (!parsed.includes(name as TranslateProviderName)) {
      parsed.push(name as TranslateProviderName);
    }
  }
  if (!parsed.length) {
    logWarn("TRANSLATE_PROVIDERS contained no known providers; using default order", {});
    return [...DEFAULT_TRANSLATE_PROVIDERS];
  }
  return parsed;
}

/**
 * Per-provider language codes for the 10 supported languages
 * (en es ar fr de pt hi zh ja ko). Only MyMemory differs: it expects
 * zh-CN for Simplified Chinese. LibreTranslate uses plain zh.
 */
export function providerLanguageCode(
  provider: TranslateProviderName,
  lang: string,
): string {
  if (provider === "mymemory" && lang === "zh") return "zh-CN";
  return lang;
}

// ---------------------------------------------------------------------------
// Segmentation: split text into provider-sized chunks without losing the
// whitespace between them, so translated chunks reassemble with the original
// paragraph/line breaks and spacing. Chunks never span a newline; within a
// paragraph they pack whole sentences, then words, and only hard-split a
// single word longer than the limit.
// ---------------------------------------------------------------------------

export interface TextSegment {
  /** Chunk core, with no leading/trailing whitespace. */
  text: string;
  /** Exact whitespace that followed this chunk in the original text. */
  separatorAfter: string;
}

export interface SegmentedText {
  leadingWhitespace: string;
  segments: TextSegment[];
}

interface Unit {
  core: string;
  separatorAfter: string;
}

const SENTENCE_END = /[.!?。！？…]["'”’)\]]*$/;

function paragraphUnits(paragraph: string): Unit[] {
  const words: Unit[] = [];
  for (const match of paragraph.matchAll(/(\S+)(\s*)/g)) {
    words.push({ core: match[1], separatorAfter: match[2] });
  }
  const sentences: Unit[] = [];
  let current: Unit[] = [];
  const flush = () => {
    if (!current.length) return;
    sentences.push({
      core: current.map((w, i) => (i === 0 ? w.core : `${current[i - 1].separatorAfter}${w.core}`)).join(""),
      separatorAfter: current[current.length - 1].separatorAfter,
    });
    current = [];
  };
  for (const word of words) {
    current.push(word);
    if (SENTENCE_END.test(word.core)) flush();
  }
  flush();
  return sentences;
}

function hardSplitWord(word: string, max: number, measure: (s: string) => number): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const ch of word) {
    if (current && measure(current + ch) > max) {
      pieces.push(current);
      current = ch;
    } else {
      current += ch;
    }
  }
  if (current) pieces.push(current);
  return pieces.length ? pieces : [word];
}

/** Split one unit that alone exceeds the limit into word/hard pieces. */
function splitOversizedUnit(unit: Unit, max: number, measure: (s: string) => number): Unit[] {
  const words: Unit[] = [];
  for (const match of unit.core.matchAll(/(\S+)(\s*)/g)) {
    words.push({ core: match[1], separatorAfter: match[2] });
  }
  if (!words.length) return [unit];
  // The unit's own trailing separator belongs after its last word.
  words[words.length - 1].separatorAfter += unit.separatorAfter;
  const pieces: Unit[] = [];
  for (const word of words) {
    if (measure(word.core) <= max) {
      pieces.push(word);
    } else {
      const slices = hardSplitWord(word.core, max, measure);
      slices.forEach((slice, i) => {
        pieces.push({
          core: slice,
          separatorAfter: i === slices.length - 1 ? word.separatorAfter : "",
        });
      });
    }
  }
  return pieces;
}

export function segmentText(
  text: string,
  max: number,
  measure: (s: string) => number = (s) => s.length,
): SegmentedText {
  const leadingWhitespace = text.match(/^\s+/)?.[0] ?? "";
  const body = text.slice(leadingWhitespace.length);
  const segments: TextSegment[] = [];
  if (!body) return { leadingWhitespace, segments };

  // Alternating [paragraph, newlineSeparator, paragraph, ...]. The
  // separator regex consumes surrounding spaces/tabs so paragraph cores
  // start and end on non-whitespace; the exact separator is preserved.
  const parts = body.split(/(\s*\n\s*)/);
  for (let i = 0; i < parts.length; i += 2) {
    const paragraph = parts[i];
    const paragraphSeparator = parts[i + 1] ?? "";
    if (!paragraph) {
      // Trailing separator with no following paragraph: attach it to the
      // previous segment so reassembly is exact.
      if (paragraphSeparator && segments.length) {
        segments[segments.length - 1].separatorAfter += paragraphSeparator;
      }
      continue;
    }
    const units = paragraphUnits(paragraph).flatMap((unit) =>
      measure(unit.core) > max ? splitOversizedUnit(unit, max, measure) : [unit],
    );
    let chunk: Unit | null = null;
    const flushChunk = (separatorAfter: string) => {
      if (!chunk) return;
      segments.push({ text: chunk.core, separatorAfter });
      chunk = null;
    };
    for (const unit of units) {
      if (!chunk) {
        chunk = { ...unit };
        continue;
      }
      const joined = `${chunk.core}${chunk.separatorAfter}${unit.core}`;
      if (measure(joined) <= max) {
        chunk = { core: joined, separatorAfter: unit.separatorAfter };
      } else {
        flushChunk(chunk.separatorAfter);
        chunk = { ...unit };
      }
    }
    // A chunk never spans a newline: the paragraph separator (which already
    // absorbed any trailing spaces) replaces the last unit's separator.
    if (chunk) flushChunk(paragraphSeparator || chunk.separatorAfter);
  }
  return { leadingWhitespace, segments };
}

const utf8Encoder = new TextEncoder();
export function utf8ByteLength(s: string): number {
  return utf8Encoder.encode(s).length;
}

// ---------------------------------------------------------------------------
// Hashtag / mention / URL protection for the free MT providers, which have
// no prompt to instruct. Tokens are swapped for inert placeholders before
// sending and restored afterwards; if a provider drops or mangles a
// placeholder the attempt fails and the chain falls through, rather than
// silently returning altered tokens. Anthropic keeps the original text and
// its existing "do not translate hashtags/mentions/URLs" prompt.
// ---------------------------------------------------------------------------

const PROTECTED_TOKEN = /https?:\/\/\S+|www\.\S+|[@#][\p{L}\p{N}_]+/gu;

interface ProtectedText {
  text: string;
  tokens: string[];
  placeholder: (index: number) => string;
}

function protectTokens(text: string): ProtectedText {
  let prefix = "QHKEEP";
  while (text.includes(prefix)) prefix += "X";
  const placeholder = (index: number) => `${prefix}${index}QH`;
  const tokens: string[] = [];
  const protectedText = text.replace(PROTECTED_TOKEN, (token) => {
    tokens.push(token);
    return placeholder(tokens.length - 1);
  });
  return { text: protectedText, tokens, placeholder };
}

function restoreTokens(
  translated: string,
  protectedText: ProtectedText,
  originalSegment: string,
): string {
  let result = translated;
  protectedText.tokens.forEach((token, index) => {
    const placeholder = protectedText.placeholder(index);
    // Only placeholders that were in this segment must come back; tokens in
    // other segments are restored when those segments are processed.
    if (!originalSegment.includes(placeholder)) return;
    if (!result.includes(placeholder)) {
      throw new ProviderError("provider dropped a protected hashtag/mention/URL placeholder");
    }
    result = result.split(placeholder).join(token);
  });
  return result;
}

/** True when a segment has nothing translatable once placeholders are removed. */
function isPassThrough(segment: string, protectedText: ProtectedText | null): boolean {
  let stripped = segment;
  if (protectedText) {
    protectedText.tokens.forEach((_, index) => {
      stripped = stripped.split(protectedText.placeholder(index)).join(" ");
    });
  }
  return !/[\p{L}\p{N}]/u.test(stripped);
}

// ---------------------------------------------------------------------------
// Timeout / concurrency helpers
// ---------------------------------------------------------------------------

function resolveTimeoutMs(deps: TranslateProviderDeps, env: Record<string, string | undefined>): number {
  const raw = deps.timeoutMs ?? Number.parseInt(env.TRANSLATE_PROVIDER_TIMEOUT_MS ?? "", 10);
  if (!Number.isFinite(raw) || raw <= 0) return 8_000;
  return Math.min(Math.max(raw, 100), 30_000);
}

/**
 * Run one provider request with an AbortController timeout. The returned
 * promise rejects on timeout even if the underlying fetch ignores the
 * signal; the signal is still passed so well-behaved fetches actually abort.
 */
async function withRequestTimeout<T>(
  timeoutMs: number,
  parentSignal: AbortSignal,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal.reason);
  if (parentSignal.aborted) controller.abort(parentSignal.reason);
  else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new ProviderError(`timed out after ${timeoutMs}ms`)),
    timeoutMs,
  );
  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<never>((_resolve, reject) => {
        if (controller.signal.aborted) reject(controller.signal.reason);
        else {
          controller.signal.addEventListener(
            "abort",
            () => reject(controller.signal.reason ?? new ProviderError("aborted")),
            { once: true },
          );
        }
      }),
    ]);
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Translate segments with bounded concurrency, preserving order. The first
 * failure aborts sibling requests so a dead provider does not keep burning
 * quota on the remaining chunks.
 */
async function mapSegments(
  segments: TextSegment[],
  concurrency: number,
  translateOne: (segment: TextSegment, signal: AbortSignal) => Promise<string>,
): Promise<string[]> {
  const controller = new AbortController();
  const results = new Array<string>(segments.length);
  let next = 0;
  let firstError: unknown = null;
  const worker = async () => {
    while (next < segments.length) {
      if (controller.signal.aborted) return;
      const index = next++;
      try {
        results[index] = await translateOne(segments[index], controller.signal);
      } catch (err) {
        if (!firstError) firstError = err;
        controller.abort(err instanceof Error ? err : new ProviderError(String(err)));
        return;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, segments.length) }, () => worker()),
  );
  if (firstError) throw firstError;
  return results;
}

interface PreparedText {
  leadingWhitespace: string;
  segments: TextSegment[];
  protectedText: ProtectedText | null;
}

function prepare(
  text: string,
  max: number,
  measure: (s: string) => number,
  protect: boolean,
): PreparedText {
  const protectedText = protect ? protectTokens(text) : null;
  const { leadingWhitespace, segments } = segmentText(
    protectedText ? protectedText.text : text,
    max,
    measure,
  );
  return { leadingWhitespace, segments, protectedText };
}

async function translatePrepared(
  prepared: PreparedText,
  concurrency: number,
  translateChunk: (chunk: string, signal: AbortSignal) => Promise<string>,
): Promise<string> {
  const translated = await mapSegments(prepared.segments, concurrency, async (segment, signal) => {
    if (isPassThrough(segment.text, prepared.protectedText)) {
      return prepared.protectedText
        ? restoreTokens(segment.text, prepared.protectedText, segment.text)
        : segment.text;
    }
    const raw = await translateChunk(segment.text, signal);
    const restored = prepared.protectedText ? restoreTokens(raw, prepared.protectedText, segment.text) : raw;
    if (!restored.trim()) throw new ProviderError("provider returned an empty translation");
    return restored.trim();
  });
  const joined = prepared.segments
    .map((segment, i) => `${translated[i]}${segment.separatorAfter}`)
    .join("");
  return `${prepared.leadingWhitespace}${joined}`.trim();
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

const MYMEMORY_MAX_Q_BYTES = 500;
// MyMemory returns quota/usage notices in translatedText (sometimes with a
// 200 status). Those must never be served as a translation.
const MYMEMORY_QUOTA_TEXT =
  /QUERY LENGTH LIMIT EXCEEDED|YOU USED ALL AVAILABLE FREE TRANSLATIONS|MYMEMORY WARNING|TRANSLATION QUOTA|QUOTA EXCEEDED|INVALID EMAIL|NO QUERY SPECIFIED|INVALID LANGUAGE PAIR|PLEASE SELECT TWO DISTINCT LANGUAGES/i;

async function translateWithMyMemory(
  input: TranslateInput,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  if (!input.sourceLang) {
    throw new ProviderError("source language unknown; MyMemory needs an explicit langpair");
  }
  const langpair = `${providerLanguageCode("mymemory", input.sourceLang)}|${providerLanguageCode("mymemory", input.targetLang)}`;
  const email = env.MYMEMORY_EMAIL?.trim();
  const prepared = prepare(input.text, MYMEMORY_MAX_Q_BYTES, utf8ByteLength, true);
  return translatePrepared(prepared, 3, async (chunk, signal) => {
    const url = new URL("https://api.mymemory.translated.net/get");
    url.searchParams.set("q", chunk);
    url.searchParams.set("langpair", langpair);
    if (email) url.searchParams.set("de", email);
    const response = await withRequestTimeout(timeoutMs, signal, (requestSignal) =>
      fetchFn(url.toString(), { method: "GET", signal: requestSignal }),
    );
    if (!response.ok) throw new ProviderError(`MyMemory HTTP ${response.status}`);
    const data = (await response.json().catch(() => null)) as any;
    const status = Number(data?.responseStatus);
    const translated = data?.responseData?.translatedText;
    if (data?.quotaFinished) throw new ProviderError("MyMemory quota finished");
    if (status !== 200) {
      throw new ProviderError(`MyMemory responseStatus ${data?.responseStatus ?? "missing"}`);
    }
    if (typeof translated !== "string" || !translated.trim()) {
      throw new ProviderError("MyMemory returned an empty translation");
    }
    if (MYMEMORY_QUOTA_TEXT.test(translated)) {
      throw new ProviderError("MyMemory quota/usage notice returned instead of a translation");
    }
    return translated;
  });
}

async function translateWithLibreTranslate(
  input: TranslateInput,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  const base = env.LIBRETRANSLATE_URL?.trim().replace(/\/+$/, "");
  if (!base) throw new ProviderError("LIBRETRANSLATE_URL not configured");
  let endpoint: string;
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad protocol");
    endpoint = `${base}/translate`;
  } catch {
    throw new ProviderError("LIBRETRANSLATE_URL is not a valid http(s) base URL");
  }
  const apiKey = env.LIBRETRANSLATE_API_KEY?.trim();
  // Public/self-hosted instances commonly cap request length; 2,000 chars
  // per chunk stays under typical limits while keeping call count low.
  const prepared = prepare(input.text, 2_000, (s) => s.length, true);
  return translatePrepared(prepared, 2, async (chunk, signal) => {
    const response = await withRequestTimeout(timeoutMs, signal, (requestSignal) =>
      fetchFn(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          q: chunk,
          source: input.sourceLang
            ? providerLanguageCode("libretranslate", input.sourceLang)
            : "auto",
          target: providerLanguageCode("libretranslate", input.targetLang),
          format: "text",
          ...(apiKey ? { api_key: apiKey } : {}),
        }),
        signal: requestSignal,
      }),
    );
    const data = (await response.json().catch(() => null)) as any;
    if (!response.ok || data?.error) {
      throw new ProviderError(
        `LibreTranslate HTTP ${response.status}${data?.error ? `: ${String(data.error).slice(0, 120)}` : ""}`,
      );
    }
    const translated = data?.translatedText;
    if (typeof translated !== "string" || !translated.trim()) {
      throw new ProviderError("LibreTranslate returned an empty translation");
    }
    return translated;
  });
}

async function translateWithAnthropic(
  input: TranslateInput,
  anthropic: AnthropicTranslateDep | undefined,
  timeoutMs: number,
): Promise<string> {
  if (!anthropic?.configured) {
    throw new ProviderError("Anthropic not configured (ANTHROPIC_API_KEY missing)");
  }
  // Same chunk size and token budget as the pre-existing Anthropic-only path.
  const prepared = prepare(input.text, 6_000, (s) => s.length, false);
  return translatePrepared(prepared, 1, (chunk, signal) =>
    withRequestTimeout(timeoutMs, signal, (requestSignal) =>
      anthropic.translateChunk(
        translationSystemPrompt(input.targetLang),
        chunk,
        Math.min(Math.max(512, chunk.length * 2), 8192),
        requestSignal,
      ),
    ),
  );
}

/**
 * Translate via the configured provider chain, free providers first by
 * default. Throws TranslationUnavailableError only when every provider in
 * the chain is unconfigured/unusable or fails.
 */
export async function translateWithProviders(
  input: TranslateInput,
  deps: TranslateProviderDeps = {},
): Promise<TranslateResult> {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = resolveTimeoutMs(deps, env);
  const logWarn =
    deps.logWarn ?? ((msg: string, meta?: Record<string, unknown>) => logger.warn(meta ?? {}, msg));
  const order = parseTranslateProviders(env.TRANSLATE_PROVIDERS, logWarn);

  const attempts: ProviderAttemptFailure[] = [];
  for (const provider of order) {
    try {
      let translatedText: string;
      if (provider === "mymemory") {
        translatedText = await translateWithMyMemory(input, env, fetchFn, timeoutMs);
      } else if (provider === "libretranslate") {
        // Only in the chain when a URL is configured; skip quietly otherwise
        // (it is in the default order, so this is the normal no-config path).
        if (!env.LIBRETRANSLATE_URL?.trim()) continue;
        translatedText = await translateWithLibreTranslate(input, env, fetchFn, timeoutMs);
      } else {
        translatedText = await translateWithAnthropic(input, deps.anthropic, timeoutMs);
      }
      if (!translatedText.trim()) throw new ProviderError("provider returned an empty translation");
      return { translatedText, provider };
    } catch (err) {
      const reason = (err instanceof Error ? err.message : String(err)).slice(0, 200);
      attempts.push({ provider, reason });
      // Reason only — never log the text being translated or any credential.
      logWarn(`Translation provider ${provider} failed; falling through`, { provider, reason });
    }
  }
  throw new TranslationUnavailableError(attempts);
}
