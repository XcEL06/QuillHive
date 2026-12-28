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
  isAi?: boolean;
  components?: {
    verifiedOutcomes: number;
    consistency: number;
    contentQuality: number;
    communityTrust: number;
    identity: number;
  } | null;
  nextActions?: string[];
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
export function TrustProfilePanel({ showOpenLink = false }: { showOpenLink?: boolean } = {}) {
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

  const c = trust.components;
  const components = c
    ? [
        { key: 'verifiedOutcomes', label: t('trust.componentOutcomes', 'Verified outcomes'), value: c.verifiedOutcomes, max: 35 },
        { key: 'consistency', label: t('trust.componentConsistency', 'Consistency'), value: c.consistency, max: 20 },
        { key: 'contentQuality', label: t('trust.componentContentQuality', 'Content quality'), value: c.contentQuality, max: 20 },
        { key: 'communityTrust', label: t('trust.componentCommunity', 'Community trust'), value: c.communityTrust, max: 15 },
        { key: 'identity', label: t('trust.componentIdentity', 'Identity'), value: c.identity, max: 10 },
      ]
    : [];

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
          <span className="flex items-center gap-3">
            <TrustBadge level={trust.creatorLevel} score={trust.uti} isAi={trust.isAi} size="sm" showNewVoice />
            {showOpenLink && (
              <Link href="/trust" className="text-xs font-medium text-primary hover:underline">
                {t('trust.openTrustScore', 'Open Trust Score')}
              </Link>
            )}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {components.map((c) => (
            <div key={c.key} className="rounded-xl bg-muted/30 p-3">
              <p className="text-xs font-medium text-foreground">{c.label}</p>
              <p className="text-lg font-bold tabular-nums">{Math.round(c.value)}</p>
              <p className="text-[11px] text-muted-foreground">
                {t('trust.pointsOf', '{{points}} of {{max}} points', { points: Math.round(c.value), max: c.max })}
              </p>
            </div>
          ))}
        </div>
        {trust.nextActions && trust.nextActions.length > 0 && (
          <div className="rounded-xl bg-muted/30 p-3">
            <p className="text-xs font-semibold">{t('trust.nextActionsTitle', 'What to do next')}</p>
            <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              {trust.nextActions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {hiddenFromOthers ? (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{visibilityNote}</span>
          <Link href="/settings#privacy" className="font-medium text-primary hover:underline">
            {t('trust.changeVisibility', 'Change who can see it')}
          </Link>
        </p>
      </div>
    </section>
  );
}
