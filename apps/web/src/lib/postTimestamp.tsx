import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';
import { useI18n, useLang } from '@/lib/i18n';

const RELATIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Locale-aware post timestamp. Uses the active UI language (or an explicit
 * override) for the relative label ("5m", "hace 5 min", "5分前"), the
 * short date, and the full title tooltip.
 */
export function formatPostTimestamp(value: string | Date, lang?: string) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const locale = lang ?? useI18n.getState().lang;
  const ageMs = Date.now() - date.getTime();

  let label: string;
  if (ageMs >= 0 && ageMs < 60_000) {
    label = useI18n.getState().t('common.now', 'now');
  } else if (ageMs >= 0 && ageMs <= RELATIVE_WINDOW_MS) {
    const minutes = Math.floor(ageMs / 60_000);
    const [amount, unit]: [number, Intl.RelativeTimeFormatUnit] =
      minutes < 60
        ? [minutes, 'minute']
        : minutes < 60 * 24
          ? [Math.floor(minutes / 60), 'hour']
          : [Math.floor(minutes / (60 * 24)), 'day'];
    try {
      label = new Intl.RelativeTimeFormat(locale, { style: 'narrow', numeric: 'always' }).format(
        -amount,
        unit,
      );
      // Keep the established compact English form ("5m", not "5m ago").
      if (locale === 'en') label = label.replace(/\s+ago$/, '');
    } catch {
      label = `${amount}${unit[0]}`;
    }
  } else {
    label = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date);
  }

  return {
    label,
    title: new Intl.DateTimeFormat(locale, {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    }).format(date),
    dateTime: date.toISOString(),
  };
}

type TimestampProps = Omit<HTMLAttributes<HTMLTimeElement>, 'children'> & {
  value: string | Date | null | undefined;
  mode?: 'relative' | 'date' | 'datetime';
};

export function Timestamp({ value, mode = 'relative', className, ...props }: TimestampProps) {
  // Re-render (and re-format) when the UI language changes.
  const lang = useLang();
  if (value == null) return null;

  const timestamp = formatPostTimestamp(value, lang);
  if (!timestamp) return null;

  const date = new Date(value);
  const label =
    mode === 'date'
      ? new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
      : mode === 'datetime'
        ? new Intl.DateTimeFormat(lang, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          }).format(date)
        : timestamp.label;

  return (
    <time
      dateTime={timestamp.dateTime}
      title={timestamp.title}
      className={cn('inline-block shrink-0 whitespace-nowrap align-baseline', className)}
      {...props}
    >
      {label}
    </time>
  );
}
