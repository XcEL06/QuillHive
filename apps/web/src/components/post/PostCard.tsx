import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Heart, MessageCircle, Share2, Bookmark, Copy, Check, Repeat2, ShieldCheck, AlertTriangle, HelpCircle, Code2, Clock, Zap, History, Pin, Rocket, Loader2, TrendingUp, BadgeCheck, Eye, Megaphone, Star, Lightbulb, Trophy, Sparkles, Bell, Users, ExternalLink, Quote as QuoteIcon } from 'lucide-react';
import { EditHistoryModal } from './EditHistoryModal';
import type { TrustTier } from './TrustIndicator';
import { AttachmentList } from './AttachmentList';
import { readingTimeLabel } from '@/lib/readingTime';
import { useDeletePost, useGetGroup, type Post } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/auth';
import { apiFetch, apiUrl, mediaUrl, copyTextToClipboard, getPostShareUrl } from '@/lib/api';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { motion, AnimatePresence } from 'framer-motion';
import { useToast } from '@/hooks/use-toast';
import { clsx } from 'clsx';
import { safeHtml } from '@/lib/sanitize';
import { linkifyHashtags } from '@/lib/hashtags';
import { getStoredToken } from '@/lib/api';
import { useI18n, useT } from '@/lib/i18n';
import { PollBlock, samePollText } from '@/components/post/PollBlock';
import { PostOptionsMenu, type PostOptionAction, type PostOptionPost, type PostOptionsMenuProps } from './PostOptionsMenu';
import { ReportDialog } from '@/components/report/ReportDialog';
import { ImageLightbox } from './ImageLightbox';
import { formatPostTimestamp } from '@/lib/postTimestamp';
import { InlineTranslateButton, useInlineTranslation } from './InlineTranslate';
import { ReactionPicker } from './ReactionPicker';
import { isReactionType, optimisticReaction, reactionEmoji, topReactionEmojis, REACTIONS, type ReactionType } from './reactions';

type CtaButton = { label: string; url: string; style: 'primary' | 'secondary' | 'outline' };

type EnrichedPost = Post & {
  repostsCount?: number;
  isReposted?: boolean;
  viewerReaction?: string | null;
  reactionCounts?: Partial<Record<ReactionType, number>> | null;
  repostedBy?: { id: number; username: string; displayName: string; avatarUrl?: string | null };
  isSaved?: boolean;
  authorTrustTier?: string;
  authorIsOfficial?: boolean;
  authorIsSuperUser?: boolean;
  authorCreatorLevel?: string | null;
  authorStreakDays?: number;
  hasPoll?: boolean;
  reason?: string;
  reasonDetails?: string;
  editedCount?: number;
  isEdited?: boolean;
  trustScore?: { cis: number; retention: number; tier: TrustTier } | null;
  groupId?: number | null;
  isArchived?: boolean;
  archiveType?: string;
  authorGroupRole?: 'owner' | 'admin' | 'moderator' | 'member' | null;
  titleA?: string | null;
  titleB?: string | null;
  abSelectedTitle?: 'a' | 'b' | null;
  abLockedAt?: string | null;
  isSponsored?: boolean;
  sponsorName?: string | null;
  sponsorLogoUrl?: string | null;
  sponsorUrl?: string | null;
  isBoosted?: boolean;
  boostPlan?: string | null;
  boostEndsAt?: string | Date | null;
  boostReachMultiplier?: number;
  boostPlacementPriority?: number;
  isTrending?: boolean;
  viewsCount?: number;
  // Official QuillHive System Posts
  isOfficialPost?: boolean;
  commentsEnabled?: boolean;
  likesEnabled?: boolean;
  repostsEnabled?: boolean;
  sharingEnabled?: boolean;
  postCategory?: string | null;
  officialPostPriority?: number;
  ctaButtons?: CtaButton[] | null;
  challengeHashtag?: string | null;
  challengeEndsAt?: string | Date | null;
  challengeRewardText?: string | null;
  featuredCreatorId?: number | null;
  authorHireEnabled?: boolean;
  quotedPost?: {
    id: number;
    content: string;
    excerpt?: string | null;
    title?: string | null;
    imageUrl?: string | null;
    author?: { displayName: string; username: string; avatarUrl?: string | null } | null;
  } | null;
};

function renderHashtags(content: string) {
  return content.split(/(#\w+)/g).map((part, index) => (
    part.startsWith('#') ? (
      <Link
        key={index}
        href={`/topics/${encodeURIComponent(part.slice(1).toLowerCase())}`}
        onClick={(event) => event.stopPropagation()}
        className="text-primary hover:underline"
      >
        {part}
      </Link>
    ) : part
  ));
}

function OfficialBadge({ isOfficial }: { isOfficial?: boolean }) {
  const t = useT();
  if (!isOfficial) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center ml-1">
          <BadgeCheck className="w-3.5 h-3.5 text-blue-500" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">{t('post.officialAccount', 'Official QuillHive Account')}</TooltipContent>
    </Tooltip>
  );
}

function GroupPostAttribution({ groupId }: { groupId: number }) {
  const { data: group } = useGetGroup(groupId);
  if (!group) return null;

  return (
    <div className="mb-2 flex items-center gap-2 text-sm">
      <Link href={`/g/${groupId}`} className="flex min-w-0 items-center gap-2 hover:text-primary">
        <Avatar className="h-5 w-5 shrink-0">
          <AvatarImage src={group.avatarUrl ? mediaUrl(group.avatarUrl) : undefined} alt="" />
          <AvatarFallback className="text-[9px]">{group.name.slice(0, 1)}</AvatarFallback>
        </Avatar>
        <span className="truncate font-semibold text-foreground">{group.name}</span>
      </Link>
    </div>
  );
}

function SuperUserBadge({ isSuperUser }: { isSuperUser?: boolean }) {
  const t = useT();
  if (!isSuperUser) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center ml-1"><BadgeCheck className="w-3.5 h-3.5 text-blue-500" /></span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">{t('post.superUser', 'Super User')}</TooltipContent>
    </Tooltip>
  );
}

const CATEGORY_CONFIG: Record<string, { label: string; labelKey: string; icon: React.ReactNode; gradient: string; accent: string; textColor: string; borderColor: string }> = {
  announcement: {
    label: "Announcement",
    labelKey: "post.categoryAnnouncement",
    icon: <Megaphone className="w-3.5 h-3.5" />,
    gradient: "from-blue-600/15 to-indigo-600/10",
    accent: "bg-blue-500/15 border-blue-500/30",
    textColor: "text-blue-400",
    borderColor: "border-blue-500/25",
  },
  creator_tip: {
    label: "Creator Tip",
    labelKey: "post.categoryCreatorTip",
    icon: <Lightbulb className="w-3.5 h-3.5" />,
    gradient: "from-amber-500/15 to-yellow-500/10",
    accent: "bg-amber-500/15 border-amber-500/30",
    textColor: "text-amber-400",
    borderColor: "border-amber-500/25",
  },
  spotlight: {
    label: "Creator Spotlight",
    labelKey: "post.categorySpotlight",
    icon: <Star className="w-3.5 h-3.5" />,
    gradient: "from-purple-600/15 to-pink-600/10",
    accent: "bg-purple-500/15 border-purple-500/30",
    textColor: "text-purple-400",
    borderColor: "border-purple-500/25",
  },
  challenge: {
    label: "Writing Challenge",
    labelKey: "post.categoryChallenge",
    icon: <Trophy className="w-3.5 h-3.5" />,
    gradient: "from-emerald-600/15 to-teal-600/10",
    accent: "bg-emerald-500/15 border-emerald-500/30",
    textColor: "text-emerald-400",
    borderColor: "border-emerald-500/25",
  },
  update: {
    label: "Product Update",
    labelKey: "post.categoryUpdate",
    icon: <Sparkles className="w-3.5 h-3.5" />,
    gradient: "from-cyan-600/15 to-blue-600/10",
    accent: "bg-cyan-500/15 border-cyan-500/30",
    textColor: "text-cyan-400",
    borderColor: "border-cyan-500/25",
  },
  featured_creator: {
    label: "Featured Creator",
    labelKey: "post.categoryFeaturedCreator",
    icon: <Star className="w-3.5 h-3.5" />,
    gradient: "from-pink-600/15 to-rose-600/10",
    accent: "bg-pink-500/15 border-pink-500/30",
    textColor: "text-pink-400",
    borderColor: "border-pink-500/25",
  },
  growth: {
    label: "Growth Tip",
    labelKey: "post.categoryGrowthTip",
    icon: <TrendingUp className="w-3.5 h-3.5" />,
    gradient: "from-violet-600/15 to-purple-600/10",
    accent: "bg-violet-500/15 border-violet-500/30",
    textColor: "text-violet-400",
    borderColor: "border-violet-500/25",
  },
  event: {
    label: "Platform Event",
    labelKey: "post.categoryEvent",
    icon: <Bell className="w-3.5 h-3.5" />,
    gradient: "from-orange-600/15 to-amber-600/10",
    accent: "bg-orange-500/15 border-orange-500/30",
    textColor: "text-orange-400",
    borderColor: "border-orange-500/25",
  },
  milestone: {
    label: "Community Milestone",
    labelKey: "post.categoryMilestone",
    icon: <Users className="w-3.5 h-3.5" />,
    gradient: "from-teal-600/15 to-emerald-600/10",
    accent: "bg-teal-500/15 border-teal-500/30",
    textColor: "text-teal-400",
    borderColor: "border-teal-500/25",
  },
  community: {
    label: "Community Highlight",
    labelKey: "post.categoryCommunity",
    icon: <Users className="w-3.5 h-3.5" />,
    gradient: "from-indigo-600/15 to-violet-600/10",
    accent: "bg-indigo-500/15 border-indigo-500/30",
    textColor: "text-indigo-400",
    borderColor: "border-indigo-500/25",
  },
};

function OfficialPostBanner({ category }: { category: string | null | undefined }) {
  const t = useT();
  const cfg = CATEGORY_CONFIG[category ?? ""] ?? CATEGORY_CONFIG["announcement"];
  return (
    <div className={`-mx-4 -mt-4 mb-4 rounded-t-xl px-4 py-3 bg-gradient-to-r ${cfg.gradient} border-b ${cfg.borderColor} flex items-center justify-between`}>
      <div className={`flex items-center gap-2 text-xs font-semibold uppercase tracking-wider ${cfg.textColor}`}>
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${cfg.accent}`}>
          {cfg.icon}
          {t(cfg.labelKey, cfg.label)}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <BadgeCheck className="w-3.5 h-3.5 text-blue-400" />
        <span className="text-[10px] font-semibold text-blue-400 uppercase tracking-wider">{t('post.official', 'Official')}</span>
      </div>
    </div>
  );
}

function OfficialCtaButtons({ buttons, postId }: { buttons: CtaButton[]; postId: number }) {
  const token = getStoredToken();
  const trackClick = (label: string) => {
    fetch(`/api/posts/${postId}/cta-click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ label }),
    }).catch(() => {});
  };

  return (
    <div className="flex flex-wrap gap-2 mt-4 mb-1">
      {buttons.map((btn) => {
        const isExternal = btn.url.startsWith('http');
        const baseClasses = "inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold transition-all";
        const styleClasses = btn.style === 'primary'
          ? "bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm"
          : btn.style === 'secondary'
            ? "bg-secondary text-secondary-foreground hover:bg-secondary/80"
            : "border border-border bg-transparent hover:bg-accent text-foreground";

        if (isExternal) {
          return (
            <a
              key={btn.label}
              href={btn.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => { e.stopPropagation(); trackClick(btn.label); }}
              className={`${baseClasses} ${styleClasses}`}
            >
              {btn.label}
              <ExternalLink className="w-3 h-3 opacity-70" />
            </a>
          );
        }
        return (
          <Link
            key={btn.label}
            href={btn.url}
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); trackClick(btn.label); }}
            className={`${baseClasses} ${styleClasses}`}
          >
            {btn.label}
          </Link>
        );
      })}
    </div>
  );
}

function ChallengeCountdown({ endsAt, hashtag, rewardText }: { endsAt: string | Date | null | undefined; hashtag: string | null | undefined; rewardText: string | null | undefined }) {
  const t = useT();
  if (!endsAt && !hashtag) return null;
  const msLeft = endsAt ? new Date(endsAt).getTime() - Date.now() : null;
  const daysLeft = msLeft !== null ? Math.max(0, Math.ceil(msLeft / (1000 * 60 * 60 * 24))) : null;

  return (
    <div className="mt-3 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5">
      {hashtag && (
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">{t('post.challengeHashtag', 'Challenge Hashtag')}</span>
          <span className="text-sm font-semibold text-emerald-300">#{hashtag}</span>
        </div>
      )}
      {daysLeft !== null && (
        <div className="flex items-center gap-2">
          <Clock className="w-3.5 h-3.5 text-emerald-400" />
          <span className="text-xs text-emerald-300 font-medium">
            {daysLeft === 0 ? t('post.endsToday', 'Ends today') : daysLeft === 1 ? t('post.dayRemaining', '1 day remaining') : t('post.daysRemaining', '{{count}} days remaining', { count: daysLeft })}
          </span>
        </div>
      )}
      {rewardText && (
        <div className="flex items-start gap-2">
          <Trophy className="w-3.5 h-3.5 text-amber-400 mt-0.5 shrink-0" />
          <span className="text-xs text-muted-foreground">{rewardText}</span>
        </div>
      )}
    </div>
  );
}

function TrustBadge({ tier, isAdmin }: { tier?: string; isAdmin?: boolean }) {
  const t = useT();
  if (tier === 'trusted') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center ml-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">{t('post.trustedContributor', 'Trusted Contributor')}</TooltipContent>
      </Tooltip>
    );
  }
  if (tier === 'restricted' && isAdmin) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center ml-1">
            <AlertTriangle className="w-3.5 h-3.5 text-yellow-500" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">{t('post.restrictedAccount', 'Restricted account')}</TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

export function PostCard({ post: initialPost, compact = false, feedStyle = false, hideBoost = false, hideReputation = false, extraActions = [] }: { post: EnrichedPost; compact?: boolean; feedStyle?: boolean; hideAnalytics?: boolean; hideBoost?: boolean; hideReputation?: boolean; extraActions?: PostOptionsMenuProps['extraActions'] }) {
  const [, setLocation] = useLocation();
  const { user: currentUser } = useAuthStore();
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin';
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [post, setPost] = useState<EnrichedPost>(initialPost);
  const [showComments, setShowComments] = useState(false);
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isReposting, setIsReposting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showWhyDialog, setShowWhyDialog] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [isFollowingAuthor, setIsFollowingAuthor] = useState(Boolean(initialPost.author.isFollowing));
  const [boostOpen, setBoostOpen] = useState(false);
  const [boostPlan, setBoostPlan] = useState<'starter' | 'growth' | 'spotlight'>('starter');
  const [isBoosting, setIsBoosting] = useState(false);
  const [boostTimeLeft, setBoostTimeLeft] = useState('');
  const [isBoostActive, setIsBoostActive] = useState(() => Boolean(
    post.isBoosted && post.boostEndsAt && new Date(post.boostEndsAt as string).getTime() > Date.now(),
  ));
  const [viewerReaction, setViewerReaction] = useState<ReactionType | null>(
    isReactionType(initialPost.viewerReaction) ? initialPost.viewerReaction : initialPost.isLiked ? 'like' : null,
  );
  const [optimisticLikes, setOptimisticLikes] = useState<number>(Number(initialPost.likesCount ?? 0));
  const [reactionCounts, setReactionCounts] = useState<Partial<Record<ReactionType, number>> | null>(
    initialPost.reactionCounts ?? null,
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isLiking, setIsLiking] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const holdTriggeredRef = useRef(false);
  const holdStartRef = useRef<{ x: number; y: number } | null>(null);
  const optimisticLiked = viewerReaction !== null;
  const isOwner = currentUser?.id === post.author.id;
  const isModerator = currentUser?.role === 'moderator' || isAdmin;
  const canPinToGroup = !!post.groupId && (isOwner || isModerator);
  const token = getStoredToken();
  const t = useT();
  const { lang } = useI18n();
  const translation = useInlineTranslation('post', post.id, post.content || post.excerpt || '');
  const { translatedText: translatedContent, showTranslated } = translation;

  useEffect(() => {
    setPost(initialPost);
    setIsFollowingAuthor(Boolean(initialPost.author.isFollowing));
    setViewerReaction(
      isReactionType(initialPost.viewerReaction) ? initialPost.viewerReaction : initialPost.isLiked ? 'like' : null,
    );
    setOptimisticLikes(Number(initialPost.likesCount ?? 0));
    setReactionCounts(initialPost.reactionCounts ?? null);
  }, [initialPost]);

  // Inline "See more" expansion is per-post; reset when the card is reused
  // for a different post, but keep it across refetches of the same post.
  useEffect(() => {
    setBodyExpanded(false);
  }, [initialPost.id]);

  useEffect(() => {
    if (!post.isBoosted || !post.boostEndsAt) {
      setIsBoostActive(false);
      setBoostTimeLeft('');
      return;
    }
    const update = () => {
      const remaining = new Date(post.boostEndsAt as string).getTime() - Date.now();
      if (remaining <= 0) {
        setIsBoostActive(false);
        setBoostTimeLeft('');
        return;
      }
      setIsBoostActive(true);
      const hours = Math.floor(remaining / 3_600_000);
      const minutes = Math.floor((remaining % 3_600_000) / 60_000);
      setBoostTimeLeft(hours > 0 ? t('post.boostTimeLeftHours', '{{hours}}h {{minutes}}m left', { hours, minutes }) : t('post.boostTimeLeftMinutes', '{{minutes}}m left', { minutes: Math.max(1, minutes) }));
    };
    update();
    const timer = window.setInterval(update, 60_000);
    return () => window.clearInterval(timer);
  }, [post.isBoosted, post.boostEndsAt]);

  // A/B title display: pick random variant on mount unless winner is locked.
  // After first click on the post, increment that variant's click counter.
  const abVariant: 'a' | 'b' | null = (() => {
    if (!post.titleA || !post.titleB) return null;
    if (post.abSelectedTitle === 'a' || post.abSelectedTitle === 'b') return post.abSelectedTitle;
    // stable per render; deterministic by post id so SSR-safe and avoids flicker
    return post.id % 2 === 0 ? 'a' : 'b';
  })();
  const abDisplayedTitle = abVariant === 'a' ? post.titleA : abVariant === 'b' ? post.titleB : null;

  const handleAbClickTrack = () => {
    if (!abVariant || post.abSelectedTitle) return;
    fetch(`/api/posts/${post.id}/ab-click/${abVariant}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).catch(() => { /* non-fatal */ });
  };

  const handlePinToGroup = async () => {
    if (!canPinToGroup || !post.groupId) return;
    try {
      const res = await fetch(`/api/groups/${post.groupId}/posts/${post.id}/pin`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (res.ok) {
        toast({ title: t('post.pinnedToGroup', 'Pinned to group') });
      } else {
        toast({ title: t('post.couldNotPin', 'Could not pin'), variant: 'destructive' });
      }
    } catch {
      toast({ title: t('post.couldNotPin', 'Could not pin'), variant: 'destructive' });
    }
  };


  // Quick tap = plain like toggle; picking from the hold-picker sends a type.
  const handleReact = async (requested?: ReactionType) => {
    if (!currentUser) {
      toast({ title: t('post.signInToLike', 'Sign in to like posts'), variant: 'destructive' });
      return;
    }
    if (isLiking) return;
    const previousReaction = viewerReaction;
    const previousCount = optimisticLikes;
    const previousCounts = reactionCounts;
    const next = optimisticReaction(previousReaction, previousCount, requested);
    setViewerReaction(next.reaction);
    setOptimisticLikes(next.count);
    setIsLiking(true);
    try {
      const res = await apiFetch(`/api/posts/${post.id}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requested ? { reactionType: requested } : {}),
      });
      const result = await res.json().catch(() => null) as {
        liked?: boolean;
        likesCount?: number;
        reactionType?: string | null;
        reactionCounts?: Partial<Record<ReactionType, number>>;
        error?: string;
      } | null;
      if (!res.ok || !result) throw new Error(result?.error || `Request failed (HTTP ${res.status})`);
      const serverReaction = isReactionType(result.reactionType) ? result.reactionType : null;
      setViewerReaction(serverReaction);
      setOptimisticLikes(Number(result.likesCount ?? next.count));
      if (result.reactionCounts) setReactionCounts(result.reactionCounts);
      setPost(current => ({
        ...current,
        isLiked: Boolean(result.liked),
        likesCount: Number(result.likesCount ?? next.count),
        viewerReaction: serverReaction,
        reactionCounts: result.reactionCounts ?? current.reactionCounts,
      }));
      queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
    } catch (error) {
      setViewerReaction(previousReaction);
      setOptimisticLikes(previousCount);
      setReactionCounts(previousCounts);
      toast({
        title: t('post.couldNotLike', 'Could not like post'),
        description: error instanceof Error ? error.message : t('post.pleaseTryAgain', 'Please try again.'),
        variant: 'destructive',
      });
    } finally {
      setIsLiking(false);
    }
  };

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const handleLikePointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    holdTriggeredRef.current = false;
    holdStartRef.current = { x: event.clientX, y: event.clientY };
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      holdTriggeredRef.current = true;
      setPickerOpen(true);
      navigator.vibrate?.(10);
    }, 450);
  };

  const handleLikePointerMove = (event: React.PointerEvent) => {
    const start = holdStartRef.current;
    if (!start) return;
    // Moving (scrolling) cancels the long-press.
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) clearHoldTimer();
  };

  const { mutateAsync: deletePost } = useDeletePost({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: t('post.deleted', 'Post deleted') });
      }
    }
  });

  const handleDeletePermanently = async () => {
    try {
      await deletePost({ id: post.id });
    } catch {
      throw new Error('Could not delete this post. Please try again.');
    }
    setIsHidden(true);
    window.dispatchEvent(new CustomEvent('quillhive:post-deleted', {
      detail: { postId: post.id },
    }));
  };

  const handleCopyLink = async () => {
    const url = getPostShareUrl(post.id);
    try {
      await copyTextToClipboard(url);
      setCopied(true);
      toast({ title: t('post.linkCopied', 'Link copied!'), description: t('post.linkCopiedDesc', 'Post link copied to clipboard.') });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: t('post.couldNotCopyLink', 'Could not copy link'), variant: 'destructive' });
    }
  };

  const handleQuote = () => {
    if (!currentUser) {
      toast({ title: t('post.signInToQuote', 'Sign in to quote posts'), variant: 'destructive' });
      return;
    }
    setLocation(`/write?quote=${post.id}`);
  };

  const handleRepost = async () => {
    if (!currentUser) { toast({ title: t('post.signInToRepost', 'Sign in to repost'), variant: 'destructive' }); return; }
    setIsReposting(true);
    try {
      const res = await fetch(`/api/posts/${post.id}/repost`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json() as { isReposted?: boolean; repostsCount?: number; error?: string };
      if (!res.ok) throw new Error(data.error || `Could not repost (HTTP ${res.status})`);
      setPost(p => ({
        ...p,
        isReposted: Boolean(data.isReposted),
        repostsCount: Number(data.repostsCount ?? 0),
      }));
      toast({ title: data.isReposted ? t('post.reposted', 'Reposted!') : t('post.repostRemoved', 'Repost removed') });
      queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
    } catch (error) {
      toast({
        title: 'Failed to repost',
        description: error instanceof Error ? error.message : t('post.pleaseTryAgain', 'Please try again.'),
        variant: 'destructive',
      });
    } finally {
      setIsReposting(false);
    }
  };

  const handleSave = async () => {
    if (isSaving) return;
    if (!currentUser) { toast({ title: t('post.signInToSave', 'Sign in to save posts'), variant: 'destructive' }); return; }
    if (!token) { toast({ title: t('post.signInToSave', 'Sign in to save posts'), variant: 'destructive' }); return; }
    setIsSaving(true);
    try {
      const method = post.isSaved ? 'DELETE' : 'POST';
      const res = await fetch(apiUrl(`/api/posts/${post.id}/save`), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => null) as { error?: string } | null;
      if (res.ok || (method === 'POST' && res.status === 409)) {
        const newSaved = method === 'POST';
        setPost(p => ({ ...p, isSaved: newSaved }));
        window.dispatchEvent(new CustomEvent('quillhive:saved-changed'));
        toast({ title: res.status === 409 ? 'Already saved' : newSaved ? 'Saved' : 'Removed from saved' });
      } else {
        toast({
          title: 'Failed to update saved posts',
          description: data?.error || `Request failed (HTTP ${res.status}).`,
          variant: 'destructive',
        });
      }
    } catch (error) {
      toast({
        title: 'Failed to update saved posts',
        description: error instanceof Error ? error.message : t('post.pleaseTryAgain', 'Please try again.'),
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleBoost = async () => {
    if (!currentUser || !token) { toast({ title: t('post.signInToBoost', 'Sign in to boost'), variant: 'destructive' }); return; }
    setIsBoosting(true);
    try {
      const res = await fetch(apiUrl('/api/boost/init-payment'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ postId: post.id, plan: boostPlan }),
      });
      const data = await res.json() as {
        txRef?: string; amount?: number; currency?: string; publicKey?: string;
        planLabel?: string; customerEmail?: string; customerName?: string; error?: string;
      };
      if (!res.ok) {
        toast({ title: data.error ?? 'Failed to initialise boost payment', variant: 'destructive' });
        setIsBoosting(false);
        return;
      }
      if (!document.getElementById('flw-js')) {
        await new Promise<void>((resolve, reject) => {
          const s = document.createElement('script');
          s.id = 'flw-js';
          s.src = 'https://checkout.flutterwave.com/v3.js';
          s.onload = () => resolve();
          s.onerror = () => reject(new Error('Failed to load payment provider'));
          document.head.appendChild(s);
        });
      }
      type FlwResult = { status: string; transaction_id: string; tx_ref: string };
      interface FlwConfig {
        public_key: string; tx_ref: string; amount: number; currency: string;
        payment_options: string;
        customer: { email: string; name: string };
        customizations: { title: string; description: string; logo?: string };
        callback: (r: FlwResult) => void;
        onclose: () => void;
      }
      const flwCheckout = (window as Window & { FlutterwaveCheckout?: (c: FlwConfig) => void }).FlutterwaveCheckout;
      if (!flwCheckout) throw new Error('Payment provider not available - please refresh and try again');
      flwCheckout({
        public_key: data.publicKey ?? '',
        tx_ref: data.txRef ?? '',
        amount: data.amount ?? 0,
        currency: data.currency ?? 'USD',
        payment_options: 'card',
        customer: { email: data.customerEmail ?? '', name: data.customerName ?? 'Creator' },
        customizations: {
          title: 'QuillHive Boost',
          description: data.planLabel ?? 'Post Boost',
          logo: `${window.location.origin}/images/logo-icon-192.png`,
        },
        callback: async (result) => {
          if (result.status === 'successful') {
            const vRes = await fetch(
              apiUrl(`/api/boost/verify-payment?tx_ref=${encodeURIComponent(result.tx_ref)}&transaction_id=${encodeURIComponent(result.transaction_id)}`),
              { headers: { Authorization: `Bearer ${token}` } }
            );
            const vData = await vRes.json() as { ok?: boolean; message?: string; error?: string };
            if (vRes.ok && vData.ok) {
              toast({ title: t('post.boostActivated', '🚀 Boost activated!'), description: vData.message ?? t('post.boostActivatedDesc', 'Your post is now getting boosted reach.') });
              setBoostOpen(false);
            } else {
              toast({ title: t('post.verificationFailed', 'Verification failed'), description: vData.error ?? t('post.contactSupport', 'Please contact support.'), variant: 'destructive' });
            }
          } else {
            toast({ title: t('post.paymentIncomplete', 'Payment incomplete'), description: t('post.boostNotActivated', 'Your boost was not activated.'), variant: 'destructive' });
          }
          setIsBoosting(false);
        },
        onclose: () => setIsBoosting(false),
      });
    } catch (err) {
      toast({ title: t('post.paymentError', 'Payment error'), description: err instanceof Error ? err.message : t('post.boostStartFailed', 'Failed to start payment'), variant: 'destructive' });
      setIsBoosting(false);
    }
  };

  React.useEffect(() => {
    if (!isOwner) return;
    const url = new URL(window.location.href);
    const pathPostId = url.pathname.match(/\/post\/(\d+)/)?.[1];
    const boostParam = url.searchParams.get('boost');
    if (pathPostId === String(post.id) && boostParam === 'success') {
      toast({ title: t('post.boostActivated', '🚀 Boost activated!'), description: t('post.boostActivatedDesc', 'Your post is now getting boosted reach.') });
      url.searchParams.delete('boost');
      window.history.replaceState({}, '', url.toString());
    }
  }, [post.id]);

  const handleReport = () => {
    setReportOpen(true);
  };

  const handlePostOptionAction = async (action: PostOptionAction, optionPost: PostOptionPost) => {
    switch (action) {
      case 'copy-link':
        await handleCopyLink();
        break;
      case 'add-to-library':
        setLocation(`/library/new?postId=${post.id}`);
        break;
      case 'edit':
        setLocation(`/write?edit=${post.id}`);
        break;
      case 'save':
        await handleSave();
        break;
      case 'embed': {
        const embedCode = `<iframe src="${apiUrl(`/api/embed/${optionPost.id}`)}" width="100%" height="240" frameborder="0" allowfullscreen></iframe>`;
        await copyTextToClipboard(embedCode);
        toast({ title: t('post.embedCopied', 'Embed code copied'), description: t('post.embedCopiedDesc', 'Paste it anywhere on the web.') });
        break;
      }
      case 'share-whatsapp':
      case 'share-twitter': {
        const url = getPostShareUrl(post.id);
        const text = post.title?.trim() || t('post.checkOut', 'Check out this post on QuillHive');
        const shareUrl = action === 'share-whatsapp'
          ? `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`
          : `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
        window.open(shareUrl, '_blank', 'noopener,noreferrer');
        break;
      }
      case 'boost':
        setBoostOpen(true);
        break;
      case 'report':
        handleReport();
        break;
      case 'follow': {
        if (!currentUser || !token) throw new Error('Sign in to follow creators');
        const response = await apiFetch(`/api/users/${encodeURIComponent(post.author.username)}/follow`, { method: 'POST' });
        const result = await response.json().catch(() => null) as { following?: boolean; error?: string } | null;
        if (!response.ok || typeof result?.following !== 'boolean') {
          throw new Error(result?.error ?? 'Could not update follow status');
        }
        setIsFollowingAuthor(result.following);
        await queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
        await queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: result.following ? 'Following creator' : 'Unfollowed creator' });
        break;
      }
      case 'mute': {
        const res = await fetch(apiUrl(`/api/blocks/mute/${optionPost.authorId}`), {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error('Could not mute author');
        toast({ title: t('post.authorMuted', 'Author muted'), description: t('post.authorHiddenDesc', 'Their posts will no longer appear in your feed.') });
        break;
      }
      case 'block': {
        if (!currentUser || !token) throw new Error('Sign in to block creators');
        const response = await apiFetch(`/api/blocks/${optionPost.authorId}`, { method: 'POST' });
        const result = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(result?.error ?? 'Could not block author');
        setIsHidden(true);
        await queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
        await queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: t('post.authorBlocked', 'Author blocked'), description: t('post.authorHiddenDesc', 'Their posts will no longer appear in your feed.') });
        break;
      }
      case 'archive':
      case 'restore': {
        const archived = action === 'archive';
        const response = await fetch(apiUrl(`/api/posts/${post.id}/archive`), {
          method: archived ? 'POST' : 'DELETE',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const result = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(result?.error ?? `Could not ${archived ? 'archive' : 'restore'} this post.`);
        setPost(current => ({ ...current, isArchived: archived }));
        if (archived) setIsHidden(true);
        window.dispatchEvent(new CustomEvent('quillhive:post-archive-changed'));
        await queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
        await queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: archived ? 'Post archived' : 'Post restored', description: archived ? 'You can find it in your archive.' : 'The post is visible again.' });
        break;
      }
      default:
        throw new Error('This post action is not available.');
    }
  };

  const optionPost: PostOptionPost = {
    id: post.id,
    type: ['article', 'update', 'portfolio', 'job', 'gig', 'group_post'].includes(post.type)
      ? post.type as PostOptionPost['type']
      : 'update',
    status: (['active', 'filled', 'closed', 'completed', 'archived'].includes((post as EnrichedPost & { status?: string }).status ?? '')
      ? (post as EnrichedPost & { status: PostOptionPost['status'] }).status
      : 'active'),
    authorId: post.author.id,
    isArchived: Boolean(post.isArchived),
    archiveType: post.archiveType,
  };

  if (isHidden) return null;

  const getTypeColor = (type: string) => {
    switch (type) {
      case 'story': return 'bg-violet-500/15 text-violet-600 dark:text-violet-400 border-violet-500/30';
      case 'poem': return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
      case 'novel': return 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30';
      case 'artwork': return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30';
      case 'article': return 'bg-green-500/15 text-green-600 dark:text-green-400 border-green-500/30';
      case 'post': return 'bg-green-500/15 text-green-600 dark:text-green-400 border-green-500/30';
      case 'spark': return 'bg-orange-500/15 text-orange-600 dark:text-orange-400 border-orange-500/30';
      default: return 'bg-secondary text-secondary-foreground border-border';
    }

  };

  const isSpark = (post.type as string) === 'spark';
  const duplicatePollCopy = Boolean(post.hasPoll && samePollText(post.title || '', post.content || ''));
  const postBodyTextLength = (post.content || post.excerpt || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .length;
  const canExpandPostBody = !isSpark && postBodyTextLength > 220;
  const isFirst24h = (Date.now() - new Date(post.createdAt).getTime()) < 24 * 60 * 60 * 1000;
  const postTimestamp = formatPostTimestamp(post.createdAt);
  const feelingTag = (post.tags || []).find((t: string) => typeof t === 'string' && t.startsWith('feeling:'));
  const feelingMap: Record<string, { emoji: string; label: string }> = {
    happy: { emoji: '😊', label: 'feeling happy' },
    thinking: { emoji: '🤔', label: 'thinking' },
    grateful: { emoji: '🙏', label: 'feeling grateful' },
    excited: { emoji: '🎉', label: 'excited' },
    tired: { emoji: '😴', label: 'tired' },
    inspired: { emoji: '✨', label: 'feeling inspired' },
    curious: { emoji: '👀', label: 'curious' },
    love: { emoji: '❤️', label: 'feeling love' },
  };
  const feeling = feelingTag ? feelingMap[feelingTag.split(':')[1]] : null;

  let parsedAttachments: Array<{ url: string; mimeType: string; filename?: string; sizeBytes?: number }> = [];
  const rawAttachments: unknown = (post as unknown as { attachments?: unknown }).attachments;
  if (Array.isArray(rawAttachments)) {
    parsedAttachments = rawAttachments;
  } else if (typeof rawAttachments === 'string' && rawAttachments.length > 0) {
    try { parsedAttachments = JSON.parse(rawAttachments); } catch { parsedAttachments = []; }
  }

  return (
    <>
      <motion.article
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        data-card
        className={feedStyle
          ? `border-b-2 border-border pb-5 ${post.isOfficialPost ? 'border-l-2 border-l-blue-500/50 pl-3' : ''}`
          : `rounded-xl border border-border/70 bg-card p-4 shadow-sm transition-colors duration-200 hover:border-border ${
              post.isOfficialPost ? 'border-l-2 border-l-blue-500/50 bg-blue-500/[0.025]' : ''
            }`}
      >
        {/* Official Post Banner */}
        {post.isOfficialPost && <OfficialPostBanner category={post.postCategory} />}

        {post.groupId != null && <GroupPostAttribution groupId={post.groupId} />}

        {post.repostedBy && (
          <div className="mb-2 flex items-center gap-1.5 pl-1 text-xs text-muted-foreground">
            <Repeat2 className="h-3.5 w-3.5" />
            <Link href={`/u/${encodeURIComponent(post.repostedBy.username)}`} className="font-medium hover:text-primary hover:underline">
              {post.repostedBy.displayName || `@${post.repostedBy.username}`}
            </Link>
            <span>{t('post.reshared', 'reshared')}</span>
          </div>
        )}

        {/* Header */}
        <div className={`flex min-w-0 items-center gap-3 ${feedStyle ? 'mb-3' : 'mb-4'}`}>
          <Link href={`/u/${encodeURIComponent(post.author.username)}`} className="shrink-0">
            <Avatar className="h-10 w-10 border border-border transition-colors group-hover:border-primary">
              <AvatarImage src={post.author.avatarUrl || ''} />
              <AvatarFallback className="bg-primary/10 text-primary">{post.author.displayName.substring(0, 2)}</AvatarFallback>
            </Avatar>
          </Link>

          <div className="min-w-0 flex-1">
            {/* Name always shows in full: it wraps, and badges/timestamp wrap
                around it instead of squeezing it into a truncation. */}
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
              <Link href={`/u/${encodeURIComponent(post.author.username)}`} className="min-w-0 break-words font-semibold text-foreground hover:text-primary transition-colors">
                {post.author.displayName}
              </Link>

              <OfficialBadge isOfficial={post.authorIsOfficial} />
              <SuperUserBadge isSuperUser={post.authorIsSuperUser} />
              {post.groupId != null && post.authorGroupRole && (
                <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                  {post.authorGroupRole === 'owner' || post.authorGroupRole === 'admin' ? t('post.groupAdmin', 'Group Admin') : t('post.moderator', 'Moderator')}
                </Badge>
              )}

              <span className="shrink-0 text-muted-foreground">•</span>
              {postTimestamp && (
                <time className="shrink-0 whitespace-nowrap text-xs text-muted-foreground" dateTime={postTimestamp.dateTime} title={postTimestamp.title}>{postTimestamp.label}</time>
              )}
              {(post.isEdited || (post.editedCount ?? 0) > 0) && (
                isOwner ? (
                  <button type="button" onClick={(event) => { event.stopPropagation(); setShowHistoryModal(true); }} className="text-xs font-medium text-primary hover:underline" aria-label={t('post.viewEditHistory', 'View edit history')}>
                    {t('post.edited', 'Edited')}
                  </button>
                ) : (
                  <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">{t('post.edited', 'Edited')}</Badge>
                )
              )}
            </div>
          </div>

          <div className="shrink-0">
            <PostOptionsMenu
              post={optionPost}
              isOwner={isOwner}
              canRestore={Boolean(post.isArchived && ((isOwner && post.archiveType !== 'moderation') || currentUser?.role === 'super_admin'))}
              isSaved={post.isSaved}
              isFollowingAuthor={isFollowingAuthor}
              sharingEnabled={post.sharingEnabled !== false}
              hideBoost={hideBoost}
              onAction={handlePostOptionAction}
              onDeletePermanently={handleDeletePermanently}
              extraActions={extraActions}
            />
          </div>
        </div>

        {/* Content */}
        <Link href={`/post/${post.id}`} className="block group" onClick={handleAbClickTrack}>
          {!isSpark && (post.title || abDisplayedTitle) && (
            <h2 className="mb-2 text-lg font-bold text-foreground line-clamp-2 group-hover:text-primary transition-colors">
              {abDisplayedTitle || post.title}
            </h2>
          )}

          {duplicatePollCopy ? null : isSpark ? (
            <p className="mb-3 text-sm leading-6 text-foreground whitespace-pre-wrap">
              {renderHashtags(showTranslated && translatedContent ? translatedContent : post.content || '')}
            </p>
          ) : (
            <div className="mb-3 text-sm leading-6 text-muted-foreground">
              <AnimatePresence mode="wait">
                {showTranslated && translatedContent ? (
                  <motion.p
                    key="translated"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    className={bodyExpanded ? 'whitespace-pre-wrap' : 'line-clamp-3'}
                  >
                    {renderHashtags(translatedContent)}
                  </motion.p>
                ) : (
                  <motion.div
                    key="original"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    className={bodyExpanded ? 'whitespace-pre-wrap' : 'line-clamp-3'}
                  >
                    {post.excerpt && !(bodyExpanded && post.content)
                      ? renderHashtags(post.excerpt)
                      : <span dangerouslySetInnerHTML={{ __html: linkifyHashtags(safeHtml(post.content ?? '')) }} />}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {post.imageUrl && (
            <div className="relative mb-4 overflow-hidden rounded-lg bg-muted aspect-[16/9]">
              <ImageLightbox
                src={post.imageUrl}
                alt={post.title || t('post.imageAlt', 'Post image')}
                className="h-full w-full"
                imageClassName="w-full h-full object-cover hover:scale-105 transition-transform duration-500"
              />
              {isBoostActive && !hideBoost && (
                <div className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-500/15 px-2 py-1 backdrop-blur-sm">
                  <Sparkles className="h-3 w-3 text-violet-400" />
                  <span className="text-[10px] font-medium text-violet-200">{t('post.boosted', 'Boosted')}</span>
                </div>
              )}
            </div>
          )}

          {parsedAttachments.length > 0 && (
            <AttachmentList attachments={parsedAttachments} />
          )}
          {post.quotedPost && (
            <Link
              href={`/post/${post.quotedPost.id}`}
              onClick={(e) => e.stopPropagation()}
              className="mt-3 block rounded-xl border border-border/70 bg-muted/20 p-3 hover:border-primary/40 transition-colors"
            >
              <div className="flex items-center gap-2 mb-2">
                {post.quotedPost.author?.username ? (
                  <Link href={`/u/${encodeURIComponent(post.quotedPost.author.username)}`} onClick={(event) => event.stopPropagation()} className="flex items-center gap-2 min-w-0 hover:text-primary transition-colors">
                    <Avatar className="h-6 w-6">
                      <AvatarImage src={post.quotedPost.author?.avatarUrl || ''} />
                      <AvatarFallback className="text-[10px]">{post.quotedPost.author?.displayName?.slice(0, 2)}</AvatarFallback>
                    </Avatar>
                    <span className="text-xs font-semibold break-words">{post.quotedPost.author?.displayName || 'Original post'}</span>
                    <span className="text-xs text-muted-foreground truncate">@{post.quotedPost.author.username}</span>
                  </Link>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">
                    <Avatar className="h-6 w-6">
                      <AvatarImage src={post.quotedPost.author?.avatarUrl || ''} />
                      <AvatarFallback className="text-[10px]">{post.quotedPost.author?.displayName?.slice(0, 2)}</AvatarFallback>
                    </Avatar>
                    <span className="text-xs font-semibold break-words">{post.quotedPost.author?.displayName || 'Original post'}</span>
                  </div>
                )}
              </div>
              <p className="text-sm text-muted-foreground line-clamp-3">{post.quotedPost.excerpt || post.quotedPost.content}</p>
              {post.quotedPost.imageUrl && (
                <ImageLightbox
                  src={post.quotedPost.imageUrl}
                  alt="Quoted post image"
                  className="mt-2 h-20 w-28 overflow-hidden rounded-lg"
                  imageClassName="h-full w-full object-cover"
                />
              )}
            </Link>
          )}
        </Link>

        {canExpandPostBody && (
          <button
            type="button"
            aria-expanded={bodyExpanded}
            onClick={(event) => {
              // Expand/collapse inline in place (Facebook-style); never navigate.
              event.preventDefault();
              event.stopPropagation();
              setBodyExpanded((expanded) => !expanded);
            }}
            className="-mt-2 mb-3 text-sm font-semibold text-primary hover:text-primary/80 hover:underline"
            data-testid={`button-post-body-expand-${post.id}`}
          >
            {bodyExpanded ? t('post.seeLess', 'See less') : t('post.seeMore', 'See more')}
          </button>
        )}

        {post.hasPoll && (
          <div className="mt-3" onClick={e => e.stopPropagation()}>
            <PollBlock postId={post.id} postTitle={post.title} postContent={post.content} />
          </div>
        )}

        <Link href={`/post/${post.id}`} className="block group" onClick={handleAbClickTrack}>

          {translation.offer && (
            <div className="mt-2 mb-3">
              <InlineTranslateButton translation={translation} />
            </div>
          )}

          {post.tags && post.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2 mb-2">
              {post.tags.slice(0, 5).map((tag: string) => {
                const cleanTag = tag.replace(/^#/, '').toLowerCase();
                return (
                  <Link
                    key={cleanTag}
                    href={`/topics/${cleanTag}`}
                    onClick={(e: React.MouseEvent) => e.stopPropagation()}
                  >
                    <Badge
                      variant="outline"
                      className="text-[10px] cursor-pointer hover:bg-primary/10 hover:border-primary/40 hover:text-primary transition-all"
                    >
                      #{cleanTag}
                    </Badge>
                  </Link>
                );
              })}
            </div>
          )}
        </Link>

        {/* Official post CTA buttons */}
        {post.isOfficialPost && post.ctaButtons && post.ctaButtons.length > 0 && (
          <OfficialCtaButtons buttons={post.ctaButtons} postId={post.id} />
        )}

        {/* Challenge info block */}
        {post.isOfficialPost && post.postCategory === 'challenge' && (
          <ChallengeCountdown
            endsAt={post.challengeEndsAt}
            hashtag={post.challengeHashtag}
            rewardText={post.challengeRewardText}
          />
        )}

        {post.isSponsored && post.sponsorName && (
          <div
            className="mb-3 flex items-center gap-2.5 px-3 py-2 rounded-xl bg-amber-500/5 border border-amber-500/20 text-xs text-foreground/80"
            data-testid="strip-sponsor"
          >
            {post.sponsorLogoUrl ? (
              <img
                src={post.sponsorLogoUrl}
                alt={post.sponsorName}
                className="w-5 h-5 rounded object-cover shrink-0"
                loading="lazy"
              />
            ) : (
              <span className="w-5 h-5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-300 text-[10px] font-bold flex items-center justify-center shrink-0">
                {post.sponsorName.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="text-muted-foreground">{t('post.presentedBy', 'Presented by')}</span>
            {post.sponsorUrl ? (
              <a
                href={post.sponsorUrl}
                target="_blank"
                rel="noopener noreferrer sponsored"
                onClick={(e) => e.stopPropagation()}
                className="font-medium text-amber-700 dark:text-amber-300 hover:underline truncate"
                data-testid="link-sponsor"
              >
                {post.sponsorName}
              </a>
            ) : (
              <span className="font-medium text-foreground truncate">{post.sponsorName}</span>
            )}
          </div>
        )}

        {/* Actions */}
        <div className={`${feedStyle ? 'mt-3 pt-2' : 'mt-4 pt-3'} flex flex-wrap items-center justify-between gap-2 border-t border-border/40 text-sm text-muted-foreground`}>
          <div className="flex flex-wrap items-center gap-1">
            {post.likesEnabled !== false && (
              <div className="relative">
                {pickerOpen && (
                  <ReactionPicker
                    current={viewerReaction}
                    onPick={(type) => {
                      setPickerOpen(false);
                      void handleReact(type);
                    }}
                    onClose={() => setPickerOpen(false)}
                  />
                )}
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    // A long-press opened the picker; swallow the click that
                    // follows pointer-up so it doesn't also toggle the like.
                    if (holdTriggeredRef.current) {
                      holdTriggeredRef.current = false;
                      return;
                    }
                    void handleReact();
                  }}
                  onPointerDown={handleLikePointerDown}
                  onPointerMove={handleLikePointerMove}
                  onPointerUp={clearHoldTimer}
                  onPointerCancel={clearHoldTimer}
                  onPointerLeave={clearHoldTimer}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    clearHoldTimer();
                    holdTriggeredRef.current = true;
                    setPickerOpen(true);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      setPickerOpen(true);
                    }
                  }}
                  disabled={isLiking}
                  title={optimisticLiked
                    ? t('post.unlikePost', 'Unlike post')
                    : `${t('post.likePost', 'Like post')} · ${t('post.chooseReaction', 'Choose a reaction')}`}
                  aria-label={viewerReaction
                    ? `${t(REACTIONS.find(r => r.type === viewerReaction)?.labelKey ?? 'post.like', 'Like')}${optimisticLikes > 0 ? ` (${optimisticLikes})` : ''}`
                    : `${t('post.like', 'Like')}${optimisticLikes > 0 ? ` (${optimisticLikes})` : ''}`}
                  aria-pressed={optimisticLiked}
                  aria-haspopup="true"
                  aria-expanded={pickerOpen}
                  className={`flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs transition-all select-none [-webkit-touch-callout:none] ${
                    optimisticLiked
                      ? 'text-rose-500 bg-rose-500/10'
                      : 'hover:text-rose-500 hover:bg-rose-500/10'
                  }`}
                  data-testid={`button-like-${post.id}`}
                >
                  {viewerReaction && viewerReaction !== 'like' ? (
                    <span aria-hidden="true" className="text-base leading-none">{reactionEmoji(viewerReaction)}</span>
                  ) : (
                    <Heart className={`h-4 w-4 ${optimisticLiked ? 'fill-current' : ''}`} />
                  )}
                  {optimisticLikes > 0 && (
                    <>
                      {topReactionEmojis(reactionCounts).length > 0 && (
                        <span aria-hidden="true" className="text-[11px] leading-none tracking-[-2px]">
                          {topReactionEmojis(reactionCounts).join('')}
                        </span>
                      )}
                      <span>{optimisticLikes}</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {post.commentsEnabled !== false && <button
              type="button"
              onClick={() => setShowComments(s => !s)}
              title={t('post.comment', 'Comment')}
              aria-label={`${t('post.comment', 'Comment')}${post.commentsCount > 0 ? ` (${post.commentsCount})` : ''}`}
              className="flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs transition-all hover:text-primary hover:bg-primary/10"
            >
              <MessageCircle className={`h-4 w-4 ${showComments ? 'fill-primary/20 text-primary' : ''}`} />
              {post.commentsCount > 0 && <span>{post.commentsCount}</span>}
            </button>}

            {post.repostsEnabled !== false && <button
              type="button"
              onClick={() => void handleRepost()}
              disabled={isReposting}
              title={post.isReposted ? t('post.undoRepost', 'Undo repost') : t('post.repost', 'Repost')}
              aria-label={`${post.isReposted ? t('post.undoRepost', 'Undo repost') : t('post.repost', 'Repost')}${(post.repostsCount ?? 0) > 0 ? ` (${post.repostsCount})` : ''}`}
              aria-pressed={Boolean(post.isReposted)}
              className={`flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs transition-all ${
                post.isReposted
                  ? 'text-primary bg-primary/10'
                  : 'hover:text-primary hover:bg-primary/10'
              }`}
              data-testid={`button-repost-${post.id}`}
            >
              <Repeat2 className={`h-4 w-4 ${post.isReposted ? 'stroke-[2.5]' : ''}`} />
              {(post.repostsCount ?? 0) > 0 && <span>{post.repostsCount}</span>}
            </button>}

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              title={post.isSaved ? t('post.removeFromSaved', 'Remove from saved') : t('post.savePost', 'Save post')}
              aria-label={post.isSaved ? t('post.removeBookmark', 'Remove bookmark') : t('post.bookmark', 'Bookmark')}
              aria-pressed={Boolean(post.isSaved)}
              className={`flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs transition-all ${
                post.isSaved
                  ? 'text-primary bg-primary/10'
                  : 'hover:text-primary hover:bg-primary/10'
              }`}
            >
              <Bookmark className={`h-4 w-4 ${post.isSaved ? 'fill-current' : ''}`} />
            </button>
          </div>

          <span className={`shrink-0 whitespace-nowrap text-muted-foreground ${feedStyle ? 'hidden text-[11px] sm:inline' : 'text-[11px]'}`}>
            {readingTimeLabel(post.content || post.excerpt || '') || t('post.minRead', '{{count}} min read', { count: 1 })}
          </span>
        </div>

        {/* Visibility signal (owner only or if viewsCount available) */}
        {((isOwner && isFirst24h && !hideBoost) || (post.viewsCount ?? 0) > 0) && (
          <div className="flex items-center gap-2 mt-3 pt-3 border-t border-border/30">
            <Eye className="w-3.5 h-3.5 text-muted-foreground" />
            {(post.viewsCount ?? 0) > 0 ? (
              <span className="text-xs text-muted-foreground">
                {t('post.seenBy', 'Seen by {{count}} people', { count: (post.viewsCount ?? 0).toLocaleString(lang) })}
              </span>
            ) : isFirst24h && isOwner && !hideBoost ? (
              <span className="text-xs text-muted-foreground">{t('post.first24hBoost', 'Your first 24h - posts get extra reach right now.')} <button onClick={() => setBoostOpen(true)} className="text-primary hover:underline font-medium">{t('post.boostToGrowFaster', 'Boost to grow faster →')}</button></span>
            ) : null}
          </div>
        )}

        {/* Inline Comments */}
        <AnimatePresence>
          {showComments && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="mt-4 pt-4 border-t border-border/40"
            >
              <Link href={`/post/${post.id}`} className="block text-center py-3 text-sm text-primary hover:underline">
                View all {post.commentsCount} comment{post.commentsCount !== 1 ? 's' : ''} →
              </Link>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.article>
      <ReportDialog
        targetType={optionPost.type === 'job' ? 'job' : 'post'}
        targetId={post.id}
        open={reportOpen}
        onOpenChange={setReportOpen}
        hideTrigger
      />

      {/* Boost Dialog */}
      {!hideBoost && <Dialog open={boostOpen} onOpenChange={setBoostOpen}>
        <DialogContent className="rounded-2xl border-border/50 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Rocket className="w-5 h-5 text-orange-500" /> {t('post.boostThisPost', 'Boost this post')}
            </DialogTitle>
            <DialogDescription>
              {t('post.boostDialogDesc', 'Pay once - your post gets boosted immediately upon payment. No review delay.')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {([
              { key: 'starter',   label: t('post.starterBoost', 'Starter Boost'), duration: t('post.durationDays', '{{count}} days', { count: 2 }),  perk: t('post.perkFeedRanking', 'Increased feed ranking'),   emoji: '⚡', price: '$5'  },
              { key: 'growth',    label: t('post.growthBoost', 'Growth Boost'),  duration: t('post.durationDays', '{{count}} days', { count: 7 }),  perk: t('post.perkFeaturedExplore', 'Featured in Explore'),      emoji: '🚀', price: '$15' },
              { key: 'spotlight', label: t('post.spotlight', 'Spotlight'),     duration: t('post.durationDays', '{{count}} days', { count: 15 }), perk: t('post.perkHomepageNewsletter', 'Homepage + newsletter'),    emoji: '🌟', price: '$30' },
            ] as const).map(plan => (
              <button
                key={plan.key}
                onClick={() => setBoostPlan(plan.key)}
                className={`w-full text-left rounded-xl border p-4 transition-all ${
                  boostPlan === plan.key
                    ? 'border-orange-500 bg-orange-500/10'
                    : 'border-border/60 bg-card hover:border-orange-500/50'
                }`}
                data-testid={`boost-plan-${plan.key}`}
              >
                <div className="flex items-center gap-3">
                  <span className="text-2xl">{plan.emoji}</span>
                  <div className="flex-1">
                    <p className="font-semibold">{plan.label}</p>
                    <p className="text-xs text-muted-foreground">{plan.duration} · {plan.perk}</p>
                  </div>
                  <span className={`text-base font-bold ${boostPlan === plan.key ? 'text-orange-500' : 'text-foreground'}`}>{plan.price}</span>
                </div>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground text-center">{t('post.securePayment', 'Secure payment via Flutterwave · No subscription')}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setBoostOpen(false)} className="rounded-xl">{t('common.cancel', 'Cancel')}</Button>
            <Button onClick={handleBoost} disabled={isBoosting} className="rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 text-white border-0">
              {isBoosting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Rocket className="w-4 h-4 mr-2" />}
              {t('post.payAndBoost', 'Pay & Boost')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}

      {/* Why am I seeing this? Dialog */}
      <Dialog open={showWhyDialog} onOpenChange={setShowWhyDialog}>
        <DialogContent className="rounded-2xl border-border/50 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <HelpCircle className="w-5 h-5 text-primary" />
              {t("trust.whySeeing", "Why am I seeing this?")}
            </DialogTitle>
            <DialogDescription>
              {t("trust.whySeeingDesc", "This post appears in your feed because:")}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-xl bg-muted/50 border border-border/50 p-4 text-sm text-foreground font-medium">
            {post.reason && t(`trust.${post.reason}`, post.reason.replace(/_/g, " "))}
          </div>
          {post.reasonDetails && (
            <p className="text-xs text-muted-foreground px-1">{post.reasonDetails}</p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowWhyDialog(false)} className="rounded-xl w-full">{t('post.gotIt', 'Got it')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit history modal */}
      <EditHistoryModal postId={post.id} open={showHistoryModal} onOpenChange={setShowHistoryModal} />

    </>
  );
}
