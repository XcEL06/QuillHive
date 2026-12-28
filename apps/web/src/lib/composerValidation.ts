/**
 * Pure composer/schedule validation shared by create, edit and draft
 * paths so the same limits apply everywhere (validation symmetry).
 * Limits mirror the API post schema.
 */
export const TITLE_MAX = 180;
export const CONTENT_MAX = 50_000;
export const TAGS_MAX = 12;
export const TAG_MAX = 40;
export const POLL_QUESTION_MIN = 3;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 6;

export interface ComposerFields {
  title?: string;
  titleA?: string;
  titleB?: string;
  contentHtml: string;
  tags: string[];
  poll?: { question: string; options: string[] } | null;
  scheduledLocal?: string | null; // datetime-local value, viewer's timezone
  now?: number;
}

export function validateComposer(fields: ComposerFields): string | null {
  for (const title of [fields.title, fields.titleA, fields.titleB]) {
    if (title && title.length > TITLE_MAX) {
      return `Titles can be up to ${TITLE_MAX} characters.`;
    }
  }
  if (fields.contentHtml.length > CONTENT_MAX) {
    return `Keep content under ${CONTENT_MAX.toLocaleString()} characters.`;
  }
  if (fields.tags.length > TAGS_MAX || fields.tags.some((tag) => tag.length > TAG_MAX)) {
    return `Posts can have up to ${TAGS_MAX} tags of ${TAG_MAX} characters each.`;
  }
  if (fields.poll) {
    if (fields.poll.question.trim().length < POLL_QUESTION_MIN) {
      return 'Add a poll question.';
    }
    const options = fields.poll.options.map((o) => o.trim()).filter(Boolean);
    if (options.length < POLL_OPTIONS_MIN) return `Add at least ${POLL_OPTIONS_MIN} poll options.`;
    if (options.length > POLL_OPTIONS_MAX) return `Polls can have up to ${POLL_OPTIONS_MAX} options.`;
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
      return 'Poll options must be unique.';
    }
  }
  if (fields.scheduledLocal) {
    const when = parseScheduledLocal(fields.scheduledLocal);
    if (!when) return 'Choose a valid scheduled time.';
    if (when.getTime() <= (fields.now ?? Date.now())) {
      return 'Scheduled time must be in the future.';
    }
  }
  return null;
}

/** datetime-local is wall-clock in the viewer's timezone; Date parses it as local. */
export function parseScheduledLocal(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local wall-clock value for a datetime-local `min`, in the viewer's timezone. */
export function localDateTimeValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function scheduleSummary(value: string): string | null {
  const date = parseScheduledLocal(value);
  if (!date) return null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `Publishes ${date.toLocaleString()} (${tz}) · ${date.toISOString()} UTC`;
}

/** Dedupe-append a page of rows by id; reports how many were new. */
export function appendPage<T extends { id: number }>(
  current: T[],
  next: T[],
): { rows: T[]; added: number } {
  const seen = new Set(current.map((row) => row.id));
  const fresh = next.filter((row) => !seen.has(row.id));
  return { rows: [...current, ...fresh], added: fresh.length };
}
