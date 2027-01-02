import { useState, useEffect, useRef } from 'react';
import { identityLabel } from '@/lib/identity';
import { Timestamp } from '@/lib/postTimestamp';
import { useRoute, Link, useLocation, useSearch } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useGetUserByUsername, useFollowUser } from '@workspace/api-client-react';
import { useAuthStore } from '@/store/auth';
import { AppLayout } from '@/components/layout/AppLayout';
import { PostCard } from '@/components/post/PostCard';
import { PostCardSkeleton } from '@/components/skeletons';
import { ReviewSection } from '@/components/reviews/ReviewSection';
import { FollowListDialog } from '@/components/profile/FollowListDialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ToastAction } from '@/components/ui/toast';
import { useToast } from '@/hooks/use-toast';
import {
  MapPin, Link as LinkIcon, Calendar, UserPlus, UserCheck, Plus, Loader2, Handshake,
  Pencil, X, ExternalLink, Sparkles, Globe, Facebook, Linkedin, Twitter, Instagram,
  MessageCircle, Zap, Camera, Share2, MoreHorizontal, Download, Ban, VolumeX, ShieldCheck,
  Copy, QrCode, Eye, Flag,
} from 'lucide-react';
import { format } from 'date-fns';
import { apiFetch, apiUrl, getStoredToken, mediaUrl } from '@/lib/api';
import { uploadFile } from '@/lib/uploadFile';
import { useT } from '@/lib/i18n';
import { BackButton } from '@/components/ui/BackButton';
import { ReportDialog } from '@/components/report/ReportDialog';
import { TrustBadge, type TrustBadgeData } from '@/components/trust/TrustBadge';
import { useFeature } from '@/lib/features';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { ProfileAchievements } from '@/components/profile/ProfileAchievements';
import WritingStreakWidget from '@/components/profile/WritingStreakWidget';
import QRCode from 'qrcode';

interface CreatorProfile {
  skills: string[]; links: { label: string; url: string }[];
  verified: boolean; isAvailableForHire: boolean; availableFor: string[];
}

interface ProfilePost {
  id: number;
  authorId?: number;
  type: string;
  visibility?: 'public' | 'followers' | 'private';
  title?: string | null;
  content?: string | null;
  excerpt?: string | null;
  imageUrl?: string | null;
  attachments?: Array<{ url: string; mimeType: string; filename?: string }> | string | null;
  createdAt: string;
  likesCount?: number;
  commentsCount?: number;
  isLiked?: boolean;
  isPublished?: boolean;
}

interface ExtendedProfileData {
  user: {
    id: number;
    username: string;
    email: string;
    displayName: string;
    bio?: string | null;
    avatarUrl?: string | null;
    coverUrl?: string | null;
    website?: string | null;
    location?: string | null;
    country?: string | null;
    headline?: string | null;
    identityType?: string | null;
    facebook?: string | null;
    linkedin?: string | null;
    twitter?: string | null;
    instagram?: string | null;
    followersCount: number;
    followingCount: number;
    postsCount: number;
    isFollowing: boolean;
    createdAt: string;
    isPremium?: boolean;
    isAi?: boolean;
    isOfficialAccount?: boolean;
    trustBadge?: TrustBadgeData | null;
  };
  workHistory?: Array<{
    title: string;
    organization: string;
    startYear: number;
    endYear: number | null;
    description?: string | null;
  }>;
  educationHistory?: Array<{
    school: string;
    degree: string;
    field?: string | null;
    startYear: number;
    endYear: number | null;
    description?: string | null;
  }>;
  creatorProfile?: CreatorProfile | null;
}


const AVAILABLE_FOR_OPTIONS = [
  { id: 'collaborations', labelKey: 'profile.availableFor.collaborations', displayLabelKey: 'profile.availableForDisplay.collaborations', label: 'Collaborations', displayLabel: 'Collaboration Ready', icon: '🤝' },
  { id: 'commissions', labelKey: 'profile.availableFor.commissions', displayLabelKey: 'profile.availableForDisplay.commissions', label: 'Commissions', displayLabel: 'Available for Commissions', icon: '💰' },
  { id: 'freelance', labelKey: 'profile.availableFor.freelance', displayLabelKey: 'profile.availableForDisplay.freelance', label: 'Freelance', displayLabel: 'Accepting Creative Projects', icon: '🧑‍💻' },
  { id: 'beta_readers', labelKey: 'profile.availableFor.beta_readers', displayLabelKey: 'profile.availableForDisplay.beta_readers', label: 'Beta Readers', displayLabel: 'Seeking Beta Readers', icon: '📖' },
  { id: 'editing', labelKey: 'profile.availableFor.editing', displayLabelKey: 'profile.availableForDisplay.editing', label: 'Editing', displayLabel: 'Accepting Editing Work', icon: '✏️' },
  { id: 'sponsorships', labelKey: 'profile.availableFor.sponsorships', displayLabelKey: 'profile.availableForDisplay.sponsorships', label: 'Sponsorships', displayLabel: 'Available for others to find', icon: '🌟' },
];

export default function Profile() {
  const [, profileParams] = useRoute('/profile/:username');
  const [, publicParams] = useRoute('/u/:username');
  const [, navigate] = useLocation();
  const search = useSearch();
  const { user: currentUser } = useAuthStore();
  const queryClient = useQueryClient();
  const username = profileParams?.username || publicParams?.username || currentUser?.username || '';
  const { toast } = useToast();
  const t = useT();
  const profileCvEnabled = useFeature('profile_cv_enabled');
  const profileCvPremiumOnly = useFeature('profile_cv_premium_only');
  const isOwnProfile = currentUser?.username === username;
  const [visitorView, setVisitorView] = useState(false);
  const isMe = isOwnProfile && !visitorView;
  const token = getStoredToken();
  const coverInputRef = useRef<HTMLInputElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [coverImageError, setCoverImageError] = useState(false);

  async function handleImageUpload(file: File, type: 'avatar' | 'cover') {
    const setLoading = type === 'avatar' ? setUploadingAvatar : setUploadingCover;
    if (!file.type.startsWith('image/')) {
      toast({ title: t("groups.selectImage", "Please select an image"), variant: 'destructive' });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast({ title: t("profile.imageMustBeUnder10MB", "Image must be under 10 MB"), variant: 'destructive' });
      return;
    }
    setLoading(true);
    try {
      const uploaded = await uploadFile(file, 'profile');
      const url = uploaded.url;
      const field = type === 'avatar' ? 'avatarUrl' : 'coverUrl';

      const profileRes = await apiFetch('/api/users/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: url }),
      });
      const updatedUser = await profileRes.json().catch(() => null);
      if (!profileRes.ok) throw new Error(updatedUser?.error || 'Profile update failed');

      queryClient.setQueryData(['/api/users/' + username], (previous: ExtendedProfileData | undefined) => (
        previous
          ? { ...previous, user: { ...previous.user, [field]: url } }
          : previous
      ));
      const authUser = useAuthStore.getState().user;
      if (authUser && isMe) {
        useAuthStore.setState({ user: { ...authUser, ...updatedUser, [field]: url } });
      }

      toast({ title: t("profile.photoUpdated", "{{v1}} photo updated", { v1: type === 'avatar' ? 'Profile' : 'Cover' }) });
      void refetch();
    } catch (error) {
      toast({
        title: t("upload.uploadFailed", "Upload failed"),
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }

  const { data: rawData, isLoading, isError, refetch } = useGetUserByUsername(username);
  const data = rawData as ExtendedProfileData | undefined;
  const { mutate: toggleFollow, isPending: isFollowing } = useFollowUser({ mutation: { onSuccess: () => refetch() } });

  const shareProfile = async () => {
    if (!data?.user) return;
    const url = `${window.location.origin}/profile/${encodeURIComponent(data.user.username)}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: `${data.user.displayName} on QuillHive`, text: t("profile.findThisVoiceOnQuillHive", "Find this voice on QuillHive."), url });
        toast({ title: t("profile.profileShared", "Profile shared") });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        toast({ title: t("profile.profileLinkCopied", "Profile link copied"), description: t("profile.yourQuillHiveProfileIsReadyTo", "Your QuillHive profile is ready to share.") });
      } else {
        throw new Error('Sharing is not available in this browser.');
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      toast({ title: t("profile.couldNotShareProfile", "Could not share profile"), description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    }
  };

  const profileUrl = () => `${window.location.origin}/profile/${encodeURIComponent(data?.user?.username ?? username)}`;
  const copyProfileLink = async () => {
    try {
      await navigator.clipboard.writeText(profileUrl());
      toast({ title: t("profile.profileLinkCopied", "Profile link copied"), description: profileUrl() });
    } catch {
      toast({ title: t("post.couldNotCopyLink", "Could not copy link"), description: profileUrl(), variant: 'destructive' });
    }
  };
  const [profileCodeUrl, setProfileCodeUrl] = useState<string | null>(null);
  const openProfileCode = async () => {
    try {
      setProfileCodeUrl(await QRCode.toDataURL(profileUrl(), { width: 260, margin: 1 }));
    } catch {
      toast({ title: t("profile.couldNotCreateProfileCode", "Could not create profile code"), variant: 'destructive' });
    }
  };

  useEffect(() => {
    setCoverImageError(false);
  }, [data?.user?.coverUrl, data?.user?.avatarUrl]);

  const [endorsements, setEndorsements] = useState<Record<string, number>>({});

  const [profileContentPosts, setProfileContentPosts] = useState<ProfilePost[]>([]);
  const [profileContentLoading, setProfileContentLoading] = useState(false);
  const [profileContentPage, setProfileContentPage] = useState(1);
  const [profileTab, setProfileTab] = useState(() => {
    const tab = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '').get('tab');
    return ['sparks', 'about', 'media'].includes(tab ?? '') ? tab as string : 'posts';
  });
  const [profileContentHasMore, setProfileContentHasMore] = useState(false);
  const [profileContentLoadingMore, setProfileContentLoadingMore] = useState(false);
  const [profileContentError, setProfileContentError] = useState(false);
  const [profileContentRetryCount, setProfileContentRetryCount] = useState(0);

  // Creator profile state
  const [creatorProfile, setCreatorProfile] = useState<CreatorProfile>({ skills: [], links: [], verified: false, isAvailableForHire: false, availableFor: [] });
  const [isEditCreatorOpen, setIsEditCreatorOpen] = useState(false);
  const [creatorForm, setCreatorForm] = useState({ skills: '', links: '', isAvailableForHire: false, availableFor: [] as string[] });
  const [isSavingCreator, setIsSavingCreator] = useState(false);

  // Collaboration state
  const [isCollaborateOpen, setIsCollaborateOpen] = useState(false);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [followList, setFollowList] = useState<'followers' | 'following' | null>(null);
  const [collaborateMsg, setCollaborateMsg] = useState('');
  const [isSendingCollab, setIsSendingCollab] = useState(false);
  const [isOpeningMessage, setIsOpeningMessage] = useState(false);
  const [isBlocked, setIsBlocked] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [safetyPending, setSafetyPending] = useState(false);

  useEffect(() => {
    if (!currentUser || isMe || !data?.user?.id) return;
    let cancelled = false;
    Promise.all([
      apiFetch('/api/blocks').then(r => r.ok ? r.json() : null).catch(() => null),
      apiFetch('/api/blocks/muted').then(r => r.ok ? r.json() : null).catch(() => null),
    ]).then(([blockedData, mutedData]) => {
      if (cancelled) return;
      const blockedIds: number[] = Array.isArray(blockedData)
        ? blockedData.map((row: any) => row?.id ?? row?.blockedId).filter(Boolean)
        : Array.isArray(blockedData?.blocked)
          ? blockedData.blocked.map((row: any) => row?.id ?? row?.blockedId).filter(Boolean)
          : Array.isArray(blockedData?.blockedUserIds) ? blockedData.blockedUserIds : [];
      const mutedIds: number[] = Array.isArray(mutedData?.mutedUserIds)
        ? mutedData.mutedUserIds
        : Array.isArray(mutedData?.muted)
          ? mutedData.muted.map((row: any) => row?.id).filter(Boolean)
          : [];
      setIsBlocked(blockedIds.includes(data.user.id));
      setIsMuted(mutedIds.includes(data.user.id));
    });
    return () => { cancelled = true; };
  }, [currentUser, isMe, data?.user?.id]);

  const toggleSafety = async (kind: 'block' | 'mute') => {
    if (!data?.user?.id || safetyPending) return;
    if (!currentUser) {
      toast({ title: t("profile.signInToUseBlockAnd", "Sign in to use block and mute"), variant: 'destructive' });
      return;
    }
    const active = kind === 'block' ? isBlocked : isMuted;
    if (kind === 'block' && !active &&
        !window.confirm(t("profile.blockTheyWillNotBeAble", "Block {{v1}}? They will not be able to interact with you, and you will stop seeing their posts.", { v1: data.user.displayName }))) {
      return;
    }
    setSafetyPending(true);
    const url = kind === 'block' ? `/api/blocks/${data.user.id}` : `/api/blocks/mute/${data.user.id}`;
    try {
      const res = await apiFetch(url, { method: active ? 'DELETE' : 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (kind === 'block') {
        setIsBlocked(!active);
        if (!active) {
          window.dispatchEvent(new CustomEvent('quillhive:author-blocked', { detail: { authorId: data.user.id } }));
        }
        toast({ title: active ? 'Unblocked' : 'Blocked', description: active ? undefined : 'Their posts are hidden from your feeds.' });
        void refetch();
      } else {
        setIsMuted(!active);
        toast({ title: active ? 'Unmuted' : 'Muted', description: active ? undefined : 'Their posts are hidden from your feeds. They are not notified.' });
      }
    } catch {
      toast({ title: t("profile.couldNot", "Could not {{v1}}", { v1: active ? 'undo' : kind }), description: t("ui.nothingWasChanged", "Nothing was changed."), variant: 'destructive' });
    } finally { setSafetyPending(false); }
  };

  useEffect(() => {
    const action = new URLSearchParams(search).get("action");
    if (action === "collaborate" && !isMe && data?.user?.id) setIsCollaborateOpen(true);
  }, [search, isMe, data?.user?.id]);

  useEffect(() => {
    let creatorProfileRequestCancelled = false;
    if (data?.user?.username) {
      apiFetch(`/api/users/${encodeURIComponent(data.user.username)}/endorsements`)
        .then(r => r.ok ? r.json() : { endorsements: [] })
        .then((d: { endorsements?: Array<{ skill: string; count: number }> } | Array<{ skill: string; count: number }>) => {
          const map: Record<string, number> = {};
          const endorsements = Array.isArray(d) ? d : Array.isArray(d?.endorsements) ? d.endorsements : [];
          // Endorsement skills are stored lowercase; key the map the same
          // way so "Writing" matches its "writing" endorsements.
          endorsements.forEach((e) => { map[e.skill.toLowerCase()] = e.count; });
          setEndorsements(map);
        })
        .catch(() => {});
    }
    if (data?.user?.id) {
      setProfileContentLoading(true);
      setProfileContentError(false);
      setProfileContentPage(1);
      setProfileContentPosts([]);
      apiFetch(`/api/users/${encodeURIComponent(data.user.username)}/posts?page=1&limit=30`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        .then(r => { if (!r.ok) throw new Error('Could not load profile posts'); return r.json(); })
        .then(d => {
          const posts = Array.isArray(d?.posts) ? d.posts : [];
          setProfileContentPosts(posts.filter((post: ProfilePost) => post.authorId === data.user.id));
          setProfileContentPage(Number(d?.page) || 1);
          setProfileContentHasMore(Boolean(d?.hasMore));
        })
        .catch(() => { setProfileContentPosts([]); setProfileContentHasMore(false); setProfileContentError(true); })
        .finally(() => setProfileContentLoading(false));
    }
    const cp = (data as { creatorProfile?: CreatorProfile })?.creatorProfile;
    if (cp) setCreatorProfile(cp);
    else if (data?.user?.username) {
      apiFetch(`/api/users/${encodeURIComponent(data.user.username)}/creator`)
        .then(response => {
          if (!response.ok) throw new Error("Could not load creator profile");
          return response.json();
        })
        .then((profile: CreatorProfile) => {
          if (!creatorProfileRequestCancelled) {
            setCreatorProfile({
              ...profile,
              skills: profile.skills || [],
              links: profile.links || [],
              availableFor: profile.availableFor || [],
            });
          }
        })
        .catch(error => {
          if (!creatorProfileRequestCancelled) {
            toast({
              title: t("profile.couldNotLoadCreatorProfile", "Could not load creator profile"),
              description: error instanceof Error ? error.message : "Please try again.",
              variant: "destructive",
            });
          }
        });
    }
    // Skills/endorsements/availability are not earnings: they stay
    // visible and editable while creator income is off.

    return () => { creatorProfileRequestCancelled = true; };
  }, [data?.user?.id, data?.user?.username, token, toast, profileContentRetryCount]);

  const loadMoreProfilePosts = async () => {
    if (!data?.user?.username || profileContentLoadingMore || !profileContentHasMore) return;
    const nextPage = profileContentPage + 1;
    setProfileContentLoadingMore(true);
    try {
      const response = await apiFetch(`/api/users/${encodeURIComponent(data.user.username)}/posts?page=${nextPage}&limit=30`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error('Could not load more posts');
      const result = await response.json();
      const nextPosts = Array.isArray(result?.posts) ? result.posts.filter((post: ProfilePost) => post.authorId === data.user.id) : [];
      setProfileContentPosts(current => {
        const existingIds = new Set(current.map(post => post.id));
        return [...current, ...nextPosts.filter((post: ProfilePost) => !existingIds.has(post.id))];
      });
      setProfileContentPage(Number(result?.page) || nextPage);
      setProfileContentHasMore(Boolean(result?.hasMore));
    } catch (error) {
      toast({ title: t("profile.couldNotLoadMorePosts", "Could not load more posts"), description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' });
    } finally {
      setProfileContentLoadingMore(false);
    }
  };

  const openEditCreator = () => {
    setCreatorForm({
      skills: creatorProfile.skills.join(', '),
      links: creatorProfile.links.map(l => `${l.label}|${l.url}`).join('\n'),
      isAvailableForHire: creatorProfile.isAvailableForHire,
      availableFor: creatorProfile.availableFor || [],
    });
    setIsEditCreatorOpen(true);
  };

  const handleSaveCreator = async () => {
    setIsSavingCreator(true);
    try {
      const skills = creatorForm.skills.split(',').map(s => s.trim()).filter(Boolean);
      const links = creatorForm.links.split('\n').map(l => {
        const [label, url] = l.split('|');
        if (!label || !url) return null;
        const cleanUrl = url.trim();
        return { label: label.trim(), url: /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `https://${cleanUrl}` };
      }).filter(Boolean) as { label: string; url: string }[];

      const res = await apiFetch('/api/users/me/creator', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ skills, links, isAvailableForHire: creatorForm.isAvailableForHire, availableFor: creatorForm.availableFor }),
      });
      if (!res.ok) throw new Error('Failed');
      const updated = await res.json();
      setCreatorProfile({ ...updated, skills: updated.skills || [], links: updated.links || [], availableFor: updated.availableFor || [] });
      toast({ title: t('profile.creatorProfileUpdated', 'Creator profile updated!') });
      setIsEditCreatorOpen(false);
    } catch { toast({ title: t('profile.creatorProfileUpdateFailed', 'Failed to update creator profile'), variant: 'destructive' }); }
    finally { setIsSavingCreator(false); }
  };

  const openDirectMessage = async (initialMessage?: string) => {
    if (!data?.user?.id || !currentUser || isOpeningMessage) return;
    setIsOpeningMessage(true);
    let privacyBlocked = false;
    try {
      const startRes = await apiFetch('/api/messages/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: data.user.id }),
      });
      const startJson = await startRes.json().catch(() => null);
      const conversationId = Number(startJson?.conversationId);
      if (!startRes.ok || !Number.isInteger(conversationId) || conversationId < 1) {
        privacyBlocked = startRes.status === 403;
        throw new Error(startJson?.error || 'Could not open this conversation.');
      }

      if (initialMessage) {
        const sendRes = await apiFetch('/api/messages/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId, content: initialMessage }),
        });
        const sendJson = await sendRes.json().catch(() => null);
        if (!sendRes.ok) throw new Error(sendJson?.error || 'Could not send your message.');
      }
      void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
      navigate(`/messages?conv=${conversationId}`);
    } catch (error) {
      if (privacyBlocked) {
        toast({
          title: t("profile.thisCreatorLimitsWhoCanMessage", "This creator limits who can message them"),
          description: t("profile.theyAcceptMessagesOnlyFromPeople", "They accept messages only from people they follow. You can follow them here; they may need to follow you before messaging is available."),
          action: !data.user.isFollowing ? (
            <ToastAction altText={t('profile.followCreatorAlt', 'Follow this creator')} onClick={() => toggleFollow({ username })}>{t('profile.follow', 'Follow')}</ToastAction>
          ) : undefined,
        });
        return;
      }
      toast({
        title: initialMessage ? 'Could not send your message' : t('profile.couldNotOpenChat', 'Could not open chat'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setIsOpeningMessage(false);
    }
  };

  const handleHireMe = () => openDirectMessage(t("profile.hiIMInterestedInHiring", "Hi {{v1}}, I'm interested in hiring you for a project!", { v1: data?.user?.displayName ?? '' }));

  const handleCollaborate = async () => {
    if (!data?.user?.id || !collaborateMsg.trim()) return;
    setIsSendingCollab(true);
    try {
      const res = await apiFetch('/api/collaboration/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ receiverId: data.user.id, message: collaborateMsg }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof payload?.error === 'string' && payload.error !== 'Forbidden' && payload.error !== 'Unauthorized'
            ? payload.error
            : res.status === 403
              ? 'You cannot send a collaboration request to this person.'
              : 'Could not send your collaboration request. Please try again.',
        );
      }
      toast({
        title: payload?.duplicate
          ? t('workspace.collabAlreadyPendingToast', 'Request already pending')
          : t('profile.collaborationRequestSent', 'Collaboration request sent!'),
      });
      setIsCollaborateOpen(false);
      setCollaborateMsg('');
    } catch (error) {
      toast({
        title: t('profile.collaborationRequestFailed', 'Failed to send request'),
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
    finally { setIsSendingCollab(false); }
  };

  if (isLoading) {
    return (
      <AppLayout>
        <div className="w-full h-32 md:h-48 bg-muted animate-pulse rounded-b-2xl" />
        <div className="max-w-4xl mx-auto relative -top-12">
          <Skeleton className="w-24 h-24 rounded-full border-4 border-background" />
          <div className="mt-4 space-y-3"><Skeleton className="h-8 w-48" /><Skeleton className="h-4 w-32" /></div>
        </div>
      </AppLayout>
    );
  }

  if (isError && !data) {
    return (
      <AppLayout>
        <div className="mx-auto max-w-xl py-16 text-center">
          <p className="font-medium text-foreground">{t('profile.unavailable', 'This profile is unavailable right now.')}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t('profile.unavailableDesc', 'Your hive is still here. Try loading this profile again.')}</p>
          <Button onClick={() => void refetch()} variant="outline" size="sm" className="mt-5 rounded-lg">{t('common.tryAgain', 'Try again')}</Button>
        </div>
      </AppLayout>
    );
  }

  if (!data) {
    return <AppLayout><div className="py-20 text-center text-muted-foreground">{t('profile.userNotFound', 'User not found')}</div></AppLayout>;
  }

  const { user } = data;
  const allUserPosts = profileContentPosts.filter(post => post.type !== 'spark');
  const sparkPosts = profileContentPosts.filter(post => post.type === 'spark');

  return (
    <AppLayout>
      <div className="max-w-4xl mx-auto pt-3">
        <BackButton />
      </div>
      {/* Cover Photo */}
      <div className="w-full h-32 md:h-48 bg-muted relative md:rounded-b-2xl overflow-hidden">
        {user.coverUrl && !coverImageError ? (
          <img
            src={mediaUrl(user.coverUrl)}
            alt={t("profile.cover", "Cover")}
            className="w-full h-full object-cover"
            onError={() => setCoverImageError(true)}
          />
        ) : coverImageError ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-muted to-muted/60 text-muted-foreground" role="img" aria-label={t('profile.coverPlaceholder', 'Cover photo placeholder')}>
            <Camera className="h-8 w-8 opacity-60" />
            {isMe && <span className="text-sm">{t('profile.addCover', 'Add a cover photo')}</span>}
          </div>
        ) : (
          <img
            src={`${import.meta.env.BASE_URL}images/default-cover.png`}
            alt={t("profile.defaultCover", "Default Cover")}
            className="w-full h-full object-cover opacity-80"
            onError={() => setCoverImageError(true)}
          />
        )}
        {isMe && (
          <>
            <input
              ref={coverInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                input.value = '';
                if (file) handleImageUpload(file, 'cover');
              }}
            />
            <button
              type="button"
              onClick={() => coverInputRef.current?.click()}
              disabled={uploadingCover}
              aria-busy={uploadingCover}
              className="absolute bottom-3 end-3 flex min-h-11 items-center gap-1.5 text-xs font-medium bg-black/65 text-white px-3 py-2 rounded-full hover:bg-black/80 transition-colors"
            >
              {uploadingCover ? <><Loader2 className="h-4 w-4 animate-spin" /> {t('profile.uploadingCover', 'Uploading cover…')}</> : <><Camera className="h-4 w-4" /> {t('profile.changeCover', 'Change cover')}</>}
            </button>
          </>
        )}
      </div>

      <div className="max-w-5xl mx-auto relative -top-12 md:-top-14 pb-10 md:pb-0">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 mb-4">
          <div className="flex items-end gap-4">
            <Avatar className="relative w-24 h-24 md:w-28 md:h-28 border-4 border-background">
              <AvatarImage src={mediaUrl(user.avatarUrl)} />
              <AvatarFallback className="text-3xl bg-primary/10 text-primary font-serif">
                {user.displayName.substring(0, 2).toUpperCase()}
              </AvatarFallback>
              {isMe && (
                <>
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const input = e.currentTarget;
                      const file = input.files?.[0];
                      input.value = '';
                      if (file) handleImageUpload(file, 'avatar');
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    disabled={uploadingAvatar}
                    aria-busy={uploadingAvatar}
                    aria-label={uploadingAvatar ? 'Uploading profile photo' : 'Change profile photo'}
                    title={uploadingAvatar ? 'Uploading profile photo' : 'Change profile photo'}
                    className="absolute bottom-0 end-0 w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg hover:opacity-90 transition-opacity"
                  >
                    {uploadingAvatar ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                  </button>
                </>
              )}
            </Avatar>
            {creatorProfile.verified && (
              <Badge className="mb-2 bg-primary/10 text-primary border-primary/30 gap-1.5">
                <Sparkles className="w-3 h-3" /> {t('profile.verifiedCreator', 'Verified Creator')}
              </Badge>
            )}
          </div>

        </div>

        {/* User Info */}
        <div className="mb-5">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-serif font-bold text-foreground">{user.displayName}</h1>
            <TrustBadge badge={user.trustBadge} isAi={resolveIsAi(user)} size="md" showNewVoice />
            {isMe && (
              <Link href="/trust" className="text-xs font-medium text-primary hover:underline">
                {t('trust.openTrustScore', 'Open Trust Score')}
              </Link>
            )}
            {creatorProfile.isAvailableForHire && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 text-xs font-semibold border border-amber-300 dark:border-amber-700">
                <Zap className="w-3.5 h-3.5" />
                {t('profile.openToOpportunities', '⚡ Available for others to find')}
              </span>
            )}
            {(creatorProfile.availableFor || []).map(af => {
              const opt = AVAILABLE_FOR_OPTIONS.find(o => o.id === af);
              if (!opt) return null;
              return (
                <span key={af} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-400 text-xs font-medium border border-violet-200 dark:border-violet-800">
                  {opt.icon} {t(opt.displayLabelKey, opt.displayLabel)}
                </span>
              );
            })}
          </div>

          {user.headline && (
            <p className="text-base font-medium text-primary/90 mt-0.5 mb-1">{user.headline}</p>
          )}
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <p className="text-sm text-muted-foreground">@{user.username}</p>
            {user.identityType && (() => {
              const label = identityLabel(user.identityType, t);
              if (!label) return null;
              return (
                <Badge variant="outline" className="text-xs rounded-full px-2.5 py-0.5 bg-primary/5 text-primary border-primary/30">
                  {label}
                </Badge>
              );
            })()}
          </div>

          {user.bio ? (
            <p className="text-foreground/90 max-w-2xl mb-4 leading-relaxed">{user.bio}</p>
          ) : isMe ? (
            <div className="mb-4 flex max-w-2xl flex-col gap-3 rounded-xl border border-dashed border-primary/30 bg-primary/5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-semibold text-foreground">{t('profile.tellAboutYourself', 'Tell people a little about yourself')}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t('profile.bioDesc', 'A short bio helps your voice stand out in the hive.')}</p>
              </div>
              <Button asChild variant="outline" size="sm" className="w-full rounded-xl sm:w-auto"><Link href="/settings">{t('profile.addBio', 'Add a bio')}</Link></Button>
            </div>
          ) : null}

          {/* Skills */}
          {creatorProfile.skills.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-4">
              {creatorProfile.skills.map(skill => (
                <div key={skill} className="flex items-center gap-1">
                  <Badge variant="secondary" className="rounded-full px-3 py-1 text-sm font-medium bg-primary/8 text-primary border-primary/20">
                    {skill}
                    {(endorsements[skill.toLowerCase()] ?? 0) > 0 && (
                      <span className="ms-1.5 text-xs font-bold text-primary/60">{endorsements[skill.toLowerCase()]}</span>
                    )}
                  </Badge>
                  {!isMe && token && (
                    <button
                      onClick={async () => {
                        if (!token) return;
                        try {
                          const res = await apiFetch(`/api/users/${encodeURIComponent(username)}/endorse`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ skill }),
                          });
                          const data = await res.json().catch(() => null);
                          if (!res.ok) throw new Error(data?.error || 'Could not endorse this skill.');
                          if (data?.alreadyEndorsed) {
                            toast({ title: t("profile.youAlreadyEndorsed", "You already endorsed {{v1}}", { v1: skill }) });
                            return;
                          }
                          const key = skill.toLowerCase();
                          setEndorsements(prev => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
                          toast({ title: `${t('profile.endorseSkill', 'Endorsed')} ${skill} ✓` });
                        } catch (error) {
                          toast({ title: error instanceof Error ? error.message : 'Could not endorse this skill.', variant: 'destructive' });
                        }
                      }}
                      className="text-[10px] text-muted-foreground hover:text-primary transition-colors border border-border hover:border-primary/40 rounded-full px-2 py-0.5"
                      title={`${t('profile.endorseSkill', 'Endorse')} ${skill}`}
                    >
                      +1
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Links */}
          {creatorProfile.links.length > 0 && (
            <div className="flex flex-wrap gap-3 mb-4">
              {creatorProfile.links.map((link, i) => (
                <a key={i} href={link.url} target="_blank" rel="noreferrer"
                  className="flex items-center gap-1.5 text-sm text-primary hover:underline font-medium">
                  <ExternalLink className="w-3.5 h-3.5" /> {link.label}
                </a>
              ))}
            </div>
          )}

          {isMe && creatorProfile.skills.length === 0 && creatorProfile.links.length === 0 && (
            <button onClick={openEditCreator} className="text-sm text-muted-foreground hover:text-primary flex items-center gap-1.5 mb-4 transition-colors">
              <Plus className="w-3.5 h-3.5" /> {t('profile.addSkillsLinks', 'Add skills and links to your profile')}
            </button>
          )}

          <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground mb-4">
            {user.location && <span className="flex items-center gap-1.5"><MapPin className="w-4 h-4" /> {user.location}{user.country ? `, ${user.country}` : ''}</span>}
            {!user.location && user.country && <span className="flex items-center gap-1.5"><Globe className="w-4 h-4" /> {user.country}</span>}
            {user.website && (
              <a href={user.website} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-primary hover:underline">
                <LinkIcon className="w-4 h-4" /> {user.website.replace(/^https?:\/\//, '')}
              </a>
            )}
          </div>

          {/* Social Links */}
          {(user.facebook || user.linkedin || user.twitter || user.instagram) && (
            <div className="flex flex-wrap items-center gap-3 mb-4">
              {user.facebook && <a href={user.facebook} target="_blank" rel="noreferrer" className="flex h-10 w-10 items-center justify-center rounded-lg border border-border/60 bg-muted text-muted-foreground hover:text-primary" aria-label={t("ui.facebook", "Facebook")}><Facebook className="w-4 h-4" /></a>}
              {user.linkedin && <a href={user.linkedin} target="_blank" rel="noreferrer" className="flex h-10 w-10 items-center justify-center rounded-lg border border-border/60 bg-muted text-muted-foreground hover:text-primary" aria-label={t("ui.linkedIn", "LinkedIn")}><Linkedin className="w-4 h-4" /></a>}
              {user.twitter && <a href={user.twitter} target="_blank" rel="noreferrer" className="flex h-10 w-10 items-center justify-center rounded-lg border border-border/60 bg-muted text-muted-foreground hover:text-primary" aria-label={t("ui.twitter", "Twitter")}><Twitter className="w-4 h-4" /></a>}
              {user.instagram && <a href={user.instagram} target="_blank" rel="noreferrer" className="flex h-10 w-10 items-center justify-center rounded-lg border border-border/60 bg-muted text-muted-foreground hover:text-primary" aria-label={t("profile.instagram", "Instagram")}><Instagram className="w-4 h-4" /></a>}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <button type="button" className="flex flex-col text-start hover:underline" onClick={() => setFollowList('followers')} aria-label={t("profile.viewFollowers", "View followers")}><span className="text-lg font-bold text-foreground">{user.followersCount}</span><span className="text-sm text-muted-foreground">{t('profile.followers', 'Followers')}</span></button>
            <button type="button" className="flex flex-col text-start hover:underline" onClick={() => setFollowList('following')} aria-label={t("profile.viewFollowing", "View following")}><span className="text-lg font-bold text-foreground">{user.followingCount}</span><span className="text-sm text-muted-foreground">{t('profile.following', 'Following')}</span></button>
            <Link href={`/portfolio/${encodeURIComponent(user.username)}`} className="flex flex-col hover:underline" aria-label={t("profile.viewPortfolio", "View portfolio")}><span className="text-lg font-bold text-foreground">{t("motion.portfolio", "Portfolio")}</span><span className="text-sm text-muted-foreground">{t("profile.projectsAmpWork", "Projects &amp; work")}</span></Link>
          </div>
        </div>
        <div className="mb-6 flex w-full max-w-md items-center gap-2">
          {visitorView ? (
            <Button type="button" variant="outline" onClick={() => setVisitorView(false)} className="min-w-0 flex-1 min-h-10 w-full rounded-lg border-border/80 px-3 text-sm"><Eye className="h-4 w-4" />{t("profile.exitVisitorView", "Exit visitor view")}</Button>
          ) : isMe ? (
            <Button asChild variant="outline" className="min-w-0 flex-1 min-h-10 w-full rounded-lg border-border/80 px-3 text-sm"><Link href="/settings#profile"><Pencil className="h-4 w-4" />{t('profile.editProfile', 'Edit Profile')}</Link></Button>
          ) : (
            <>
              {!currentUser ? (
                <Button asChild className="min-h-10 min-w-0 flex-1 rounded-lg px-3 text-sm">
                  <Link href="/login"><UserPlus className="me-2 h-4 w-4" />{t("profile.signInToFollow", "Sign in to follow")}</Link>
                </Button>
              ) : (
              <Button onClick={() => toggleFollow({ username })} disabled={isFollowing} aria-label={user.isFollowing ? t('profile.following', 'Following') : t('profile.follow', 'Follow')} className={`min-h-10 min-w-0 flex-1 rounded-lg px-3 text-sm ${user.isFollowing ? 'bg-secondary text-secondary-foreground hover:bg-destructive hover:text-destructive-foreground' : 'bg-primary text-primary-foreground'}`}>
                {user.isFollowing ? <><UserCheck className="me-2 h-4 w-4" />{t('profile.following', 'Following')}</> : <><UserPlus className="me-2 h-4 w-4" />{t('profile.follow', 'Follow')}</>}
              </Button>
              )}
              {currentUser && <Button onClick={() => void openDirectMessage()} disabled={isOpeningMessage} variant="outline" className="min-h-10 min-w-0 flex-1 rounded-lg px-3 text-sm">
                <MessageCircle className="h-4 w-4 shrink-0" /><span className="truncate">{isOpeningMessage ? t("ui.opening", "Opening…") : t('profile.message', 'Message')}</span>
              </Button>}
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="icon" className="h-10 w-10 shrink-0 rounded-lg" aria-label={t('profile.moreActions', 'More profile actions')} title={t('profile.moreActions', 'More profile actions')}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {!isOwnProfile && creatorProfile.isAvailableForHire && <DropdownMenuItem onSelect={handleHireMe}><Zap className="me-2 h-4 w-4" />{t('profile.inviteToCollaborate', 'Message about a project')}</DropdownMenuItem>}
              {!isOwnProfile && currentUser && <DropdownMenuItem onSelect={() => setIsCollaborateOpen(true)}><Handshake className="me-2 h-4 w-4" />{t('profile.collaborate', 'Request collaboration')}</DropdownMenuItem>}
              {isMe && <DropdownMenuItem asChild><Link href="/settings#profile"><Pencil className="me-2 h-4 w-4" />{t('profile.editProfile', 'Edit Profile')}</Link></DropdownMenuItem>}
              {isMe && <DropdownMenuItem onSelect={() => setVisitorView(true)}><Eye className="me-2 h-4 w-4" />{t("profile.viewAsVisitor", "View as visitor")}</DropdownMenuItem>}
              {isMe && <DropdownMenuSeparator />}
              {isMe && <DropdownMenuItem onSelect={openEditCreator}><Sparkles className="me-2 h-4 w-4" />{t('profile.creatorProfile', 'Creator Profile')}</DropdownMenuItem>}
              {isMe && <DropdownMenuItem asChild><Link href="/workspace?tab=collaborate"><Handshake className="me-2 h-4 w-4" />{t('workspace.tabCollaborate', 'Collaborate')}</Link></DropdownMenuItem>}
              {isMe && profileCvEnabled && (
                <DropdownMenuItem
                  disabled={profileCvPremiumOnly && !data.user.isPremium}
                  onSelect={() => navigate("/cv")}
                >
                  <Download className="me-2 h-4 w-4" />
                  {profileCvPremiumOnly ? t("profile.downloadViewCVPremium", "Download / View CV (Premium)") : t("profile.downloadViewCV", "Download / View CV")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => void shareProfile()}><Share2 className="me-2 h-4 w-4" />{t('profile.shareProfile', 'Share profile')}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void openProfileCode()}><QrCode className="me-2 h-4 w-4" />{t("profile.profileCode", "Profile code")}</DropdownMenuItem>
              {!isOwnProfile && currentUser && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled={safetyPending} onSelect={() => void toggleSafety('mute')}>
                    <VolumeX className="me-2 h-4 w-4" />{isMuted ? t("motion.unmute", "Unmute") : t("motion.mute", "Mute")} @{user.username}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={safetyPending} onSelect={() => void toggleSafety('block')} className="text-destructive focus:text-destructive">
                    <Ban className="me-2 h-4 w-4" />{isBlocked ? t("profile.unblock", "Unblock") : t("ui.block", "Block")} @{user.username}
                  </DropdownMenuItem>
                </>
              )}
              {!isOwnProfile && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setIsReportOpen(true)} className="text-destructive focus:text-destructive"><Flag className="me-2 h-4 w-4" />{t('profile.report', 'Report')}</DropdownMenuItem></>}
            </DropdownMenuContent>
          </DropdownMenu>
          {!isOwnProfile && <ReportDialog targetType="user" targetId={user.id} hideTrigger open={isReportOpen} onOpenChange={setIsReportOpen} />}
          <Dialog open={profileCodeUrl !== null} onOpenChange={(open) => { if (!open) setProfileCodeUrl(null); }}>
            <DialogContent className="max-w-xs text-center">
              <DialogHeader><DialogTitle>{t("profile.profileCode", "Profile code")}</DialogTitle></DialogHeader>
              {profileCodeUrl && <img src={profileCodeUrl} alt={t("profile.qRCodeLinkingToOnQuillHive", "QR code linking to @{{v1}} on QuillHive", { v1: user.username })} className="mx-auto h-60 w-60 rounded-lg border border-border/60" />}
              <p className="text-sm text-muted-foreground">{t("profile.scanToOpen", "Scan to open @")}{user.username}  {t("profile.onQuillHive", "on QuillHive.")}</p>
              <DialogFooter className="sm:justify-center">
                <Button type="button" variant="outline" className="rounded-lg" onClick={() => void copyProfileLink()}><Copy className="me-2 h-4 w-4" />{t("post.copyLink", "Copy link")}</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>

        {!isMe && isBlocked && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm" role="status">
            <span>{t("profile.youBlocked", "You blocked @")}{user.username}{t("profile.theirPostsAreHiddenFromYour", ". Their posts are hidden from your feeds.")}</span>
            <Button variant="outline" size="sm" className="rounded-lg" disabled={safetyPending} onClick={() => void toggleSafety('block')}>{t("profile.unblock", "Unblock")}</Button>
          </div>
        )}
        {!isMe && isMuted && !isBlocked && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-muted/30 px-4 py-3 text-sm" role="status">
            <span>{t("profile.youMuted", "You muted @")}{user.username}{t("profile.theirPostsAreHiddenFromYour", ". Their posts are hidden from your feeds.")}</span>
            <Button variant="outline" size="sm" className="rounded-lg" disabled={safetyPending} onClick={() => void toggleSafety('mute')}>{t("motion.unmute", "Unmute")}</Button>
          </div>
        )}
        {!isMe && user.trustBadge && (
          <section aria-label={t("ui.trust", "Trust")} className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="text-sm font-semibold">{t("ui.trust", "Trust")}</span>
            <TrustBadge badge={user.trustBadge} isAi={resolveIsAi(user)} size="md" showNewVoice />
            <span className="text-xs text-muted-foreground">
              
              {t("profile.shownBecause", "Shown because")} {user.displayName}  {t("profile.allowsThisLevelOfTrustScore", "allows this level of Trust Score visibility.")}
            </span>
          </section>
        )}

        <div className="mb-4 grid gap-3 md:grid-cols-2">
          <WritingStreakWidget username={user.username} />
          <ProfileAchievements username={user.username} />
        </div>

        <div className="mb-4">
          <ReviewSection userId={user.id} />
        </div>

        {followList && (
          <FollowListDialog username={user.username} direction={followList} open onOpenChange={(open) => { if (!open) setFollowList(null); }} />
        )}

        {/* Profile Tabs */}
        <Tabs value={profileTab} onValueChange={(tab) => {
          setProfileTab(tab);
          const params = new URLSearchParams(window.location.search);
          if (tab === 'posts') params.delete('tab'); else params.set('tab', tab);
          window.history.replaceState({}, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
        }} className="w-full">
          <TabsList className="sticky top-16 z-20 w-full justify-start border-b border-border rounded-none bg-background/95 p-0 mb-4 h-auto gap-6 overflow-x-auto hide-scrollbar backdrop-blur">
            {[
              { value: 'posts', label: t('profile.recentPosts', 'Recent Posts') },
              { value: 'sparks', label: t("nav.sparks", "Sparks") },
              { value: 'media', label: t("ui.media", "Media") },
              { value: 'about', label: t("footer.aboutUs", "About") },
            ].map(tab => (
              <TabsTrigger key={tab.value} value={tab.value} className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-0 pb-2.5 pt-2 text-sm data-[state=active]:text-foreground text-muted-foreground font-medium whitespace-nowrap">
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="posts" className="space-y-3 focus-visible:outline-none">
            {profileContentError ? (
              <div className="rounded-xl border border-border/60 bg-card px-4 py-8 text-center">
                <p className="text-sm text-muted-foreground">{t('profile.postsLoadFailed', 'Posts could not be loaded. Nothing has been changed.')}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setProfileContentRetryCount(count => count + 1)}>{t('common.tryAgain', 'Try again')}</Button>
              </div>
            ) : profileContentLoading && profileContentPosts.length === 0 ? (
              <div>{Array.from({ length: 3 }).map((_, i) => <PostCardSkeleton key={i} />)}</div>
            ) : allUserPosts.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border bg-muted/20 px-5 py-10 text-center">
                <p className="font-medium text-foreground">{profileContentHasMore ? t("profile.noPostsOnThisPageYet", "No posts on this page yet.") : isMe ? t("profile.yourVoiceStartsWithAPost", "Your voice starts with a post.") : t('profile.noPostsYet', 'No posts here yet.')}</p>
                <p className="mt-2 text-sm text-muted-foreground">{profileContentHasMore ? t("profile.thereMayBeOlderPostsIn", "There may be older posts in the hive.") : isMe ? t("profile.putAnIdeaIntoWordsAnd", "Put an idea into words and let it find its people.") : t("profile.checkBackWhenThisCreatorShares", "Check back when this creator shares something new.")}</p>
                {isMe && !profileContentHasMore && <Button asChild className="mt-4 rounded-lg"><Link href="/write"><Pencil className="me-2 h-4 w-4" />{t('profile.writePost', 'Write a post')}</Link></Button>}
              </div>
            ) : (
              <div>
                {allUserPosts.map((post) => <PostCard key={post.id} post={post as import('@workspace/api-client-react').Post & { authorTrustTier?: string; authorCreatorLevel?: string | null; authorHireEnabled?: boolean }} feedStyle="row" hideAnalytics hideBoost hideReputation />)}
              </div>
            )}
            {profileContentHasMore && <div className="text-center"><Button variant="outline" onClick={() => void loadMoreProfilePosts()} disabled={profileContentLoadingMore}>{profileContentLoadingMore ? t("settings.loading", "Loading…") : t("ui.loadMorePosts", "Load more posts")}</Button></div>}
          </TabsContent>

          <TabsContent value="sparks" className="focus-visible:outline-none">
            {profileContentError ? (
              <div className="rounded-xl border border-border/60 bg-card px-4 py-8 text-center">
                <p className="text-sm text-muted-foreground">{t('profile.sparksLoadFailed', 'Sparks could not be loaded. Nothing has been changed.')}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setProfileContentRetryCount(count => count + 1)}>{t('common.tryAgain', 'Try again')}</Button>
              </div>
            ) : profileContentLoading ? (
              <div>{Array.from({ length: 3 }).map((_, i) => <PostCardSkeleton key={i} />)}</div>
            ) : sparkPosts.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border bg-muted/20 px-5 py-10 text-center">
                <p className="font-medium text-foreground">{profileContentHasMore ? t("profile.noSparksOnThisPageYet", "No Sparks on this page yet.") : isMe ? t("profile.aSmallSparkCanStartSomething", "A small spark can start something big.") : t("profile.noSparksHereYet", "No Sparks here yet.")}</p>
                <p className="mt-2 text-sm text-muted-foreground">{profileContentHasMore ? t("profile.thereMayBeOlderSparksTo", "There may be older Sparks to discover.") : isMe ? t("profile.shareAQuickThoughtAWork", "Share a quick thought, a work-in-progress, or a bright idea.") : t("profile.comeBackWhenThisCreatorHas", "Come back when this creator has a thought to share.")}</p>
              </div>
            ) : (
              <div>
                {sparkPosts.map(post => (
                  <div key={post.id} className="min-w-0">
                    {isMe && post.visibility && <p className="mb-2 text-xs font-medium text-muted-foreground">{t("profile.visibility", "Visibility:")} {post.visibility}</p>}
                    <PostCard post={post as import('@workspace/api-client-react').Post & { authorTrustTier?: string; authorCreatorLevel?: string | null; authorHireEnabled?: boolean }} feedStyle="row" hideAnalytics hideBoost hideReputation />
                  </div>
                ))}
              </div>
            )}
            {profileContentHasMore && <div className="text-center"><Button variant="outline" size="sm" className="rounded-lg" onClick={() => void loadMoreProfilePosts()} disabled={profileContentLoadingMore}>{profileContentLoadingMore ? <><Loader2 className="me-2 h-4 w-4 animate-spin" />{t("settings.loading", "Loading…")}</> : t("profile.loadMoreSparks", "Load more Sparks")}</Button></div>}
          </TabsContent>

          <TabsContent value="media" className="space-y-4 focus-visible:outline-none">
            {(() => {
              // Media comes only from posts this viewer may already see:
              // cover image plus image/video attachments.
              const mediaItems = profileContentPosts.flatMap(post => {
                const items: Array<{ key: string; postId: number; url: string; kind: 'image' | 'video'; title?: string | null }> = [];
                if (post.imageUrl) items.push({ key: `${post.id}-cover`, postId: post.id, url: post.imageUrl, kind: 'image', title: post.title });
                let attachments: Array<{ url: string; mimeType: string }> = [];
                try { attachments = Array.isArray(post.attachments) ? post.attachments : JSON.parse(post.attachments || '[]'); } catch { attachments = []; }
                attachments.forEach((attachment, index) => {
                  if (attachment.mimeType?.startsWith('image/')) items.push({ key: `${post.id}-att-${index}`, postId: post.id, url: attachment.url, kind: 'image', title: post.title });
                  else if (attachment.mimeType?.startsWith('video/')) items.push({ key: `${post.id}-att-${index}`, postId: post.id, url: attachment.url, kind: 'video', title: post.title });
                });
                return items;
              });
              const mediaPosts = mediaItems;
              if (profileContentError) return (
                <div className="rounded-xl border border-border/60 bg-card px-4 py-8 text-center">
                  <p className="text-sm text-muted-foreground">{t("profile.mediaCouldNotBeLoaded", "Media could not be loaded.")}</p>
                  <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setProfileContentRetryCount(c => c + 1)}>{t("common.tryAgain", "Try again")}</Button>
                </div>
              );
              if (profileContentLoading && profileContentPosts.length === 0) return <Skeleton className="h-48 rounded-2xl" />;
              if (mediaPosts.length === 0) return (
                <p className="rounded-2xl border border-dashed border-border bg-muted/20 px-5 py-10 text-center text-sm text-muted-foreground">
                  {profileContentHasMore ? t("profile.noMediaOnThisPageYet", "No media on this page yet, load more to keep looking.") : t("profile.noMediaSharedYet", "No media shared yet.")}
                </p>
              );
              return (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {mediaPosts.map(item => (
                    <Link key={item.key} href={`/post/${item.postId}`} className="group relative overflow-hidden rounded-xl border border-border/60">
                      {item.kind === 'video' ? (
                        <video src={mediaUrl(item.url)} muted playsInline preload="metadata" aria-label={item.title || 'Post video'}
                          className="aspect-square w-full object-cover" />
                      ) : (
                        <img src={mediaUrl(item.url)} alt={item.title || 'Post media'} loading="lazy"
                          className="aspect-square w-full object-cover transition-transform group-hover:scale-[1.03]" />
                      )}
                      {item.kind === 'video' && <span className="absolute bottom-2 start-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">{t("library.contentTypes.video", "Video")}</span>}
                    </Link>
                  ))}
                </div>
              );
            })()}
            {profileContentHasMore && (
              <div className="text-center">
                <Button variant="outline" size="sm" className="rounded-lg" onClick={() => void loadMoreProfilePosts()} disabled={profileContentLoadingMore}>
                  {profileContentLoadingMore ? t("settings.loading", "Loading…") : t("profile.loadMoreMedia", "Load more media")}
                </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="about" className="space-y-4 focus-visible:outline-none">
            <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">{user.displayName}</h2>
                <AiBadge isAi={resolveIsAi(user)} />
                <span className="text-sm text-muted-foreground">@{user.username}</span>
              </div>
              {user.bio && <p className="text-sm leading-relaxed text-foreground/90">{user.bio}</p>}
              {user.headline && <p className="text-sm font-medium text-primary/90">{user.headline}</p>}
              <dl className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
                {(user.location || user.country) && (
                  <div><dt className="font-medium text-foreground">{t("cv.location", "Location")}</dt><dd>{[user.location, user.country].filter(Boolean).join(', ')}</dd></div>
                )}
                {user.website && (
                  <div><dt className="font-medium text-foreground">{t("settings.website", "Website")}</dt>
                    <dd><a className="text-primary hover:underline" href={user.website} target="_blank" rel="noreferrer">{user.website.replace(/^https?:\/\//, '')}</a></dd></div>
                )}
                <div><dt className="font-medium text-foreground">{t("groups.joined", "Joined")}</dt>
                  <dd>{user.createdAt ? format(new Date(user.createdAt), 'MMMM yyyy') : '-'}</dd></div>
                <div><dt className="font-medium text-foreground">{t("common.posts", "Posts")}</dt><dd>{user.postsCount ?? profileContentPosts.length}</dd></div>
              </dl>
              {creatorProfile.skills.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-semibold">{t("cv.skills", "Skills")}</h3>
                  <div className="flex flex-wrap gap-2">
                    {creatorProfile.skills.map(skill => <Badge key={skill} variant="secondary" className="rounded-full">{skill}</Badge>)}
                  </div>
                </div>
              )}
              {(data.workHistory?.length || data.educationHistory?.length) ? (
                <div className="space-y-3">
                  {data.workHistory?.map((job, i) => (
                    <p key={`work-${i}`} className="text-sm"><span className="font-medium">{job.title}</span> · {job.organization}
                      <span className="text-muted-foreground"> ({job.startYear}–{job.endYear ?? 'present'})</span></p>
                  ))}
                  {data.educationHistory?.map((edu, i) => (
                    <p key={`edu-${i}`} className="text-sm"><span className="font-medium">{edu.degree}</span> · {edu.school}
                      <span className="text-muted-foreground"> ({edu.startYear}–{edu.endYear ?? 'present'})</span></p>
                  ))}
                </div>
              ) : null}
              {!user.bio && !user.headline && creatorProfile.skills.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {isMe ? t("profile.addABioAndSkillsSo", "Add a bio and skills so people know what you do.") : t("profile.thisCreatorHasNotAddedMore", "This creator has not added more about themselves yet.")}
                </p>
              )}
            </div>
          </TabsContent>
















        </Tabs>
      </div>

      {/* Collaborate Modal */}
      <Dialog open={isCollaborateOpen} onOpenChange={setIsCollaborateOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <Handshake className="w-5 h-5 text-primary" /> {t('profile.collaborateWith', 'Collaborate with')} {user?.displayName}
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 space-y-4">
            <p className="text-sm text-muted-foreground">{t('profile.collaborateDesc', 'Describe your collaboration idea.')} {user?.displayName} {t('profile.collaborateDescTail', 'will receive your request and can accept or decline.')}</p>
            <Textarea
              placeholder={t('profile.collaboratePlaceholder', "Hi {{name}}, I'd love to collaborate on...", { name: user?.displayName ?? '' })}
              value={collaborateMsg}
              onChange={e => setCollaborateMsg(e.target.value)}
              className="rounded-xl min-h-[120px] resize-none"
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setIsCollaborateOpen(false)} className="rounded-xl">{t('common.cancel', 'Cancel')}</Button>
            <Button onClick={handleCollaborate} disabled={isSendingCollab || !collaborateMsg.trim()} className="rounded-xl gap-2">
              {isSendingCollab ? <Loader2 className="w-4 h-4 animate-spin" /> : <Handshake className="w-4 h-4" />} {t('profile.sendRequest', 'Send Request')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Creator Profile Modal */}
      {<Dialog open={isEditCreatorOpen} onOpenChange={setIsEditCreatorOpen}>
        <DialogContent className="sm:max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" /> {t('profile.profile', 'Profile')}
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 space-y-5">
            <div className="space-y-2">
              <Label>{t('profile.skillsLabel', 'Skills')} <span className="text-muted-foreground text-xs">{t('profile.commaSeparated', '(comma-separated)')}</span></Label>
              <Input
                placeholder={t('profile.skillsPlaceholder', 'e.g., Writing, Photography, Illustration')}
                value={creatorForm.skills}
                onChange={e => setCreatorForm(f => ({ ...f, skills: e.target.value }))}
                className="rounded-xl"
              />
            </div>
            <div className="space-y-2">
              <Label>{t('profile.linksLabel', 'Links')} <span className="text-muted-foreground text-xs">{t('profile.onePerLine', '(one per line: Label|URL)')}</span></Label>
              <Textarea
                placeholder={t('profile.linksPlaceholder', "Portfolio|https://mysite.com\nInstagram|https://instagram.com/me")}
                value={creatorForm.links}
                onChange={e => setCreatorForm(f => ({ ...f, links: e.target.value }))}
                className="rounded-xl font-mono text-sm min-h-[100px] resize-none"
              />
            </div>
            <div className="flex items-center gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-800">
              <input
                type="checkbox"
                id="hire-toggle"
                checked={creatorForm.isAvailableForHire}
                onChange={e => setCreatorForm(f => ({ ...f, isAvailableForHire: e.target.checked }))}
                className="w-4 h-4 accent-emerald-600"
              />
              <div>
                <label htmlFor="hire-toggle" className="font-medium text-sm cursor-pointer text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                  <Zap className="w-4 h-4" /> {t('profile.openToOpportunities', 'Open to opportunities')}
                </label>
                <p className="text-xs text-muted-foreground mt-0.5">{t('profile.opportunityReadyDesc', 'Let people find you when you are available for creative work')}</p>
              </div>
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">{t('profile.creatorAvailability', 'Availability')}</p>
              <p className="text-xs text-muted-foreground">{t('profile.availabilityDesc', 'Select what types of creative work you\'re available for. These appear as badges on your profile.')}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {AVAILABLE_FOR_OPTIONS.map(opt => {
                  const isSelected = creatorForm.availableFor.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCreatorForm(f => ({
                        ...f,
                        availableFor: isSelected
                          ? f.availableFor.filter(id => id !== opt.id)
                          : [...f.availableFor, opt.id],
                      }))}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                        isSelected
                          ? 'bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 border-violet-300 dark:border-violet-700'
                          : 'bg-muted text-muted-foreground border-border hover:border-violet-300'
                      }`}
                    >
                      {opt.icon} {t(opt.labelKey, opt.label)}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setIsEditCreatorOpen(false)} className="rounded-xl">{t('common.cancel', 'Cancel')}</Button>
            <Button onClick={handleSaveCreator} disabled={isSavingCreator} className="rounded-xl gap-2">
              {isSavingCreator ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} {t('settings.saveBtn', 'Save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </AppLayout>
  );
}
