import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { useFeature } from "@/lib/features";
import { useT } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import {
  readLocalSparksRailHidden,
  resolveSparksRailHidden,
  writeLocalSparksRailHidden,
} from "@/lib/sparksRailPref";
import { StoriesRow, type StoryGroup } from "./StoriesRow";

/**
 * Sticky Sparks rail for Home.
 *
 * The rail sticks directly under the fixed app header (h-16) for the
 * whole feed scroll, on mobile and desktop. z-30 keeps it below the
 * header and bottom nav (z-40) and below menus/popovers (z-50), while
 * posts scroll underneath its blurred background. The negative margins
 * bleed it to the PageContainer edges (px-4 / sm:px-6) so no post text
 * peeks out at the sides while scrolling under it.
 *
 * Users can hide it: the rail collapses to a slim sticky "Sparks
 * hidden" bar with an unhide button, so the way back is always on
 * screen too. The choice persists in localStorage immediately and on
 * the account (users.sparks_rail_hidden) for other devices — see
 * lib/sparksRailPref. With quick_posts_enabled off, neither the rail
 * nor the collapsed bar renders.
 */

const RAIL_REGION_ID = "home-sparks-rail";

export function SparksRailView({
  hidden,
  onToggle,
  hideLabel,
  showLabel,
  hiddenLabel,
  children,
}: {
  hidden: boolean;
  onToggle: () => void;
  hideLabel: string;
  showLabel: string;
  hiddenLabel: string;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="sparks-rail"
      data-hidden={hidden ? "true" : "false"}
      className="sticky top-16 z-30 -mx-4 border-b border-border/50 bg-background/95 px-4 backdrop-blur sm:-mx-6 sm:px-6"
    >
      {hidden ? (
        <div className="flex h-11 items-center justify-between gap-3">
          <span className="text-xs font-medium text-muted-foreground">{hiddenLabel}</span>
          <button
            type="button"
            onClick={onToggle}
            aria-label={showLabel}
            aria-expanded={false}
            aria-controls={RAIL_REGION_ID}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            <Eye className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="flex items-start gap-1 pt-2">
          <div id={RAIL_REGION_ID} className="min-w-0 flex-1">
            {children}
          </div>
          <button
            type="button"
            onClick={onToggle}
            aria-label={hideLabel}
            aria-expanded={true}
            aria-controls={RAIL_REGION_ID}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            <EyeOff className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

export function SparksRail({
  watchedAuthorIds,
  deletedSparkIds,
  onOpenViewer,
  onHiddenChange,
}: {
  watchedAuthorIds?: ReadonlySet<number>;
  deletedSparkIds?: ReadonlySet<number>;
  onOpenViewer: (group: StoryGroup, orderedGroups: StoryGroup[]) => void;
  /** Lets Home offset the sticky new-posts pill below the rail/bar. */
  onHiddenChange?: (hidden: boolean) => void;
}) {
  const t = useT();
  const { user } = useAuthStore();
  const quickPostsEnabled = useFeature("quick_posts_enabled");
  const userId = user?.id;
  const accountHidden = user?.sparksRailHidden;

  // Synchronous first paint from localStorage (falling back to the
  // account copy already in the auth payload): no flash, no fetch.
  const [hidden, setHidden] = useState<boolean>(
    () => resolveSparksRailHidden(readLocalSparksRailHidden(userId), accountHidden).hidden,
  );
  const reconciledForRef = useRef<string | null>(null);

  const saveToAccount = useCallback((value: boolean) => {
    // Fire-and-forget: localStorage already applied the choice; a
    // failed save is retried by the reconcile effect on next load.
    void apiFetch("/api/users/me/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sparksRailHidden: value }),
    }).catch(() => { /* local copy stands */ });
  }, []);

  // Reconcile once per signed-in user: adopt the account copy on a
  // fresh device, or re-save a local choice the account never got.
  // Also covers the auth payload arriving after first paint.
  useEffect(() => {
    if (userId == null) return;
    const key = String(userId);
    if (reconciledForRef.current === key) return;
    // Wait for the auth payload to actually carry the account copy
    // before adopting/re-saving, unless a local choice already decides.
    if (accountHidden === undefined && readLocalSparksRailHidden(userId) === null) return;
    reconciledForRef.current = key;
    const resolved = resolveSparksRailHidden(readLocalSparksRailHidden(userId), accountHidden);
    setHidden(resolved.hidden);
    if (resolved.mirrorToLocal !== null) writeLocalSparksRailHidden(userId, resolved.mirrorToLocal);
    if (resolved.saveToAccount !== null) saveToAccount(resolved.saveToAccount);
  }, [userId, accountHidden, saveToAccount]);

  useEffect(() => {
    onHiddenChange?.(hidden);
  }, [hidden, onHiddenChange]);

  const toggle = useCallback(() => {
    setHidden((current) => {
      const next = !current;
      writeLocalSparksRailHidden(userId, next);
      if (userId != null) saveToAccount(next);
      return next;
    });
  }, [userId, saveToAccount]);

  // Feature off: no rail, no collapsed bar, no toggle.
  if (!quickPostsEnabled) return null;

  return (
    <SparksRailView
      hidden={hidden}
      onToggle={toggle}
      hideLabel={t("home.sparksHide", "Hide Sparks")}
      showLabel={t("home.sparksShow", "Show Sparks")}
      hiddenLabel={t("home.sparksHidden", "Sparks hidden")}
    >
      {/* The view drops children while hidden, unmounting StoriesRow: stops the StoriesRow refresh polling
          and removes its controls from the tab order. Its height is
          constant (Add/Archive always render), so unhiding causes no
          layout shift beyond the rail itself expanding. */}
      <StoriesRow
        watchedAuthorIds={watchedAuthorIds}
        deletedSparkIds={deletedSparkIds}
        onOpenViewer={onOpenViewer}
      />
    </SparksRailView>
  );
}
