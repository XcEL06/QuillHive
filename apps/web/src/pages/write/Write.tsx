import { useState, useEffect, useRef, type ComponentType } from 'react';
import { useLocation } from 'wouter';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Placeholder from '@tiptap/extension-placeholder';
import { useCreatePost } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/auth';
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import {
  Sparkles, Image as ImageIcon, Tags, Send, Save,
  Bold, Italic, Underline as UnderlineIcon,
  Heading1, Heading2, List, ListOrdered, Quote, Loader2, X,
  Lightbulb, Wand2, MessageSquare, ChevronRight, Clock, FlaskConical, Calendar, Rocket,
  Video, ChevronDown, ChevronUp, Newspaper, Type, Hash, Copy, Check, BookOpen, ArrowUpRight
} from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { AttachmentPicker } from '@/components/post/AttachmentPicker';
import { useI18n, useT } from '@/lib/i18n';
import { ImageUploadField } from '@/components/media/ImageUploadField';
import { BackButton } from '@/components/ui/BackButton';
import { apiUrl, apiFetch } from '@/lib/api';
import { reportCaughtError } from '@/lib/reportCaughtError';
import { useFeature } from '@/lib/features';
import { PollComposer, type DraftPoll } from '@/components/post/PollComposer';
import { validateComposer, localDateTimeValue, scheduleSummary, parseScheduledLocal } from '@/lib/composerValidation';
import { AtSign, Eye } from 'lucide-react';

type PostVisibility = 'public' | 'followers' | 'private';
const VISIBILITY_OPTIONS: Array<{ value: PostVisibility; label: string; hint: string }> = [
  { value: 'public', get label() { return useI18n.getState().t("groups.public", "Public"); }, get hint() { return useI18n.getState().t("ui.anyoneCanSeeThisPost", "Anyone can see this post."); } },
  { value: 'followers', get label() { return useI18n.getState().t("profile.followers", "Followers"); }, get hint() { return useI18n.getState().t("ui.onlyPeopleWhoFollowYouCan", "Only people who follow you can see it."); } },
  { value: 'private', get label() { return useI18n.getState().t("groups.private", "Private"); }, get hint() { return useI18n.getState().t("ui.onlyYouCanSeeIt", "Only you can see it."); } },
];

type AiPanel = 'assist' | 'caption' | 'improve' | 'ideas' | 'titles' | 'hashtags' | null;

const PRIMARY_POST_TYPES = [
  {
    value: 'post',
    get label() { return useI18n.getState().t("create.post", "Post"); },
    icon: Newspaper,
    get desc() { return useI18n.getState().t("ui.professionalWritingDeepDivesProofOf", "Professional writing, deep dives & proof of work"); },
    color: 'text-primary',
    bg: 'bg-primary/10 border-primary/30',
    activeBg: 'bg-primary/15 border-primary',
  },
  {
    value: 'artwork',
    get label() { return useI18n.getState().t("create.motion", "Motion"); },
    icon: Video,
    get desc() { return useI18n.getState().t("ui.videoPitchesCreativeShowcases", "Video pitches & creative showcases"); },
    color: 'text-rose-500',
    bg: 'bg-rose-500/10 border-rose-500/30',
    activeBg: 'bg-rose-500/15 border-rose-500',
  },
] as const;

const ADVANCED_POST_TYPES: { value: string; label: string; icon: ComponentType<{ className?: string }> }[] = [];

interface LinkPreview {
  url: string;
  title: string;
  image: string | null;
  description: string | null;
}

function findStandaloneUrl(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const candidate = line.trim();
    if (/^https?:\/\/[^\s<>'"]+$/.test(candidate)) return candidate;
  }
  return null;
}

function normalizePostType(type: unknown): string {
  if (typeof type !== 'string' || !type || type === 'spark' || type === 'blog' || type === 'note') {
    return 'post';
  }
  return type;
}

export default function Write() {
  const editPostId = (() => {
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const value = Number(new URLSearchParams(search).get('edit'));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  })();
  usePageTitle(editPostId ? 'Edit post' : 'Write');
  const [location, setLocation] = useLocation();
  const { toast } = useToast();
  const t = useT();
  const { user, token } = useAuthStore();
  const aiToolsAvailable = useFeature('ai_tools_enabled') && (user?.role === 'admin' || user?.role === 'super_admin');
  const seriesEnabled = useFeature('series_enabled');
  const queryClient = useQueryClient();
  const quoteId = (() => {
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const match = /[?&]quote=(\d+)/.exec(search);
    return match ? Number.parseInt(match[1], 10) : null;
  })();
  const [quoteTargetId, setQuoteTargetId] = useState<number | null>(quoteId);
  const [quotedPost, setQuotedPost] = useState<any>(null);

  const [originalityWarning, setOriginalityWarning] = useState<string | null>(null);
  const [originalityChecking, setOriginalityChecking] = useState(false);
  const [title, setTitle] = useState('');
  const [type, setType] = useState<string>('post');
  const [tagsStr, setTagsStr] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [originalImageUrl, setOriginalImageUrl] = useState('');
  const [postAttachments, setPostAttachments] = useState<import('@/components/post/AttachmentPicker').Attachment[]>([]);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [isUploadingAttachments, setIsUploadingAttachments] = useState(false);
  const [isLoadingEdit, setIsLoadingEdit] = useState(Boolean(editPostId));
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [enableSchedule, setEnableSchedule] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  const [enableAB, setEnableAB] = useState(false);
  const [titleA, setTitleA] = useState('');
  const [titleB, setTitleB] = useState('');
  const [editingPollId, setEditingPollId] = useState<number | null>(null);
  const [pollOptionsLocked, setPollOptionsLocked] = useState(false);
  const [pollDraft, setPollDraft] = useState<DraftPoll | null>(null);
  const [visibility, setVisibility] = useState<PostVisibility>('public');
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionResults, setMentionResults] = useState<Array<{ id: number; username: string; displayName?: string; isAi?: boolean }>>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const pendingPollRef = useRef<DraftPoll | null>(null);
  const lastDraftHashRef = useRef('');
  const lastDraftSaveAtRef = useRef(0);
  const draftFailureToastedRef = useRef(false);

  useEffect(() => {
    if (!quoteId || !token) return;
    apiFetch(`/api/posts/${quoteId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => res.ok ? res.json() : null)
      .then((post) => setQuotedPost(post))
      .catch(() => setQuotedPost(null));
  }, [quoteId, token]);

  const [boostCtaPostId, setBoostCtaPostId] = useState<number | null>(null);
  const [serverDraftId, setServerDraftId] = useState<number | null>(null);
  const serverDraftIdRef = useRef<number | null>(serverDraftId);
  const draftSavePromiseRef = useRef<Promise<boolean> | null>(null);
  serverDraftIdRef.current = serverDraftId;

  const { mutate: createPost, isPending: isCreating } = useCreatePost({
    mutation: {
      onSuccess: async (post) => {
        const pollToCreate = pendingPollRef.current;
        pendingPollRef.current = null;
        if (pollToCreate) {
          try {
            const res = await apiFetch('/api/polls', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
              body: JSON.stringify({
                postId: post.id,
                question: pollToCreate.question.trim(),
                options: pollToCreate.options.map((o) => o.trim()).filter(Boolean),
                allowMultiple: pollToCreate.allowMultiple,
              }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            queryClient.invalidateQueries({ queryKey: ['/api/polls/post', post.id] });
          } catch {
            toast({
              title: t("ui.postSavedButThePollWas", "Post saved, but the poll was not added"),
              description: t("ui.openThePostAndAddThe", "Open the post and add the poll from there."),
              variant: 'destructive',
            });
          }
        }
        try { localStorage.removeItem(`qh_draft_${user?.id || 'anon'}`); } catch { }
        setServerDraftId(null);
        serverDraftIdRef.current = null;
        queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        if ((post as any).isPublished) {
          const isFirstPost = ((user as any)?.postsCount ?? 1) === 0;
          if (isFirstPost) {
            toast({
              title: t("ui.yourFirstPostIsLive", "🎉 Your first post is live!"),
              description: t("ui.weReBoostingYourVisibilityTo", "We're boosting your visibility to the QuillHive community for the next 30 days - your post will appear in the Fresh Voices section for new readers to discover."),
              duration: 8000,
            });
          } else {
            toast({ title: t('write.published'), description: t('write.publishedDesc') });
          }
          setBoostCtaPostId(post.id);
        } else {
          toast({
            title: (post as any).scheduledAt ? 'Post scheduled' : t('write.savedAsDraft'),
            description: (post as any).scheduledAt
              ? 'Your post will be published at the scheduled time.'
              : t('write.savedAsDraftDesc'),
          });
          setLocation(`/post/${post.id}`);
        }
      },
      onError: (err: unknown) => {
        const errorObj = err as {
          message?: string;
          status?: number;
          response?: { status?: number; data?: { error?: string; message?: string; similarPostIds?: number[] } };
          data?: { error?: string; message?: string; similarPostIds?: number[] };
        };
        const data = errorObj?.response?.data ?? errorObj?.data;
        const status = errorObj?.response?.status ?? errorObj?.status;
        if (data?.error === 'DUPLICATE_CONTENT') {
          toast({
            title: t('write.duplicateContent'),
            description: data?.message || t('write.duplicateContentDesc'),
            variant: 'destructive',
          });
          return;
        }
        toast({
          title: t('write.publishError'),
          description: errorObj?.message || t('write.publishErrorDesc'),
          variant: 'destructive',
        });
      }
    }
  });

  const [seriesId, setSeriesId] = useState('');
  const [mySeries, setMySeries] = useState<{ id: number; title: string }[]>([]);

  useEffect(() => {
    // No series fetch at all while series_enabled is off.
    if (!token || !seriesEnabled) { setMySeries([]); setSeriesId(''); return; }
    apiFetch('/api/series', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : [])
      .then((data: unknown) => { if (Array.isArray(data)) setMySeries(data as { id: number; title: string }[]); })
      .catch(() => {});
  }, [token, seriesEnabled]);

  const [aiPanel, setAiPanel] = useState<AiPanel>(null);
  const [aiMode, setAiMode] = useState('continue');
  const [aiPrompt, setAiPrompt] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState('');

  const [captionTopic, setCaptionTopic] = useState('');
  const [captionTone, setCaptionTone] = useState('');
  const [improveContent, setImproveContent] = useState('');
  const [improveFocus, setImproveFocus] = useState('clarity');
  const [ideasTheme, setIdeasTheme] = useState('');
  const [ideasGenre, setIdeasGenre] = useState('');
  const [ideasMood, setIdeasMood] = useState('');
  const [aiTitleSuggestions, setAiTitleSuggestions] = useState<string[]>([]);
  const [aiHashtagSuggestions, setAiHashtagSuggestions] = useState<string[]>([]);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [content, setContent] = useState('');
  const [pendingEditPost, setPendingEditPost] = useState<Record<string, any> | null>(null);
  const [linkPreview, setLinkPreview] = useState<LinkPreview | null>(null);
  const [isLinkPreviewLoading, setIsLinkPreviewLoading] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      Placeholder.configure({ placeholder: t('write.editorPlaceholder') })
    ],
    content: '',
    onUpdate: ({ editor: updatedEditor }) => setContent(updatedEditor.getHTML()),
    editorProps: {
      attributes: {
        class: 'qh-editor mx-auto min-h-[50vh] w-full max-w-[72ch] px-4 py-4 text-base leading-7 focus:outline-none sm:px-6 sm:py-5',
      },
    },
  });

  useEffect(() => {
    if (!editPostId) return;
    if (!token || !user) {
      setIsLoadingEdit(false);
      toast({ title: t("ui.signInToEditThisPost", "Sign in to edit this post"), variant: 'destructive' });
      setLocation('/login');
      return;
    }

    let active = true;
    setIsLoadingEdit(true);
    apiFetch(`/api/posts/${editPostId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(response.status === 404 ? 'Post not found.' : 'Could not load this post for editing.');
        }
        return response.json() as Promise<Record<string, any>>;
      })
      .then(async (post) => {
        if (!active) return;
        const authorId = Number(post.author?.id ?? post.authorId);
        if (authorId !== Number(user.id)) throw new Error('You can only edit your own posts.');

        setPendingEditPost(post);
        setTitle(post.title ?? '');
        if (['public', 'followers', 'private'].includes(post.visibility)) setVisibility(post.visibility);
        setType(normalizePostType(post.type));
        setTagsStr(Array.isArray(post.tags)
          ? post.tags.join(', ')
          : typeof post.tags === 'string'
            ? (() => { try { const tags = JSON.parse(post.tags); return Array.isArray(tags) ? tags.join(', ') : ''; } catch { return ''; } })()
            : '');
        setImageUrl(post.imageUrl ?? '');
        setOriginalImageUrl(post.imageUrl ?? '');
        let attachments = post.attachments;
        if (typeof attachments === 'string') {
          try { attachments = JSON.parse(attachments); } catch { attachments = []; }
        }
        setPostAttachments(Array.isArray(attachments) ? attachments : []);
        setDraftRestored(true);

        const pollResponse = await apiFetch(`/api/polls/post/${editPostId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (pollResponse.ok) {
          const poll = await pollResponse.json() as {
            id: number;
            question: string;
            allowMultiple: boolean;
            totalVotes: number;
            options: Array<{ label: string }>;
          };
          if (!active) return;
          setEditingPollId(poll.id);
          setPollOptionsLocked(poll.totalVotes > 0);
          setPollDraft({
            question: poll.question,
            options: poll.options.map((option) => option.label),
            allowMultiple: poll.allowMultiple,
          });
        } else if (pollResponse.status !== 404) {
          throw new Error('Could not load poll options for editing.');
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        toast({
          title: t("ui.couldNotEditPost", "Could not edit post"),
          description: error instanceof Error ? error.message : 'Please try again.',
          variant: 'destructive',
        });
        setLocation('/');
      })
      .finally(() => {
        if (active) setIsLoadingEdit(false);
      });

    return () => { active = false; };
  }, [editPostId, token, user?.id, toast, setLocation]);

  useEffect(() => {
    if (!pendingEditPost || !editor?.isInitialized) return;
    const post = pendingEditPost;
    editor.commands.setContent(post.content ?? '');
    setPendingEditPost(null);
  }, [editor, pendingEditPost]);

  useEffect(() => {
    const standaloneUrl = editor?.isInitialized ? findStandaloneUrl(editor.getText()) : null;
    if (!standaloneUrl || !token) {
      setLinkPreview(null);
      setIsLinkPreviewLoading(false);
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setIsLinkPreviewLoading(true);
      try {
        const response = await apiFetch(`/api/embed/link-preview?url=${encodeURIComponent(standaloneUrl)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Preview unavailable');
        setLinkPreview(await response.json() as LinkPreview);
      } catch (error) {
        if ((error as Error).name !== 'AbortError') setLinkPreview(null);
      } finally {
        if (!controller.signal.aborted) setIsLinkPreviewLoading(false);
      }
    }, 450);

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [content, editor, token]);

  const [showAdvancedTypes, setShowAdvancedTypes] = useState(false);

  useEffect(() => {
    const q = mentionQuery.trim().replace(/^@/, '');
    if (!mentionOpen || q.length < 1 || !token) { setMentionResults([]); return; }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/mentions/search?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = await res.json();
        if (!cancelled) setMentionResults(Array.isArray(rows) ? rows.slice(0, 8) : []);
      } catch {
        if (!cancelled) setMentionResults([]);
      }
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [mentionQuery, mentionOpen, token]);

  // ─── Draft autosave ───────────────────────────────────────────
  const DRAFT_KEY = `qh_draft_${user?.id || 'anon'}`;
  const [hasDraft, setHasDraft] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [showSaved, setShowSaved] = useState(false);

  // Load server draft from URL param ?draftId=X (used from /drafts page "Resume editing")
  useEffect(() => {
    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    const draftIdParam = params.get('draftId');
    if (editPostId || !draftIdParam || !editor?.isInitialized || !token) return;
    const id = parseInt(draftIdParam, 10);
    if (!id) return;
    setServerDraftId(id);
    serverDraftIdRef.current = id;
    apiFetch(`/api/posts/draft/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data?.draft) return;
        const d = data.draft;
        if (d.title) setTitle(d.title);
        if (d.type) setType(normalizePostType(d.type));
        if (d.tags) {
          try { setTagsStr(JSON.parse(d.tags).join(', ')); } catch { setTagsStr(d.tags); }
        }
        if (d.imageUrl) setImageUrl(d.imageUrl);
        if (['public', 'followers', 'private'].includes(d.visibility)) setVisibility(d.visibility);
        let attachments = d.attachments;
        if (typeof attachments === 'string') {
          try { attachments = JSON.parse(attachments); } catch { attachments = []; }
        }
        setPostAttachments(Array.isArray(attachments) ? attachments : []);
        if (d.content) editor.commands.setContent(d.content);
        setDraftRestored(true);
        setHasDraft(false);
        toast({ title: t("ui.draftLoadedResumeEditing", "Draft loaded - resume editing") });
      })
      .catch(() => toast({ title: t("ui.couldNotLoadDraft", "Could not load draft"), variant: 'destructive' }));
  }, [editor, token]);

  useEffect(() => {
    if (editPostId || draftRestored) return;
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (d?.content || d?.title) setHasDraft(true);
      }
    } catch { }
  }, []);

  const restoreDraft = () => {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}');
      if (d.title) setTitle(d.title);
      if (d.type) setType(normalizePostType(d.type));
      if (d.tagsStr) setTagsStr(d.tagsStr);
      if (d.imageUrl) setImageUrl(d.imageUrl);
      if (['public', 'followers', 'private'].includes(d.visibility)) setVisibility(d.visibility);
      if (d.pollDraft?.question) setPollDraft(d.pollDraft);
      if (Array.isArray(d.postAttachments)) setPostAttachments(d.postAttachments);
      if (d.content && editor) editor.commands.setContent(d.content);
      setDraftRestored(true);
      setHasDraft(false);
      toast({ title: t('write.draftRestored') });
    } catch {
      toast({ title: t('write.draftRestoreFailed'), variant: 'destructive' });
    }
  };

  const discardDraft = () => {
    localStorage.removeItem(DRAFT_KEY);
    setHasDraft(false);
  };

  useEffect(() => {
    if (!editor?.isInitialized || editPostId) return;
    const interval = window.setInterval(() => {
      if (!editor.isInitialized) return;
      const content = editor.getHTML();
      if (!content || content === '<p></p>') return;
      try {
        const draft = JSON.stringify({
          title, type, tagsStr, visibility, pollDraft,
          imageUrl: imageUrl?.startsWith('data:') ? '' : imageUrl,
          postAttachments,
          content, savedAt: Date.now(),
        });
        if (draft.length > 200_000) return;
        localStorage.setItem(DRAFT_KEY, draft);
        setLastSavedAt(Date.now());
      } catch { }
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [editor, title, type, tagsStr, imageUrl, postAttachments, visibility, pollDraft, DRAFT_KEY]);

  const saveDraftSilently = async (): Promise<boolean> => {
    if (!editor?.isInitialized || !token || editPostId) return false;
    if (draftSavePromiseRef.current) {
      const currentSaveSucceeded = await draftSavePromiseRef.current;
      if (!currentSaveSucceeded) return false;
      return saveDraftSilently();
    }

    const draftContent = editor.getHTML();
    if (!draftContent || editor.isEmpty || (!title.trim() && !editor.getText().trim())) return false;

    const hash = `${title}|${type}|${visibility}|${tagsStr}|${imageUrl}|${JSON.stringify(postAttachments)}|${draftContent}`;
    if (hash === lastDraftHashRef.current) return true; // unchanged: no burn
    const body: Record<string, unknown> = {
      title: title || undefined,
      content: draftContent,
      type: type as any,
      visibility,
      tags: tagsStr.split(',').map((tag) => tag.trim()).filter(Boolean),
      imageUrl: imageUrl || undefined,
      attachments: postAttachments,
      isPublished: false,
    };
    if (serverDraftIdRef.current) body.draftId = serverDraftIdRef.current;

    const savePromise = (async () => {
      try {
        const res = await apiFetch('/api/posts/draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const error = await res.json().catch(() => null) as { error?: string } | null;
          throw new Error(error?.error || 'Draft could not be saved');
        }

        const data = await res.json() as { draftId?: number };
        if (data.draftId && !serverDraftIdRef.current) {
          serverDraftIdRef.current = data.draftId;
          setServerDraftId(data.draftId);
        }
        lastDraftHashRef.current = hash;
        lastDraftSaveAtRef.current = Date.now();
        draftFailureToastedRef.current = false;
        setLastSavedAt(Date.now());
        setShowSaved(true);
        window.setTimeout(() => setShowSaved(false), 1800);
        return true;
      } catch (error) {
        console.error('[write] draft autosave failed', error);
        reportCaughtError(error, { action: 'autosave_draft' });
        setShowSaved(false);
        if (!draftFailureToastedRef.current) {
          draftFailureToastedRef.current = true;
          toast({
            title: t("ui.draftCouldNotBeSaved", "Draft could not be saved"),
            description: t("ui.yourLocalDraftIsStillKept", "Your local draft is still kept in this browser. We will keep retrying quietly."),
            variant: 'destructive',
          });
        }
        return false;
      }
    })();
    draftSavePromiseRef.current = savePromise;
    try {
      return await savePromise;
    } finally {
      if (draftSavePromiseRef.current === savePromise) draftSavePromiseRef.current = null;
    }
  };

  useEffect(() => {
    if (!editor?.isInitialized || !token || editPostId || (!title.trim() && !editor.getText().trim())) return;
    // Debounced, and never more than one server draft save per 15s.
    const sinceLast = Date.now() - lastDraftSaveAtRef.current;
    const delay = Math.max(5_000, 15_000 - sinceLast);
    const timer = window.setTimeout(() => {
      void saveDraftSilently();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [editor, title, content, tagsStr, type, imageUrl, postAttachments, visibility, token, serverDraftId]);

  const checkOriginality = async (content: string): Promise<{ ok: boolean; warning: string | null }> => {
    if (!token || content.replace(/<[^>]+>/g, '').trim().length < 100) return { ok: true, warning: null };
    try {
      setOriginalityChecking(true);
      const res = await apiFetch('/api/originality/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) return { ok: true, warning: null };
      const data = (await res.json()) as { similar?: boolean; topMatchScore?: number; message?: string };
      if (data.similar) {
        return {
          ok: false,
          warning:
            data.message ||
            'Your content looks similar to existing posts. Add your own perspective or rewrite for originality.',
        };
      }
      return { ok: true, warning: null };
    } catch {
      return { ok: true, warning: null };
    } finally {
      setOriginalityChecking(false);
    }
  };

  const handlePublish = async (isPublished: boolean) => {
    if (isUploadingImage || isUploadingAttachments) {
      toast({ title: t("ui.uploadStillInProgress", "Upload still in progress"), description: t("ui.waitForYourMediaToFinish", "Wait for your media to finish uploading before saving this post."), variant: 'destructive' });
      return;
    }
    if (!editor?.isInitialized || editor.isEmpty) {
      toast({ title: t('write.emptyContent'), description: t('write.emptyContentDesc'), variant: 'destructive' });
      return;
    }
    if (!user) {
      toast({ title: t('write.notLoggedIn'), variant: 'destructive' });
      return;
    }
    const content = editor.getHTML();
    const validationError = validateComposer({
      title: enableAB ? undefined : title,
      titleA: enableAB ? titleA : undefined,
      titleB: enableAB ? titleB : undefined,
      contentHtml: content,
      tags: tagsStr.split(',').map((tag) => tag.trim()).filter(Boolean),
      poll: !editPostId || editingPollId ? pollDraft : null,
      scheduledLocal: !editPostId && enableSchedule ? scheduledAt : null,
    });
    if (validationError) {
      toast({ title: t("ui.checkYourPost", "Check your post"), description: validationError, variant: 'destructive' });
      return;
    }
    if (!editPostId && enableSchedule && !scheduledAt) {
      toast({ title: t("ui.chooseAScheduledTime", "Choose a scheduled time"), variant: 'destructive' });
      return;
    }
    if (!isPublished) {
      const saved = await saveDraftSilently();
      if (saved) toast({ title: t('write.savedAsDraft'), description: t('write.savedAsDraftDesc') });
      return;
    }
    if (editingPollId) {
      if (!pollDraft || pollDraft.question.trim().length < 3) {
        toast({ title: t("ui.addAPollQuestion", "Add a poll question"), variant: 'destructive' });
        return;
      }
      const options = pollDraft.options.map((option) => option.trim()).filter(Boolean);
      if (options.length < 2) {
        toast({ title: t("ui.addAtLeast2Options", "Add at least 2 options"), variant: 'destructive' });
        return;
      }
      setIsSavingEdit(true);
      try {
        const response = await apiFetch(`/api/polls/${editingPollId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            question: pollDraft.question.trim(),
            options,
            allowMultiple: pollDraft.allowMultiple,
          }),
        });
        if (!response.ok) {
          const errorBody = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(errorBody?.error || 'Could not save poll changes.');
        }
        await queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        await queryClient.invalidateQueries({ queryKey: [`/api/posts/${editPostId}`] });
        await queryClient.invalidateQueries({ queryKey: ['/api/polls/post', editPostId] });
        toast({ title: t("ui.pollUpdated", "Poll updated"), description: t("ui.yourPollQuestionAndOptionsHave", "Your poll question and options have been saved.") });
        setLocation(`/post/${editPostId}`);
      } catch (error) {
        toast({
          title: t("ui.couldNotSavePoll", "Could not save poll"),
          description: error instanceof Error ? error.message : 'Please try again.',
          variant: 'destructive',
        });
      } finally {
        setIsSavingEdit(false);
      }
      return;
    }
    if (isPublished) {
      const { ok, warning } = await checkOriginality(content);
      if (!ok) {
        setOriginalityWarning(warning);
        toast({
          title: t('write.originalityFailed'),
          description: warning || t('write.originalityFailedDesc'),
          variant: 'destructive',
        });
        return;
      }
      setOriginalityWarning(null);
    }
    if (editPostId) {
      const tags = tagsStr.split(',').map(tag => tag.trim()).filter(Boolean);

      setIsSavingEdit(true);
      try {
        const response = await apiFetch(`/api/posts/${editPostId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            title,
            content,
            excerpt: editor.getText().trim().slice(0, 500),
            ...(imageUrl !== originalImageUrl && imageUrl ? { imageUrl } : {}),
            attachments: postAttachments,
            visibility,
            tags,
          }),
        });
        if (!response.ok) {
          const errorBody = await response.json().catch(() => null) as { error?: string; message?: string } | null;
          throw new Error(response.status === 403
            ? 'You can only edit your own posts.'
            : errorBody?.error || errorBody?.message || 'Could not save changes.');
        }
        await response.json();
        await queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: t("ui.changesSaved", "Changes saved"), description: t("ui.yourPostAndEditHistoryHave", "Your post and edit history have been updated.") });
        setLocation(`/post/${editPostId}`);
      } catch (error) {
        toast({
          title: t("ui.couldNotSaveChanges", "Could not save changes"),
          description: error instanceof Error ? error.message : 'Please try again.',
          variant: 'destructive',
        });
      } finally {
        setIsSavingEdit(false);
      }
      return;
    }

    const payload: any = {
      title: enableAB ? undefined : (title || undefined),
      titleA: enableAB ? (titleA || undefined) : undefined,
      titleB: enableAB ? (titleB || undefined) : undefined,
      content,
      type: type as any,
      imageUrl: imageUrl || undefined,
      attachments: postAttachments,
      tags: tagsStr.split(',').map(t => t.trim()).filter(Boolean),
      visibility,
      isPublished: enableSchedule ? false : isPublished,
      scheduledAt: enableSchedule && scheduledAt ? parseScheduledLocal(scheduledAt)?.toISOString() : undefined,
      seriesId: seriesEnabled && seriesId ? Number(seriesId) : undefined,
      quotedPostId: quoteTargetId || undefined,
    };
    pendingPollRef.current = pollDraft;
    createPost({ data: payload });
    if (!isPublished) {
      toast({ title: t('write.savedAsDraft'), description: t('write.savedAsDraftDesc') });
    }
  };

  const callAiEndpoint = async (endpoint: string, body: Record<string, string>) => {
    const res = await apiFetch(`/api/ai/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('AI request failed');
    return res.json();
  };

  const handleAiAssist = async () => {
    if (!aiPrompt) return;
    setIsAiLoading(true);
    setAiResult('');
    try {
      const data = await callAiEndpoint('assist', {
        prompt: aiPrompt,
        context: editor?.getText() || '',
        mode: aiMode,
      });
      const suggestion = data.suggestion || '';
      if (suggestion) {
        editor?.chain().focus().insertContent(`\n\n${suggestion}`).run();
        toast({ title: t('write.aiAssistComplete'), description: t('write.aiAssistCompleteDesc') });
      }
      setAiPanel(null);
      setAiPrompt('');
    } catch {
      toast({ title: t('write.aiError'), description: t('write.aiAssistError'), variant: 'destructive' });
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleAiCaption = async () => {
    if (!captionTopic) return;
    setIsAiLoading(true);
    setAiResult('');
    try {
      const data = await callAiEndpoint('caption', { topic: captionTopic, tone: captionTone });
      setAiResult(data.suggestion || '');
    } catch {
      toast({ title: t('write.aiError'), description: t('write.aiCaptionError'), variant: 'destructive' });
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleAiImprove = async () => {
    const textToImprove = improveContent || editor?.getText() || '';
    if (!textToImprove) return;
    setIsAiLoading(true);
    setAiResult('');
    try {
      const data = await callAiEndpoint('improve', { content: textToImprove, focus: improveFocus });
      setAiResult(data.suggestion || '');
    } catch {
      toast({ title: t('write.aiError'), description: t('write.aiImproveError'), variant: 'destructive' });
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleAiIdeas = async () => {
    if (!ideasTheme) return;
    setIsAiLoading(true);
    setAiResult('');
    try {
      const data = await callAiEndpoint('ideas', { theme: ideasTheme, genre: ideasGenre, mood: ideasMood });
      setAiResult(data.suggestion || '');
    } catch {
      toast({ title: t('write.aiError'), description: t('write.aiIdeasError'), variant: 'destructive' });
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleAiTitles = async () => {
    const content = editor?.getText() || '';
    if (!content.trim()) {
      toast({ title: t('write.aiError'), description: t("ui.writeSomeContentFirstBeforeGenerating", "Write some content first before generating titles."), variant: 'destructive' });
      return;
    }
    setIsAiLoading(true);
    setAiTitleSuggestions([]);
    try {
      const res = await apiFetch('/api/ai/titles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ content, type }),
      });
      if (!res.ok) throw new Error('AI request failed');
      const data = await res.json();
      setAiTitleSuggestions(Array.isArray(data.titles) ? data.titles : []);
    } catch {
      toast({ title: t('write.aiError'), description: t("ui.couldNotGenerateTitles", "Could not generate titles."), variant: 'destructive' });
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleAiHashtags = async () => {
    const content = editor?.getText() || '';
    if (!content.trim()) {
      toast({ title: t('write.aiError'), description: t("ui.writeSomeContentFirstBeforeGenerating_c17809", "Write some content first before generating tags."), variant: 'destructive' });
      return;
    }
    setIsAiLoading(true);
    setAiHashtagSuggestions([]);
    try {
      const res = await apiFetch('/api/ai/hashtags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ content, title }),
      });
      if (!res.ok) throw new Error('AI request failed');
      const data = await res.json();
      setAiHashtagSuggestions(Array.isArray(data.tags) ? data.tags : []);
    } catch {
      toast({ title: t('write.aiError'), description: t("ui.couldNotGenerateTags", "Could not generate tags."), variant: 'destructive' });
    } finally {
      setIsAiLoading(false);
    }
  };

  const applyResultToEditor = () => {
    if (!aiResult) return;
    editor?.chain().focus().insertContent(`\n\n${aiResult}`).run();
    toast({ title: t('write.aiApplied') });
    setAiPanel(null);
    setAiResult('');
  };

  const wordCount = editor?.getText().trim().split(/\s+/).filter(Boolean).length ?? 0;

  if (!editor) return null;

  return (
    <AppLayout>
      <div className="mx-auto w-full max-w-6xl pb-16 pt-3">
        <BackButton />

        {quotedPost && (
          <div className="mb-4 rounded-xl border border-border/70 bg-muted/20 p-3.5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-muted-foreground">{t("ui.quoting", "Quoting")} {quotedPost.author?.displayName || t("ui.thisPost", "this post")}</span>
              <button type="button" onClick={() => { setQuotedPost(null); setQuoteTargetId(null); }} className="text-muted-foreground hover:text-foreground" aria-label={t("ui.removeQuote", "Remove quote")}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-muted-foreground line-clamp-3">{quotedPost.excerpt || quotedPost.content}</p>
            {quotedPost.imageUrl && <img src={quotedPost.imageUrl} alt={quotedPost.title || t("ui.quotedPostImage", "Quoted post image")} className="mt-3 h-24 w-36 rounded-lg object-cover" />}
          </div>
        )}

        {hasDraft && !draftRestored && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/40 bg-amber-50 p-3.5 dark:bg-amber-950/20">
            <p className="text-sm text-amber-900 dark:text-amber-200">
              <Save className="w-4 h-4 inline me-1" /> {t('write.unsavedDraft')}
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={discardDraft} className="rounded-lg">{t('write.discard')}</Button>
              <Button size="sm" onClick={restoreDraft} className="rounded-lg">{t('write.restoreDraft')}</Button>
            </div>
          </div>
        )}
        {/* Header */}
        <div className="mb-4 flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-medium">
                {editPostId ? t("ui.editingPost", "Editing post") : editingPollId ? t("ui.editingPoll", "Editing poll") : t("nav.create", "Create")}
              </Badge>
              {showSaved && <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400" role="status">{t("nav.saved", "Saved")}</span>}
            </div>
            <h1 className="break-words text-xl font-semibold tracking-tight sm:text-2xl">
              {editingPollId ? t("ui.editYourPoll", "Edit your poll") : editPostId ? t("ui.editYourPost", "Edit your post") : t('write.newPiece', 'Create a post')}
            </h1>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground">
              {t("ui.writeSomethingWorthReadingAddA", "Write something worth reading. Add a clear title and useful details, then save a draft or publish when it is ready.")}
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
            {!editPostId && (
              <Button
                type="button"
                variant="outline"
                onClick={() => handlePublish(false)}
                disabled={isCreating || isUploadingImage || isUploadingAttachments}
                className="min-w-0 flex-1 rounded-lg sm:flex-none"
              >
                <Save className="w-4 h-4 me-2" /> {t('write.draft')}
              </Button>
            )}
            <Button
              type="button"
              onClick={() => handlePublish(true)}
              disabled={isCreating || isSavingEdit || isLoadingEdit || isUploadingImage || isUploadingAttachments || (!editPostId && enableSchedule && !scheduledAt)}
              className="min-w-0 flex-1 rounded-lg bg-gradient-to-r from-primary to-violet-500 text-white sm:flex-none"
            >
              {isCreating || isSavingEdit || isLoadingEdit
                ? <Loader2 className="w-4 h-4 me-2 animate-spin" />
                : enableSchedule ? <Calendar className="w-4 h-4 me-2" /> : <Send className="w-4 h-4 me-2" />}
              {isLoadingEdit ? t("ui.loadingPost", "Loading post...") : isSavingEdit ? t("ui.savingChanges", "Saving changes...") : editingPollId ? t("ui.savePollChanges", "Save poll changes") : editPostId ? t("settings.save", "Save changes") : enableSchedule ? t('write.schedule') : t('write.publish')}
            </Button>
          </div>
        </div>

        <div className="mb-6 overflow-hidden rounded-xl border border-border/70 bg-card">
          {isLoadingEdit && <div className="p-6 text-sm text-muted-foreground">{t("ui.loadingPostEditor", "Loading post editor...")}</div>}

          {/* Metadata */}
          {!editingPollId && !isLoadingEdit && <div className="grid grid-cols-1 gap-x-6 gap-y-4 border-b border-border/60 bg-card p-4 sm:p-5 md:grid-cols-2">

            {/* Type */}
            <div className="col-span-1 space-y-3 md:col-span-2">
              <div>
                <Label className="text-sm font-semibold">{t('write.typeLabel')}</Label>
                <p className="mt-1 text-xs text-muted-foreground">{t("ui.chooseTheFormatThatBestFits", "Choose the format that best fits what you’re sharing.")}</p>
              </div>
              {editPostId ? (
                <p className="text-sm capitalize text-muted-foreground">{type.replace(/_/g, ' ')}</p>
              ) : (
              <>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                {PRIMARY_POST_TYPES.map(pt => {
                  const Icon = pt.icon;
                  const isActive = type === pt.value;
                  return (
                    <button
                      key={pt.value}
                      type="button"
                      onClick={() => setType(pt.value)}
                      aria-pressed={isActive}
                      className={`flex min-h-14 min-w-0 items-start gap-3 rounded-xl border p-3 text-start transition-colors ${
                        isActive
                          ? `${pt.activeBg} shadow-sm`
                          : 'border-border/70 bg-background hover:border-primary/40 hover:bg-muted/30'
                      }`}
                    >
                      <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${isActive ? pt.color : 'text-muted-foreground'}`} />
                      <span className="min-w-0">
                        <span className={`block break-words text-sm font-semibold ${isActive ? pt.color : 'text-foreground'}`}>{pt.label}</span>
                        <span className="mt-1 block break-words text-xs leading-relaxed text-muted-foreground">{pt.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {ADVANCED_POST_TYPES.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedTypes(v => !v)}
                    className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors mt-1"
                  >
                    {showAdvancedTypes ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    {t("ui.moreFormats", "More formats")}
                  </button>
                  {showAdvancedTypes && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {ADVANCED_POST_TYPES.map(at => {
                        const Icon = at.icon;
                        const isActive = type === at.value;
                        return (
                          <button
                            key={at.value}
                            type="button"
                            onClick={() => setType(at.value)}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm transition-all ${isActive ? 'bg-primary/10 border-primary text-primary font-semibold' : 'bg-background border-border/60 text-muted-foreground hover:border-primary/40 hover:text-foreground'}`}
                          >
                            <Icon className="w-3.5 h-3.5" /> {at.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
              </>
              )}
            </div>

            {/* Title / A-B Testing */}
            <div className="col-span-1 min-w-0 space-y-3 md:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <Label className="text-sm font-semibold">{t('write.titleLabel')} {enableAB ? t('write.abTestSuffix') : t('write.optionalSuffix')}</Label>
                  <p className="mt-1 text-xs text-muted-foreground">{t("ui.aStrongTitleHelpsPeopleDecide", "A strong title helps people decide to read.")}</p>
                </div>
                {!editPostId && <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                  <FlaskConical className="w-3 h-3" />
                  <span>{t('write.abTest')}</span>
                  <Switch checked={enableAB} onCheckedChange={setEnableAB} />
                </div>}
              </div>
              {enableAB ? (
                <div className="space-y-2">
                  <Input aria-label={t("ui.titleA", "Title A")} placeholder={t('write.titleAPlaceholder')} value={titleA} onChange={e => setTitleA(e.target.value)} className="h-11 rounded-lg bg-background font-serif text-base sm:text-lg" />
                  <Input aria-label={t("ui.titleB", "Title B")} placeholder={t('write.titleBPlaceholder')} value={titleB} onChange={e => setTitleB(e.target.value)} className="h-11 rounded-lg bg-background font-serif text-base sm:text-lg" />
                  <p className="text-xs text-muted-foreground">{t('write.abTestHint')}</p>
                </div>
              ) : (
                <Input
                  aria-label={t('write.titleLabel')}
                  placeholder={t('write.titlePlaceholder')}
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  className="h-11 rounded-lg bg-background px-3.5 font-serif text-base sm:text-lg"
                />
              )}
            </div>

            {/* Tags */}
            <div className="min-w-0 space-y-2">
              <Label className="flex items-center gap-2">
                <Tags className="w-4 h-4" /> {t('write.tags', 'Tags')}
              </Label>
              <Input
                placeholder={t('write.tagsInputPlaceholder')}
                value={tagsStr}
                onChange={e => setTagsStr(e.target.value)}
                className="h-11 rounded-lg bg-background"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">{t("ui.addAFewRelevantTopicsSeparated", "Add a few relevant topics, separated by commas.")}</p>
            </div>

            {/* Series */}
            {!editPostId && seriesEnabled && mySeries.length > 0 && (
              <div className="min-w-0 space-y-2">
                <Label className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4" /> {t("ui.addToSeries", "Add to Series")}
                </Label>
                <Select value={seriesId} onValueChange={setSeriesId}>
                  <SelectTrigger className="rounded-lg bg-background">
                    <SelectValue placeholder={t("ui.noneStandalonePost", "None (standalone post)")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">{t("ui.noneStandalonePost", "None (standalone post)")}</SelectItem>
                    {mySeries.map(s => (
                      <SelectItem key={s.id} value={String(s.id)}>{s.title}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{t("ui.groupThisPostIntoAnOngoing", "Group this post into an ongoing series for readers to follow.")}</p>
              </div>
            )}

            {/* Cover image */}
            <div className="min-w-0 space-y-2 rounded-xl border border-border/60 bg-muted/20 p-3.5">
              <Label className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4" /> {t('write.coverImage', 'Cover image')}
              </Label>
              <ImageUploadField value={imageUrl} onChange={setImageUrl} onUploadingChange={setIsUploadingImage} category="post" label={t('write.chooseCoverImage', 'Choose cover image')} />
            </div>
            {/* Attachments */}
            <div className="col-span-1 min-w-0 space-y-2 rounded-xl border border-border/60 bg-muted/20 p-3.5 md:col-span-2">
              <Label className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4" /> {t('write.attachFilesLabel')}
              </Label>
              <AttachmentPicker
                attachments={postAttachments}
                onChange={setPostAttachments}
                onUploadingChange={setIsUploadingAttachments}
                max={10}
                label={t('write.addFiles')}
              />
              <p className="text-xs text-muted-foreground">{t('write.attachFilesHint')}</p>
            </div>
            {/* Visibility */}
            <div className="min-w-0 space-y-2">
              <Label className="flex items-center gap-2"><Eye className="w-4 h-4" /> {t("ui.whoCanSeeThis", "Who can see this?")}</Label>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("ui.postVisibility", "Post visibility")}>
                {VISIBILITY_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={visibility === option.value}
                    onClick={() => setVisibility(option.value)}
                    className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                      visibility === option.value
                        ? 'bg-primary/10 border-primary text-primary font-semibold'
                        : 'bg-background border-border/60 text-muted-foreground hover:border-primary/40 hover:text-foreground'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {VISIBILITY_OPTIONS.find(o => o.value === visibility)?.hint}
              </p>
            </div>

            {/* Poll (new posts; editing an existing poll has its own screen) */}
            {!editPostId && (
              <div className="col-span-1 min-w-0 md:col-span-2">
                <PollComposer value={pollDraft} onChange={setPollDraft} />
                {pollDraft && (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {t("ui.thePollIsAttachedWhenThe", "The poll is attached when the post is created")}{enableSchedule ? t("ui.andTravelsWithTheScheduledPost", "and travels with the scheduled post") : ''}.
                  </p>
                )}
              </div>
            )}

            {/* Scheduling */}
            {!editPostId && <div className="space-y-2 col-span-1 md:col-span-2">
              <div className="flex items-center justify-between">
                <Label className="flex items-center gap-2"><Clock className="w-4 h-4" /> {t('write.schedulePublishing')}</Label>
                <Switch checked={enableSchedule} onCheckedChange={setEnableSchedule} />
              </div>
              {enableSchedule && (
                <div>
                  <Input
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={e => setScheduledAt(e.target.value)}
                    min={localDateTimeValue(new Date(Date.now() + 5 * 60_000))}
                    className="rounded-lg bg-background"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {scheduledAt && scheduleSummary(scheduledAt)
                      ? scheduleSummary(scheduledAt)
                      : t("ui.timesAreInYourTimezone", "Times are in your timezone ({{v1}}). {{v2}}", { v1: Intl.DateTimeFormat().resolvedOptions().timeZone, v2: t('write.scheduleHint') })}
                  </p>
                  {scheduledAt && parseScheduledLocal(scheduledAt) && parseScheduledLocal(scheduledAt)!.getTime() <= Date.now() && (
                    <p className="text-xs text-destructive mt-1" role="alert">{t("ui.thatTimeIsInThePast", "That time is in the past — choose a future time.")}</p>
                  )}
                </div>
              )}
            </div>}
          </div>}
          {editingPollId && (
            <div className="p-6">
              <PollComposer
                value={pollDraft}
                onChange={setPollDraft}
                showToggle={false}
                optionsLocked={pollOptionsLocked}
                heading={t("ui.editPoll", "Edit poll")}
              />
            </div>
          )}

          {!editingPollId && !isLoadingEdit && <>
          {/* Toolbar */}
          <div className="sticky top-16 z-30 flex flex-wrap items-center gap-1 border-b border-border/60 bg-background/95 p-1.5 backdrop-blur">
            <Button type="button" size="icon" variant="ghost" aria-label={t("ui.bold", "Bold")} title={t("ui.bold", "Bold")} onClick={() => editor.chain().focus().toggleBold().run()} className={editor.isActive('bold') ? 'bg-muted' : ''}>
              <Bold className="w-4 h-4" />
            </Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t("ui.italic", "Italic")} title={t("ui.italic", "Italic")} onClick={() => editor.chain().focus().toggleItalic().run()} className={editor.isActive('italic') ? 'bg-muted' : ''}>
              <Italic className="w-4 h-4" />
            </Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t("ui.underline", "Underline")} title={t("ui.underline", "Underline")} onClick={() => editor.chain().focus().toggleUnderline().run()} className={editor.isActive('underline') ? 'bg-muted' : ''}>
              <UnderlineIcon className="w-4 h-4" />
            </Button>
            <div className="w-px h-6 bg-border mx-2" />
            <Button type="button" size="sm" variant="ghost" aria-label={t("ui.heading1", "Heading 1")} title={t("ui.heading1", "Heading 1")} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={editor.isActive('heading', { level: 1 }) ? 'bg-muted' : ''}>
              <Heading1 className="w-4 h-4" />
            </Button>
            <Button type="button" size="sm" variant="ghost" aria-label={t("ui.heading2", "Heading 2")} title={t("ui.heading2", "Heading 2")} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={editor.isActive('heading', { level: 2 }) ? 'bg-muted' : ''}>
              <Heading2 className="w-4 h-4" />
            </Button>
            <div className="w-px h-6 bg-border mx-2" />
            <Button type="button" size="icon" variant="ghost" aria-label={t("ui.bulletedList", "Bulleted list")} title={t("ui.bulletedList", "Bulleted list")} onClick={() => editor.chain().focus().toggleBulletList().run()} className={editor.isActive('bulletList') ? 'bg-muted' : ''}>
              <List className="w-4 h-4" />
            </Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t("ui.numberedList", "Numbered list")} title={t("ui.numberedList", "Numbered list")} onClick={() => editor.chain().focus().toggleOrderedList().run()} className={editor.isActive('orderedList') ? 'bg-muted' : ''}>
              <ListOrdered className="w-4 h-4" />
            </Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t("ui.quote", "Quote")} title={t("ui.quote", "Quote")} onClick={() => editor.chain().focus().toggleBlockquote().run()} className={editor.isActive('blockquote') ? 'bg-muted' : ''}>
              <Quote className="w-4 h-4" />
            </Button>
            {aiToolsAvailable && <div className="flex w-full flex-wrap items-center gap-1 border-t border-border/60 pt-2 sm:ms-auto sm:w-auto sm:border-0 sm:pt-0">
              <Button size="sm" variant="ghost" onClick={() => { setAiPanel('titles'); setAiResult(''); }} className="rounded-full text-xs gap-1.5 text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/30">
                <Type className="w-3.5 h-3.5" /> {t('write.aiTitles', 'Titles')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setAiPanel('hashtags'); setAiResult(''); }} className="rounded-full text-xs gap-1.5 text-teal-600 hover:text-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/30">
                <Hash className="w-3.5 h-3.5" /> {t('write.aiHashtags', 'Tags')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setAiPanel('assist'); setAiResult(''); }} className="rounded-full text-xs gap-1.5 text-amber-600 hover:text-amber-700 hover:bg-amber-50 dark:hover:bg-amber-950/30">
                <Sparkles className="w-3.5 h-3.5" /> {t('write.aiAssist')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setAiPanel('caption'); setAiResult(''); }} className="rounded-full text-xs gap-1.5 text-violet-600 hover:text-violet-700 hover:bg-violet-50 dark:hover:bg-violet-950/30">
                <MessageSquare className="w-3.5 h-3.5" /> {t('write.aiCaption')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setAiPanel('improve'); setAiResult(''); setImproveContent(''); }} className="rounded-full text-xs gap-1.5 text-blue-600 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/30">
                <Wand2 className="w-3.5 h-3.5" /> {t('write.aiImprove')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setAiPanel('ideas'); setAiResult(''); }} className="rounded-full text-xs gap-1.5 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30">
                <Lightbulb className="w-3.5 h-3.5" /> {t('write.aiIdeas')}
              </Button>
            </div>}
          </div>

          {/* Mentions */}
          <div className="border-b border-border/60 bg-card px-4 py-2 sm:px-6">
            <button
              type="button"
              onClick={() => setMentionOpen(open => !open)}
              aria-expanded={mentionOpen}
              className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary transition-colors"
            >
              <AtSign className="w-3.5 h-3.5" /> {t("ui.mentionSomeone", "Mention someone")}
            </button>
            {mentionOpen && (
              <div className="mt-2 max-w-sm space-y-1">
                <Input
                  value={mentionQuery}
                  onChange={e => setMentionQuery(e.target.value)}
                  placeholder={t("ui.searchByNameOrUsername_f9b2d0", "Search by name or @username")}
                  className="h-9 rounded-lg bg-background text-sm"
                  aria-label={t("ui.searchPeopleToMention", "Search people to mention")}
                />
                {mentionResults.map(person => (
                  <button
                    key={person.id}
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-muted/50"
                    onClick={() => {
                      editor.chain().focus().insertContent(`@${person.username} `).run();
                      setMentionQuery('');
                      setMentionResults([]);
                      setMentionOpen(false);
                    }}
                  >
                    <span className="font-medium">{person.displayName || person.username}</span>
                    <span className="text-muted-foreground">@{person.username}</span>
                    {person.isAi && <Badge variant="outline" className="text-[10px]">AI</Badge>}
                  </button>
                ))}
                {mentionQuery.trim() && mentionResults.length === 0 && (
                  <p className="px-2 py-1 text-xs text-muted-foreground">{t("ui.noMatchesYetKeepTyping", "No matches yet — keep typing.")}</p>
                )}
              </div>
            )}
          </div>

          {/* Editor */}
          <div className="bg-card cursor-text" onClick={() => editor.commands.focus()}>
            <EditorContent editor={editor} />
            {(isLinkPreviewLoading || linkPreview) && (
              <div className="mx-4 mb-4 overflow-hidden rounded-xl border border-border/70 bg-background/80">
                {isLinkPreviewLoading ? (
                  <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> {t("ui.loadingLinkPreview", "Loading link preview...")}</div>
                ) : linkPreview && (
                  <a href={linkPreview.url} target="_blank" rel="noreferrer" className="group flex min-h-24 items-stretch no-underline">
                    {linkPreview.image && <img src={linkPreview.image} alt={linkPreview.title || t("ui.linkPreview", "Link preview")} className="hidden w-28 object-cover sm:block" />}
                    <div className="min-w-0 flex-1 p-4">
                      <p className="line-clamp-2 text-sm font-semibold text-foreground group-hover:text-primary">{linkPreview.title}</p>
                      {linkPreview.description && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{linkPreview.description}</p>}
                      <p className="mt-2 truncate text-[11px] text-muted-foreground">{new URL(linkPreview.url).hostname}</p>
                    </div>
                    <ArrowUpRight className="m-4 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                  </a>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground sm:px-6">
            <span>{wordCount.toLocaleString()} {wordCount === 1 ? t("ui.word", "word") : t("write.wordCount", "words")}</span>
            <span>{showSaved ? t("ui.draftSavedToYourAccount", "Draft saved to your account") : lastSavedAt ? t("ui.localDraftSaved", "Local draft saved") : t("ui.localAutosaveRunsEvery30Seconds", "Local autosave runs every 30 seconds")}</span>
          </div>
          </>}
        </div>
      </div>

      {/* AI Panel - Writing Assist */}
      <Dialog open={aiToolsAvailable && aiPanel === 'assist'} onOpenChange={(o) => { if (!o) setAiPanel(null); }}>
        <DialogContent className="sm:max-w-lg border-border/50 rounded-2xl shadow-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Sparkles className="w-5 h-5 text-amber-500" /> {t('write.aiAssistTitle')}
            </DialogTitle>
            <DialogDescription>{t('write.aiAssistDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>{t('write.aiModeLabel')}</Label>
              <Select value={aiMode} onValueChange={setAiMode}>
                <SelectTrigger className="rounded-lg"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="continue">{t('write.aiModeContinue')}</SelectItem>
                  <SelectItem value="improve">{t('write.aiModeImprove')}</SelectItem>
                  <SelectItem value="brainstorm">{t('write.aiModeBrainstorm')}</SelectItem>
                  <SelectItem value="summarize">{t('write.aiModeSummarize')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{t('write.aiInstructions')}</Label>
              <Input placeholder={t('write.aiInstructionsPlaceholder')} value={aiPrompt} onChange={e => setAiPrompt(e.target.value)} className="rounded-lg" onKeyDown={e => e.key === 'Enter' && handleAiAssist()} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAiPanel(null)} className="rounded-lg">{t('write.cancel')}</Button>
            <Button onClick={handleAiAssist} disabled={isAiLoading || !aiPrompt} className="rounded-lg bg-amber-500 text-white hover:bg-amber-600">
              {isAiLoading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Sparkles className="w-4 h-4 me-2" />} {t('write.generate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Panel - Caption Generator */}
      <Dialog open={aiToolsAvailable && aiPanel === 'caption'} onOpenChange={(o) => { if (!o) setAiPanel(null); }}>
        <DialogContent className="sm:max-w-lg border-border/50 rounded-2xl shadow-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <MessageSquare className="w-5 h-5 text-violet-500" /> {t('write.captionTitle')}
            </DialogTitle>
            <DialogDescription>{t('write.captionDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>{t('write.captionTopicLabel')}</Label>
              <Input placeholder={t('write.captionTopicPlaceholder')} value={captionTopic} onChange={e => setCaptionTopic(e.target.value)} className="rounded-xl" />
            </div>
            <div className="space-y-2">
              <Label>{t('write.captionToneLabel')}</Label>
              <Input placeholder={t('write.captionTonePlaceholder')} value={captionTone} onChange={e => setCaptionTone(e.target.value)} className="rounded-xl" />
            </div>
            {aiResult && (
              <div className="bg-muted/50 rounded-xl p-4 text-sm whitespace-pre-wrap border border-border/50 max-h-48 overflow-y-auto">{aiResult}</div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAiPanel(null)} className="rounded-lg">{t('write.close')}</Button>
            <Button onClick={handleAiCaption} disabled={isAiLoading || !captionTopic} className="rounded-xl bg-violet-600 text-white hover:bg-violet-700">
              {isAiLoading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <MessageSquare className="w-4 h-4 me-2" />} {t('write.generate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Panel - Improve Content */}
      <Dialog open={aiToolsAvailable && aiPanel === 'improve'} onOpenChange={(o) => { if (!o) setAiPanel(null); }}>
        <DialogContent className="sm:max-w-lg border-border/50 rounded-2xl shadow-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Wand2 className="w-5 h-5 text-blue-500" /> {t('write.improveTitle')}
            </DialogTitle>
            <DialogDescription>{t('write.improveDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>{t('write.improveFocusLabel')}</Label>
              <Select value={improveFocus} onValueChange={setImproveFocus}>
                <SelectTrigger className="rounded-lg"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="clarity">{t('write.focusClarity')}</SelectItem>
                  <SelectItem value="engagement">{t('write.focusEngagement')}</SelectItem>
                  <SelectItem value="flow">{t('write.focusFlow')}</SelectItem>
                  <SelectItem value="impact">{t('write.focusImpact')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{t('write.improveContentLabel')}</Label>
              <Textarea placeholder={t('write.improveContentPlaceholder')} value={improveContent} onChange={e => setImproveContent(e.target.value)} className="rounded-lg min-h-[80px]" />
            </div>
            {aiResult && (
              <div className="space-y-2">
                <div className="bg-muted/50 rounded-xl p-4 text-sm whitespace-pre-wrap border border-border/50 max-h-48 overflow-y-auto">{aiResult}</div>
                <Button size="sm" variant="outline" onClick={applyResultToEditor} className="w-full rounded-xl">
                  <ChevronRight className="w-4 h-4 me-2" /> {t('write.applyToEditor')}
                </Button>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAiPanel(null)} className="rounded-lg">{t('write.close')}</Button>
            <Button onClick={handleAiImprove} disabled={isAiLoading} className="rounded-xl bg-blue-600 text-white hover:bg-blue-700">
              {isAiLoading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Wand2 className="w-4 h-4 me-2" />} {t('write.aiImprove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Panel - Idea Generator */}
      <Dialog open={aiToolsAvailable && aiPanel === 'ideas'} onOpenChange={(o) => { if (!o) setAiPanel(null); }}>
        <DialogContent className="sm:max-w-lg border-border/50 rounded-2xl shadow-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Lightbulb className="w-5 h-5 text-emerald-500" /> {t('write.ideasTitle')}
            </DialogTitle>
            <DialogDescription>{t('write.ideasDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>{t('write.ideasThemeLabel')}</Label>
              <Input placeholder={t('write.ideasThemePlaceholder')} value={ideasTheme} onChange={e => setIdeasTheme(e.target.value)} className="rounded-xl" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>{t('write.ideasGenreLabel')}</Label>
                <Input placeholder={t('write.ideasGenrePlaceholder')} value={ideasGenre} onChange={e => setIdeasGenre(e.target.value)} className="rounded-xl" />
              </div>
              <div className="space-y-2">
                <Label>{t('write.ideasMoodLabel')}</Label>
                <Input placeholder={t('write.ideasMoodPlaceholder')} value={ideasMood} onChange={e => setIdeasMood(e.target.value)} className="rounded-xl" />
              </div>
            </div>
            {aiResult && (
              <div className="bg-muted/50 rounded-xl p-4 text-sm whitespace-pre-wrap border border-border/50 max-h-56 overflow-y-auto">{aiResult}</div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAiPanel(null)} className="rounded-lg">{t('write.close')}</Button>
            <Button onClick={handleAiIdeas} disabled={isAiLoading || !ideasTheme} className="rounded-xl bg-emerald-600 text-white hover:bg-emerald-700">
              {isAiLoading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Lightbulb className="w-4 h-4 me-2" />} {t('write.generateIdeas')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Panel - Title Suggestions */}
      <Dialog open={aiToolsAvailable && aiPanel === 'titles'} onOpenChange={(o) => { if (!o) setAiPanel(null); }}>
        <DialogContent className="sm:max-w-lg border-border/50 rounded-2xl shadow-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Type className="w-5 h-5 text-rose-500" /> {t('write.aiTitlesTitle', 'Title Suggestions')}
            </DialogTitle>
            <DialogDescription>{t('write.aiTitlesDesc', 'Generate 3 compelling title options based on your content.')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {aiTitleSuggestions.length === 0 && !isAiLoading && (
              <p className="text-sm text-muted-foreground text-center py-4">{t('write.aiTitlesHint', 'Write some content first, then generate title suggestions.')}</p>
            )}
            {aiTitleSuggestions.map((t2, i) => (
              <div key={i} className="flex items-start gap-3 p-3 rounded-xl border border-border/50 bg-muted/30 group">
                <span className="text-xs font-bold text-muted-foreground mt-0.5 w-4 shrink-0">{i + 1}</span>
                <p className="flex-1 text-sm font-medium text-foreground leading-snug">{t2}</p>
                <div className="flex gap-1 shrink-0">
                  <Button size="icon" variant="ghost" className="h-7 w-7 rounded-lg"
                    onClick={() => { setTitle(t2); toast({ title: t("ui.titleApplied", "Title applied!") }); setAiPanel(null); }}>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7 rounded-lg"
                    onClick={() => { navigator.clipboard.writeText(t2); setCopiedIdx(i); setTimeout(() => setCopiedIdx(null), 1500); }}>
                    {copiedIdx === i ? <Check className="w-3.5 h-3.5 text-blue-500" /> : <Copy className="w-3.5 h-3.5" />}
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAiPanel(null)} className="rounded-lg">{t('write.close')}</Button>
            <Button onClick={handleAiTitles} disabled={isAiLoading} className="rounded-xl bg-rose-500 text-white hover:bg-rose-600">
              {isAiLoading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Type className="w-4 h-4 me-2" />} {t('write.generateTitles', 'Generate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Panel - Hashtag Suggestions */}
      <Dialog open={aiToolsAvailable && aiPanel === 'hashtags'} onOpenChange={(o) => { if (!o) setAiPanel(null); }}>
        <DialogContent className="sm:max-w-lg border-border/50 rounded-2xl shadow-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Hash className="w-5 h-5 text-teal-500" /> {t('write.aiHashtagsTitle', 'Tag Suggestions')}
            </DialogTitle>
            <DialogDescription>{t('write.aiHashtagsDesc', 'Auto-generate relevant tags to reach your ideal audience.')}</DialogDescription>
          </DialogHeader>
          <div className="py-2">
            {aiHashtagSuggestions.length === 0 && !isAiLoading && (
              <p className="text-sm text-muted-foreground text-center py-4">{t('write.aiHashtagsHint', 'Write some content first, then generate tag suggestions.')}</p>
            )}
            {aiHashtagSuggestions.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {aiHashtagSuggestions.map((tag, i) => (
                  <button key={i} onClick={() => {
                    const current = tagsStr.split(',').map(s => s.trim()).filter(Boolean);
                    if (!current.includes(tag)) { setTagsStr([...current, tag].join(', ')); }
                  }} className="px-2.5 py-1 rounded-full bg-teal-100 dark:bg-teal-900/30 text-teal-700 dark:text-teal-400 text-xs font-medium border border-teal-200 dark:border-teal-800 hover:bg-teal-200 dark:hover:bg-teal-800/50 transition-colors">
                    #{tag}
                  </button>
                ))}
              </div>
            )}
            {aiHashtagSuggestions.length > 0 && (
              <p className="text-xs text-muted-foreground mt-3">{t('write.aiHashtagsApplyHint', 'Click a tag to add it to your post.')}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAiPanel(null)} className="rounded-lg">{t('write.close')}</Button>
            <Button onClick={handleAiHashtags} disabled={isAiLoading} className="rounded-xl bg-teal-600 text-white hover:bg-teal-700">
              {isAiLoading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Hash className="w-4 h-4 me-2" />} {t('write.generateTags', 'Generate tags')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Post-publish Boost CTA */}
      <Dialog open={!!boostCtaPostId} onOpenChange={(open) => { if (!open && boostCtaPostId) { setLocation(`/post/${boostCtaPostId}`); setBoostCtaPostId(null); } }}>
        <DialogContent className="sm:max-w-md border-border/50 rounded-2xl shadow-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Rocket className="w-5 h-5 text-violet-500" /> {t('write.boostCtaTitle', "Your post is live!")}
            </DialogTitle>
            <DialogDescription>
              {t('write.boostCtaDesc', "Give your post a boost to reach more readers across QuillHive.")}
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <div className="flex items-start gap-3 p-3 rounded-xl bg-violet-500/10 border border-violet-500/20">
              <Rocket className="w-5 h-5 text-violet-500 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-foreground">{t('write.boostCtaFeature', "Amplify your reach")}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{t('write.boostCtaFeatureDesc', "Boosted posts appear at the top of feeds and get a prominent badge.")}</p>
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => { setLocation(`/post/${boostCtaPostId!}`); setBoostCtaPostId(null); }} className="rounded-xl">
              {t('write.boostCtaSkip', "View post")}
            </Button>
            <Button
              onClick={() => { setLocation(`/post/${boostCtaPostId!}`); setBoostCtaPostId(null); }}
              className="rounded-xl bg-violet-500 text-white hover:bg-violet-600"
            >
              <Rocket className="w-4 h-4 me-2" /> {t('write.boostCtaAction', "Boost this post")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}
