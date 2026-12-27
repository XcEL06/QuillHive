import type { TrustBadgeData } from './TrustBadge';

export type TrustVisibilityChoice = 'public' | 'followers' | 'mutuals' | 'private';
export type TrustDisplayChoice = 'score_level' | 'level_only' | 'hidden';
export type TrustAudience = 'public' | 'follower' | 'mutual';

/**
 * Client-side mirror of the server disclosure policy, used only for the
 * settings live preview. The server remains the enforcement point.
 */
export function previewTrustBadge(
  visibility: TrustVisibilityChoice,
  display: TrustDisplayChoice,
  audience: TrustAudience,
  own: { uti: number; creatorLevel: string },
): TrustBadgeData | null {
  if (display === 'hidden' || visibility === 'private') return null;
  const allowed =
    visibility === 'public'
      ? true
      : visibility === 'followers'
        ? audience === 'follower' || audience === 'mutual'
        : audience === 'mutual';
  if (!allowed) return null;
  return {
    uti: display === 'level_only' ? null : Math.round(own.uti),
    creatorLevel: own.creatorLevel,
    tier: null,
  };
}
