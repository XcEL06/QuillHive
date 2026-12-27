import { ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useT, type TranslateFn } from '@/lib/i18n';
import { AiBadge } from './AiBadge';

/**
 * Trust badge payload as resolved server-side from the owner's
 * visibility/display settings. `null` (or a missing creatorLevel) means
 * this viewer may not see the score or level — render nothing.
 * `uti: null` with a level means the owner chose level-only display.
 */
export interface TrustBadgeData {
  uti: number | null;
  creatorLevel: string;
  tier: string | null;
  /** AI accounts are a separate, clearly-labelled track. */
  isAi?: boolean;
}

export const TRUST_LEVELS = ['new_voice', 'rising', 'established', 'featured', 'luminary'] as const;

/** Canonical level thresholds (mirror apps/api trust.service). */
export const TRUST_LEVEL_THRESHOLDS: Record<string, number> = {
  new_voice: 0,
  rising: 30,
  established: 55,
  featured: 70,
  luminary: 85,
};

const LEVEL_LABEL_FALLBACKS: Record<string, string> = {
  new_voice: 'New Voice',
  rising: 'Rising Creator',
  established: 'Established Creator',
  featured: 'Featured Creator',
  luminary: 'Luminary',
};

const LEVEL_STYLES: Record<string, string> = {
  new_voice: 'bg-slate-100 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-slate-300/70 dark:border-slate-600/60',
  rising: 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border-emerald-300 dark:border-emerald-700',
  established: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 border-blue-300 dark:border-blue-700',
  featured: 'bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-400 border-violet-300 dark:border-violet-700',
  luminary: 'bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300 border-amber-400/70 dark:border-amber-600 shadow-[0_0_0_1px_hsl(38_92%_50%/0.25),0_2px_10px_-2px_hsl(38_92%_50%/0.45)]',
};

export function trustLevelLabel(
  t: TranslateFn,
  level: string | null | undefined,
): string {
  if (!level) return '';
  return t(`trust.level.${level}`, LEVEL_LABEL_FALLBACKS[level] ?? level);
}

interface TrustBadgeProps {
  badge?: TrustBadgeData | null;
  /** Convenience alternative to `badge` for post payloads. */
  level?: string | null;
  score?: number | null;
  isAi?: boolean;
  size?: 'xs' | 'sm' | 'md';
  /** Profile headers show New Voice too; compact surfaces hide it. */
  showNewVoice?: boolean;
}

export function TrustBadge({ badge, level, score, isAi = false, size = 'xs', showNewVoice = false }: TrustBadgeProps) {
  const t = useT();
  const creatorLevel = badge?.creatorLevel ?? level ?? null;
  const uti = badge ? badge.uti : score ?? null;
  // AI disclosure is not part of the score/level visibility choice: it
  // shows even when the badge was withheld or the level is New Voice
  // (hidden on compact surfaces).
  const ai = Boolean(badge?.isAi || isAi);
  if (!creatorLevel || !(creatorLevel in LEVEL_STYLES)) return <AiBadge isAi={ai} />;
  if (creatorLevel === 'new_voice' && !showNewVoice) return <AiBadge isAi={ai} />;

  const label = trustLevelLabel(t, creatorLevel);
  const sizeClass =
    size === 'md'
      ? 'text-xs px-3 py-1 gap-1.5'
      : size === 'sm'
        ? 'text-xs px-2.5 py-0.5 gap-1'
        : 'text-[10px] px-2 py-0 gap-1';
  const chip = (
    <Badge
      variant="outline"
      data-testid={`trust-badge-${creatorLevel}`}
      className={`rounded-full font-semibold border ${LEVEL_STYLES[creatorLevel]} ${sizeClass}`}
    >
      <ShieldCheck className={size === 'md' ? 'h-3.5 w-3.5' : 'h-3 w-3'} aria-hidden="true" />
      <span>{label}</span>
      {ai && (
        <span className="rounded-sm bg-current/10 px-1 font-bold" data-testid="trust-badge-ai">
          AI
        </span>
      )}
      {uti != null && (
        <span className="tabular-nums font-bold" data-testid="trust-badge-score">
          {Math.round(uti)}
        </span>
      )}
    </Badge>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0 items-center">{chip}</span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {uti != null
          ? t('trust.badgeTooltipScore', 'Trust Score {{score}} of 100 · {{level}}', { score: Math.round(uti), level: label })
          : t('trust.badgeTooltipLevel', 'Creator level: {{level}}', { level: label })}
      </TooltipContent>
    </Tooltip>
  );
}
