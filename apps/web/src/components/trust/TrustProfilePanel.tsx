import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { apiFetch, getStoredToken } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { CreatorLevelProgressPanel } from './CreatorLevelBadge';
import { TrustBadge } from './TrustBadge';

interface OwnTrust {
  uti: number;
  cvs: number;
  bcs: number;
  cts: number;
  avgCis: number;
  creatorLevel: string;
  trustScoreVisibility?: string;
  trustScoreDisplay?: string;
  progress?: {
    pointsToNextLevel: number;
    nextLevelName: string | null;
    progressPercent: number;
  };
}

/**
 * Owner-only Trust Score panel for your own profile: full score,
 * component breakdown, progress to the next level, and a plain-language
 * note about who can see it. One fetch on mount, no polling.
 */
export function TrustProfilePanel() {
  const t = useT();
  const [trust, setTrust] = useState<OwnTrust | null>(null);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;
    let cancelled = false;
    apiFetch('/api/trust/me', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setTrust(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!trust) return null;

  const visibility = trust.trustScoreVisibility ?? 'public';
  const display = trust.trustScoreDisplay ?? 'score_level';
  const hiddenFromOthers = visibility === 'private' || display === 'hidden';
  const visibilityNote = hiddenFromOthers
    ? t('trust.visibilityNotePrivate', 'Only you can see your Trust Score.')
    : visibility === 'followers'
      ? t('trust.visibilityNoteFollowers', 'People who follow you can see your Trust Score.')
      : visibility === 'mutuals'
        ? t('trust.visibilityNoteMutuals', 'People you follow each other with can see your Trust Score.')
        : t('trust.visibilityNotePublic', 'Everyone can see your Trust Score.');

  const components = [
    { key: 'cvs', label: t('trust.componentContentValue', 'Content value'), value: trust.cvs, weight: '35%' },
    { key: 'bcs', label: t('trust.componentConsistency', 'Consistency'), value: trust.bcs, weight: '25%' },
    { key: 'cts', label: t('trust.componentCommunity', 'Community trust'), value: trust.cts, weight: '20%' },
    { key: 'avgCis', label: t('trust.componentImpact', 'Content impact'), value: trust.avgCis, weight: '20%' },
  ];

  return (
    <section
      aria-label={t('trust.yourTrustScore', 'Your Trust Score')}
      className="mb-8 space-y-3"
      data-testid="trust-profile-panel"
    >
      <CreatorLevelProgressPanel level={trust.creatorLevel} uti={trust.uti} />
      <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            {t('trust.yourTrustScore', 'Your Trust Score')}
          </h2>
          <TrustBadge level={trust.creatorLevel} score={trust.uti} size="sm" showNewVoice />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {components.map((c) => (
            <div key={c.key} className="rounded-xl bg-muted/30 p-3">
              <p className="text-xs font-medium text-foreground">{c.label}</p>
              <p className="text-lg font-bold tabular-nums">{Math.round(c.value)}</p>
              <p className="text-[11px] text-muted-foreground">
                {t('trust.componentWeight', '{{weight}} of score', { weight: c.weight })}
              </p>
            </div>
          ))}
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {hiddenFromOthers ? (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{visibilityNote}</span>
          <Link href="/settings" className="font-medium text-primary hover:underline">
            {t('trust.changeVisibility', 'Change who can see it')}
          </Link>
        </p>
      </div>
    </section>
  );
}
