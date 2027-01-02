import { useState, useEffect } from "react";
import { Link, useParams } from "wouter";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Eye, Bookmark, BookMarked, ExternalLink, Share2, FileText,
  Headphones, Video, FolderOpen, BookOpen, ChevronRight, Link as LinkIcon,
  Calendar, RefreshCw,
} from "lucide-react";
import { useT } from "@/lib/i18n";
import { useAuthStore } from "@/store/auth";
import { safeHtml } from "@/lib/sanitize";
import { getStoredToken, apiFetch } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { BackButton } from "@/components/ui/BackButton";
import { getInitials } from "@/lib/utils";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { EntryStatusBadge, ReportLibraryEntryButton, asEntryList } from "./LibraryPanels";
import { format } from "date-fns";
import { Timestamp } from "@/lib/postTimestamp";

interface LibraryEntryFull {
  id: number;
  slug: string;
  title: string;
  summary: string;
  body: string | null;
  category: string;
  contentType: string;
  tags: string[];
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  externalUrl: string | null;
  license: string;
  schemaType: string;
  viewCount: number;
  saveCount: number;
  downloadCount: number;
  isFeatured: boolean;
  isPublic: boolean;
  publishedAt: string;
  updatedAt: string;
  authorId: number;
  authorUsername: string;
  authorDisplayName: string;
  authorAvatarUrl: string | null;
  authorHeadline: string | null;
  authorBio: string | null;
  authorIsAi?: boolean;
  status?: string;
  approvalStatus?: string;
  isApproved?: boolean;
}

const CATEGORY_LABELS: Record<string, string> = {
  writing_literature: "📝 Writing & Literature",
  science_research: "🔬 Science & Research",
  technology_code: "💻 Technology & Code",
  business_strategy: "📊 Business & Strategy",
  art_design: "🎨 Art & Design",
  music_audio: "🎵 Music & Audio",
  film_motion: "🎬 Film & Motion",
  philosophy_ideas: "💡 Philosophy & Ideas",
  history_culture: "🏛️ History & Culture",
  education_learning: "📚 Education & Learning",
  health_wellbeing: "🌿 Health & Wellbeing",
  environment_nature: "🌍 Environment & Nature",
  law_society: "⚖️ Law & Society",
  language_communication: "🗣️ Language & Communication",
  open_reference: "📖 Open Reference",
};

const LICENSE_LABELS: Record<string, string> = {
  cc_by: "CC BY",
  cc_by_sa: "CC BY-SA",
  cc_by_nc: "CC BY-NC",
  cc0: "CC0 Public Domain",
  all_rights_reserved: "© All Rights Reserved",
};

function ContentTypeIcon({ type }: { type: string }) {
  const cls = "w-4 h-4";
  switch (type) {
    case "audio": return <Headphones className={cls} />;
    case "video": return <Video className={cls} />;
    case "document": return <FileText className={cls} />;
    case "collection": return <FolderOpen className={cls} />;
    case "reference": return <LinkIcon className={cls} />;
    default: return <BookOpen className={cls} />;
  }
}

export default function LibraryEntry() {
  const { slug } = useParams<{ slug: string }>();
  const { isAuthenticated, user } = useAuthStore();
  const { toast } = useToast();
  const t = useT();
  const [entry, setEntry] = useState<LibraryEntryFull | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [saved, setSaved] = useState(false);
  const [savingToggle, setSavingToggle] = useState(false);
  const [moreEntries, setMoreEntries] = useState<LibraryEntryFull[]>([]);

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    setNotFound(false);
    setLoadError("");
    const token = getStoredToken();
    apiFetch(`/api/library/${slug}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(d => {
        setEntry(d.entry);
        document.title = t("ui.quillHiveLibrary", "{{v1}} - QuillHive Library", { v1: d.entry.title });
        // fetch more by same author
        return apiFetch(
          `/api/library?category=${d.entry.category}&limit=4`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        );
      })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d?.entries) {
          setMoreEntries(d.entries.filter((e: LibraryEntryFull) => e.slug !== slug).slice(0, 3));
        }
      })
      .catch(err => {
        if (err === 404) setNotFound(true);
        else setLoadError("Could not load this entry. Check your connection and try again.");
      })
      .finally(() => setLoading(false));
  }, [slug, reloadKey]);

  // Initial saved state, so the button never claims "Save" for an entry
  // that is already in My Saves.
  useEffect(() => {
    if (!entry || !isAuthenticated) return;
    let cancelled = false;
    apiFetch("/api/library/my/saved")
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled || !data) return;
        const saves = asEntryList<{ entryId: number; slug?: string }>(data, ["saves", "entries", "items"]);
        setSaved(saves.some(save => save.entryId === entry.id || save.slug === entry.slug));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [entry?.id, entry?.slug, isAuthenticated]);

  async function toggleSave() {
    if (!isAuthenticated) {
      toast({ title: t("ui.signInToSaveEntries", "Sign in to save entries"), variant: "destructive" });
      return;
    }
    if (!entry || savingToggle) return;
    setSavingToggle(true);
    const token = getStoredToken();
    const res = await apiFetch(`/api/library/${entry.id}/save`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }).catch(() => null);
    if (res?.ok) {
      const d = await res.json();
      setSaved(d.saved);
      toast({ title: d.saved ? "Saved to My Saves" : "Removed from saves" });
    } else {
      toast({ title: t("ui.couldNotUpdateYourSavesPlease", "Could not update your saves. Please try again."), variant: "destructive" });
    }
    setSavingToggle(false);
  }

  async function handleShare() {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: entry?.title, url }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(url).catch(() => {});
      toast({ title: t("ui.linkCopiedToClipboard", "Link copied to clipboard") });
    }
  }

  if (loading) {
    return (
      <AppLayout>
        <div className="max-w-3xl mx-auto py-8 space-y-4">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      </AppLayout>
    );
  }

  if (notFound || loadError || !entry) {
    return (
      <AppLayout>
        <div className="text-center py-24" role={loadError ? "alert" : undefined}>
          <BookOpen className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
          <h2 className="text-xl font-semibold">{loadError ? t("ui.couldNotLoadThisEntry", "Could not load this entry") : t("ui.entryNotFound", "Entry not found")}</h2>
          <p className="text-muted-foreground text-sm mt-1">
            {loadError || t("ui.itMayHaveBeenRemovedMade", "It may have been removed, made private, or still be waiting for approval.")}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {loadError && (
              <Button className="min-h-11" onClick={() => setReloadKey(k => k + 1)}>{t("common.retry", "Retry")}</Button>
            )}
            <Button asChild variant={loadError ? "outline" : "default"} className="min-h-11">
              <Link href="/library">{t("ui.browseLibrary", "Browse Library")}</Link>
            </Button>
          </div>
        </div>
      </AppLayout>
    );
  }

  const isOwnEntry = !!user && user.id === entry.authorId;

  return (
    <AppLayout>
      <div className="max-w-3xl mx-auto py-8">
        <BackButton fallback="/library" />
        {/* Breadcrumb */}
        <nav className="flex items-center gap-1.5 text-sm text-muted-foreground mb-6">
          <Link href="/library" className="hover:text-foreground transition-colors">
            {t("nav.library", "Library")}
          </Link>
          <ChevronRight className="w-3 h-3" />
          <span className="hover:text-foreground cursor-pointer" onClick={() => window.location.href = `/library?category=${entry.category}`}>
            {CATEGORY_LABELS[entry.category] ?? entry.category}
          </span>
          <ChevronRight className="w-3 h-3" />
          <span className="text-foreground line-clamp-1 max-w-[200px]">{entry.title}</span>
        </nav>

        {/* Title */}
        <h1 className="mb-3 text-2xl font-bold leading-tight sm:text-[28px]">
          {entry.title}
        </h1>

        {/* Badges */}
        <div className="flex flex-wrap items-center gap-2 mb-6">
          {entry.isFeatured && (
            <Badge className="bg-amber-500/15 text-amber-600 dark:text-amber-400 border-0">
              {t("ui.featured", "⭐ Featured")}
            </Badge>
          )}
          <Badge variant="secondary" className="gap-1">
            <ContentTypeIcon type={entry.contentType} />
            {entry.contentType.charAt(0).toUpperCase() + entry.contentType.slice(1)}
          </Badge>
          <Badge variant="outline">{CATEGORY_LABELS[entry.category] ?? entry.category}</Badge>
          <span className="text-xs font-mono bg-muted text-muted-foreground px-2 py-0.5 rounded border border-border">
            {LICENSE_LABELS[entry.license] ?? entry.license}
          </span>
          <EntryStatusBadge entry={entry} />
        </div>

        {/* Thumbnail */}
        {entry.thumbnailUrl && (
          <img
            src={entry.thumbnailUrl}
            alt={entry.title}
            className="w-full max-h-72 object-cover rounded-2xl mb-6"
          />
        )}

        {/* Author card */}
        <div className="flex items-start gap-3 bg-muted/40 rounded-2xl p-4 mb-6">
          <Avatar className="h-11 w-11 shrink-0">
            {entry.authorAvatarUrl && (
              <AvatarImage src={entry.authorAvatarUrl} alt={entry.authorDisplayName} />
            )}
            <AvatarFallback>
              {getInitials(entry.authorDisplayName || entry.authorUsername)}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <p className="flex flex-wrap items-center gap-1.5 font-semibold">
              {entry.authorDisplayName || entry.authorUsername}
              <AiBadge isAi={resolveIsAi(entry)} />
            </p>
            {entry.authorHeadline && (
              <p className="text-sm text-muted-foreground truncate">{entry.authorHeadline}</p>
            )}
          </div>
          <Button asChild variant="outline" size="sm" className="min-h-11 shrink-0">
            <Link href={`/profile/${entry.authorUsername}`}>{t("ui.viewProfile", "View Profile")}</Link>
          </Button>
        </div>

        {/* Meta */}
        <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground mb-4">
          <span className="flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5" />
            {t("library.publishedOn", "Published")} <Timestamp value={entry.publishedAt} mode="date" />
          </span>
          <span className="flex items-center gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" />
            {t("library.updatedOn", "Updated")} <Timestamp value={entry.updatedAt} />
          </span>
          <span className="flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5" /> {entry.viewCount} {t("library.views", "views")}
          </span>
          <span className="flex items-center gap-1.5">
            <Bookmark className="w-3.5 h-3.5" /> {entry.saveCount} {t("library.saves", "saves")}
          </span>
        </div>

        {/* Tags */}
        {Array.isArray(entry.tags) && entry.tags.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-6">
            {(entry.tags as string[]).map(tag => (
              <Link
                key={tag}
                href={`/library?q=${encodeURIComponent(tag)}`}
                className="text-xs bg-primary/10 text-primary hover:bg-primary/20 transition-colors px-2.5 py-1 rounded-full"
              >
                #{tag}
              </Link>
            ))}
          </div>
        )}

        <Separator className="mb-6" />

        {/* Media content */}
        {entry.contentType === "audio" && entry.mediaUrl && (
          <div className="mb-6 bg-muted rounded-2xl p-4">
            <p className="text-sm font-medium mb-2 flex items-center gap-2">
              <Headphones className="w-4 h-4" /> {t("library.contentTypes.audio", "Audio")}
            </p>
            <audio controls className="w-full" src={entry.mediaUrl}>
              {t("ui.yourBrowserDoesNotSupportAudio", "Your browser does not support audio playback.")}
            </audio>
          </div>
        )}

        {entry.contentType === "video" && entry.mediaUrl && (
          <div className="mb-6 rounded-2xl overflow-hidden">
            <video controls className="w-full max-h-96" src={entry.mediaUrl}>
              {t("ui.yourBrowserDoesNotSupportVideo", "Your browser does not support video playback.")}
            </video>
          </div>
        )}

        {entry.contentType === "document" && entry.mediaUrl && (
          <div className="mb-6">
            <Button asChild variant="outline" className="gap-2">
              <a href={entry.mediaUrl} target="_blank" rel="noopener noreferrer">
                <FileText className="w-4 h-4" /> {t("ui.openDocument", "Open Document")}
              </a>
            </Button>
          </div>
        )}

        {entry.externalUrl && (
          <div className="mb-6">
            <Button asChild variant="outline" className="gap-2">
              <a href={entry.externalUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="w-4 h-4" /> {t("ui.visitSource", "Visit Source →")}
              </a>
            </Button>
          </div>
        )}

        {/* Body */}
        {entry.body && (
          <div
            className="prose prose-neutral dark:prose-invert max-w-none mb-8"
            dangerouslySetInnerHTML={{ __html: safeHtml(entry.body) }}
          />
        )}

        <Separator className="mb-6" />

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-3 mb-10">
          <Button
            onClick={toggleSave}
            disabled={savingToggle}
            variant={saved ? "default" : "outline"}
            className="min-h-11 gap-2"
            aria-pressed={saved}
          >
            {saved ? (
              <><BookMarked className="w-4 h-4" /> {t("library.savedEntry", "Saved ✓")}</>
            ) : (
              <><Bookmark className="w-4 h-4" /> {t("library.saveEntry", "Save to Library")}</>
            )}
          </Button>
          <Button onClick={handleShare} variant="outline" className="min-h-11 gap-2">
            <Share2 className="w-4 h-4" /> {t("common.share", "Share")}
          </Button>
          {isOwnEntry ? (
            <Button asChild variant="outline" className="min-h-11 gap-2">
              <Link href="/library?tab=mine">{t("ui.editInMyEntries", "Edit in My Entries")}</Link>
            </Button>
          ) : isAuthenticated ? (
            <ReportLibraryEntryButton entryId={entry.id} entryTitle={entry.title} />
          ) : null}
        </div>

        {/* More from this category */}
        {moreEntries.length > 0 && (
          <div>
            <h2 className="text-lg font-semibold mb-4">{t("ui.moreInThisCategory", "More in this category")}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {moreEntries.map(e => (
                <Link
                  key={e.id}
                  href={`/library/${e.slug}`}
                  className="flex flex-col bg-card border border-border rounded-xl p-3 hover:border-primary/40 transition-colors group"
                >
                  <span className="font-medium text-sm line-clamp-2 group-hover:text-primary transition-colors mb-1">
                    {e.title}
                  </span>
                  <span className="text-xs text-muted-foreground line-clamp-1">{e.summary}</span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
