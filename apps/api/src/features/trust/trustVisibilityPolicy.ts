/**
 * Trust Score visibility policy (pure, no I/O).
 *
 * Every API surface that would expose another user's Trust Score (UTI),
 * Creator Level, or legacy tier must resolve through this policy (via
 * `resolveTrustBadges` in trustVisibility.ts) so a private score is
 * absent from the payload, not merely hidden by the UI.
 *
 * Owner choices:
 * - visibility: who may see it
 *     public    — everyone, including signed-out visitors
 *     followers — people who follow the owner
 *     mutuals   — people who follow the owner AND whom the owner follows
 *     private   — nobody else
 *   ("following-only" was deliberately not offered: it is easily confused
 *   with followers-only, and mutuals already covers the close-circle case.)
 * - display: what they see
 *     score_level — numeric score + Creator Level
 *     level_only  — Creator Level only (no number, no legacy tier)
 *     hidden      — nothing, regardless of visibility
 *
 * Hard rules that override the owner's display choice:
 * - The owner always sees their own full score.
 * - Platform staff (moderator / admin / super_admin) always see it, for
 *   moderation. Group admins/moderators are NOT platform staff.
 * - Blocked users (either direction) never see it.
 * - A private profile hides the score from everyone else; a
 *   followers-only profile limits it to followers, matching
 *   canViewProfileWithSignals.
 * - Anonymous viewers only ever see `public` + non-hidden badges.
 *
 * Visibility/display settings never change the score itself, ranking
 * inputs, or perks — they only control disclosure.
 */

export const TRUST_VISIBILITIES = ["public", "followers", "mutuals", "private"] as const;
export type TrustVisibility = (typeof TRUST_VISIBILITIES)[number];

export const TRUST_DISPLAY_MODES = ["score_level", "level_only", "hidden"] as const;
export type TrustDisplayMode = (typeof TRUST_DISPLAY_MODES)[number];

export const STAFF_ROLES = ["moderator", "admin", "super_admin"] as const;

export function isTrustVisibility(value: unknown): value is TrustVisibility {
  return typeof value === "string" && (TRUST_VISIBILITIES as readonly string[]).includes(value);
}

export function isTrustDisplayMode(value: unknown): value is TrustDisplayMode {
  return typeof value === "string" && (TRUST_DISPLAY_MODES as readonly string[]).includes(value);
}

export function normalizeTrustVisibility(value: unknown): TrustVisibility {
  return isTrustVisibility(value) ? value : "public";
}

export function normalizeTrustDisplayMode(value: unknown): TrustDisplayMode {
  return isTrustDisplayMode(value) ? value : "score_level";
}

export interface TrustBadge {
  /** Rounded 0-100 score, or null when the owner chose level-only. */
  uti: number | null;
  creatorLevel: string;
  /** Legacy tier; null when level-only (tier would leak a score band). */
  tier: string | null;
  /** AI accounts are a separate, clearly-labelled track. */
  isAi?: boolean;
}

export interface TrustVisibilitySignals {
  viewerId: number | null;
  targetId: number;
  viewerRole?: string | null;
  visibility: unknown;
  displayMode: unknown;
  profileVisibility?: string | null;
  /** Viewer follows the target. */
  viewerFollowsTarget: boolean;
  /** Target follows the viewer. */
  targetFollowsViewer: boolean;
  /** A block exists in either direction between viewer and target. */
  isBlocked: boolean;
}

/** What the viewer may see: "full" (score+level), "level", or "none". */
export type TrustDisclosure = "full" | "level" | "none";

export function trustDisclosure(signals: TrustVisibilitySignals): TrustDisclosure {
  const { viewerId, targetId } = signals;
  if (viewerId !== null && viewerId === targetId) return "full";
  if (signals.viewerRole && (STAFF_ROLES as readonly string[]).includes(signals.viewerRole)) {
    return "full";
  }
  if (signals.isBlocked) return "none";

  const displayMode = normalizeTrustDisplayMode(signals.displayMode);
  if (displayMode === "hidden") return "none";

  // Private-account rules win over the trust setting: a score must not
  // leak from an account the viewer cannot otherwise see.
  if (signals.profileVisibility === "private") return "none";
  if (
    signals.profileVisibility === "followers" &&
    !(viewerId !== null && signals.viewerFollowsTarget)
  ) {
    return "none";
  }

  const visibility = normalizeTrustVisibility(signals.visibility);
  const allowed =
    visibility === "public"
      ? true
      : visibility === "followers"
        ? viewerId !== null && signals.viewerFollowsTarget
        : visibility === "mutuals"
          ? viewerId !== null && signals.viewerFollowsTarget && signals.targetFollowsViewer
          : false; // private
  if (!allowed) return "none";

  return displayMode === "level_only" ? "level" : "full";
}

/**
 * Shape a raw score row into the badge a viewer may receive, or null when
 * nothing may be disclosed. Platform-trusted accounts (super_admin /
 * official) keep their existing 100 / luminary / trusted presentation —
 * but only when disclosure is allowed at all.
 */
export function shapeTrustBadge(
  disclosure: TrustDisclosure,
  score: { uti?: number | null; creatorLevel?: string | null; tier?: string | null; isAi?: boolean } | null | undefined,
  platformTrusted = false,
): TrustBadge | null {
  if (disclosure === "none") return null;
  const uti = platformTrusted ? 100 : Math.round(Number(score?.uti ?? 0));
  const creatorLevel = platformTrusted ? "luminary" : score?.creatorLevel ?? "new_voice";
  const tier = platformTrusted ? "trusted" : score?.tier ?? "restricted";
  const isAi = score?.isAi === true;
  if (disclosure === "level") return { uti: null, creatorLevel, tier: null, isAi };
  return { uti, creatorLevel, tier, isAi };
}
