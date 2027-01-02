import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useRoute, Link } from 'wouter';
import { useGetPost, useGetPostComments, useCreateComment } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { AppLayout } from '@/components/layout/AppLayout';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { MentionInput } from '@/components/MentionInput';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Timestamp, formatPostTimestamp } from '@/lib/postTimestamp';
import { Heart, Send, Share2, MessageCircle, ChevronDown, ChevronRight, CornerDownRight, ShieldCheck, Clock, BarChart3, BadgeCheck, Award, BookOpen, Zap, Bookmark, Users, Megaphone, HelpCircle } from 'lucide-react';
import { BoostModal } from '@/components/boost/BoostModal';
import { safeHtml } from '@/lib/sanitize';
import { linkifyHashtags } from '@/lib/hashtags';
import { readingTimeLabel } from '@/lib/readingTime';
import { useToast } from '@/hooks/use-toast';
import { apiUrl, getStoredToken, apiFetch } from '@/lib/api';
import { apiRequest } from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { clsx } from 'clsx';
import { useReadingProgress } from '@/hooks/useReadingProgress';
import { ReadingProgressBar } from '@/components/post/ReadingProgressBar';
import { TableOfContents, buildToc } from '@/components/post/TableOfContents';
import { InlineTranslate, InlineTranslateButton, useInlineTranslation } from '@/components/post/InlineTranslate';
import { ReaderModeToggle } from '@/components/post/ReaderModeToggle';
import { OriginalityPanel } from '@/components/post/OriginalityPanel';
import { ShareSheet } from '@/components/post/ShareSheet';
import { EditHistoryModal } from '@/components/post/EditHistoryModal';
import { useT } from '@/lib/i18n';
import { SeriesNavigation } from '@/components/post/SeriesNavigation';
import { PollBlock, samePollText } from '@/components/post/PollBlock';
import { MoreLikeThis } from '@/components/post/MoreLikeThis';
import { ImageLightbox } from '@/components/post/ImageLightbox';
import { BackButton } from '@/components/ui/BackButton';
import { useRecordRead } from '@/hooks/useReadingStreak';
import { PollComposer, type DraftPoll } from '@/components/post/PollComposer';
import { LiveReadCounter } from '@/components/post/LiveReadCounter';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { useSavePost } from '@/hooks/useSavePost';
import { AttachmentList } from '@/components/post/AttachmentList';
import { ReactionPicker, useHoldToOpenPicker } from '@/components/post/ReactionPicker';
import { isReactionType, optimisticReaction, optimisticReactionCounts, reactionEmoji, topReactionEmojis, type ReactionType } from '@/components/post/reactions';
import { ReportDialog } from '@/components/report/ReportDialog';
import { appendPage } from '@/lib/composerValidation';
import { classifyPostLoadError, humanizeErrorMessage } from '@/lib/apiErrors';
import { Flag } from 'lucide-react';
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

const COMMENTS_PAGE = 20;

// API error bodies can carry raw codes (for example "feature_disabled").
// Anything thrown from here is shown to the user, so humanize it first.
function thrownApiError(data: unknown, fallback: string): Error {
  return new Error(humanizeErrorMessage({ data: data as { error?: string; message?: string } | null }, fallback));
}

function parseAttachments(raw: unknown): Array<{ url: string; mimeType: string; filename?: string; sizeBytes?: number }> {
  if (Array.isArray(raw)) return raw.filter((a: any) => a && typeof a.url === 'string');
  if (typeof raw === 'string' && raw) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((a: any) => a && typeof a.url === 'string') : [];
    } catch { return []; }
  }
  return [];
}

const MAX_DEPTH = 3;

// ── CuratingExperts ───────────────────────────────────────────────────────────

interface CuratorEntry {
  id: number; username: string; displayName: string; avatarUrl?: string | null;
  tier?: string | null; creatorLevel?: string | null; uti?: number | null;
}

function CuratingExperts({ postId }: { postId: number }) {
  const t = useT();
  const [curators, setCurators] = useState<CuratorEntry[]>([]);
  const [total, setTotal]       = useState(0);
  const [loaded, setLoaded]     = useState(false);
  const token = getStoredToken();

  useEffect(() => {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    apiFetch(`/api/posts/${postId}/curators`, { headers })
      .then(r => r.ok ? r.json() : { curators: [], total: 0 })
      .then((d: { curators?: CuratorEntry[]; total?: number }) => {
        setCurators(Array.isArray(d?.curators) ? d.curators : []);
        setTotal(d.total ?? 0);
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, [postId]);

  if (!loaded || curators.length === 0) return null;

  return (
    <div className="mb-10 rounded-2xl border border-primary/15 bg-primary/[0.03] p-5">
      <div className="flex items-center gap-2 mb-4">
        <Award className="w-4 h-4 text-primary" />
        <h3 className="text-sm font-semibold">{t("ui.curatingExperts", "Curating Experts")}</h3>
        <span className="text-xs text-muted-foreground ms-auto">
          {total > curators.length ? t("ui.totalCurationsTopVerifiedShown", "{{v1}} total curations · top verified shown", { v1: total }) : `${total} curation${total !== 1 ? 's' : ''}`}
        </span>
      </div>
      <div className="flex flex-wrap gap-3">
        {curators.map(c => (
          <Link
            key={c.id}
            href={`/u/${encodeURIComponent(c.username)}`}
            className="flex items-center gap-2 rounded-xl bg-card border border-border/60 px-3 py-2 hover:border-primary/40 transition-colors group"
          >
            <Avatar className="h-7 w-7 shrink-0">
              {c.avatarUrl && <AvatarImage src={c.avatarUrl} />}
              <AvatarFallback className="text-[10px]">{(c.displayName || c.username).slice(0, 2)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="text-xs font-semibold leading-none group-hover:text-primary transition-colors">{c.displayName}</p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

type CommentWithReplies = {
  id: number;
  content: string;
  author: { id: number; username: string; displayName: string; avatarUrl?: string | null; trustTier?: string; isAi?: boolean };
  createdAt: string;
  depth?: number;
  likeCount?: number;
  isLiked?: boolean;
  viewerReaction?: string | null;
  reactionCounts?: Partial<Record<ReactionType, number>> | null;
  replyCount?: number;
  parentCommentId?: number | null;
  replies?: CommentWithReplies[];
  trustTier?: string;
  isPinned?: boolean;
  editedAt?: string | null;
};

function CommentNode({
  comment,
  postId,
  depth = 0,
  onReplyPosted,
  targetCommentId,
  targetAncestors,
  commentsEnabled,
  likesEnabled,
  postAuthorId,
}: {
  comment: CommentWithReplies;
  postId: number;
  depth?: number;
  onReplyPosted: () => void;
  targetCommentId: number | null;
  targetAncestors: ReadonlySet<number>;
  commentsEnabled: boolean;
  likesEnabled: boolean;
  postAuthorId?: number;
}) {
  const t = useT();
  const { user } = useAuthStore();
  const { toast } = useToast();
  const token = getStoredToken();
  const [showReplyBox, setShowReplyBox] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [isReplying, setIsReplying] = useState(false);
  const [viewerReaction, setViewerReaction] = useState<ReactionType | null>(
    isReactionType(comment.viewerReaction) ? comment.viewerReaction : comment.isLiked ? 'like' : null,
  );
  const liked = viewerReaction !== null;
  const [isLiking, setIsLiking] = useState(false);
  const [likeCount, setLikeCount] = useState(comment.likeCount ?? 0);
  const [reactionCounts, setReactionCounts] = useState<Partial<Record<ReactionType, number>> | null>(
    comment.reactionCounts ?? null,
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const holdPicker = useHoldToOpenPicker(setPickerOpen);
  const [showReplies, setShowReplies] = useState(targetAncestors.has(comment.id));
  const [replies, setReplies] = useState<CommentWithReplies[]>(
    Array.isArray(comment.replies) ? comment.replies : []
  );
  const [loadingReplies, setLoadingReplies] = useState(false);
  const [repliesLoaded, setRepliesLoaded] = useState(Array.isArray(comment.replies));
  const [content, setContent] = useState(comment.content);
  const [edited, setEdited] = useState(Boolean(comment.editedAt));
  const [pinned, setPinned] = useState(Boolean(comment.isPinned));
  const [gone, setGone] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(comment.content);
  const isOwnComment = Boolean(user && user.id === comment.author.id);
  const isPostAuthor = Boolean(user && postAuthorId != null && user.id === postAuthorId);
  const commentAction = async (path: string, method: string, body?: unknown) => {
    const res = await apiFetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw thrownApiError(data, 'Action failed. Please try again.');
    return data;
  };
  const targetLoadStarted = useRef(false);

  useEffect(() => {
    setViewerReaction(isReactionType(comment.viewerReaction) ? comment.viewerReaction : comment.isLiked ? 'like' : null);
  }, [comment.isLiked, comment.viewerReaction]);
  useEffect(() => setLikeCount(comment.likeCount ?? 0), [comment.likeCount]);
  useEffect(() => setReactionCounts(comment.reactionCounts ?? null), [comment.reactionCounts]);

  const loadReplies = async () => {
    if (repliesLoaded) { setShowReplies(true); return; }
    setLoadingReplies(true);
    try {
      const res = await apiFetch(`/api/comments/${comment.id}/replies`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Could not load replies');
      const data = await res.json();
      setReplies(Array.isArray(data) ? data : []);
      setRepliesLoaded(true);
      setShowReplies(true);
    } catch {
      targetLoadStarted.current = false;
      setShowReplies(false);
      toast({ title: t("ui.failedToLoadReplies", "Failed to load replies"), variant: 'destructive' });
    } finally {
      setLoadingReplies(false);
    }
  };

  useEffect(() => {
    if (targetAncestors.has(comment.id) && !repliesLoaded && !targetLoadStarted.current) {
      targetLoadStarted.current = true;
      void loadReplies();
    }
  }, [comment.id, repliesLoaded, targetAncestors]);

  useEffect(() => {
    if (comment.id !== targetCommentId) return;
    document.getElementById(`comment-${comment.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [comment.id, targetCommentId]);

  const handleLike = async (requested?: ReactionType) => {
    if (!user) {
      toast({ title: t("ui.signInToLikeComments", "Sign in to like comments"), variant: 'destructive' });
      return;
    }
    if (isLiking) return;
    const previousReaction = viewerReaction;
    const previousCount = likeCount;
    const previousCounts = reactionCounts;
    const next = optimisticReaction(previousReaction, previousCount, requested);
    setViewerReaction(next.reaction);
    setLikeCount(next.count);
    setReactionCounts(optimisticReactionCounts(previousCounts, previousReaction, requested));
    setIsLiking(true);
    try {
      const res = await apiFetch(`/api/comments/${comment.id}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(requested ? { reactionType: requested } : {}),
      });
      const data = await res.json().catch(() => null) as {
        liked?: boolean; likeCount?: number; reactionType?: string | null;
        reactionCounts?: Partial<Record<ReactionType, number>>; error?: string;
      } | null;
      if (!res.ok || !data) throw thrownApiError(data, 'Could not update comment like. Please try again.');
      setViewerReaction(isReactionType(data.reactionType) ? data.reactionType : null);
      setLikeCount(Number(data.likeCount ?? next.count));
      if (data.reactionCounts) setReactionCounts(data.reactionCounts);
    } catch (error) {
      setViewerReaction(previousReaction);
      setLikeCount(previousCount);
      setReactionCounts(previousCounts);
      toast({
        title: t("ui.failedToLikeComment", "Failed to like comment"),
        description: humanizeErrorMessage(error),
        variant: 'destructive',
      });
    } finally {
      setIsLiking(false);
    }
  };


  const handleReply = async () => {
    if (!replyText.trim()) return;
    if (!user) { toast({ title: t("ui.signInToReply", "Sign in to reply"), variant: 'destructive' }); return; }
    setIsReplying(true);
    try {
      const res = await apiFetch(`/api/comments/${comment.id}/reply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ content: replyText }),
      });
      const replyData = await res.json().catch(() => null);
      if (!res.ok) throw thrownApiError(replyData, 'Could not post your reply. Please try again.');
      const newReply = replyData;
      setReplies(r => [...r, newReply]);
      setRepliesLoaded(true);
      setShowReplies(true);
      setReplyText('');
      setShowReplyBox(false);
      onReplyPosted();
      toast({ title: t("ui.replyPosted", "Reply posted!") });
    } catch (error) {
      toast({ title: t("ui.failedToPostReply", "Failed to post reply"), description: humanizeErrorMessage(error), variant: 'destructive' });
    } finally {
      setIsReplying(false);
    }
  };

  const indentClass = depth === 0 ? '' : depth === 1 ? 'ms-8' : 'ms-14';
  const hasReplies = (comment.replyCount ?? 0) > 0 || replies.length > 0;
  if (gone) return null;

  return (
    <div id={`comment-${comment.id}`} className={clsx(indentClass, depth > 0 && 'border-s-2 border-border/40 ps-4 mt-3')}>
      <div className="flex gap-3">
        <Link href={`/u/${encodeURIComponent(comment.author.username)}`}>
          <Avatar className="h-8 w-8 shrink-0">
            <AvatarImage src={comment.author.avatarUrl || ''} />
            <AvatarFallback className="text-xs">{(comment.author?.displayName || comment.author?.username || '?').substring(0, 2)}</AvatarFallback>
          </Avatar>
        </Link>
        <div className="flex-1">
          <div className="bg-muted/30 border border-border/30 rounded-2xl rounded-tl-none p-3">
            <div className="flex items-baseline justify-between mb-1">
              <span className="flex items-center gap-1">
                <Link href={`/u/${encodeURIComponent(comment.author.username)}`} className="font-semibold text-xs hover:underline">
                  {comment.author.displayName || comment.author.username}
                </Link>
                <AiBadge isAi={resolveIsAi(comment.author)} />
              </span>
              <Timestamp value={comment.createdAt} className="text-xs text-muted-foreground" />
            </div>
            {pinned && <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-primary">{t("ui.pinnedByPostAuthor", "Pinned by post author")}</p>}
            {editing ? (
              <div>
                <MentionInput value={editText} onChange={setEditText} className="text-sm min-h-[70px]" rows={2} />
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="ghost" className="rounded-xl text-xs" onClick={() => { setEditing(false); setEditText(content); }}>{t("common.cancel", "Cancel")}</Button>
                  <Button size="sm" className="rounded-xl text-xs" disabled={!editText.trim()} onClick={async () => {
                    try {
                      const data = await commentAction(`/api/comments/${comment.id}`, 'PATCH', { content: editText.trim() });
                      setContent(data.content ?? editText.trim()); setEdited(true); setEditing(false);
                      toast({ title: t("ui.commentUpdated", "Comment updated") });
                    } catch (error) { toast({ title: t("ui.couldNotEditComment", "Could not edit comment"), description: humanizeErrorMessage(error), variant: 'destructive' }); }
                  }}>{t("common.save", "Save")}</Button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-sm text-foreground/90 whitespace-pre-wrap">{content}{edited && <span className="ms-1.5 text-[11px] text-muted-foreground">{t("ui.edited", "(edited)")}</span>}</p>
                <InlineTranslate entityType="comment" entityId={comment.id} text={content} className="mt-1" />
              </>
            )}
          </div>

          <div className="flex items-center gap-3 mt-1.5 ms-1">
            {likesEnabled && (
              <span className="relative inline-flex" {...holdPicker.containerHandlers}>
                {pickerOpen && (
                  <ReactionPicker
                    current={viewerReaction}
                    onPick={(type) => { setPickerOpen(false); void handleLike(type); }}
                    onClose={() => setPickerOpen(false)}
                  />
                )}
                <button
                  type="button"
                  onClick={() => { if (!holdPicker.consumeHoldClick()) void handleLike(); }}
                  {...holdPicker.buttonHandlers}
                  disabled={isLiking}
                  aria-label={liked ? t("ui.unlikeComment", "Unlike comment") : t("ui.likeComment", "Like comment")}
                  aria-pressed={liked}
                  aria-haspopup="true"
                  aria-expanded={pickerOpen}
                  title={t('post.chooseReaction', 'Hold or hover for more reactions')}
                  className={clsx(
                    'flex min-h-8 items-center gap-1 text-xs font-medium transition-colors select-none [-webkit-touch-callout:none] disabled:opacity-60',
                    liked ? 'text-rose-500' : 'text-muted-foreground hover:text-rose-500'
                  )}
                >
                  {viewerReaction && viewerReaction !== 'like'
                    ? <span aria-hidden="true" className="text-sm leading-none">{reactionEmoji(viewerReaction)}</span>
                    : <Heart className={clsx('w-3.5 h-3.5', liked && 'fill-current')} />}
                  {likeCount > 0 && (
                    <span>
                      {topReactionEmojis(reactionCounts).length > 0 && (
                        <span aria-hidden="true" className="me-0.5 text-[10px] leading-none tracking-[-2px]">{topReactionEmojis(reactionCounts).join('')}</span>
                      )}
                      {likeCount}
                    </span>
                  )}
                </button>
              </span>
            )}

            {commentsEnabled && depth < MAX_DEPTH && (
              <button
                onClick={() => setShowReplyBox(s => !s)}
                className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary transition-colors"
              >
                <CornerDownRight className="w-3.5 h-3.5" /> {t("post.reply", "Reply")}
              </button>
            )}

            {hasReplies && !showReplies && (
              <button
                onClick={loadReplies}
                disabled={loadingReplies}
                className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary transition-colors"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                {loadingReplies ? t("common.loading", "Loading...") : `${comment.replyCount ?? replies.length} repl${(comment.replyCount ?? replies.length) === 1 ? 'y' : 'ies'}`}
              </button>
            )}

            {user && user.id !== comment.author.id && (
              <ReportDialog targetType="comment" targetId={comment.id} label={t("profile.report", "Report")} className="text-xs" />
            )}

            {isOwnComment && !editing && (
              <button type="button" className="text-xs font-medium text-muted-foreground hover:text-primary" onClick={() => { setEditText(content); setEditing(true); }}>{t("common.edit", "Edit")}</button>
            )}
            {(isOwnComment || isPostAuthor) && (
              <button type="button" className="text-xs font-medium text-muted-foreground hover:text-destructive" onClick={async () => {
                if (!window.confirm(isOwnComment ? 'Delete your comment?' : 'Remove this comment from your post?')) return;
                try { await commentAction(`/api/comments/${comment.id}`, 'DELETE'); setGone(true); toast({ title: t("ui.commentRemoved", "Comment removed") }); }
                catch (error) { toast({ title: t("ui.couldNotRemoveComment", "Could not remove comment"), description: humanizeErrorMessage(error), variant: 'destructive' }); }
              }}>{isOwnComment ? t("common.delete", "Delete") : t("ui.remove", "Remove")}</button>
            )}
            {isPostAuthor && depth === 0 && (
              <button type="button" className="text-xs font-medium text-muted-foreground hover:text-primary" onClick={async () => {
                try {
                  const data = await commentAction(`/api/comments/${comment.id}/pin`, pinned ? 'DELETE' : 'POST');
                  setPinned(Boolean(data.isPinned));
                  toast({ title: data.isPinned ? 'Comment pinned' : 'Comment unpinned' });
                } catch (error) { toast({ title: t("ui.couldNotUpdatePin", "Could not update pin"), description: humanizeErrorMessage(error), variant: 'destructive' }); }
              }}>{pinned ? t("ui.unpin", "Unpin") : t("ui.pin", "Pin")}</button>
            )}

            {showReplies && replies.length > 0 && (
              <button
                onClick={() => setShowReplies(false)}
                className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary transition-colors"
              >
                <ChevronDown className="w-3.5 h-3.5" /> {t("ui.collapse", "Collapse")}
              </button>
            )}
          </div>

          {commentsEnabled && showReplyBox && (
            <div className="mt-2 ms-1">
              <MentionInput
                placeholder={t("ui.replyTo", "Reply to {{v1}}...", { v1: comment.author.displayName })}
                value={replyText}
                onChange={setReplyText}
                className="text-sm min-h-[70px]"
                rows={2}
              />
              <div className="flex gap-2 mt-2">
                <Button size="sm" variant="ghost" onClick={() => { setShowReplyBox(false); setReplyText(''); }} className="rounded-xl text-xs">
                  {t("common.cancel", "Cancel")}
                </Button>
                <Button size="sm" onClick={handleReply} disabled={!replyText.trim() || isReplying} className="rounded-xl text-xs gap-1">
                  <Send className="w-3 h-3" /> {isReplying ? t("ui.posting", "Posting...") : t("post.reply", "Reply")}
                </Button>
              </div>
            </div>
          )}

          {showReplies && replies.map(reply => (
            <CommentNode
              key={reply.id}
              comment={reply}
              postId={postId}
              depth={depth + 1}
              onReplyPosted={onReplyPosted}
              targetCommentId={targetCommentId}
              targetAncestors={targetAncestors}
              commentsEnabled={commentsEnabled}
              likesEnabled={likesEnabled}
              postAuthorId={postAuthorId}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

type GroupContext = {
  id: number; name: string; slug?: string | null;
  privacy?: string; type?: string; isMember?: boolean;
  hasPendingJoinRequest?: boolean; memberRole?: string | null;
};
type GroupPostContext = {
  type?: string;
  authorRole?: string | null;
  question?: { isAnswered: boolean; bestAnswerId: number | null } | null;
  poll?: { options: string[]; endsAt: string | null; allowMultiple: boolean; voteCounts: number[]; myVotes: number[] } | null;
};

function GroupPollDetail({ groupId, postId, poll, canVote }: { groupId: number; postId: number; poll: NonNullable<GroupPostContext['poll']>; canVote: boolean }) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState<number[]>(poll.myVotes ?? []);
  const [voting, setVoting] = useState(false);
  const total = poll.voteCounts.reduce((sum, count) => sum + count, 0);
  const ended = Boolean(poll.endsAt && Date.parse(poll.endsAt) <= Date.now());
  useEffect(() => setChoices(poll.myVotes ?? []), [poll]);
  const vote = async () => {
    if (!canVote || !choices.length || ended) return;
    setVoting(true);
    try {
      const res = await apiFetch(`/api/groups/${groupId}/posts/${postId}/vote`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ optionIndexes: choices }),
      });
      const result = await res.json().catch(() => null);
      if (!res.ok) throw thrownApiError(result, 'Could not save your vote. Please try again.');
      void queryClient.invalidateQueries({ queryKey: [`/api/posts/${postId}`] });
    } catch (error) {
      toast({ title: t("ui.couldNotVote", "Could not vote"), description: humanizeErrorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally { setVoting(false); }
  };
  return <section className="mb-8 space-y-2 rounded-xl border border-border p-4" aria-label={t("ui.groupPoll", "Group poll")}>
    <h2 className="flex items-center gap-2 text-sm font-semibold"><BarChart3 className="h-4 w-4" />{t("ui.groupPoll", "Group poll")}</h2>
    {poll.options.map((option, index) => {
      const count = poll.voteCounts[index] ?? 0;
      const pct = total ? Math.round(count / total * 100) : 0;
      return <button key={`${index}-${option}`} type="button" disabled={!canVote || ended || voting}
        aria-pressed={choices.includes(index)}
        onClick={() => setChoices(current => poll.allowMultiple ? current.includes(index) ? current.filter(c => c !== index) : [...current, index] : [index])}
        className={`relative flex min-h-10 w-full items-center justify-between overflow-hidden rounded-md border px-3 text-start text-sm disabled:cursor-default ${choices.includes(index) ? 'border-primary' : 'border-border'}`}>
        <span className="absolute inset-y-0 start-0 bg-primary/10" style={{ width: `${pct}%` }} />
        <span className="relative min-w-0 truncate">{option}</span>
        <span className="relative shrink-0 text-xs text-muted-foreground">{pct}% · {count}</span>
      </button>;
    })}
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-muted-foreground">{total} {t("ui.votes", "votes")}{ended ? t("ui.pollEnded", "· Poll ended") : ''}{!canVote && !ended ? t("ui.joinTheGroupToVote", "· Join the group to vote") : ''}</span>
      {canVote && !ended && <Button type="button" size="sm" variant="outline" disabled={voting || !choices.length} onClick={() => void vote()}>{voting ? t("settings.trustSaving", "Saving…") : t("ui.vote", "Vote")}</Button>}
    </div>
  </section>;
}

export default function PostDetail() {
  const [, params] = useRoute('/post/:id');
  const postId = Number(params?.id);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const t = useT();
  const [historyOpen, setHistoryOpen] = useState(false);

  const [commentText, setCommentText] = useState('');
  const [readerMode, setReaderMode] = useState(false);
  const [showPollDialog, setShowPollDialog] = useState(false);
  const [pollDraft, setPollDraft] = useState<DraftPoll | null>(null);
  const [showLibraryDialog, setShowLibraryDialog] = useState(false);
  const [showBoostModal, setShowBoostModal] = useState(false);
  const [cwAcknowledged, setCwAcknowledged] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const holdPicker = useHoldToOpenPicker(setPickerOpen);
  const [viewerReaction, setViewerReaction] = useState<ReactionType | null>(null);
  const [reactionCount, setReactionCount] = useState(0);
  const [reactionCounts, setReactionCounts] = useState<Partial<Record<ReactionType, number>> | null>(null);
  const [isReacting, setIsReacting] = useState(false);
  const [reportPostOpen, setReportPostOpen] = useState(false);
  const { user } = useAuthStore();
  const [fetchedGroup, setFetchedGroup] = useState<GroupContext | null>(null);
  const [joiningGroup, setJoiningGroup] = useState(false);

  const { data: post, isLoading: isLoadingPost, isError: postError, isFetching: isFetchingPost, error: postLoadError, refetch: refetchPost } = useGetPost(postId);
  useEffect(() => {
    if (!post) return;
    const raw = post as typeof post & { viewerReaction?: string | null; reactionCounts?: Partial<Record<ReactionType, number>> | null };
    setViewerReaction(isReactionType(raw.viewerReaction) ? raw.viewerReaction : post.isLiked ? 'like' : null);
    setReactionCount(Number(post.likesCount ?? 0));
    setReactionCounts(raw.reactionCounts ?? null);
  }, [post?.id, post?.isLiked, post?.likesCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const translation = useInlineTranslation('post', postId, post?.content ?? '', post?.title);
  const translated = translation.showTranslated ? translation.translatedText : null;
  const interactionPost = post as (typeof post & {
    commentsEnabled?: boolean;
    likesEnabled?: boolean;
    repostsEnabled?: boolean;
    sharingEnabled?: boolean;
  }) | undefined;
  const commentsEnabled = interactionPost?.commentsEnabled !== false;
  const likesEnabled = interactionPost?.likesEnabled !== false;
  const sharingEnabled = interactionPost?.sharingEnabled !== false;
  const postGroup = (post as any)?.group as GroupContext | undefined;
  const groupPost = ((post as any)?.groupPost ?? (post as any)?.groupDetails) as GroupPostContext | undefined;
  const groupId = postGroup?.id ?? (post as any)?.groupId ?? null;
  const groupContext: GroupContext | null = postGroup ?? fetchedGroup;
  const isGroupPost = groupId != null;
  const isGroupMember = Boolean(groupContext?.isMember || groupContext?.memberRole);
  // No Owner label on group posts (Emmanuel): owner/unknown authors get no
  // badge; Admin/Moderator/Member badges remain.
  const authorGroupRoleLabel = ({ admin: 'Admin', moderator: 'Moderator', member: 'Member' } as Record<string, string>)[String(groupPost?.authorRole ?? (post as any)?.authorGroupRole)] ?? null;
  const needsJoinToComment = isGroupPost && Boolean(groupContext) && !isGroupMember;
  const canComment = commentsEnabled && !needsJoinToComment;

  // Older payloads carry only groupId: fetch the group so the breadcrumb
  // and join state are honest instead of a surprise 403 on commenting.
  useEffect(() => {
    if (!groupId || postGroup) { setFetchedGroup(null); return; }
    let active = true;
    void apiFetch(`/api/groups/${groupId}`)
      .then(async res => res.ok ? await res.json().catch(() => null) : null)
      .then(data => { if (active && data?.id) setFetchedGroup(data as GroupContext); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [groupId, postGroup?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const joinGroupFromPost = async () => {
    if (!groupId || joiningGroup) return;
    setJoiningGroup(true);
    try {
      const res = await apiFetch(`/api/groups/${groupId}/join`, { method: 'POST' });
      const result = await res.json().catch(() => null);
      if (!res.ok) throw thrownApiError(result, 'Could not join this group. Please try again.');
      const pending = Boolean(result?.pending || result?.status === 'pending' || result?.hasPendingJoinRequest);
      setFetchedGroup(current => current ? { ...current, isMember: !pending, hasPendingJoinRequest: pending } : current);
      void refetchPost();
      toast({ title: pending ? 'Join request sent' : 'You joined the group', description: pending ? 'A group manager needs to approve you before you can comment.' : undefined });
    } catch (error) {
      toast({ title: t("ui.couldNotJoinGroup", "Could not join group"), description: humanizeErrorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally { setJoiningGroup(false); }
  };
  const progress = useReadingProgress(postId, { enabled: !!post });
  const { isSaved: postIsSaved, saving: savingPost, toggleSave: toggleSavePost } = useSavePost(
    post?.id,
    (post as { isSaved?: boolean } | undefined)?.isSaved,
  );
  useRecordRead(post ? postId : null, !!user && !!post);
  const { data: firstComments, isLoading: isLoadingComments, isError: commentsError, isFetching: isFetchingComments, error: commentsLoadError, refetch: refetchComments } = useGetPostComments(postId);
  const [extraComments, setExtraComments] = useState<CommentWithReplies[]>([]);
  const [commentsPage, setCommentsPage] = useState(1);
  const [commentsHasMore, setCommentsHasMore] = useState(false);
  const [loadingMoreComments, setLoadingMoreComments] = useState(false);
  const [loadMoreCommentsError, setLoadMoreCommentsError] = useState(false);
  useEffect(() => {
    // First page comes from the generated hook (server caps at 50);
    // hasMore is inferred against the total the post itself reports.
    setExtraComments([]);
    setCommentsPage(1);
    const loaded = Array.isArray(firstComments) ? firstComments.length : 0;
    setCommentsHasMore(loaded > 0 && loaded >= COMMENTS_PAGE);
  }, [postId]); // eslint-disable-line react-hooks/exhaustive-deps
  const comments = appendPage(
    (Array.isArray(firstComments) ? firstComments as CommentWithReplies[] : []).slice(0, COMMENTS_PAGE),
    extraComments,
  ).rows;
  const loadMoreComments = async () => {
    if (loadingMoreComments) return;
    const nextPage = commentsPage + 1;
    setLoadingMoreComments(true);
    setLoadMoreCommentsError(false);
    try {
      const token = getStoredToken();
      const res = await apiFetch(`/api/posts/${postId}/comments?page=${nextPage}&limit=${COMMENTS_PAGE}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw thrownApiError(await res.json().catch(() => null), 'Could not load more comments. Please try again.');
      const rows = await res.json();
      const pageRows = Array.isArray(rows) ? rows as CommentWithReplies[] : [];
      setExtraComments(current => appendPage(current, pageRows).rows);
      setCommentsPage(nextPage);
      setCommentsHasMore(res.headers.get('X-Has-More') === 'true' || pageRows.length === COMMENTS_PAGE);
    } catch {
      setLoadMoreCommentsError(true);
    } finally { setLoadingMoreComments(false); }
  };
  const commentTarget = /^#comment-(\d+)$/.exec(window.location.hash);
  const targetCommentId = commentTarget ? Number(commentTarget[1]) : null;
  const targetAncestors = useMemo(() => {
    const allComments = comments;
    const ancestors = new Set<number>();
    let current = allComments.find(comment => comment.id === targetCommentId);
    while (current?.parentCommentId) {
      const parentId = current.parentCommentId;
      ancestors.add(parentId);
      current = allComments.find(comment => comment.id === parentId);
    }
    return ancestors;
  }, [comments, targetCommentId]);

  useEffect(() => {
    const sessionId = new URLSearchParams(window.location.search).get('stripe_session_id');
    if (!sessionId || !user) return;
    const token = getStoredToken();
    void apiFetch(`/api/boost/stripe/session/${encodeURIComponent(sessionId)}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async response => {
        const data = await response.json() as { ok?: boolean; error?: string };
        if (!response.ok || !data.ok) throw thrownApiError(data, 'Payment verification failed. Please try again.');
        queryClient.invalidateQueries({ queryKey: [`/api/posts/${postId}`] });
        toast({ title: t("ui.yourBoostIsLive", "Your boost is live!") });
      })
      .catch(error => toast({ title: humanizeErrorMessage(error, 'Payment verification failed. Please try again.'), variant: 'destructive' }));
    window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
  }, [postId, queryClient, toast, user]);

  const handleReact = async (requested?: ReactionType) => {
    if (!user) {
      toast({ title: t("ui.signInToReactToPosts", "Sign in to react to posts"), variant: 'destructive' });
      return;
    }
    if (isReacting || !post) return;
    const previousReaction = viewerReaction;
    const previousCount = reactionCount;
    const previousCounts = reactionCounts;
    const next = optimisticReaction(previousReaction, previousCount, requested);
    setViewerReaction(next.reaction);
    setReactionCount(next.count);
    setReactionCounts(optimisticReactionCounts(previousCounts, previousReaction, requested));
    setIsReacting(true);
    try {
      const res = await apiFetch(`/api/posts/${post.id}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requested ? { reactionType: requested } : {}),
      });
      const result = await res.json().catch(() => null) as {
        liked?: boolean; likesCount?: number; reactionType?: string | null;
        reactionCounts?: Partial<Record<ReactionType, number>>; error?: string;
      } | null;
      if (!res.ok || !result) throw thrownApiError(result, 'Could not react to this post. Please try again.');
      setViewerReaction(isReactionType(result.reactionType) ? result.reactionType : null);
      setReactionCount(Number(result.likesCount ?? next.count));
      if (result.reactionCounts) setReactionCounts(result.reactionCounts);
      queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
    } catch (error) {
      setViewerReaction(previousReaction);
      setReactionCount(previousCount);
      setReactionCounts(previousCounts);
      toast({
        title: t("ui.couldNotReactToPost", "Could not react to post"),
        description: humanizeErrorMessage(error, 'Please try again.'),
        variant: 'destructive',
      });
    } finally { setIsReacting(false); }
  };

  const { mutate: submitComment, isPending: isCommenting } = useCreateComment({
    mutation: {
      onSuccess: () => {
        setCommentText('');
        queryClient.invalidateQueries({ queryKey: [`/api/posts/${postId}/comments`] });
        queryClient.invalidateQueries({ queryKey: [`/api/posts/${postId}`] });
        toast({ title: t("ui.commentPosted", "Comment posted!") });
      },
      onError: (error) => toast({
        title: t("ui.couldNotPostComment", "Could not post comment"),
        description: humanizeErrorMessage(error, 'Please try again.'),
        variant: 'destructive',
      }),
    }
  });

  const handleReplyPosted = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: [`/api/posts/${postId}`] });
    queryClient.invalidateQueries({ queryKey: [`/api/posts/${postId}/comments`] });
  }, [postId, queryClient]);

  if (shouldShowQueryLoading({ isLoading: isLoadingPost, isFetching: isFetchingPost, hasData: Boolean(post) })) {
    return (
      <AppLayout>
        <div className="max-w-3xl mx-auto py-8 space-y-6">
          <Skeleton className="h-10 w-3/4" />
          <div className="flex gap-4"><Skeleton className="h-12 w-12 rounded-full" /><Skeleton className="h-12 w-48" /></div>
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      </AppLayout>
    );
  }

  if (!post) {
    // Say what actually happened in plain words, never a status or code.
    // The API answers 404 for deleted and private posts alike, so the
    // not-found copy covers both instead of claiming one of them.
    const validPostId = Number.isInteger(postId) && postId > 0;
    const loadIssue = postError || !validPostId
      ? classifyPostLoadError(postLoadError, postId)
      : { kind: 'unknown' as const, canRetry: true };
    const issueCopy: Record<typeof loadIssue.kind, { title: string; body: string }> = {
      'invalid-link': {
        title: t("ui.postLinkIncompleteTitle", "This link does not point to a post"),
        body: t("ui.postLinkIncompleteBody", "The post address looks incomplete. Check the link, or go back and open the post again."),
      },
      'not-found': {
        title: t("ui.postUnavailableTitle", "This post is not available"),
        body: t("ui.postUnavailableBody", "It may have been deleted, or it may be private and only visible to some people."),
      },
      private: {
        title: t("ui.postPrivateTitle", "This post is private"),
        body: t("ui.postPrivateBody", "You do not have access to this post. If someone shared it with you, ask them to check who can see it."),
      },
      'sign-in': {
        title: t("ui.postSignInTitle", "Sign in to see this post"),
        body: t("ui.postSignInBody", "This post is only visible to signed in members."),
      },
      'rate-limited': {
        title: t("ui.postRateLimitedTitle", "Too many requests"),
        body: t("ui.postRateLimitedBody", "Please wait a moment, then try again."),
      },
      network: {
        title: t("ui.postNetworkTitle", "Could not reach QuillHive"),
        body: t("ui.postNetworkBody", "Check your connection, then try again. The post may still be there."),
      },
      server: {
        title: t("ui.postServerTitle", "QuillHive had a problem loading this post"),
        body: t("ui.postServerBody", "This is on our side, not yours. Please try again in a moment."),
      },
      unknown: {
        title: t("ui.thisPostCouldNotBeLoaded", "This post could not be loaded. It may still exist."),
        body: t("ui.postUnknownBody", "Please try again, or go back and open the post again."),
      },
    };
    const issue = issueCopy[loadIssue.kind];
    return (
      <AppLayout>
        <div className="mx-auto max-w-md px-4 py-20 text-center" role="alert">
          <h1 className="text-lg font-semibold">{issue.title}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{issue.body}</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 [&>button]:mb-0">
            <BackButton />
            {loadIssue.kind === 'sign-in' && (
              <Button asChild size="sm" className="rounded-lg"><Link href="/login">{t("ui.signIn", "Sign in")}</Link></Button>
            )}
            {loadIssue.kind !== 'invalid-link' && (
              <Button
                variant={loadIssue.canRetry ? 'default' : 'outline'}
                size="sm"
                className="rounded-lg"
                onClick={() => void refetchPost()}
              >
                {t("common.retry", "Retry")}
              </Button>
            )}
          </div>
        </div>
      </AppLayout>
    );
  }

  const isOwner = user?.id === post.author.id;
  const isPollPost = Boolean((post as typeof post & { hasPoll?: boolean }).hasPoll);
  const duplicatePollCopy = isPollPost && samePollText(post.title ?? '', post.content ?? '');
  const { html: contentHtml, headings } = buildToc(post.content || '');
  const displayHtml = linkifyHashtags(
    translated
      ? safeHtml(`<p>${translated.replace(/\n+/g, '</p><p>')}</p>`)
      : safeHtml(contentHtml),
  );

  const widthClass = readerMode ? 'max-w-2xl' : 'max-w-3xl';
  const fontClass = readerMode ? 'prose-lg' : 'sm:prose-lg'; // base prose = 16px on mobile
  const postType = String(post.type);
  const postTypeLabel = postType === 'spark' || postType === 'note'
    ? null
    : ({ artwork: 'Motion', blog: 'Article', article: 'Article', story: 'Story', poem: 'Story', novel: 'Story' } as Record<string, string>)[postType] ?? postType;

  async function createPoll() {
    if (!pollDraft || !pollDraft.question.trim()) return;
    const cleanOptions = pollDraft.options.map((o) => o.trim()).filter(Boolean);
    if (cleanOptions.length < 2) {
      toast({ title: t("ui.addAtLeast2Options", "Add at least 2 options"), variant: 'destructive' });
      return;
    }
    try {
      await apiRequest('POST', '/api/polls', {
        postId,
        question: pollDraft.question.trim(),
        options: cleanOptions,
        allowMultiple: pollDraft.allowMultiple,
      });
      toast({ title: t("ui.pollAdded", "Poll added") });
      setShowPollDialog(false);
      setPollDraft(null);
      queryClient.invalidateQueries({ queryKey: ['/api/polls/post', postId] });
    } catch (err: any) {
      const msg = err?.status === 409 ? 'This post already has a poll' : humanizeErrorMessage(err, 'Could not create poll. Please try again.');
      toast({ title: msg, variant: 'destructive' });
    }
  }

  return (
    <AppLayout>
      <ReadingProgressBar percent={progress} />
      <div className={`${widthClass} mx-auto px-4 md:px-0 pb-20 pt-4 transition-all`}>
        <BackButton />

        {isGroupPost && groupContext && (
          <nav aria-label={t("nav.group", "Group")} className="mb-5 flex flex-wrap items-center gap-2 text-sm">
            <Link href="/groups" className="text-muted-foreground hover:text-foreground hover:underline">{t("nav.groups", "Groups")}</Link>
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <Link href={`/g/${groupContext.slug || groupContext.id}`} className="inline-flex min-w-0 items-center gap-1.5 font-semibold hover:text-primary hover:underline">
              <Users className="h-4 w-4 shrink-0" /><span className="truncate">{groupContext.name}</span>
            </Link>
            {groupPost?.type === 'announcement' && <Badge className="gap-1 border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300"><Megaphone className="h-3 w-3" />{t("groups.announcement", "Announcement")}</Badge>}
            {groupPost?.type === 'question' && <Badge variant="outline" className="gap-1 text-[11px]"><HelpCircle className="h-3 w-3" />{t("groups.question", "Question")}{groupPost.question?.isAnswered ? t("ui.answered", "· Answered") : t("ui.open", "· Open")}</Badge>}
            {groupPost?.type === 'poll' && <Badge variant="outline" className="gap-1 text-[11px]"><BarChart3 className="h-3 w-3" />{t("create.poll", "Poll")}</Badge>}
            {isGroupMember && <Badge variant="secondary" className="text-[11px]">{t("groups.joined", "Joined")}</Badge>}
          </nav>
        )}
        {needsJoinToComment && groupContext && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/5 px-4 py-3">
            <p className="min-w-0 text-sm">
              <span className="font-semibold">{t("ui.thisPostIsIn", "This post is in")} {groupContext.name}.</span>{' '}
              <span className="text-muted-foreground">{groupContext.privacy === 'private' || groupContext.type === 'secret'
                ? t("ui.thisGroupIsPrivateMembersOnly", "This group is private, members only. You need an invite to join.")
                : groupContext.privacy === 'public'
                  ? t("ui.anyoneCanReadButJoiningNeeds", "Anyone can read, but joining needs approval before you can comment.")
                  : t("ui.joinTheGroupToCommentAnd", "Join the group to comment and take part.")}</span>
            </p>
            {groupContext.hasPendingJoinRequest
              ? <Button size="sm" variant="outline" disabled>{t("groups.requestPending", "Request pending")}</Button>
              : groupContext.privacy === 'private' || groupContext.type === 'secret'
                ? <Badge variant="outline">{t("groups.inviteOnly", "Invite-only")}</Badge>
                : !user
                  ? <Button asChild size="sm"><Link href="/login">{t("ui.signInToJoin", "Sign in to join")}</Link></Button>
                  : <Button size="sm" disabled={joiningGroup} onClick={() => void joinGroupFromPost()}>{joiningGroup ? t("ui.joining", "Joining…") : groupContext.privacy === 'public' ? t("groups.requestToJoin", "Request to join") : t("groups.join", "Join group")}</Button>}
          </div>
        )}

        {/* Post Header */}
        <div className="mb-5">
          {postTypeLabel && (
            <Badge variant="outline" className="mb-3 gap-1.5 border-primary/25 bg-primary/[0.05] capitalize text-primary"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
              {postTypeLabel}
            </Badge>
          )}
          {post.title && <h1 className="mb-4 font-serif text-[26px] font-bold leading-[1.15] tracking-tight text-foreground md:text-[34px]">{translation.showTranslated && translation.translatedTitle ? translation.translatedTitle : post.title}</h1>}

          <div data-testid="post-author-row" className="flex min-w-0 items-center gap-3">
            <Link href={`/u/${encodeURIComponent(post.author.username)}`} className="flex min-w-0 flex-1 items-center gap-3 group">
              <Avatar className="h-10 w-10 shrink-0 ring-2 ring-primary/15 ring-offset-1 ring-offset-background transition-colors group-hover:ring-primary/40">
                <AvatarImage src={post.author.avatarUrl || ''} />
                <AvatarFallback>{post.author.displayName.substring(0, 2)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <h3 className="flex flex-wrap items-center gap-1 text-[15px] font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
                  <span className="min-w-0 break-words">{post.author.displayName}</span>
                  <AiBadge isAi={resolveIsAi(post, post.author)} />
                  {isGroupPost && authorGroupRoleLabel && (
                    <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                      {authorGroupRoleLabel}
                    </Badge>
                  )}
                  {(post as any).authorIsOfficial && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-flex items-center">
                          <BadgeCheck className="w-4 h-4 text-blue-500" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">{t("post.officialAccount", "Official QuillHive Account")}</TooltipContent>
                    </Tooltip>
                  )}
                </h3>
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                  <span className="font-medium">@{post.author.username}</span>
                  <span aria-hidden="true" className="text-accent">·</span>
                  <Timestamp value={post.createdAt} mode="date" />
                  {(post.updatedAt && post.updatedAt !== post.createdAt) || (post as { isEdited?: boolean }).isEdited ? (
                    <button
                      type="button"
                      onClick={() => setHistoryOpen(true)}
                      className="inline-flex items-center whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors"
                      title={t("ui.edited_be05cd", "Edited {{v1}}", { v1: formatPostTimestamp(post.updatedAt || post.createdAt)?.title ?? '' })}
                      data-testid="button-edit-history"
                    >
                      · {t('post.edited')}
                    </button>
                  ) : null}
                  {readingTimeLabel(post.content) && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      · <Clock className="w-3 h-3" /> {readingTimeLabel(post.content)}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    · <LiveReadCounter postId={post.id} initialViews={(post as { viewCount?: number }).viewCount} />
                  </span>
                </p>
              </div>
            </Link>
            {user && !isOwner && (
              <Button asChild size="sm" variant="outline" className="min-h-9 shrink-0 rounded-full border-primary/30 px-3 text-xs font-semibold text-primary hover:bg-primary/10">
                <Link href={`/messages?userId=${post.author.id}&contextType=post&contextId=${post.id}`} aria-label={t("ui.messageAboutThisPost", "Message about this post")}>
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden min-[420px]:inline">{t("ui.messageAboutThisPost", "Message about this post")}</span>
                </Link>
              </Button>
            )}
          </div>

          <div data-testid="post-action-row" className="mt-3 flex flex-wrap items-center gap-0.5 border-y border-border/60 py-1">
              {likesEnabled && (
                <div className="relative" {...holdPicker.containerHandlers}>
                  {pickerOpen && (
                    <ReactionPicker
                      current={viewerReaction}
                      onPick={(type) => { setPickerOpen(false); void handleReact(type); }}
                      onClose={() => setPickerOpen(false)}
                    />
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isReacting}
                    aria-pressed={viewerReaction !== null}
                    aria-haspopup="true"
                    aria-expanded={pickerOpen}
                    aria-label={viewerReaction ? t("ui.changeYourReaction", "Change your reaction") : t("ui.reactToThisPost", "React to this post")}
                    title={t("ui.reactRightClickOrLongPress", "React, right-click or long-press for more reactions")}
                    onClick={() => { if (!holdPicker.consumeHoldClick()) void handleReact(); }}
                    {...holdPicker.buttonHandlers}
                    className={`min-h-11 min-w-11 [&_svg]:size-[17px] ${viewerReaction ? 'text-rose-500 hover:text-rose-600' : 'text-muted-foreground'}`}
                  >
                    {viewerReaction && viewerReaction !== 'like'
                      ? <span aria-hidden="true" className="text-base leading-none">{reactionEmoji(viewerReaction)}</span>
                      : <Heart className={`h-[17px] w-[17px] ${viewerReaction ? 'fill-current' : ''}`} strokeWidth={1.75} />}
                    {reactionCount > 0 && (
                      <span className="ms-1.5 text-[13px] tabular-nums">
                        {topReactionEmojis(reactionCounts).join('')} {reactionCount}
                      </span>
                    )}
                  </Button>
                </div>
              )}
              <a
                href="#comments"
                data-testid="button-jump-to-comments"
                aria-label={t("post.comments", "Comments")}
                title={t("post.comments", "Comments")}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-[17px]"
              >
                <MessageCircle className="h-[17px] w-[17px]" strokeWidth={1.75} />
                {post.commentsCount > 0 && <span className="text-[13px] tabular-nums">{post.commentsCount}</span>}
              </a>
              {sharingEnabled && <ShareSheet
                postId={post.id}
                title={post.title || undefined}
                trigger={
                  <Button size="icon" variant="ghost" className="min-h-11 min-w-11 text-muted-foreground hover:text-foreground [&_svg]:size-[17px]" data-testid="button-open-share-sheet">
                    <Share2 className="h-[17px] w-[17px]" strokeWidth={1.75} />
                  </Button>
                }
              />}
              <Button
                size="icon"
                variant="ghost"
                disabled={savingPost}
                aria-pressed={postIsSaved}
                aria-label={postIsSaved ? t('post.removeBookmark', 'Remove bookmark') : t('post.bookmark', 'Bookmark this post')}
                title={postIsSaved ? t('post.removeBookmark', 'Remove bookmark') : t('post.bookmark', 'Bookmark this post')}
                data-testid="button-bookmark-post"
                onClick={() => {
                  if (!user) { toast({ title: t('post.signInToSave', 'Sign in to save posts'), variant: 'destructive' }); return; }
                  void toggleSavePost();
                }}
                className={`min-h-11 min-w-11 [&_svg]:size-[17px] ${postIsSaved ? 'text-primary hover:text-primary/80' : 'text-muted-foreground hover:text-foreground'}`}
              >
                <Bookmark className={`h-[17px] w-[17px] ${postIsSaved ? 'fill-current' : ''}`} strokeWidth={1.75} />
              </Button>
              {user && !isOwner && (
                <Button size="icon" variant="ghost" className="min-h-11 min-w-11 text-muted-foreground hover:text-destructive [&_svg]:size-[17px]"
                  aria-label={t("ui.reportThisPost", "Report this post")} title={t("ui.reportThisPost", "Report this post")} onClick={() => setReportPostOpen(true)}>
                  <Flag className="h-[17px] w-[17px]" strokeWidth={1.75} />
                </Button>
              )}
              <ReaderModeToggle active={readerMode} onToggle={() => setReaderMode((v) => !v)} />
              <InlineTranslateButton translation={translation} />
              {isOwner && (
                <>
                  {isPollPost ? (
                    <Link href={`/write?edit=${post.id}`} className="inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
                      <BarChart3 className="w-4 h-4" /> {t("ui.editPoll", "Edit poll")}
                    </Link>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowPollDialog(true)}
                      className="text-muted-foreground"
                      title={t("ui.addAPoll", "Add a poll")}
                    >
                      <BarChart3 className="w-4 h-4" />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowBoostModal(true)}
                    className="text-amber-400 hover:text-amber-300 hover:bg-amber-500/10"
                    title={t("boost.title", "Boost this post")}
                  >
                    <Zap className="w-4 h-4" />
                  </Button>
                </>
              )}
              {user && isOwner && post.isPublished && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="min-h-11 min-w-11 text-muted-foreground hover:text-amber-500 [&_svg]:size-[17px]"
                      onClick={() => setShowLibraryDialog(true)}
                      title={t("library.contribute", "Add to Library")}
                    >
                      <BookOpen className="h-[17px] w-[17px]" strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t("library.contribute", "Add to Library")}</TooltipContent>
                </Tooltip>
              )}
          </div>
        </div>

        {isOwner && <OriginalityPanel postId={post.id} />}

        {/* Content + TOC layout */}
        <div className={readerMode ? '' : 'xl:grid xl:grid-cols-[1fr_220px] xl:gap-10'}>
          <div>
            {post.imageUrl && (
              <div className="mb-6 overflow-hidden rounded-xl border border-border/60">
                <ImageLightbox
                  src={post.imageUrl}
                  alt={post.title || t("write.typeArtwork", "Artwork")}
                  className="bg-muted/50"
                  imageClassName="w-full h-auto max-h-[70vh] object-contain"
                />
              </div>
            )}

            {duplicatePollCopy ? null : (post as any).contentWarning && !cwAcknowledged ? (
              <div className="mb-8 rounded-2xl border border-amber-500/40 bg-amber-500/5 p-6 text-center">
                <div className="text-amber-600 dark:text-amber-400 font-semibold mb-2">{t("ui.contentWarning", "Content warning")}</div>
                <p className="text-sm text-foreground/80 mb-4">{(post as any).contentWarning}</p>
                <button
                  type="button"
                  onClick={() => setCwAcknowledged(true)}
                  data-testid="cw-acknowledge"
                  className="px-4 py-2 rounded-md border border-border bg-background hover:bg-muted text-sm font-medium"
                >
                  {t("ui.showContent", "Show content")}
                </button>
              </div>
            ) : (
              <div
                className={`prose ${fontClass} dark:prose-invert prose-p:leading-relaxed prose-headings:font-serif max-w-none mb-8 text-foreground/90 scroll-smooth`}
                dangerouslySetInnerHTML={{ __html: displayHtml }}
              />
            )}
            {translated && (
              <p className="text-xs text-muted-foreground italic mb-8">
                {t('post.machineTranslatedNote', 'Machine-translated. Use "Show original" to restore the original.')}
              </p>
            )}

            {parseAttachments((post as any).attachments).length > 0 && (
              <div className="mb-8">
                <AttachmentList attachments={parseAttachments((post as any).attachments)} />
              </div>
            )}
            {groupPost?.type === 'poll' && groupPost.poll && groupId != null
              ? <GroupPollDetail groupId={groupId} postId={post.id} poll={groupPost.poll} canVote={Boolean(user) && isGroupMember} />
              : <PollBlock postId={post.id} postTitle={post.title} postContent={post.content} />}
            <SeriesNavigation postId={post.id} />
            <MoreLikeThis postId={post.id} />
          </div>

          {!readerMode && headings.length >= 2 && (
            <aside className="xl:block">
              <TableOfContents headings={headings} />
            </aside>
          )}
        </div>

        {/* Tags */}
        {post.tags && post.tags.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-12 pb-8 border-b border-border/50">
            {post.tags.map(tag => (
              <Link key={tag} href={`/topics/${tag}`} className="bg-muted px-3 py-1 rounded-full text-sm text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors">
                #{tag}
              </Link>
            ))}
          </div>
        )}

        {/* Curating Experts */}
        {((post.type as string) === 'article' || (post.type as string) === 'blog') && (
          <CuratingExperts postId={post.id} />
        )}

        {/* Comments Section */}
        <section className="mt-12" id="comments">
          <h3 className="text-2xl font-serif font-bold flex items-center gap-2 mb-8">
            <MessageCircle className="w-6 h-6 text-primary" />
            {t("ui.comments", "Comments (")}{post.commentsCount})
          </h3>

          {commentsEnabled && needsJoinToComment && groupContext && (
            <div className="mb-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("groups.joinShort", "Join")} {groupContext.name} {t("ui.toCommentOnThisPost", "to comment on this post.")}</span>
              {groupContext.hasPendingJoinRequest
                ? <Button size="sm" variant="outline" disabled>{t("groups.requestPending", "Request pending")}</Button>
                : groupContext.privacy === 'private' || groupContext.type === 'secret'
                  ? <Badge variant="outline">{t("groups.inviteOnly", "Invite-only")}</Badge>
                  : !user
                    ? <Button asChild size="sm" className="rounded-lg"><Link href="/login">{t("ui.signInToJoin", "Sign in to join")}</Link></Button>
                    : <Button size="sm" className="rounded-lg" disabled={joiningGroup} onClick={() => void joinGroupFromPost()}>{joiningGroup ? t("ui.joining", "Joining…") : groupContext.privacy === 'public' ? t("groups.requestToJoin", "Request to join") : t("ui.joinToComment", "Join to comment")}</Button>}
            </div>
          )}
          {commentsEnabled && !needsJoinToComment && !user && (
            <div className="mb-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("ui.signInToJoinTheConversation", "Sign in to join the conversation.")}</span>
              <Button asChild size="sm" className="rounded-lg"><Link href="/login">{t("auth.signIn", "Sign in")}</Link></Button>
            </div>
          )}
          {canComment && user && <div className="bg-card border border-border/50 rounded-2xl p-4 mb-10 shadow-sm focus-within:border-primary/50 focus-within:shadow-md transition-all">
            <MentionInput
              placeholder={t("ui.shareYourThoughtsOnThisPiece", "Share your thoughts on this piece... (@mention someone)")}
              className="min-h-[100px] border-0 focus-visible:ring-0 bg-transparent p-2 text-base"
              value={commentText}
              onChange={setCommentText}
              rows={4}
            />
            <div className="flex justify-end mt-2 pt-2 border-t border-border/40">
              <Button
                onClick={() => submitComment({ id: post.id, data: { content: commentText } })}
                disabled={!user || !commentText.trim() || isCommenting}
                className="rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                <Send className="w-4 h-4 me-2" /> {t("ui.postComment", "Post Comment")}
              </Button>
            </div>
          </div>}

          <div className="space-y-6">
            {shouldShowQueryLoading({ isLoading: isLoadingComments, isFetching: isFetchingComments, hasData: comments.length > 0 }) ? (
              <Skeleton className="h-24 w-full rounded-2xl" />
            ) : shouldShowQueryError({ isError: commentsError, isFetching: isFetchingComments, isLoading: isLoadingComments, hasData: comments.length > 0 }) ? (
              <div className="py-10 text-center" role="alert">
                <p className="text-muted-foreground">{t("ui.commentsCouldNotBeLoaded", "Comments could not be loaded.")}</p>
                <p className="mt-1 text-sm text-muted-foreground">{humanizeErrorMessage(commentsLoadError, t("ui.commentsLoadRetryHint", "Check your connection, then try again."))}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => void refetchComments()}>{t("common.retry", "Retry")}</Button>
              </div>
            ) : comments.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">{t("ui.beTheFirstToComment", "Be the first to comment!")}</p>
            ) : (
              comments.map(comment => (
                <CommentNode
                  key={comment.id}
                  comment={comment}
                  postId={postId}
                  depth={0}
                  onReplyPosted={handleReplyPosted}
                  targetCommentId={targetCommentId}
                  targetAncestors={targetAncestors}
                  commentsEnabled={canComment}
                  likesEnabled={likesEnabled}
                  postAuthorId={post.author.id}
                />
              ))
            )}
          </div>
          {commentsHasMore && comments.length > 0 && (
            <div className="mt-8 text-center">
              <Button variant="outline" size="sm" className="rounded-lg" disabled={loadingMoreComments}
                onClick={() => void loadMoreComments()}>
                {loadingMoreComments ? t("settings.loading", "Loading…") : t("ui.loadMoreComments", "Load more comments")}
              </Button>
              {loadMoreCommentsError && (
                <p className="mt-2 text-xs text-destructive" role="alert">{t("ui.thatPageFailedToLoadTry", "That page failed to load, try again.")}</p>
              )}
            </div>
          )}
        </section>

      </div>

      <Dialog open={showPollDialog} onOpenChange={(o) => { setShowPollDialog(o); if (!o) setPollDraft(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-serif">{t("ui.addAPollToThisPost", "Add a poll to this post")}</DialogTitle>
          </DialogHeader>
          <PollComposer value={pollDraft} onChange={setPollDraft} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setShowPollDialog(false); setPollDraft(null); }}>{t("common.cancel", "Cancel")}</Button>
            <Button onClick={createPoll} disabled={!pollDraft || !pollDraft.question.trim()}>{t("ui.savePoll", "Save poll")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EditHistoryModal postId={post.id} open={historyOpen} onOpenChange={setHistoryOpen} />
      {user && !isOwner && (
        <ReportDialog targetType="post" targetId={post.id} hideTrigger open={reportPostOpen} onOpenChange={setReportPostOpen} />
      )}
      {showBoostModal && (
        <BoostModal
          postId={post.id}
          postTitle={post.title ?? t("ui.post2", "Post #{{v1}}", { v1: post.id })}
          onClose={() => setShowBoostModal(false)}
        />
      )}

      <Dialog open={showLibraryDialog} onOpenChange={setShowLibraryDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-serif flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-amber-500" />
              {t("library.contribute", "Add to Library")}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("ui.contributeThisPostAsALibrary", "Contribute this post as a Library entry - a free, SEO-indexed knowledge resource open to the world.")}
          </p>
          <div className="flex gap-2 justify-end pt-2">
            <Button variant="ghost" onClick={() => setShowLibraryDialog(false)}>{t("common.cancel", "Cancel")}</Button>
            <Button
              onClick={() => {
                setShowLibraryDialog(false);
                window.location.href = `/library/new?postId=${post.id}`;
              }}
            >
              {t("ui.continueToLibraryForm", "Continue to Library Form")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}
