import { useT } from '@/lib/i18n';
import { TrustBadge, TRUST_LEVELS, TRUST_LEVEL_THRESHOLDS, trustLevelLabel } from './TrustBadge';

interface Props {
  level: string | null | undefined;
  score?: number | null;
  size?: 'xs' | 'sm';
  showNewVoice?: boolean;
}

export function CreatorLevelBadge({ level, score, size = 'xs', showNewVoice = false }: Props) {
  return <TrustBadge level={level} score={score} size={size} showNewVoice={showNewVoice} />;
}

export function CreatorLevelProgressPanel({ level, uti }: { level: string | null | undefined; uti: number }) {
  const t = useT();
  const levels = TRUST_LEVELS;
  const currentLevel = level && (levels as readonly string[]).includes(level) ? level : 'new_voice';
  const currentIndex = levels.indexOf(currentLevel as typeof levels[number]);
  const nextLevel = levels[currentIndex + 1] ?? null;
  const nextThreshold = nextLevel ? TRUST_LEVEL_THRESHOLDS[nextLevel] : null;
  const currentThreshold = TRUST_LEVEL_THRESHOLDS[currentLevel] ?? 0;
  const progress = nextThreshold
    ? Math.min(100, Math.max(0, Math.round(((uti - currentThreshold) / (nextThreshold - currentThreshold)) * 100)))
    : 100;
  const pointsToNext = nextThreshold ? Math.max(0, Math.ceil(nextThreshold - uti)) : 0;

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">{t('trust.creatorProgress', 'Creator Progress')}</span>
        <TrustBadge level={currentLevel} score={uti} size="sm" showNewVoice />
      </div>
      <div
        className="flex items-center gap-1.5"
        role="progressbar"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t('trust.creatorProgress', 'Creator Progress')}
      >
        {levels.map((l, i) => (
          <div key={l} className="flex flex-col items-center gap-1 flex-1">
            <div
              className={`w-full h-1.5 rounded-full transition-all ${
                i < currentIndex
                  ? 'bg-primary'
                  : i === currentIndex
                    ? 'bg-primary/70'
                    : 'bg-muted-foreground/20'
              }`}
              style={i === currentIndex && nextLevel ? { background: `linear-gradient(to right, hsl(var(--primary)) ${progress}%, hsl(var(--muted-foreground) / 0.2) ${progress}%)` } : undefined}
            />
            <span className={`text-[9px] font-medium text-center ${i === currentIndex ? 'text-primary' : 'text-muted-foreground/60'}`}>
              {trustLevelLabel(t, l)}
            </span>
          </div>
        ))}
      </div>
      {nextLevel && nextThreshold ? (
        <p className="text-xs text-muted-foreground">
          {t('trust.pointsToNextLevel', '{{points}} points to {{level}}', {
            points: pointsToNext,
            level: trustLevelLabel(t, nextLevel),
          })}
          {' · '}
          {t('trust.progressToward', '{{percent}}% of the way there', { percent: progress })}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t('trust.topLevel', "You've reached the highest creator level!")}
        </p>
      )}
    </div>
  );
}
