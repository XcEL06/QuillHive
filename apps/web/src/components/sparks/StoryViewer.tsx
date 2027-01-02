import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight, Eye, FileText, Heart, MessageCircle, Send, Trash2, X } from "lucide-react";
import { apiRequest, apiUrl, getStoredToken, mediaUrl, apiFetch } from "@/lib/api";
import { formatPostTimestamp } from "@/lib/postTimestamp";
import { useAuthStore } from "@/store/auth";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { sparkPlaybackSequence } from "./sparksOrdering";
import { InlineTranslate } from "@/components/post/InlineTranslate";
import { sparkBackgroundFor } from "./sparkBackgrounds";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { useT } from "@/lib/i18n";
import { ReportDialog } from "@/components/report/ReportDialog";
import { ReactionPicker, useHoldToOpenPicker } from "@/components/post/ReactionPicker";
import { isReactionType, optimisticReaction, optimisticReactionCounts, reactionEmoji, topReactionEmojis, type ReactionType } from "@/components/post/reactions";

interface SparkAttachment {
  url: string;
  mimeType: string;
  filename?: string;
  sizeBytes?: number;
}

interface StorySpark {
  id: number;
  content: string;
  sparkBackground?: string | null;
  mediaUrl?: string | null;
  attachments?: SparkAttachment[];
  createdAt?: string | Date | null;
  viewCount?: number;
  likesCount?: number;
  isLiked?: boolean;
  viewerReaction?: string | null;
  reactionCounts?: Partial<Record<ReactionType, number>> | null;
}

interface SparkComment {
  id: number;
  content: string;
  createdAt: string;
  author?: { id: number; username: string; displayName: string; avatarUrl?: string | null; isAi?: boolean };
}

interface StoryGroup {
  authorId: number;
  authorDisplayName: string;
  authorAvatarUrl?: string | null;
  authorIsAi?: boolean;
  isAi?: boolean;
  sparks: StorySpark[];
}

const SPARK_DURATION_MS = 5000;
const HOLD_THRESHOLD_MS = 250;

export function StoryViewer({
  groups,
  startIndex = 0,
  onClose,
  onGroupFullyWatched,
  onSparkDeleted,
}: {
  /** The ordered Sparks line; playback auto-advances through every user. */
  groups: StoryGroup[];
  startIndex?: number;
  onClose: () => void;
  /** Fired once per author when their last Spark finishes/is skipped past. */
  onGroupFullyWatched?: (authorId: number) => void;
  /** Fired after the owner deletes the current Spark. */
  onSparkDeleted?: (sparkId: number) => void;
}) {
  const sequence = useMemo(() => sparkPlaybackSequence(groups, startIndex), [groups, startIndex]);
  const [groupIndex, setGroupIndex] = useState(0);
  const group = sequence[groupIndex] ?? sequence[0];
  const [index, setIndex] = useState(0);
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [viewCount, setViewCount] = useState(0);
  const [likesCount, setLikesCount] = useState(0);
  const [viewerReaction, setViewerReaction] = useState<ReactionType | null>(null);
  const isLiked = viewerReaction !== null;
  const [reactionCounts, setReactionCounts] = useState<Partial<Record<ReactionType, number>> | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const holdPicker = useHoldToOpenPicker(setPickerOpen);
  const [threadOpen, setThreadOpen] = useState(false);
  const [comments, setComments] = useState<SparkComment[]>([]);
  const [commentText, setCommentText] = useState("");
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentsError, setCommentsError] = useState(false);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [liking, setLiking] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedRef = useRef(0);
  const pressStartedAtRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef(0);
  const watchedNotifiedRef = useRef<Set<number>>(new Set());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const { user } = useAuthStore();
  const { toast } = useToast();
  const t = useT();
  const current = group.sparks[index];
  const currentTimestamp = current?.createdAt ? formatPostTimestamp(current.createdAt) : null;
  const isOwner = user?.id === group.authorId;

  useEffect(() => {
    setLikesCount(current?.likesCount ?? 0);
    setViewerReaction(isReactionType(current?.viewerReaction) ? current.viewerReaction : current?.isLiked ? "like" : null);
    setReactionCounts(current?.reactionCounts ?? null);
    setPickerOpen(false);
    setThreadOpen(false);
    setComments([]);
    setCommentText("");
    setCommentsError(false);
  }, [current?.id]);


  const notifyFullyWatched = useCallback((authorId: number) => {
    if (watchedNotifiedRef.current.has(authorId)) return;
    watchedNotifiedRef.current.add(authorId);
    onGroupFullyWatched?.(authorId);
  }, [onGroupFullyWatched]);

  const goNext = useCallback(() => {
    if (!group) return;
    if (index < group.sparks.length - 1) {
      setIndex(index + 1);
      return;
    }
    // Last Spark of this user: mark watched and auto-advance to next user.
    notifyFullyWatched(group.authorId);
    if (groupIndex < sequence.length - 1) {
      setGroupIndex(groupIndex + 1);
      setIndex(0);
    } else {
      onClose();
    }
  }, [group, groupIndex, index, notifyFullyWatched, onClose, sequence.length]);

  const goPrevious = useCallback(() => {
    if (index > 0) {
      setIndex(index - 1);
    } else if (groupIndex > 0) {
      const previousGroup = sequence[groupIndex - 1];
      setGroupIndex(groupIndex - 1);
      setIndex(Math.max(0, (previousGroup?.sparks.length ?? 1) - 1));
    }
  }, [groupIndex, index, sequence]);

  const goNextRef = useRef(goNext);
  goNextRef.current = goNext;

  useEffect(() => {
    if (!current) return;
    setViewCount(current.viewCount ?? 0);
    let active = true;
    const refreshViewCount = async () => {
      const token = getStoredToken();
      try {
        const response = await apiFetch(`/api/sparks/${current.id}/view`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!response.ok) return;
        const data = await response.json() as { viewCount?: number };
        if (active && Number.isFinite(data.viewCount)) setViewCount(data.viewCount ?? 0);
      } catch { /* Viewer counts are best-effort. */ }
    };
    void refreshViewCount();
    const viewCountInterval = isOwner
      ? window.setInterval(() => void refreshViewCount(), 60_000)
      : null;

    return () => {
      active = false;
      if (viewCountInterval) window.clearInterval(viewCountInterval);
    };
  }, [current, isOwner]);

  // Reset progress only when the Spark itself changes, so pausing
  // (hold or open comments) resumes from the remaining progress.
  useEffect(() => {
    elapsedRef.current = 0;
    setProgress(0);
  }, [current?.id]);

  const paused = holding || threadOpen || reportOpen || pickerOpen;

  useEffect(() => {
    if (!current) {
      onClose();
      return;
    }
    if (paused) return;
    const stepMs = 50;
    timerRef.current = setInterval(() => {
      elapsedRef.current += stepMs;
      setProgress(Math.min(100, (elapsedRef.current / SPARK_DURATION_MS) * 100));
      if (elapsedRef.current >= SPARK_DURATION_MS) {
        if (timerRef.current) clearInterval(timerRef.current);
        goNextRef.current();
      }
    }, stepMs);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [current, onClose, paused]);

  // Pause/resume video media together with the progress timer.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (paused) video.pause();
    else void video.play().catch(() => { /* Autoplay may be blocked; progress still advances. */ });
  }, [paused, current?.id]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft") goPrevious();
      if (event.key === "ArrowRight") goNext();
      if (event.key === " " && !event.repeat) {
        event.preventDefault();
        setHolding(true);
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") setHolding(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [goNext, goPrevious, onClose]);

  if (!current) return null;


  // Hold-to-pause (WhatsApp Status / Instagram Stories style): pressing and
  // holding anywhere on the Spark pauses progress and media; releasing
  // resumes. A quick tap still navigates; a hold suppresses the tap click
  // that fires on release. Interactive controls opt out via
  // data-spark-controls so like/comment/close never stick paused.
  const handlePointerDown = (event: React.PointerEvent) => {
    if ((event.target as HTMLElement).closest("[data-spark-controls], textarea, input, a")) return;
    pressStartedAtRef.current = Date.now();
    setHolding(true);
  };
  const endPress = () => {
    if (pressStartedAtRef.current !== null && Date.now() - pressStartedAtRef.current >= HOLD_THRESHOLD_MS) {
      suppressClickUntilRef.current = Date.now() + 350;
    }
    pressStartedAtRef.current = null;
    setHolding(false);
  };
  const tapGuard = (action: () => void) => () => {
    if (Date.now() < suppressClickUntilRef.current) return;
    action();
  };

  const toggleLike = async (requested?: ReactionType) => {
    if (!user) {
      toast({ title: t("ui.signInToLikeSparks", "Sign in to like Sparks"), variant: "destructive" });
      return;
    }
    if (liking) return;
    const prevReaction = viewerReaction;
    const prevCount = likesCount;
    const prevCounts = reactionCounts;
    const next = optimisticReaction(prevReaction, prevCount, requested);
    setViewerReaction(next.reaction);
    setLikesCount(next.count);
    setReactionCounts(optimisticReactionCounts(prevCounts, prevReaction, requested));
    setLiking(true);
    try {
      const response = await apiRequest(
        "POST",
        `/api/posts/${current.id}/like`,
        requested ? { reactionType: requested } : {},
      );
      const result = await response.json() as {
        liked: boolean; likesCount: number; reactionType?: string | null;
        reactionCounts?: Partial<Record<ReactionType, number>>;
      };
      setViewerReaction(isReactionType(result.reactionType) ? result.reactionType : null);
      setLikesCount(result.likesCount);
      if (result.reactionCounts) setReactionCounts(result.reactionCounts);
    } catch (error) {
      setViewerReaction(prevReaction);
      setLikesCount(prevCount);
      setReactionCounts(prevCounts);
      toast({
        title: t("ui.couldNotLikeSpark", "Could not like Spark"),
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setLiking(false);
    }
  };


  const loadComments = async () => {
    setLoadingComments(true);
    setCommentsError(false);
    try {
      const response = await apiRequest("GET", `/api/posts/${current.id}/comments`);
      setComments(await response.json() as SparkComment[]);
    } catch (error) {
      setCommentsError(true);
      toast({
        title: t("ui.couldNotLoadSparkComments", "Could not load Spark comments"),
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoadingComments(false);
    }
  };

  const toggleThread = () => {
    if (threadOpen) {
      setThreadOpen(false);
      return;
    }
    setThreadOpen(true);
    void loadComments();
  };

  const submitComment = async () => {
    if (!user) {
      toast({ title: t("ui.signInToCommentOnSparks", "Sign in to comment on Sparks"), variant: "destructive" });
      return;
    }
    if (!commentText.trim() || submittingComment) return;
    setSubmittingComment(true);
    try {
      await apiRequest("POST", `/api/posts/${current.id}/comments`, {
        content: commentText.trim(),
      });
      setCommentText("");
      await loadComments();
      toast({ title: t("ui.commentPosted_16daf2", "Comment posted") });
    } catch (error) {
      toast({
        title: t("ui.couldNotPostComment", "Could not post comment"),
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmittingComment(false);
    }
  };

  const deleteOwnComment = async (commentId: number) => {
    try {
      const res = await apiFetch(`/api/comments/${commentId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete comment");
      setComments(prev => prev.filter(c => c.id !== commentId));
      toast({ title: t("ui.commentDeleted", "Comment deleted") });
    } catch {
      toast({ title: t("ui.couldNotDeleteComment", "Could not delete comment"), variant: "destructive" });
    }
  };

  const attachments = current.attachments ?? [];
  const primaryAttachment = attachments.find((a) => a.url === current.mediaUrl)
    ?? attachments.find((a) => a.mimeType.startsWith("image/") || a.mimeType.startsWith("video/"));
  const isVideoMedia = Boolean(current.mediaUrl) && (
    primaryAttachment?.mimeType.startsWith("video/")
    || /\.(mp4|webm|mov|m4v|ogv)(\?|$)/i.test(current.mediaUrl ?? "")
  );
  const extraAttachments = attachments.filter((a) => a !== primaryAttachment);
  const palette = !current.mediaUrl ? sparkBackgroundFor(current.sparkBackground) : null;

  const deleteSpark = async () => {
    if (deleting) return;
    if (!window.confirm(t("ui.deleteThisSparkPermanentlyThisCannot", "Delete this Spark permanently? This cannot be undone."))) return;
    setDeleting(true);
    try {
      const response = await apiFetch(`/api/posts/${current.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Could not delete Spark");
      toast({ title: t("ui.sparkDeleted", "Spark deleted") });
      onSparkDeleted?.(current.id);
      onClose();
    } catch {
      toast({ title: t("ui.couldNotDeleteSpark", "Could not delete Spark"), variant: "destructive" });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black"
      style={palette ? { background: palette.background } : undefined}
      data-spark-background={palette?.key ?? "default"}
      role="dialog"
      aria-modal="true"
      aria-label={t("ui.storiesFrom", "Stories from {{v1}}", { v1: group.authorDisplayName })}
      onPointerDown={handlePointerDown}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onPointerLeave={endPress}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="absolute start-3 end-3 top-3 z-10 flex gap-1">
        {group.sparks.map((spark, sparkIndex) => (
          <div key={spark.id} className="h-[2px] flex-1 overflow-hidden rounded-full bg-white/30">
            <div
              className="h-full bg-white transition-all"
              style={{
                width: sparkIndex < index ? "100%" : sparkIndex === index ? `${progress}%` : "0%",
              }}
            />
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={onClose}
        data-spark-controls
        className="absolute end-4 top-8 z-10 text-white"
        aria-label={t("ui.closeStoryViewer", "Close story viewer")}
      >
        <X className="h-6 w-6" />
      </button>

      <div className="absolute start-4 top-8 z-10 flex items-center gap-2 text-white" style={palette ? { color: palette.textColor } : undefined}>
        <Avatar className="h-8 w-8">
          <AvatarImage src={group.authorAvatarUrl || undefined} alt={group.authorDisplayName} />
          <AvatarFallback>{group.authorDisplayName.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div>
          <span className="flex items-center gap-1.5 text-sm font-medium">
            {group.authorDisplayName}
            <AiBadge isAi={resolveIsAi(group)} />
          </span>
          {currentTimestamp && (
            <time className="block text-xs text-white/70" style={palette ? { color: palette.textColor, opacity: 0.75 } : undefined} dateTime={currentTimestamp.dateTime} title={currentTimestamp.title}>
              {currentTimestamp.label}
            </time>
          )}
          {isOwner && (
            <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-white/70" style={palette ? { color: palette.textColor, opacity: 0.75 } : undefined} aria-label={t("ui.viewers", "{{v1}} viewers", { v1: viewCount })}>
              <Eye className="h-3 w-3" /> {viewCount} {t("ui.viewer", "viewer")}{viewCount === 1 ? '' : 's'}
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={tapGuard(goPrevious)}
        className="absolute bottom-0 start-0 top-0 flex w-1/3 items-center justify-start ps-2"
        aria-label={t("ui.previousStory", "Previous story")}
      >
        {(index > 0 || groupIndex > 0) && <ChevronLeft className="h-6 w-6 text-white/50" />}
      </button>
      <button
        type="button"
        onClick={tapGuard(goNext)}
        className="absolute bottom-0 end-0 top-0 flex w-1/3 items-center justify-end pe-2"
        aria-label={t("ui.nextStory", "Next story")}
      >
        <ChevronRight className="h-6 w-6 text-white/50" />
      </button>

      {holding && (
        <span className="absolute start-1/2 top-16 z-10 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-xs text-white" aria-live="polite">
          {t("ui.paused", "Paused")}
        </span>
      )}

      <div className="pointer-events-none w-full max-w-md px-8 text-center">
        {current.mediaUrl && isVideoMedia ? (
          <video
            ref={videoRef}
            src={mediaUrl(current.mediaUrl)}
            className="max-h-[70vh] w-full rounded-lg object-contain"
            autoPlay
            muted
            playsInline
            loop
            aria-label={current.content || t("ui.sparkVideo", "Spark video")}
          />
        ) : current.mediaUrl ? (
          <img
            src={mediaUrl(current.mediaUrl)}
            alt={current.content || t("ui.sparkMedia", "Spark media")}
            className="max-h-[70vh] w-full select-none rounded-lg object-contain"
            draggable={false}
          />
        ) : (
          <p className="text-xl font-medium leading-relaxed text-white" style={palette ? { color: palette.textColor } : undefined}>{current.content}</p>
        )}
        <div data-spark-controls>
          <InlineTranslate entityType="post" entityId={current.id} text={current.content} className={palette ? "mt-3" : "mt-3 [&>p]:text-white"} />
        </div>
        {extraAttachments.length > 0 && (
          <div data-spark-controls className="pointer-events-auto mt-3 flex flex-wrap items-center justify-center gap-2">
            {extraAttachments.map((attachment, i) => attachment.mimeType.startsWith("image/") ? (
              <img key={`${attachment.url}-${i}`} src={mediaUrl(attachment.url)} alt={attachment.filename || t("ui.sparkAttachment", "Spark attachment")} className="h-16 w-16 rounded-lg object-cover" loading="lazy" />
            ) : attachment.mimeType.startsWith("video/") ? (
              <video key={`${attachment.url}-${i}`} src={mediaUrl(attachment.url)} className="h-16 w-24 rounded-lg object-cover" muted playsInline preload="metadata" aria-label={attachment.filename || t("ui.sparkVideoAttachment", "Spark video attachment")} />
            ) : attachment.mimeType.startsWith("audio/") ? (
              <audio key={`${attachment.url}-${i}`} src={mediaUrl(attachment.url)} controls className="h-10 max-w-full" aria-label={attachment.filename || t("ui.sparkAudioAttachment", "Spark audio attachment")} />
            ) : (
              <a key={`${attachment.url}-${i}`} href={mediaUrl(attachment.url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs text-white hover:bg-white/25">
                <FileText className="h-3.5 w-3.5" /> {attachment.filename || t("ui.attachment", "Attachment")}
              </a>
            ))}
          </div>
        )}
      </div>

      <div data-spark-controls className="absolute bottom-6 start-1/2 z-20 flex w-full max-w-full -translate-x-1/2 flex-wrap items-center justify-center gap-2 px-2">
        <span className="relative inline-flex" {...holdPicker.containerHandlers}>
          {pickerOpen && (
            <ReactionPicker
              current={viewerReaction}
              onPick={(type) => { setPickerOpen(false); void toggleLike(type); }}
              onClose={() => setPickerOpen(false)}
            />
          )}
          <Button
            type="button"
            variant="secondary"
            onClick={() => { if (!holdPicker.consumeHoldClick()) void toggleLike(); }}
            {...holdPicker.buttonHandlers}
            disabled={liking}
            aria-pressed={isLiked}
            aria-haspopup="true"
            aria-expanded={pickerOpen}
            aria-label={isLiked ? t("ui.unlikeThisSpark", "Unlike this Spark") : t("ui.likeThisSpark", "Like this Spark")}
            title={t("post.chooseReaction", "Hold or hover for more reactions")}
            className="min-h-11 gap-2 rounded-full bg-white/15 text-white select-none [-webkit-touch-callout:none] hover:bg-white/25"
            data-testid={`spark-like-${current.id}`}
          >
            {viewerReaction && viewerReaction !== "like"
              ? <span aria-hidden="true" className="text-base leading-none">{reactionEmoji(viewerReaction)}</span>
              : <Heart className={`h-4 w-4 ${isLiked ? "fill-current text-rose-400" : ""}`} />}
            {isLiked ? t("post.liked", "Liked") : t("post.like", "Like")}
            {likesCount > 0 && (
              <span>
                {topReactionEmojis(reactionCounts).length > 0 && (
                  <span aria-hidden="true" className="me-0.5 text-[11px] leading-none tracking-[-2px]">{topReactionEmojis(reactionCounts).join("")}</span>
                )}
                {` · ${likesCount}`}
              </span>
            )}
          </Button>
        </span>
        <Button
          type="button"
          variant="secondary"
          onClick={toggleThread}
          aria-expanded={threadOpen}
          className="min-h-11 gap-2 rounded-full bg-white/15 text-white hover:bg-white/25"
          data-testid={`spark-comments-${current.id}`}
        >
          <MessageCircle className="h-4 w-4" />
          {t("dashboard.comments", "Comments")}
        </Button>
        {isOwner ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void deleteSpark()}
            disabled={deleting}
            aria-label={t("ui.deleteThisSpark", "Delete this Spark")}
            className="min-h-11 gap-2 rounded-full bg-white/15 text-white hover:bg-red-500/70"
            data-testid={`spark-delete-${current.id}`}
          >
            <Trash2 className="h-4 w-4" />
            {t("common.delete", "Delete")}
          </Button>
        ) : user ? (
          <ReportDialog
            targetType="post"
            targetId={current.id}
            label={t("profile.report", "Report")}
            open={reportOpen}
            onOpenChange={setReportOpen}
            className="min-h-11 gap-2 rounded-full border-0 bg-white/15 text-white hover:bg-white/25"
          />
        ) : null}
      </div>

      {threadOpen && (
        <section
          className="absolute inset-x-0 bottom-0 z-30 mx-auto flex max-h-[58vh] w-full max-w-md flex-col rounded-t-2xl border border-white/15 bg-background text-foreground shadow-2xl"
          data-spark-controls
          aria-label={t("ui.sparkComments", "Spark comments")}
          onClick={(event) => event.stopPropagation()}
        >
          <header className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="font-semibold">{t("ui.commentsOnThisSpark", "Comments on this Spark")}</h2>
            <button type="button" onClick={() => setThreadOpen(false)} aria-label={t("ui.closeComments", "Close comments")}>
              <X className="h-5 w-5" />
            </button>
          </header>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {loadingComments ? (
              <p className="py-4 text-center text-sm text-muted-foreground">{t("ui.loadingComments", "Loading comments…")}</p>
            ) : commentsError ? (
              <div className="py-4 text-center">
                <p className="text-sm text-destructive">{t("ui.couldNotLoadComments", "Could not load comments.")}</p>
                <Button type="button" variant="ghost" size="sm" onClick={() => void loadComments()}>{t("common.tryAgain", "Try again")}</Button>
              </div>
            ) : comments.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">{t("ui.beTheFirstToComment_9f1daa", "Be the first to comment.")}</p>
            ) : comments.map((comment) => (
              <article key={comment.id} className="flex gap-2.5">
                {comment.author?.username ? <Link href={`/u/${encodeURIComponent(comment.author.username)}`} aria-label={t("ui.viewSProfile", "View {{v1}}'s profile", { v1: comment.author.displayName || comment.author.username })} className="shrink-0">
                  <Avatar className="h-8 w-8">
                    <AvatarImage src={comment.author.avatarUrl || undefined} alt="" />
                    <AvatarFallback>{(comment.author.displayName || comment.author.username || "?").slice(0, 2).toUpperCase()}</AvatarFallback>
                  </Avatar>
                </Link> : <Avatar className="h-8 w-8">
                  <AvatarImage src={comment.author?.avatarUrl || undefined} alt="" />
                  <AvatarFallback>{(comment.author?.displayName || "?").slice(0, 2).toUpperCase()}</AvatarFallback>
                </Avatar>}
                <div className="min-w-0 flex-1 rounded-xl bg-muted/60 px-3 py-2">
                  <span className="flex items-center gap-1.5">{comment.author?.username ? <Link href={`/u/${encodeURIComponent(comment.author.username)}`} className="text-xs font-semibold hover:text-primary hover:underline">{comment.author.displayName || comment.author.username}</Link> : <p className="text-xs font-semibold">{comment.author?.displayName || t("profile.member", "Member")}</p>}<AiBadge isAi={resolveIsAi(comment.author)} /></span>
                  <p className="whitespace-pre-wrap break-words text-sm">{comment.content}</p>
                  <InlineTranslate entityType="comment" entityId={comment.id} text={comment.content} className="mt-1" />
                  {user && comment.author?.id === (user as { id?: number }).id && (
                    <button type="button" onClick={() => void deleteOwnComment(comment.id)} className="mt-1 min-h-8 text-xs font-medium text-destructive hover:underline">
                      {t("ui.deleteMyComment", "Delete my comment")}
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
          <form
            className="flex items-end gap-2 border-t border-border p-3"
            onSubmit={(event) => { event.preventDefault(); void submitComment(); }}
          >
            <textarea
              value={commentText}
              onChange={(event) => setCommentText(event.target.value)}
              placeholder={user ? t("ui.writeAComment", "Write a comment…") : t("ui.signInToComment", "Sign in to comment")}
              maxLength={2000}
              rows={2}
              className="min-h-11 flex-1 resize-none rounded-xl border border-input bg-background px-3 py-2 text-base sm:text-sm"
              aria-label={t("ui.writeACommentOnThisSpark", "Write a comment on this Spark")}
            />
            <Button type="submit" size="icon" disabled={!commentText.trim() || submittingComment} aria-label={t("ui.postComment_5f9440", "Post comment")}>
              <Send className="h-4 w-4" />
            </Button>
          </form>
        </section>
      )}
    </div>
  );
}
