import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Heart, MessageCircle, Share2, Bookmark, Copy, Check, Repeat2, ShieldCheck, AlertTriangle, HelpCircle, Code2, Clock, Zap, History, Pin, Rocket, Loader2, TrendingUp, BadgeCheck, Eye, Megaphone, Star, Lightbulb, Trophy, Sparkles, Bell, Users, Globe, Lock, ExternalLink, Quote as QuoteIcon, BarChart3 } from 'lucide-react';
import { EditHistoryModal } from './EditHistoryModal';
import type { TrustTier } from './TrustIndicator';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { AttachmentList } from './AttachmentList';
import { readingTimeLabel } from '@/lib/readingTime';
import { useDeletePost, type Post } from '@workspace/api-client-react';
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
import { useI18n, useLang, useT } from '@/lib/i18n';
import { PollBlock, samePollText, type PollData } from '@/components/post/PollBlock';
import { ShareSheet } from './ShareSheet';
import { PostOptionsMenu, type PostOptionAction, type PostOptionPost, type PostOptionsMenuProps } from './PostOptionsMenu';
import { ReportDialog } from '@/components/report/ReportDialog';
import { ImageLightbox } from './ImageLightbox';
import { formatPostTimestamp } from '@/lib/postTimestamp';
import { InlineTranslateButton, useInlineTranslation } from './InlineTranslate';
import { ReactionPicker } from './ReactionPicker';
import { BoostModal } from '@/components/boost/BoostModal';
import { useFeature } from '@/lib/features';
import { isReactionType, optimisticReaction, reactionEmoji, topReactionEmojis, REACTIONS, type ReactionType } from './reactions';

type CtaButton = { label: string; url: string; style: 'primary' | 'secondary' | 'outline' };

type EnrichedPost = Post & {
  repostsCount?: number;
  sharesCount?: number;
  isReposted?: boolean;
  viewerReaction?: string | null;
  reactionCounts?: Partial<Record<ReactionType, number>> | null;
  repostedBy?: { id: number; username: string; displayName: string; avatarUrl?: string | null };
  isSaved?: boolean;
  authorTrustTier?: string | null;
  authorIsOfficial?: boolean;
  authorIsSuperUser?: boolean;
  authorCreatorLevel?: string | null;
  authorTrustScore?: number | null;
  authorIsAi?: boolean;
  isAi?: boolean;
  authorStreakDays?: number;
  hasPoll?: boolean;
  reason?: string;
  reasonDetails?: string;
  editedCount?: number;
  isEdited?: boolean;
  trustScore?: { cis: number; retention: number; tier: TrustTier } | null;
  groupId?: number | null;
  /** Feed payload group context (no per-card fetch). */
  group?: { id: number; name: string; slug?: string | null; avatarUrl?: string | null; privacy?: string | null } | null;
  groupPost?: { type?: string | null; pinned?: boolean; isAnnouncement?: boolean; authorRole?: string | null } | null;
  /** Inline poll payload when the feed provides it. */
  poll?: PollData | null;
  /** Stored link unfurl when the payload provides it (never fetched per row). */
  linkPreview?: { url: string; title?: string | null; description?: string | null; image?: string | null } | null;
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
    author?: { displayName: string; username: string; avatarUrl?: string | null; isAi?: boolean } | null;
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
        <span className="inline-flex items-center ms-1">
          <BadgeCheck className="w-3.5 h-3.5 text-blue-500" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">{t('post.officialAccount', 'Official QuillHive Account')}</TooltipContent>
    </Tooltip>
  );
}

function GroupContextLine({ post }: { post: EnrichedPost }) {
  const t = useT();
  const group = post.group ?? null;
  const groupPost = post.groupPost ?? null;
  if (!group && post.groupId == null && !groupPost) return null;
  const href = group?.slug ? `/g/${encodeURIComponent(group.slug)}` : `/g/${group?.id ?? post.groupId}`;
  const isPrivate = group?.privacy === 'private' || group?.privacy === 'secret';
  const chips: Array<{ key: string; label: string; icon: React.ReactNode }> = [];
  if (groupPost?.pinned) chips.push({ key: 'pinned', label: t('post.pinned', 'Pinned'), icon: <Pin className="h-3 w-3" aria-hidden="true" /> });
  if (groupPost?.isAnnouncement || groupPost?.type === 'announcement') chips.push({ key: 'announcement', label: t('post.categoryAnnouncement', 'Announcement'), icon: <Megaphone className="h-3 w-3" aria-hidden="true" /> });
  if (groupPost?.type === 'question') chips.push({ key: 'question', label: t('post.question', 'Question'), icon: <HelpCircle className="h-3 w-3" aria-hidden="true" /> });
  if (groupPost?.type === 'poll') chips.push({ key: 'poll', label: t('post.poll', 'Poll'), icon: <BarChart3 className="h-3 w-3" aria-hidden="true" /> });
  return (
    <div className="mb-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground" data-testid={`group-context-${post.id}`}>
      <Link href={href} className="flex min-w-0 items-center gap-1.5 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Avatar className="h-[18px] w-[18px] shrink-0">
          <AvatarImage src={group?.avatarUrl ? mediaUrl(group.avatarUrl) : undefined} alt="" />
          <AvatarFallback className="text-[9px]">{(group?.name ?? 'G').slice(0, 1)}</AvatarFallback>
        </Avatar>
        <span className="truncate font-semibold text-foreground/90">{group?.name ?? t('post.groupPost', 'Group post')}</span>
        {isPrivate && (
          <>
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="sr-only">{t('collections.private', 'Private')}</span>
          </>
        )}
      </Link>
      {chips.map((chip) => (
        <span key={chip.key} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-1.5 py-px text-[11px] font-medium text-muted-foreground">
          {chip.icon}{chip.label}
        </span>
      ))}
    </div>
  );
}

function SuperUserBadge({ isSuperUser }: { isSuperUser?: boolean }) {
  const t = useT();
  if (!isSuperUser) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center ms-1"><BadgeCheck className="w-3.5 h-3.5 text-blue-500" /></span>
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

function OfficialPostBanner({ category, boxedRow = false }: { category: string | null | undefined; boxedRow?: boolean }) {
  const t = useT();
  const cfg = CATEGORY_CONFIG[category ?? ""] ?? CATEGORY_CONFIG["announcement"];
  return (
    <div className={`${boxedRow ? '-mx-4 -mt-4 px-4' : '-mx-3.5 -mt-3 px-3.5 sm:-mx-4 sm:px-4'} mb-3 py-2.5 bg-gradient-to-r ${cfg.gradient} border-b ${cfg.borderColor} flex items-center justify-between`}>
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
    apiFetch(`/api/posts/${postId}/cta-click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ label }),
    }).catch(() => {});
  };

  return (
    <div className="flex flex-wrap gap-2 mt-4 mb-1">
      {buttons.map((btn) => {
        const isExternal = btn.url.startsWith('http');
        const baseClasses = "inline-flex min-h-10 items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold transition-all";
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
          <span className="inline-flex items-center ms-1">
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
          <span className="inline-flex items-center ms-1">
            <AlertTriangle className="w-3.5 h-3.5 text-yellow-500" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">{t('post.restrictedAccount', 'Restricted account')}</TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

export function PostCard({ post: initialPost, compact = false, feedStyle = false, hideBoost = false, hideGroupContext = false, extraActions = [] }: { post: EnrichedPost; compact?: boolean; feedStyle?: boolean | 'row' | 'card'; hideAnalytics?: boolean; hideBoost?: boolean; hideReputation?: boolean; hideGroupContext?: boolean; extraActions?: PostOptionsMenuProps['extraActions'] }) {
  const [location, setLocation] = useLocation();
  // Real variant switch: 'row' (or legacy true) = borderless feed row,
  // 'card' (or false) = boxed card (Explore, pinned, detail rails).
  const variant: 'row' | 'card' = feedStyle === true || feedStyle === 'row' ? 'row' : 'card';
  const isRow = variant === 'row';
  const { user: currentUser } = useAuthStore();
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin';
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [post, setPost] = useState<EnrichedPost>(initialPost);
  const [showComments, setShowComments] = useState(false);
  const [inlineComment, setInlineComment] = useState('');
  const [inlineComments, setInlineComments] = useState<Array<{ id: number; content: string; authorName: string }>>([]);
  const [postingComment, setPostingComment] = useState(false);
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
  const boostEnabled = useFeature('boost_enabled');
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
  const lang = useLang();
  const translation = useInlineTranslation('post', post.id, post.content || post.excerpt || '', post.title);
  const { translatedText: translatedContent, translatedTitle, showTranslated } = translation;

  // Blocking an author hides ALL of their mounted cards (feed, trending,
  // search, profile…), not just the card the menu was opened from.
  useEffect(() => {
    const onAuthorBlocked = (event: Event) => {
      const { authorId } = (event as CustomEvent<{ authorId: number }>).detail ?? {};
      if (authorId != null && authorId === initialPost.author.id) setIsHidden(true);
    };
    window.addEventListener('quillhive:author-blocked', onAuthorBlocked);
    return () => window.removeEventListener('quillhive:author-blocked', onAuthorBlocked);
  }, [initialPost.author.id]);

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
    apiFetch(`/api/posts/${post.id}/ab-click/${abVariant}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).catch(() => { /* non-fatal */ });
  };

  const handlePinToGroup = async () => {
    if (!canPinToGroup || !post.groupId) return;
    try {
      const res = await apiFetch(`/api/groups/${post.groupId}/posts/${post.id}/pin`, {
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
      const res = await apiFetch(`/api/posts/${post.id}/repost`, {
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
        title: t("ui.failedToRepost", "Failed to repost"),
        description: error instanceof Error ? error.message : t('post.pleaseTryAgain', 'Please try again.'),
        variant: 'destructive',
      });
    } finally {
      setIsReposting(false);
    }
  };

  const submitInlineComment = async () => {
    const content = inlineComment.trim();
    if (!content || postingComment) return;
    if (!currentUser) { toast({ title: t('post.signInToComment', 'Sign in to comment'), variant: 'destructive' }); return; }
    setPostingComment(true);
    try {
      const res = await apiFetch(`/api/posts/${post.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ content }),
      });
      const data = await res.json().catch(() => null) as { id?: number; content?: string; error?: string } | null;
      if (!res.ok) throw new Error(data?.error || 'Could not post your comment. Please try again.');
      setInlineComments(prev => [...prev, {
        id: Number(data?.id ?? Date.now()),
        content: data?.content ?? content,
        authorName: (currentUser as { displayName?: string; username?: string })?.displayName
          || (currentUser as { username?: string })?.username || 'You',
      }]);
      setPost(p => ({ ...p, commentsCount: (p.commentsCount ?? 0) + 1 }));
      setInlineComment('');
      queryClient.invalidateQueries({ queryKey: [`/api/posts/${post.id}/comments`] });
    } catch (error) {
      toast({ title: t("ui.couldNotPostComment", "Could not post comment"), description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally { setPostingComment(false); }
  };

  const handleSave = async () => {
    if (isSaving) return;
    if (!currentUser) { toast({ title: t('post.signInToSave', 'Sign in to save posts'), variant: 'destructive' }); return; }
    if (!token) { toast({ title: t('post.signInToSave', 'Sign in to save posts'), variant: 'destructive' }); return; }
    setIsSaving(true);
    try {
      const method = post.isSaved ? 'DELETE' : 'POST';
      const res = await apiFetch(`/api/posts/${post.id}/save`, {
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
          title: t("post.saveFailed", "Failed to update saved posts"),
          description: data?.error || `Request failed (HTTP ${res.status}).`,
          variant: 'destructive',
        });
      }
    } catch (error) {
      toast({
        title: t("post.saveFailed", "Failed to update saved posts"),
        description: error instanceof Error ? error.message : t('post.pleaseTryAgain', 'Please try again.'),
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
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
        const res = await apiFetch(`/api/blocks/mute/${optionPost.authorId}`, {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error('Could not mute author');
        setIsHidden(true);
        toast({ title: t('post.authorMuted', 'Author muted'), description: t('post.authorHiddenDesc', 'Their posts will no longer appear in your feed.') });
        break;
      }
      case 'block': {
        if (!currentUser || !token) throw new Error('Sign in to block creators');
        const response = await apiFetch(`/api/blocks/${optionPost.authorId}`, { method: 'POST' });
        const result = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(result?.error ?? 'Could not block author');
        setIsHidden(true);
        window.dispatchEvent(new CustomEvent('quillhive:author-blocked', {
          detail: { authorId: optionPost.authorId },
        }));
        await queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
        await queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: t('post.authorBlocked', 'Author blocked'), description: t('post.authorHiddenDesc', 'Their posts will no longer appear in your feed.') });
        break;
      }
      case 'archive':
      case 'restore': {
        const archived = action === 'archive';
        const response = await apiFetch(`/api/posts/${post.id}/archive`, {
          method: archived ? 'POST' : 'DELETE',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const result = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(result?.error ?? t("ui.couldNotThisPost", "Could not {{v1}} this post.", { v1: archived ? 'archive' : 'restore' }));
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
  const isLongForm = ['article', 'story', 'novel', 'poem'].includes(post.type as string);
  const hasPoll = Boolean(post.hasPoll || post.poll);
  const duplicatePollCopy = Boolean(hasPoll && samePollText(post.title || '', post.content || ''));
  const postBodyTextLength = (post.content || post.excerpt || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .length;
  const canExpandPostBody = !isSpark && postBodyTextLength > 220;
  // Reading time lives in the long-form eyebrow; Sparks/short posts drop it.
  const showMetaReadingTime = !isSpark && !isLongForm && postBodyTextLength > 600;
  const readingLabel = readingTimeLabel(post.content || post.excerpt || '') || t('post.minRead', '{{count}} min read', { count: 1 });
  const authorGroupRole = post.groupPost?.authorRole ?? post.authorGroupRole;
  // Explicit role -> label map: member (and any unknown role) gets no chip,
  // never a Moderator label.
  const groupRoleLabel = authorGroupRole === 'owner'
    ? t('post.groupOwner', 'Owner')
    : authorGroupRole === 'admin'
      ? t('post.groupAdmin', 'Group Admin')
      : authorGroupRole === 'moderator'
        ? t('post.moderator', 'Moderator')
        : null;
  // Suppress the group context line inside that group's own feed.
  const groupRouteKey = location.match(/^\/g\/([^/]+)/)?.[1];
  const inOwnGroupFeed = Boolean(groupRouteKey && (
    groupRouteKey === post.group?.slug || groupRouteKey === String(post.group?.id ?? post.groupId ?? '')
  ));
  const showGroupContext = !hideGroupContext && !inOwnGroupFeed && (post.group != null || post.groupId != null || post.groupPost != null);
  const boxedInRow = isRow && Boolean(post.isSponsored || post.isOfficialPost);
  const linkPreview = (() => {
    const preview = post.linkPreview;
    if (!preview?.url) return null;
    try {
      const parsed = new URL(preview.url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      return { ...preview, hostname: parsed.hostname };
    } catch { return null; }
  })();
  const postTimestamp = formatPostTimestamp(post.createdAt);
  const feelingTag = (post.tags || []).find((t: string) => typeof t === 'string' && t.startsWith('feeling:'));
  const feelingMap: Record<string, { emoji: string; label: string }> = {
    happy: { emoji: '😊', label: t("ui.feelingHappy", "feeling happy") },
    thinking: { emoji: '🤔', label: 'thinking' },
    grateful: { emoji: '🙏', label: t("ui.feelingGrateful", "feeling grateful") },
    excited: { emoji: '🎉', label: 'excited' },
    tired: { emoji: '😴', label: 'tired' },
    inspired: { emoji: '✨', label: t("ui.feelingInspired", "feeling inspired") },
    curious: { emoji: '👀', label: 'curious' },
    love: { emoji: '❤️', label: t("ui.feelingLove", "feeling love") },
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
        data-variant={variant}
        data-testid={`post-card-${post.id}`}
        tabIndex={0}
        aria-label={t('post.openPost', 'Open post')}
        onClick={(event) => {
          if (location.startsWith('/post/')) return;
          if ((event.target as HTMLElement).closest('a,button,input,textarea,select,label,[role="button"],[role="menu"],[role="dialog"],[data-no-post-nav]')) return;
          if (window.getSelection()?.toString()) return;
          handleAbClickTrack();
          setLocation(`/post/${post.id}`);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (!location.startsWith('/post/')) setLocation(`/post/${post.id}`);
          }
        }}
        className={boxedInRow
          ? `my-4 overflow-hidden rounded-2xl border bg-card px-4 py-4 text-card-foreground ${post.isOfficialPost ? 'border-blue-500/30 bg-blue-500/[0.025]' : 'border-border/70'}`
          : isRow
            ? 'cursor-pointer border-b border-border/60 py-3.5 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            : `cursor-pointer overflow-hidden rounded-2xl border bg-card px-3.5 py-3.5 text-card-foreground transition-colors duration-200 sm:px-4 ${
                post.isOfficialPost
                  ? 'border-blue-500/30 bg-blue-500/[0.025]'
                  : 'border-border/70 hover:border-primary/25'
              }`}
      >
        {/* Official Post Banner */}
        {post.isOfficialPost && <OfficialPostBanner category={post.postCategory} boxedRow={boxedInRow} />}

        {/* Context lines: group, then who reshared this into the feed */}
        {showGroupContext && <GroupContextLine post={post} />}

        {post.repostedBy && (
          <div className="mb-2 flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <Repeat2 className="h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden="true" />
            {post.repostedBy.avatarUrl && (
              <Avatar className="h-[18px] w-[18px] shrink-0">
                <AvatarImage src={post.repostedBy.avatarUrl} alt="" />
                <AvatarFallback className="text-[9px]">{(post.repostedBy.displayName || post.repostedBy.username).slice(0, 1)}</AvatarFallback>
              </Avatar>
            )}
            <Link href={`/u/${encodeURIComponent(post.repostedBy.username)}`} className="min-w-0 break-words font-medium hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
              {post.repostedBy.displayName || `@${post.repostedBy.username}`}
            </Link>
            <span className="shrink-0">{t('post.reshared', 'reshared')}</span>
          </div>
        )}

        {/* Header: avatar, name + badges, meta line, menu pinned to the end */}
        <header className="flex min-w-0 items-start gap-3">
          <Link
            href={`/u/${encodeURIComponent(post.author.username)}`}
            className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            <Avatar className="h-9 w-9 ring-2 ring-primary/15 ring-offset-1 ring-offset-background">
              <AvatarImage src={post.author.avatarUrl || ''} alt={post.author.displayName || post.author.username || "Author"} />
              <AvatarFallback className="bg-gradient-to-br from-primary to-accent text-[13px] font-bold text-white">{post.author.displayName.substring(0, 2)}</AvatarFallback>
            </Avatar>
          </Link>

          <div className="min-w-0 flex-1 pt-0.5">
            {/* Name always shows in full: it wraps, and badges wrap around it
                instead of squeezing it into a truncation. */}
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <Link href={`/u/${encodeURIComponent(post.author.username)}`} className="min-w-0 break-words text-[15px] font-bold leading-snug tracking-tight text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
                {post.author.displayName}
              </Link>

              <OfficialBadge isOfficial={post.authorIsOfficial} />
              <SuperUserBadge isSuperUser={post.authorIsSuperUser} />
              {/* Trust score/level lives on the profile only (visibility-gated
                  there); posts show the AI label, never reputation. */}
              <AiBadge isAi={resolveIsAi(post, post.author)} />
              {post.authorTrustTier === 'restricted' && (
                <TrustBadge tier={post.authorTrustTier} isAdmin={isAdmin} />
              )}
              {(post.groupId != null || post.group != null) && groupRoleLabel && (
                <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                  {groupRoleLabel}
                </Badge>
              )}
              {feeling && (
                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                  <span aria-hidden="true">{feeling.emoji}</span> {feeling.label}
                </span>
              )}
            </div>

            {/* Meta line: username, timestamp, reading time, visibility, edited */}
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs leading-relaxed text-muted-foreground">
              <Link href={`/u/${encodeURIComponent(post.author.username)}`} className="max-w-full truncate transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
                @{post.author.username}
              </Link>
              {postTimestamp && (
                <>
                  <span aria-hidden="true" className="shrink-0 text-accent">·</span>
                  <time className="shrink-0 whitespace-nowrap" dateTime={postTimestamp.dateTime} title={postTimestamp.title}>{postTimestamp.label}</time>
                </>
              )}
              {showMetaReadingTime && (
                <>
                  <span aria-hidden="true" className="shrink-0 text-accent">·</span>
                  <span className="shrink-0 whitespace-nowrap">{readingLabel}</span>
                </>
              )}
              {post.visibility && (
                <>
                  <span aria-hidden="true" className="shrink-0 text-accent">·</span>
                  <span
                    className="inline-flex shrink-0 items-center"
                    title={post.visibility === 'private'
                      ? t('collections.private', 'Private')
                      : post.visibility === 'followers'
                        ? t('profile.followers', 'Followers')
                        : t('collections.public', 'Public')}
                  >
                    {post.visibility === 'private'
                      ? <Lock className="h-3 w-3" aria-hidden="true" />
                      : post.visibility === 'followers'
                        ? <Users className="h-3 w-3" aria-hidden="true" />
                        : <Globe className="h-3 w-3" aria-hidden="true" />}
                    <span className="sr-only">
                      {post.visibility === 'private'
                        ? t('collections.private', 'Private')
                        : post.visibility === 'followers'
                          ? t('profile.followers', 'Followers')
                          : t('collections.public', 'Public')}
                    </span>
                  </span>
                </>
              )}
              {(post.isEdited || (post.editedCount ?? 0) > 0) && (
                <>
                  <span aria-hidden="true" className="shrink-0 text-accent">·</span>
                  {isOwner ? (
                    <button type="button" onClick={(event) => { event.stopPropagation(); setShowHistoryModal(true); }} className="shrink-0 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm" aria-label={t('post.viewEditHistory', 'View edit history')}>
                      {t('post.edited', 'Edited')}
                    </button>
                  ) : (
                    <span className="shrink-0">{t('post.edited', 'Edited')}</span>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="-me-1.5 -mt-1 shrink-0">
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
        </header>

        {/* Sponsored disclosure sits directly under the header */}
        {post.isSponsored && post.sponsorName && (
          <div
            className="mt-3 flex items-center gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs text-foreground/80"
            data-testid="strip-sponsor"
          >
            {post.sponsorLogoUrl ? (
              <img
                src={post.sponsorLogoUrl}
                alt={post.sponsorName}
                className="h-5 w-5 shrink-0 rounded object-cover"
                loading="lazy"
              />
            ) : (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-amber-500/20 text-[10px] font-bold text-amber-600 dark:text-amber-300">
                {post.sponsorName.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="shrink-0 text-muted-foreground">{t('post.presentedBy', 'Presented by')}</span>
            {post.sponsorUrl ? (
              <a
                href={post.sponsorUrl}
                target="_blank"
                rel="noopener noreferrer sponsored"
                onClick={(e) => e.stopPropagation()}
                className="truncate font-medium text-amber-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm dark:text-amber-300"
                data-testid="link-sponsor"
              >
                {post.sponsorName}
              </a>
            ) : (
              <span className="truncate font-medium text-foreground">{post.sponsorName}</span>
            )}
          </div>
        )}

        {/* Body: title, text, See more/less, Translate, tags */}
        <div className="mt-2.5">
          <Link href={`/post/${post.id}`} className="group block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={handleAbClickTrack}>
            {isLongForm && (
              <p className="mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.08em] text-primary" data-testid={`post-type-eyebrow-${post.id}`}>
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                {t(`post.type.${post.type}`, String(post.type))} · {readingLabel}
              </p>
            )}
            {!isSpark && (post.title || abDisplayedTitle) && (
              <h2 className={`mb-1 line-clamp-2 font-bold leading-snug tracking-tight text-foreground transition-colors group-hover:text-primary ${isLongForm ? 'font-serif text-[19px]' : 'text-base'}`}>
                {showTranslated && translatedTitle ? translatedTitle : abDisplayedTitle || post.title}
              </h2>
            )}

            {duplicatePollCopy ? null : isSpark ? (
              <p className="whitespace-pre-wrap text-[15px] leading-[1.55] text-foreground">
                {renderHashtags(showTranslated && translatedContent ? translatedContent : post.content || '')}
              </p>
            ) : (
              <div className="text-[15px] leading-[1.55] text-foreground/85">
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
          </Link>

          {canExpandPostBody && (
            <button
              type="button"
              aria-expanded={bodyExpanded}
              onClick={(event) => {
                // Expand/collapse inline in place; never navigate.
                event.preventDefault();
                event.stopPropagation();
                setBodyExpanded((expanded) => !expanded);
              }}
              className="-ms-2 mt-0.5 inline-flex min-h-11 items-center rounded-md px-2 text-sm font-semibold text-primary transition-colors hover:text-primary/80 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`button-post-body-expand-${post.id}`}
            >
              {bodyExpanded ? t('post.seeLess', 'See less') : t('post.seeMore', 'See more')}
            </button>
          )}

          {translation.offer && (
            <div className="mt-1.5">
              <InlineTranslateButton translation={translation} />
            </div>
          )}

          {post.tags && post.tags.filter((tag: string) => !tag.startsWith('feeling:')).length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {post.tags.filter((tag: string) => !tag.startsWith('feeling:')).slice(0, 5).map((tag: string) => {
                const cleanTag = tag.replace(/^#/, '').toLowerCase();
                return (
                  <Link
                    key={cleanTag}
                    href={`/topics/${cleanTag}`}
                    onClick={(e: React.MouseEvent) => e.stopPropagation()}
                    className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Badge
                      variant="outline"
                      className="cursor-pointer rounded-full border-primary/20 bg-primary/[0.04] px-2 py-0 text-[11px] font-medium text-primary/90 transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                    >
                      #{cleanTag}
                    </Badge>
                  </Link>
                );
              })}
            </div>
          )}
          {isBoostActive && !hideBoost && (
            <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-1">
              <Sparkles className="h-3 w-3 text-violet-400" aria-hidden="true" />
              <span className="text-[10px] font-medium text-violet-600 dark:text-violet-200">
                {t('post.boosted', 'Boosted')}{boostTimeLeft ? ` · ${boostTimeLeft}` : ''}
              </span>
            </div>
          )}
        </div>

        {/* Media block: cover image, attachments, poll, quoted post.
            Kept outside the post link so lightbox/attachment/poll/quote
            clicks do their own thing instead of also navigating. */}
        {(post.imageUrl || parsedAttachments.length > 0 || hasPoll || post.quotedPost || linkPreview) && (
          <div data-testid={`post-media-${post.id}`}>
            {post.imageUrl && (
              <div className={isRow
                ? 'relative mt-3 aspect-[16/9] w-full overflow-hidden rounded-xl bg-muted ring-1 ring-inset ring-border/50'
                : 'relative -mx-1.5 mt-3 aspect-[16/9] overflow-hidden rounded-xl bg-muted ring-1 ring-inset ring-border/50 sm:-mx-2'}>
                <ImageLightbox
                  src={post.imageUrl}
                  alt={post.title || t('post.imageAlt', 'Post image')}
                  className="h-full w-full"
                  imageClassName="h-full w-full object-cover transition-transform duration-500 hover:scale-[1.03]"
                />
                {isBoostActive && !hideBoost && (
                  <div className="absolute bottom-3 end-3 inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-500/15 px-2 py-1 backdrop-blur-sm">
                    <Sparkles className="h-3 w-3 text-violet-400" aria-hidden="true" />
                    <span className="text-[10px] font-medium text-violet-200">{t('post.boosted', 'Boosted')}</span>
                  </div>
                )}
              </div>
            )}

            {parsedAttachments.length > 0 && (
              <div className="mt-3">
                <AttachmentList attachments={parsedAttachments} row={isRow} />
              </div>
            )}

            {hasPoll && (
              <div onClick={e => e.stopPropagation()}>
                <PollBlock postId={post.id} postTitle={post.title} postContent={post.content} initialData={post.poll ?? null} feed />
              </div>
            )}

            {linkPreview && (
              <a
                href={linkPreview.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="group relative mt-3 flex items-center gap-3 overflow-hidden rounded-xl border border-primary/20 bg-gradient-to-br from-primary/[0.05] to-accent/[0.05] p-3 ps-4 no-underline transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`post-link-preview-${post.id}`}
              >
                <span aria-hidden="true" className="absolute inset-y-0 start-0 w-1 bg-gradient-to-b from-primary to-accent" />
                {linkPreview.image ? (
                  <img src={linkPreview.image} alt="" loading="lazy" className="h-[72px] w-[72px] shrink-0 rounded-lg object-cover ring-1 ring-inset ring-border/50 sm:h-20 sm:w-24" />
                ) : (
                  <span aria-hidden="true" className="flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary sm:h-20 sm:w-24">
                    <ExternalLink className="h-5 w-5" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-primary">
                    <span className="min-w-0 truncate">{linkPreview.hostname}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </span>
                  <span className="mt-0.5 line-clamp-2 text-sm font-bold leading-snug text-foreground group-hover:text-primary">{linkPreview.title || linkPreview.hostname}</span>
                  {linkPreview.description && <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{linkPreview.description}</span>}
                </span>
              </a>
            )}

            {post.quotedPost && (
              <Link
                href={`/post/${post.quotedPost.id}`}
                onClick={(e) => e.stopPropagation()}
                className="relative mt-3 block overflow-hidden rounded-xl border border-primary/15 bg-primary/[0.03] p-3 ps-4 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden="true" className="absolute inset-y-0 start-0 w-1 bg-gradient-to-b from-primary to-accent" />
                <div className="mb-2 flex items-center gap-2">
                  <QuoteIcon className="h-3.5 w-3.5 shrink-0 text-primary/60" aria-hidden="true" />
                  {post.quotedPost.author?.username ? (
                    <Link href={`/u/${encodeURIComponent(post.quotedPost.author.username)}`} onClick={(event) => event.stopPropagation()} className="flex min-w-0 items-center gap-2 transition-colors hover:text-primary">
                      <Avatar className="h-6 w-6">
                        <AvatarImage src={post.quotedPost.author?.avatarUrl || ''} alt="" />
                        <AvatarFallback className="text-[10px]">{post.quotedPost.author?.displayName?.slice(0, 2)}</AvatarFallback>
                      </Avatar>
                      <span className="break-words text-xs font-semibold">{post.quotedPost.author?.displayName || 'Original post'}</span>
                      <span className="truncate text-xs text-muted-foreground">@{post.quotedPost.author.username}</span>
                    </Link>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar className="h-6 w-6">
                        <AvatarImage src={post.quotedPost.author?.avatarUrl || ''} alt="" />
                        <AvatarFallback className="text-[10px]">{post.quotedPost.author?.displayName?.slice(0, 2)}</AvatarFallback>
                      </Avatar>
                      <span className="break-words text-xs font-semibold">{post.quotedPost.author?.displayName || 'Original post'}</span>
                    </div>
                  )}
                </div>
                {post.quotedPost.title && (
                  <p className="mb-1 line-clamp-1 text-sm font-semibold text-foreground">{post.quotedPost.title}</p>
                )}
                <p className="line-clamp-3 text-sm leading-relaxed text-muted-foreground">{post.quotedPost.excerpt || post.quotedPost.content}</p>
                {post.quotedPost.imageUrl && (
                  <ImageLightbox
                    src={post.quotedPost.imageUrl}
                    alt={t("ui.quotedPostImage", "Quoted post image")}
                    className="mt-2.5 h-20 w-28 overflow-hidden rounded-xl"
                    imageClassName="h-full w-full object-cover"
                  />
                )}
              </Link>
            )}
          </div>
        )}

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

        {/* Action row: hairline-separated, evenly distributed icon actions */}
        <footer className={isRow ? 'mt-1.5' : 'mt-2.5 border-t border-border/60 pt-1'}>
          <div className="flex items-center gap-0.5 text-muted-foreground">
            {post.likesEnabled !== false && (
              <div
                className="relative"
                onMouseEnter={() => {
                  clearHoldTimer();
                  holdTimerRef.current = window.setTimeout(() => setPickerOpen(true), 350);
                }}
                onMouseLeave={() => { clearHoldTimer(); setPickerOpen(false); }}
              >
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
                  title={reactionCounts && Object.values(reactionCounts).some((n) => (n ?? 0) > 0)
                    ? REACTIONS.filter((r) => (reactionCounts[r.type] ?? 0) > 0).map((r) => `${r.emoji} ${reactionCounts[r.type]}`).join('  ')
                    : t('post.chooseReaction', 'Hold or hover for more reactions')}
                  aria-label={viewerReaction
                    ? `${t(REACTIONS.find(r => r.type === viewerReaction)?.labelKey ?? 'post.like', 'Like')}${optimisticLikes > 0 ? ` (${optimisticLikes})` : ''}`
                    : `${t('post.like', 'Like')}${optimisticLikes > 0 ? ` (${optimisticLikes})` : ''}`}
                  aria-pressed={optimisticLiked}
                  aria-haspopup="true"
                  aria-expanded={pickerOpen}
                  className={`flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-2 text-[13px] font-medium tabular-nums transition-colors select-none [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    optimisticLiked
                      ? 'text-rose-500 bg-rose-500/10'
                      : 'hover:text-rose-500 hover:bg-rose-500/10'
                  }`}
                  data-testid={`button-like-${post.id}`}
                >
                  {viewerReaction && viewerReaction !== 'like' ? (
                    <span aria-hidden="true" className="text-base leading-none">{reactionEmoji(viewerReaction)}</span>
                  ) : (
                    <Heart className={`h-[17px] w-[17px] ${optimisticLiked ? 'fill-current' : ''}`} strokeWidth={1.75} aria-hidden="true" />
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
              className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-2 text-[13px] font-medium tabular-nums transition-colors hover:text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <MessageCircle className={`h-[17px] w-[17px] ${showComments ? 'fill-primary/20 text-primary' : ''}`} strokeWidth={1.75} aria-hidden="true" />
              {post.commentsCount > 0 && <span>{post.commentsCount}</span>}
            </button>}

            {post.repostsEnabled !== false && <button
              type="button"
              onClick={() => void handleRepost()}
              disabled={isReposting}
              title={post.isReposted ? t('post.undoRepost', 'Undo repost') : t('post.repost', 'Repost')}
              aria-label={`${post.isReposted ? t('post.undoRepost', 'Undo repost') : t('post.repost', 'Repost')}${(post.repostsCount ?? 0) > 0 ? ` (${post.repostsCount})` : ''}`}
              aria-pressed={Boolean(post.isReposted)}
              className={`flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-2 text-[13px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                post.isReposted
                  ? 'text-primary bg-primary/10'
                  : 'hover:text-primary hover:bg-primary/10'
              }`}
              data-testid={`button-repost-${post.id}`}
            >
              <Repeat2 className={`h-[17px] w-[17px] ${post.isReposted ? 'stroke-[2.5]' : ''}`} strokeWidth={1.75} aria-hidden="true" />
              {(post.repostsCount ?? 0) > 0 && <span>{post.repostsCount}</span>}
            </button>}

            {isRow && post.sharingEnabled !== false && (
              <ShareSheet
                postId={post.id}
                title={post.title || undefined}
                trigger={(
                  <button
                    type="button"
                    onClick={(event) => event.stopPropagation()}
                    title={t('post.share', 'Share')}
                    aria-label={`${t('post.share', 'Share')}${(post.sharesCount ?? 0) > 0 ? ` (${post.sharesCount})` : ''}`}
                    className="ms-auto flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-2 text-[13px] font-medium tabular-nums transition-colors hover:text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid={`button-share-${post.id}`}
                  >
                    <Share2 className="h-[17px] w-[17px]" strokeWidth={1.75} aria-hidden="true" />
                    {(post.sharesCount ?? 0) > 0 && <span>{post.sharesCount}</span>}
                  </button>
                )}
              />
            )}
          </div>
        </footer>

        {/* Visibility signal (owner only or if viewsCount available) */}
        {(((isOwner || isAdmin) && (post.viewsCount ?? 0) > 0) || (post.viewsCount ?? 0) >= 100) && (
          <div className={isRow ? 'mt-1 flex items-center gap-2 pb-1' : 'mt-2 flex items-center gap-2 border-t border-border/50 pt-2.5'}>
            <Eye className="w-3.5 h-3.5 text-muted-foreground" />
            {(post.viewsCount ?? 0) > 0 ? (
              <span className="text-xs text-muted-foreground">
                {t('post.seenBy', 'Seen by {{count}} people', { count: (post.viewsCount ?? 0).toLocaleString(lang) })}
              </span>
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
              className={isRow ? 'mt-1' : 'mt-3 border-t border-border/50 pt-3'}
            >
              <div className="space-y-2 px-1 pb-2" onClick={(e) => e.stopPropagation()}>
                {inlineComments.map(c => (
                  <div key={c.id} className="rounded-xl bg-muted/50 px-3 py-2 text-sm">
                    <span className="font-semibold">{c.authorName}</span>{' '}
                    <span className="whitespace-pre-wrap break-words">{c.content}</span>
                  </div>
                ))}
                {post.commentsEnabled === false ? (
                  <p className="text-sm text-muted-foreground">{t("ui.commentsAreTurnedOffForThis", "Comments are turned off for this post.")}</p>
                ) : currentUser ? (
                  <div className="flex items-end gap-2">
                    <textarea
                      value={inlineComment}
                      onChange={(e) => setInlineComment(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submitInlineComment(); } }}
                      placeholder={t("ui.writeAComment", "Write a comment…")}
                      aria-label={t("ui.writeAComment2", "Write a comment")}
                      rows={2}
                      maxLength={2000}
                      className="min-h-11 flex-1 resize-none rounded-xl border border-input bg-background px-3 py-2 text-base sm:text-sm"
                    />
                    <button
                      type="button"
                      disabled={!inlineComment.trim() || postingComment}
                      onClick={() => void submitInlineComment()}
                      className="min-h-11 shrink-0 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50"
                    >
                      {postingComment ? t("ui.posting2", "Posting…") : t("post.comment", "Comment")}
                    </button>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{t("ui.signInToJoinTheConversation", "Sign in to join the conversation.")}</p>
                )}
                <Link href={`/post/${post.id}`} className="flex min-h-11 items-center justify-center text-sm text-primary hover:underline">
                  
                  {t("common.viewAll", "View all")} {post.commentsCount} comment{post.commentsCount !== 1 ? 's' : ''} →
                </Link>
              </div>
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

      {/* Boost Dialog: shared modal so both Flutterwave and Stripe work here */}
      {!hideBoost && boostEnabled && boostOpen && (
        <BoostModal
          postId={post.id}
          postTitle={post.title || 'Untitled post'}
          onClose={() => setBoostOpen(false)}
          onSuccess={() => {
            setIsBoostActive(true);
            void queryClient.invalidateQueries();
          }}
        />
      )}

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
