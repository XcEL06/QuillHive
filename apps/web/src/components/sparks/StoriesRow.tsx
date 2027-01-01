import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Archive, Plus } from "lucide-react";
import { apiUrl, getStoredToken, apiFetch } from "@/lib/api";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { sortSparkGroups } from "./sparksOrdering";
import { sparkBackgroundFor } from "./sparkBackgrounds";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { useFeature } from "@/lib/features";
import { useT } from "@/lib/i18n";

interface StoryGroup {
  authorId: number;
  authorUsername: string;
  authorDisplayName: string;
  authorAvatarUrl?: string | null;
  authorIsAi?: boolean;
  isAi?: boolean;
  sparks: Array<{ id: number; content: string; sparkBackground?: string | null; mediaUrl?: string | null; attachments?: Array<{ url: string; mimeType: string; filename?: string }>; createdAt?: string; viewCount?: number; viewed?: boolean }>;
  hasUnviewed: boolean;
}

export function StoriesRow({
  onOpenViewer,
  watchedAuthorIds,
  deletedSparkIds,
}: {
  /** Receives the tapped group plus the full ordered line for auto-advance. */
  onOpenViewer: (group: StoryGroup, orderedGroups: StoryGroup[]) => void;
  /** Authors fully watched this session; moved to the end immediately. */
  watchedAuthorIds?: ReadonlySet<number>;
  /** Sparks deleted this session; hidden immediately, before refetch. */
  deletedSparkIds?: ReadonlySet<number>;
}) {
  const [groups, setGroups] = useState<StoryGroup[]>([]);
  const [, navigate] = useLocation();
  const quickPostsEnabled = useFeature("quick_posts_enabled");
  const t = useT();

  useEffect(() => {
    if (!quickPostsEnabled) { setGroups([]); return; }
    let active = true;
    let loadedOnce = false;
    const token = getStoredToken();
    const loadStories = async () => {
      if (document.visibilityState !== "visible" && loadedOnce) return;
      try {
        const response = await apiFetch("/api/sparks/active", {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!response.ok) throw new Error("Could not load Sparks");
        const data = await response.json();
        loadedOnce = true;
        if (active) setGroups(Array.isArray(data?.stories) ? data.stories : []);
      } catch {
        if (active) setGroups([]);
      }
    };
    void loadStories();
    const refreshInterval = window.setInterval(() => void loadStories(), 60_000);

    return () => {
      active = false;
      window.clearInterval(refreshInterval);
    };
  }, [quickPostsEnabled]);

  const visibleGroups = deletedSparkIds?.size
    ? groups
        .map((group) => ({ ...group, sparks: group.sparks.filter((spark) => !deletedSparkIds.has(spark.id)) }))
        .filter((group) => group.sparks.length > 0)
    : groups;
  const orderedGroups = sortSparkGroups(visibleGroups, watchedAuthorIds);
  if (!quickPostsEnabled) return null;

  return (
    <div className="flex gap-3 overflow-x-auto px-1 pb-2 scrollbar-hide" aria-label={t("sparks.title", "Sparks")}>
      <button
        type="button"
        onClick={() => navigate("/sparks/new")}
        className="flex shrink-0 flex-col items-center gap-1"
        aria-label={t("sparks.create", "Create Spark")}
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-dashed border-muted-foreground/40">
          <Plus className="h-5 w-5 text-muted-foreground" />
        </div>
        <span className="text-[11px] text-muted-foreground">{t("common.add", "Add")}</span>
      </button>

      <button
        type="button"
        onClick={() => navigate("/sparks/archive")}
        className="flex shrink-0 flex-col items-center gap-1"
        aria-label={t("ui.yourExpiredSparksArchive", "Your expired Sparks archive")}
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full border border-border bg-muted/40">
          <Archive className="h-5 w-5 text-muted-foreground" />
        </div>
        <span className="text-[11px] text-muted-foreground">{t("nav.sparksArchive", "Sparks archive")}</span>
      </button>

      {orderedGroups.map((group) => (
        <button
          type="button"
          key={group.authorId}
          onClick={() => onOpenViewer(group, orderedGroups)}
          className="flex shrink-0 flex-col items-center gap-1"
          aria-label={t("ui.viewStoriesFrom", "View Sparks from {{v1}}", { v1: group.authorDisplayName })}
        >
          <div
            className={`h-12 w-12 rounded-full p-[2px] ${
              group.hasUnviewed && !watchedAuthorIds?.has(group.authorId)
                ? "bg-gradient-to-tr from-violet-700 via-primary to-amber-400"
                : "bg-muted"
            }`}
            style={(() => {
              const latest = group.sparks[group.sparks.length - 1];
              const palette = latest && !latest.mediaUrl ? sparkBackgroundFor(latest.sparkBackground) : null;
              return palette ? { background: palette.background } : undefined;
            })()}
          >
            <Avatar className="h-full w-full rounded-full border-2 border-background">
              <AvatarImage src={group.authorAvatarUrl || undefined} alt={group.authorDisplayName} />
              <AvatarFallback>{group.authorDisplayName.slice(0, 2).toUpperCase()}</AvatarFallback>
            </Avatar>
          </div>
          <span className="flex max-w-[64px] items-center gap-1 text-[11px] text-foreground">
            <span className="truncate">{group.authorDisplayName}</span>
            <AiBadge isAi={resolveIsAi(group)} />
          </span>
        </button>
      ))}
    </div>
  );
}

export type { StoryGroup };
