import { useState, useEffect, useRef, useCallback } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { useGetConversations, useGetMessages, useSendMessage, getGetMessagesQueryKey } from '@workspace/api-client-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useRoute, useSearch } from 'wouter';
import { useAuthStore } from '@/store/auth';
import { AppLayout } from '@/components/layout/AppLayout';
import { usePageTitle } from '@/hooks/usePageTitle';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Send, Users, Search, MessageCircle, PenSquare, Check, CheckCheck, BadgeCheck, Pencil, Trash2, Copy, MoreHorizontal } from 'lucide-react';
import NewConversationModal from '@/components/messages/NewConversationModal';
import { ReportDialog } from '@/components/report/ReportDialog';
import { Timestamp, formatPostTimestamp } from '@/lib/postTimestamp';
import { useSocketEvent, useJoinConversation, useSocketConnected } from '@/hooks/useSocket';
import { getSocket } from '@/lib/socket';
import { useT } from '@/lib/i18n';
import { apiFetch, apiUrl, copyTextToClipboard, getStoredToken } from '@/lib/api';
import {
  MESSAGE_BUBBLE_CLASS,
  MESSAGE_GROUPED_GAP_CLASS,
  MESSAGE_NEW_GROUP_GAP_CLASS,
  MESSAGE_ROW_CLASS,
  canEditMessage,
  isGroupedWithPrevious,
} from './messageBubble';
import { reportCaughtError } from '@/lib/reportCaughtError';
import { AttachmentPicker, type Attachment } from '@/components/post/AttachmentPicker';
import { useToast } from '@/hooks/use-toast';
import {
  MESSAGE_REACTIONS,
  summarizeMessageReactions,
  toggleMessageReactionRows,
  type MessageReactionKind,
} from './messageReactions';
import { shouldShowQueryError } from '@/lib/queryState';

function AuthenticatedFileLink({ path }: { path: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const open = async (event: React.MouseEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const response = await apiFetch(path, {
        headers: getStoredToken() ? { Authorization: `Bearer ${getStoredToken()}` } : {},
        credentials: 'include',
      });
      if (!response.ok) throw new Error('unavailable');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      // Fall back to a direct navigation (public files still work).
      window.open(apiUrl(path), '_blank', 'noopener,noreferrer');
    } finally {
      setBusy(false);
    }
  };
  return (
    <a href={apiUrl(path)} onClick={open} className="underline underline-offset-2 break-all">
      {busy ? t("ui.opening", "Opening…") : t("messages.openAttachment", "Open attachment")}
    </a>
  );
}

function renderMessageContent(content: string) {
  const parts = content.split(/(https?:\/\/[^\s<>]+|\/api\/file\/\d+(?:\?[^\s<>]*)?)/g);
  return parts.map((part, index) => {
    if (/^\/api\/file\/\d+/.test(part)) {
      return <AuthenticatedFileLink key={index} path={part} />;
    }
    if (/^https?:\/\//i.test(part)) {
      return (
        <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 break-all">
          {part}
        </a>
      );
    }
    return part;
  });
}

function AiBadge() {
  const t = useT();
  return (
    <span className="ms-1.5 inline-flex shrink-0 items-center rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-violet-600 dark:text-violet-300" title={t("trust.aiAccount", "AI account")}>
      AI
    </span>
  );
}

interface LocalMessage {
  id: number;
  senderId: number;
  content: string;
  createdAt: string;
  deliveredAt?: string | null;
  seenAt?: string | null;
  conversationId?: number;
  sender?: {
    id?: number;
    username?: string;
    displayName?: string;
    avatarUrl?: string;
    isOfficialAccount?: boolean;
    isAi?: boolean;
  };
  pending?: boolean;
  clientMessageId?: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  reactions?: Array<{ userId: number; reaction: string }>;
}

interface MessageRequest {
  id: number;
  requester: {
    id: number;
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
    isAi?: boolean;
  };
  createdAt: string;
  lastMessageAt: string;
  contextCard?: { type: string; title: string; url: string } | null;
}

export default function Messages() {
  usePageTitle('Messages');
  const [, setLocation] = useLocation();
  const [, conversationRouteParams] = useRoute('/messages/:convId');
  const search = useSearch();
  const { user: currentUser } = useAuthStore();
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [conversationFilter, setConversationFilter] = useState<'all' | 'unread'>('all');
  const [conversationFolder, setConversationFolder] = useState<'inbox' | 'requests'>('inbox');
  const [respondingRequestId, setRespondingRequestId] = useState<number | null>(null);
  const [isNewConvOpen, setIsNewConvOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // Drafts + attachments are per conversation: switching threads must not
  // carry text/files into the wrong DM.
  const [drafts, setDrafts] = useState<Record<number, { text: string; attachments: Attachment[] }>>({});
  const [mutedIds, setMutedIds] = useState<Set<number>>(new Set());
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const socketConnected = useSocketConnected();
  const [localMessages, setLocalMessages] = useState<LocalMessage[]>([]);
  const [typingUsers, setTypingUsers] = useState<Set<number>>(new Set());
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const requestedUserStartRef = useRef<number | null>(null);
  const typingExpiryRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const seenRef = useRef<string>('');
  const messageText = activeConvId ? drafts[activeConvId]?.text ?? '' : '';
  const messageAttachments = activeConvId ? drafts[activeConvId]?.attachments ?? [] : [];
  const setMessageText = useCallback((text: string) => {
    if (!activeConvId) return;
    setDrafts(prev => ({ ...prev, [activeConvId]: { text, attachments: prev[activeConvId]?.attachments ?? [] } }));
  }, [activeConvId]);
  const setMessageAttachments = useCallback((attachments: Attachment[]) => {
    if (!activeConvId) return;
    setDrafts(prev => ({ ...prev, [activeConvId]: { text: prev[activeConvId]?.text ?? '', attachments } }));
  }, [activeConvId]);

  const { data: conversations, isLoading: isConvsLoading } = useGetConversations();
  const [extraConversations, setExtraConversations] = useState<any[]>([]);
  const [convNextOffset, setConvNextOffset] = useState<number | null>(null);
  const [loadingMoreConvs, setLoadingMoreConvs] = useState(false);
  const baseConversations = Array.isArray(conversations) ? conversations : [];
  const conversationList = [
    ...baseConversations,
    ...extraConversations.filter(extra => !baseConversations.some(base => base.id === extra.id)),
  ];
  // Legacy first page caps at 200; only then can more exist.
  const hasMoreConversations = convNextOffset === -1 ? false : convNextOffset !== null || baseConversations.length >= 200;
  const loadMoreConversations = async () => {
    if (loadingMoreConvs) return;
    setLoadingMoreConvs(true);
    try {
      const offset = convNextOffset ?? conversationList.length;
      const response = await apiFetch(`/api/messages/conversations?limit=100&offset=${offset}`);
      if (!response.ok) throw new Error('Could not load more conversations.');
      const data = await response.json() as { conversations?: any[]; hasMore?: boolean; nextOffset?: number | null };
      const rows = Array.isArray(data.conversations) ? data.conversations : [];
      setExtraConversations(prev => {
        const seen = new Set(prev.map(row => row.id));
        return [...prev, ...rows.filter(row => !seen.has(row.id))];
      });
      setConvNextOffset(data.hasMore ? (data.nextOffset ?? offset + rows.length) : null);
      if (!data.hasMore) setConvNextOffset(-1);
    } catch {
      toast({ title: t("messages.couldNotLoadMoreConversations", "Could not load more conversations"), variant: 'destructive' });
    } finally {
      setLoadingMoreConvs(false);
    }
  };
  const { data: messageRequests = [], isLoading: isRequestsLoading, isError: requestsFailed, isFetching: isRequestsFetching } = useQuery<MessageRequest[]>({
    queryKey: ['/api/messages/requests'],
    queryFn: async () => {
      const response = await apiFetch('/api/messages/requests');
      if (!response.ok) throw new Error('Could not load message requests.');
      return response.json() as Promise<MessageRequest[]>;
    },
  });
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchesSearch = (name?: string | null, username?: string | null, preview?: string | null) =>
    !normalizedSearch
    || (name ?? '').toLowerCase().includes(normalizedSearch)
    || (username ?? '').toLowerCase().includes(normalizedSearch)
    || (preview ?? '').toLowerCase().includes(normalizedSearch);
  const visibleConversations = conversationList.filter((conversation) => {
    if (conversationFilter !== 'all' && !(conversation.unreadCount > 0)) return false;
    const partner = (conversation as { participants?: Array<{ id: number; displayName?: string; username?: string }> })
      .participants?.find((participant) => participant.id !== currentUser?.id);
    return matchesSearch(partner?.displayName, partner?.username,
      (conversation as { lastMessage?: { content?: string } }).lastMessage?.content);
  });
  const visibleRequests = messageRequests.filter((request) =>
    matchesSearch(request.requester.displayName, request.requester.username));

  useEffect(() => {
    void apiFetch('/api/blocks/muted')
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json().catch(() => null);
        if (Array.isArray(data?.mutedUserIds)) setMutedIds(new Set(data.mutedUserIds));
      })
      .catch(() => {});
  }, []);

  const { data: messages, isLoading: isMsgsLoading, isError: isMsgsError, isFetching: isMsgsFetching, refetch: refetchMessages } = useGetMessages(activeConvId ?? 0, {
    query: { enabled: !!activeConvId, queryKey: getGetMessagesQueryKey(activeConvId ?? 0) }
  });
  const activeConvRequest = conversationList.find((conversation) => conversation.id === activeConvId) as
    | { requestStatus?: string; requestRecipientId?: number | null }
    | undefined;
  const isOutgoingRequest = activeConvRequest?.requestStatus === 'pending_request'
    && activeConvRequest.requestRecipientId !== currentUser?.id;
  const isClosedOutgoingRequest = activeConvRequest?.requestStatus === 'declined'
    && activeConvRequest.requestRecipientId !== currentUser?.id;

  useEffect(() => {
    if (!Array.isArray(messages)) { setLocalMessages([]); return; }
    const incoming = messages as unknown as LocalMessage[];
    setHasOlder(incoming.length >= 200);
    setLocalMessages(prev => {
      // Merge instead of replace so load-older pages and optimistic
      // bubbles survive a catch-up refetch; server rows win by id.
      const byId = new Map<number, LocalMessage>();
      for (const msg of prev) byId.set(msg.id, msg);
      for (const msg of incoming) byId.set(msg.id, msg);
      return [...byId.values()]
        .filter(msg => !activeConvId || !msg.conversationId || msg.conversationId === activeConvId)
        .sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.id - b.id);
    });
  }, [messages, activeConvId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [localMessages]);

  const canJoinActiveConversation = !!activeConvRequest && (
    activeConvRequest.requestStatus === 'accepted'
    || activeConvRequest.requestRecipientId !== currentUser?.id
  );
  useJoinConversation(canJoinActiveConversation ? activeConvId : null, useCallback(() => {
    // Catch up on anything missed while the socket was down.
    void refetchMessages();
    void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
  }, [refetchMessages, queryClient]));

  useSocketEvent<LocalMessage & { conversationId: number }>('message:receive', useCallback((msg) => {
    if (msg.conversationId !== activeConvId) {
      queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
      return;
    }
    setLocalMessages(prev => {
      if (prev.find((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
    queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
  }, [activeConvId, queryClient]));

  useSocketEvent<{ conversationId: number }>('message:request', useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['/api/messages/requests'] });
    void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
  }, [queryClient]));

  useSocketEvent<{ conversationId: number; requestStatus: string }>('message:request-updated', useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['/api/messages/requests'] });
    void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
  }, [queryClient]));

  useEffect(() => {
    if (!activeConvId || !currentUser?.id || !conversationList.some(conversation => conversation.id === activeConvId)) return;
    const latestId = localMessages.length ? localMessages[localMessages.length - 1].id : 0;
    const markSeen = async () => {
      // Only mark seen when the user can actually see the thread, and
      // only once per (conversation, latest message), previously every
      // conversation-list refetch re-posted /seen, even in a hidden tab.
      if (document.visibilityState !== 'visible') return;
      const key = `${activeConvId}:${latestId}`;
      if (seenRef.current === key) return;
      seenRef.current = key;
      try {
        await apiFetch(`/api/messages/conversations/${activeConvId}/seen`, { method: 'POST' });
      } catch (error) {
        seenRef.current = '';
        reportCaughtError(error, { action: 'mark_messages_seen', conversationId: activeConvId });
      }
    };
    void markSeen();
    const onVisibility = () => { void markSeen(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [activeConvId, currentUser?.id, conversationList, localMessages]);

  useSocketEvent<{ conversationId: number; seenAt: string; messageIds?: number[] }>('messages:seen', useCallback((data) => {
    if (!activeConvId || data.conversationId !== activeConvId) return;

    setLocalMessages(prev => prev.map(msg => {
      if (msg.senderId !== currentUser?.id) return msg;
      if (data.messageIds && !data.messageIds.includes(msg.id)) return msg;
      return { ...msg, seenAt: data.seenAt };
    }));
  }, [activeConvId, currentUser?.id]));

  useSocketEvent<{ conversationId: number; userId: number }>('typing:start', useCallback((data) => {
    if (data.conversationId === activeConvId && data.userId !== currentUser?.id) {
      setTypingUsers(prev => new Set(prev).add(data.userId));
      // Typing indicators expire even if typing:stop is lost.
      const existing = typingExpiryRef.current.get(data.userId);
      if (existing) clearTimeout(existing);
      typingExpiryRef.current.set(data.userId, setTimeout(() => {
        setTypingUsers(prev => {
          const next = new Set(prev);
          next.delete(data.userId);
          return next;
        });
      }, 4_000));
    }
  }, [activeConvId, currentUser?.id]));

  useSocketEvent<{ conversationId: number; userId: number }>('typing:stop', useCallback((data) => {
    if (data.conversationId === activeConvId) {
      setTypingUsers(prev => {
        const next = new Set(prev);
        next.delete(data.userId);
        return next;
      });
    }
  }, [activeConvId]));

  const handleTyping = (value: string) => {
    setMessageText(value);
    if (!activeConvId || !currentUser?.id) return;
    const socket = getSocket();
    if (!isTypingRef.current) {
      isTypingRef.current = true;
      socket.emit('typing:start', { conversationId: activeConvId, userId: currentUser.id });
    }
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      isTypingRef.current = false;
      socket.emit('typing:stop', { conversationId: activeConvId, userId: currentUser.id });
    }, 1500);
  };

  const { mutate: sendMsg, isPending: isSending } = useSendMessage({
    mutation: {
      onSuccess: (data: unknown, variables: unknown) => {
        const msg = data as LocalMessage;
        const clientMessageId = (variables as { data?: { clientMessageId?: string } })?.data?.clientMessageId;
        setLocalMessages(prev => {
          const withoutOptimistic = prev.filter(m => !(m.pending && m.clientMessageId === clientMessageId));
          if (withoutOptimistic.find((m) => m.id === msg.id)) return withoutOptimistic;
          return [...withoutOptimistic, msg].sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.id - b.id);
        });
        if (activeConvId && currentUser) {
          const socket = getSocket();
          isTypingRef.current = false;
          socket.emit('typing:stop', { conversationId: activeConvId, userId: currentUser.id });
        }
        queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
      },
      onError: (error: unknown, variables: unknown) => {
        const clientMessageId = (variables as { data?: { clientMessageId?: string } })?.data?.clientMessageId;
        setLocalMessages(prev => prev.filter(m => !(m.pending && m.clientMessageId === clientMessageId)));
        toast({
          title: t("messages.messageNotSent", "Message not sent"),
          description: error instanceof Error ? error.message : 'Please check your connection and try again. Your draft was kept.',
          variant: 'destructive',
        });
      },
    }
  });

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if ((!messageText.trim() && messageAttachments.length === 0) || !activeConvId || !currentUser) return;
    const attachmentContent = messageAttachments.map(attachment => (
      `[Attachment: ${attachment.filename || 'file'}]\n${attachment.url}`
    )).join('\n\n');
    const content = [messageText.trim(), attachmentContent].filter(Boolean).join('\n\n');
    if (content.length > 5_000) {
      toast({ title: t("messages.messageIsTooLong", "Message is too long"), description: t("messages.removeSomeAttachmentsOrShortenYour", "Remove some attachments or shorten your message."), variant: 'destructive' });
      return;
    }
    const clientMessageId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // Optimistic bubble; replaced by the server row on success, removed
    // with a toast (draft kept) on failure. clientMessageId makes a
    // retry after a flaky network idempotent server-side.
    setLocalMessages(prev => [...prev, {
      id: -Date.now(),
      senderId: currentUser.id,
      content,
      createdAt: new Date().toISOString(),
      conversationId: activeConvId,
      pending: true,
      clientMessageId,
    }]);
    const draftText = messageText;
    const draftAttachments = messageAttachments;
    setMessageText('');
    setMessageAttachments([]);
    sendMsg(
      { data: { conversationId: activeConvId, content, clientMessageId } },
      {
        onError: () => {
          // Restore the draft so nothing typed is lost.
          if (activeConvId) {
            setDrafts(prev => ({ ...prev, [activeConvId]: { text: draftText, attachments: draftAttachments } }));
          }
        },
      },
    );
  };

  const loadOlder = async () => {
    if (!activeConvId || loadingOlder || localMessages.length === 0) return;
    setLoadingOlder(true);
    try {
      const oldest = localMessages.find(m => m.id > 0);
      if (!oldest) return;
      const response = await apiFetch(
        `/api/messages/conversations/${activeConvId}?before=${oldest.id}&limit=50`,
      );
      if (!response.ok) throw new Error('Could not load older messages.');
      const data = await response.json() as { messages: LocalMessage[]; hasMore: boolean };
      setHasOlder(Boolean(data.hasMore));
      setLocalMessages(prev => {
        const byId = new Map(prev.map(m => [m.id, m]));
        for (const msg of data.messages ?? []) byId.set(msg.id, msg);
        return [...byId.values()].sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.id - b.id);
      });
    } catch (error) {
      toast({ title: t("messages.couldNotLoadOlderMessages", "Could not load older messages"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setLoadingOlder(false);
    }
  };

  const [editingMessageId, setEditingMessageId] = useState<number | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [messageActingId, setMessageActingId] = useState<number | null>(null);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Live clock so Edit disappears from the menu the moment the
  // 15-minute window closes, without needing a reload. The server
  // enforces the same window; this only keeps the UI honest.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const copyMessage = async (msg: LocalMessage) => {
    try {
      await copyTextToClipboard(msg.content);
      setOpenMenuId(null);
      toast({ title: t("messages.messageCopied", "Message copied") });
    } catch {
      toast({
        title: t("messages.couldNotCopyThisMessage", "Could not copy this message"),
        description: t("messages.selectTheMessageTextToCopy", "Select the message text to copy it manually."),
        variant: 'destructive',
      });
    }
  };

  const startLongPress = (msg: LocalMessage) => {
    if (msg.deletedAt) return;
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => setOpenMenuId(msg.id), 500);
  };
  const cancelLongPress = () => {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  };

  const applyMessageUpdate = useCallback((updated: LocalMessage) => {
    setLocalMessages(prev => prev.map(msg => msg.id === updated.id ? { ...msg, ...updated } : msg));
  }, []);

  useSocketEvent<LocalMessage & { conversationId: number }>('message:updated', useCallback((msg) => {
    if (msg.conversationId !== activeConvId) return;
    applyMessageUpdate(msg);
  }, [activeConvId, applyMessageUpdate]));

  useSocketEvent<{ messageId: number; conversationId: number; reactions: Array<{ userId: number; reaction: string }> }>(
    'message:reaction',
    useCallback((data) => {
      if (data.conversationId !== activeConvId) return;
      setLocalMessages(prev => prev.map(msg =>
        msg.id === data.messageId ? { ...msg, reactions: data.reactions } : msg));
    }, [activeConvId]),
  );

  const saveMessageEdit = async (msg: LocalMessage) => {
    if (!activeConvId || !editingDraft.trim()) return;
    setMessageActingId(msg.id);
    try {
      const response = await apiFetch(`/api/messages/conversations/${activeConvId}/messages/${msg.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: editingDraft.trim() }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error ?? 'Could not edit this message.');
      applyMessageUpdate(data as LocalMessage);
      setEditingMessageId(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not edit this message.';
      if (message.includes('15 minutes')) setEditingMessageId(null);
      toast({ title: message, variant: 'destructive' });
    } finally {
      setMessageActingId(null);
    }
  };

  const deleteOwnMessage = async (msg: LocalMessage) => {
    if (!activeConvId) return;
    if (!window.confirm('Delete this message for everyone? It will show as deleted in the conversation.')) return;
    setMessageActingId(msg.id);
    try {
      const response = await apiFetch(`/api/messages/conversations/${activeConvId}/messages/${msg.id}`, {
        method: 'DELETE',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error ?? 'Could not delete this message.');
      applyMessageUpdate(data as LocalMessage);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not delete this message.', variant: 'destructive' });
    } finally {
      setMessageActingId(null);
    }
  };

  const toggleReaction = async (msg: LocalMessage, kind: MessageReactionKind) => {
    if (!activeConvId || msg.deletedAt || !currentUser) return;
    // Optimistic toggle of this one kind; the exact previous rows are
    // restored on failure, the server response (and socket echo)
    // reconciles on success.
    const previous = msg.reactions ?? [];
    setLocalMessages(prev => prev.map(row => row.id === msg.id
      ? { ...row, reactions: toggleMessageReactionRows(row.reactions, currentUser.id, kind) }
      : row));
    try {
      const response = await apiFetch(`/api/messages/conversations/${activeConvId}/messages/${msg.id}/react`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reaction: kind }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error ?? 'Could not react to this message.');
      setLocalMessages(prev => prev.map(row =>
        row.id === msg.id ? { ...row, reactions: data.reactions ?? row.reactions } : row));
    } catch (error) {
      setLocalMessages(prev => prev.map(row =>
        row.id === msg.id ? { ...row, reactions: previous } : row));
      toast({ title: error instanceof Error ? error.message : 'Could not react to this message.', variant: 'destructive' });
    }
  };


  const toggleMute = async (userId: number) => {
    const isMuted = mutedIds.has(userId);
    try {
      const response = await apiFetch(`/api/blocks/mute/${userId}`, { method: isMuted ? 'DELETE' : 'POST' });
      if (!response.ok) throw new Error('Could not update mute.');
      setMutedIds(prev => {
        const next = new Set(prev);
        if (isMuted) next.delete(userId); else next.add(userId);
        return next;
      });
      toast({ title: isMuted ? 'Unmuted' : 'Muted', description: isMuted ? undefined : 'You will no longer get push or unread alerts for this person.' });
      void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
    } catch (error) {
      toast({ title: t("messages.couldNotUpdateMute", "Could not update mute"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  };

  const blockUser = async (userId: number) => {
    if (!window.confirm('Block this person? They will not be able to message you, and this conversation will leave your inbox.')) return;
    try {
      const response = await apiFetch(`/api/blocks/${userId}`, { method: 'POST' });
      if (!response.ok) throw new Error('Could not block this user.');
      toast({ title: t("messages.blocked", "Blocked") });
      setActiveConvId(null);
      setConversationFolder('inbox');
      setLocation('/messages');
      void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['/api/messages/requests'] });
    } catch (error) {
      toast({ title: t("messages.couldNotBlock", "Could not block"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  };

  const respondToRequest = async (conversationId: number, action: 'accept' | 'decline') => {
    setRespondingRequestId(conversationId);
    try {
      const response = await apiFetch(`/api/messages/requests/${conversationId}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error || 'Could not update the message request.');
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/api/messages/requests'] }),
        queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] }),
      ]);
      if (action === 'accept') {
        setConversationFolder('inbox');
        handleSelectConv(conversationId);
      }
    } catch (error) {
      toast({
        title: action === 'accept' ? 'Could not accept request' : 'Could not decline request',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setRespondingRequestId(null);
    }
  };

  const handleSelectConv = (convId: number) => {
    setConversationFolder('inbox');
    setActiveConvId(convId);
    setOpenMenuId(null);
    setLocalMessages([]);
    setTypingUsers(new Set());
    if (Number(new URLSearchParams(search).get('conv')) !== convId) {
      setLocation(`/messages?conv=${convId}`);
    }
  };

  useEffect(() => {
    if (new URLSearchParams(search).get('requests') === '1') {
      setConversationFolder('requests');
      setActiveConvId(null);
    }
  }, [search]);

  useEffect(() => {
    const params = new URLSearchParams(search);
    const requestedConversationId = Number(params.get('conv') ?? conversationRouteParams?.convId);
    if (Number.isInteger(requestedConversationId) && requestedConversationId > 0) {
      requestedUserStartRef.current = null;
      if (requestedConversationId !== activeConvId) handleSelectConv(requestedConversationId);
      return;
    }

    const requestedUserId = Number(params.get('userId'));
    if (!Number.isInteger(requestedUserId) || requestedUserId < 1) {
      requestedUserStartRef.current = null;
      return;
    }
    if (!currentUser || requestedUserStartRef.current === requestedUserId) return;
    requestedUserStartRef.current = requestedUserId;

    void (async () => {
      try {
        const contextType = params.get('contextType');
        const contextId = Number(params.get('contextId'));
        const context = ['post', 'series', 'chain', 'project'].includes(contextType || '')
          && Number.isInteger(contextId) && contextId > 0
          ? { type: contextType, id: contextId }
          : undefined;
        const response = await apiFetch('/api/messages/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: requestedUserId, ...(context ? { context } : {}) }),
        });
        const result = await response.json().catch(() => null);
        const conversationId = Number(result?.conversationId);
        if (!response.ok || !Number.isInteger(conversationId) || conversationId < 1) {
          throw new Error(result?.error || 'Could not open this conversation.');
        }
        void queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
        void queryClient.invalidateQueries({ queryKey: ['/api/messages/requests'] });
        if (result?.requestStatus === 'pending_request' && result?.requestRecipientId === currentUser.id) {
          setConversationFolder('requests');
          setLocation('/messages?requests=1');
          return;
        }
        setLocation(`/messages?conv=${conversationId}`);
      } catch (error) {
        requestedUserStartRef.current = null;
        toast({
          title: t("messages.couldNotOpenThisConversation", "Could not open this conversation"),
          description: error instanceof Error ? error.message : 'Please try again.',
          variant: 'destructive',
        });
      }
    })();
  }, [search, conversationRouteParams?.convId, activeConvId, currentUser, queryClient, setLocation, toast]);

  const handleConversationStart = (convId: number) => {
    queryClient.invalidateQueries({ queryKey: ['/api/messages/conversations'] });
    queryClient.invalidateQueries({ queryKey: ['/api/messages/requests'] });
    const conversation = conversationList.find((item) => item.id === convId) as
      | { requestStatus?: string; requestRecipientId?: number | null }
      | undefined;
    if (
      (conversation?.requestStatus === 'pending_request' && conversation.requestRecipientId === currentUser?.id)
      || messageRequests.some(request => request.id === convId)
    ) {
      setConversationFolder('requests');
      setLocation('/messages?requests=1');
      return;
    }
    handleSelectConv(convId);
  };

  const activeConv = conversationList.find((c) => (c as { id: number }).id === activeConvId) as { id: number; isGroup?: boolean; groupName?: string; contextCard?: { type: string; title: string; url: string } | null; participants: Array<{ id: number; displayName?: string; avatarUrl?: string | null; username?: string; isAi?: boolean }> } | undefined;
  const otherUser = activeConv?.participants.find((p) => p.id !== currentUser?.id);
  const latestSeenMessage = localMessages
    .filter(message => message.senderId === currentUser?.id && message.seenAt)
    .sort((a, b) => new Date(b.seenAt ?? 0).getTime() - new Date(a.seenAt ?? 0).getTime())[0];

  return (
    <AppLayout>
      <div data-testid="messages-fullscreen" className="fixed inset-0 z-[60] flex h-[100dvh] w-screen min-h-0 overflow-hidden border-0 bg-card shadow-none">

        {/* Sidebar List */}
        <div className={`${activeConvId ? 'hidden md:flex' : 'flex'} min-h-0 w-full flex-col border-e border-border/50 bg-muted/10 md:w-80 md:shrink-0`}>
          <div className="p-4 border-b border-border/50">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-1">
                <BackButton fallback="/" iconOnly className="mb-0 -ms-2" />
                <h2 className="text-xl font-bold">{t('messages.title')}</h2>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setIsNewConvOpen(true)}
                className="flex items-center gap-1.5 rounded-xl text-xs h-8 px-3"
              >
                <PenSquare className="w-3.5 h-3.5" />
                {t('messages.new')}
              </Button>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input placeholder={t('messages.searchPlaceholder')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className="ps-9 bg-background rounded-xl border-border/60" />
            </div>
            <div className="hide-scrollbar mt-3 flex flex-nowrap gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t('messages.folder', 'Message folder')}>
              {(['inbox', 'requests'] as const).map((folder) => (
                <button
                  key={folder}
                  type="button"
                  role="tab"
                  aria-selected={conversationFolder === folder}
                  onClick={() => setConversationFolder(folder)}
                  className={`min-h-8 flex-1 shrink-0 whitespace-nowrap rounded-full border border-border/70 px-3 py-1.5 text-xs font-medium transition-colors ${conversationFolder === folder ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}
                >
                  {folder === 'inbox' ? t('messages.inbox', 'Inbox') : <>{t('messages.requests', 'Requests')}{messageRequests.length > 0 && <span className="ms-1.5">{messageRequests.length}</span>}</>}
                </button>
              ))}
            </div>
            {conversationFolder === 'inbox' && (
              <div className="hide-scrollbar mt-2 flex flex-nowrap gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t('messages.conversationFilter', 'Conversation filter')}>
                {(['all', 'unread'] as const).map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    role="tab"
                    aria-selected={conversationFilter === filter}
                    onClick={() => setConversationFilter(filter)}
                    className={`min-h-8 flex-1 shrink-0 whitespace-nowrap rounded-full border border-border/70 px-3 py-1 text-xs font-medium transition-colors ${conversationFilter === filter ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}
                  >
                    {filter === 'all' ? t('messages.all', 'All') : t('messages.unread', 'Unread')}
                  </button>
                ))}
              </div>
            )}
          </div>

          <ScrollArea className="min-h-0 flex-1">
            {conversationFolder === 'requests' ? (
              isRequestsLoading ? (
                <div className="p-6 text-center text-sm text-muted-foreground">{t('messages.loadingRequests', 'Loading message requests...')}</div>
              ) : shouldShowQueryError({ isError: requestsFailed, isFetching: isRequestsFetching, isLoading: isRequestsLoading, hasData: visibleRequests.length > 0 }) ? (
                <div className="p-6 text-center text-sm text-destructive">{t('messages.requestsLoadFailed', 'Could not load message requests. Please try again.')}</div>
              ) : visibleRequests.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center px-6 py-16 text-center text-muted-foreground">
                  <MessageCircle className="mb-3 h-8 w-8 opacity-40" />
                  <p className="text-sm font-medium">{t('messages.noRequests', 'No message requests')}</p>
                  <p className="mt-1 text-xs">{t('messages.noRequestsDesc', 'Requests from people you do not follow will appear here.')}</p>
                </div>
              ) : visibleRequests.map((request) => (
                <div key={request.id} className="flex items-center gap-3 border-b border-border/30 p-4">
                  {request.requester.username ? (
                    <Link href={`/profile/${request.requester.username}`} className="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring">
                      <Avatar className="h-11 w-11 border border-border/50">
                        <AvatarImage src={request.requester.avatarUrl || ''} />
                        <AvatarFallback>{request.requester.displayName?.substring(0, 2)}</AvatarFallback>
                      </Avatar>
                    </Link>
                  ) : (
                    <Avatar className="h-11 w-11 border border-border/50">
                      <AvatarFallback>{request.requester.displayName?.substring(0, 2)}</AvatarFallback>
                    </Avatar>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{request.requester.displayName}{request.requester.isAi && <AiBadge />}</p>
                    <p className="text-xs text-muted-foreground">{t('messages.request', 'Message request')}</p>
                    {request.contextCard && <Link href={request.contextCard.url} className="text-xs text-primary hover:underline" onClick={(event) => event.stopPropagation()}>{t('messages.about', 'About: {{title}}', { title: request.contextCard.title })}</Link>}
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-2">
                    <Button size="sm" className="h-8 px-3 text-xs" disabled={respondingRequestId === request.id} onClick={() => void respondToRequest(request.id, 'accept')}>{t('messages.accept', 'Accept')}</Button>
                    <Button size="sm" variant="outline" className="h-8 px-3 text-xs" disabled={respondingRequestId === request.id} onClick={() => void respondToRequest(request.id, 'decline')}>{t('messages.decline', 'Decline')}</Button>
                    {/* Report/block from the request preview, without accepting first. */}
                    <ReportDialog targetType="user" targetId={request.requester.id} label={t('messages.report', 'Report')} className="h-8 px-2 text-xs" />
                    <Button size="sm" variant="ghost" className="h-8 px-2 text-xs text-destructive" onClick={() => void blockUser(request.requester.id)}>{t('messages.block', 'Block')}</Button>
                  </div>
                </div>
              ))
            ) : isConvsLoading ? (
              <div className="p-4 space-y-3">
                {[1,2,3].map(i => (
                  <div key={i} className="flex items-center gap-3 p-2">
                    <div className="w-12 h-12 rounded-full bg-muted animate-pulse flex-shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 bg-muted animate-pulse rounded w-3/4" />
                      <div className="h-3 bg-muted animate-pulse rounded w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : !conversations || conversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 px-6 text-center text-muted-foreground">
                <div className="w-14 h-14 rounded-full bg-muted flex items-center justify-center mb-4">
                  <PenSquare className="w-6 h-6 opacity-40" />
                </div>
                <p className="font-medium text-sm">{t('messages.noConversations', 'No conversations yet')}</p>
                <p className="text-xs mt-1">{t('messages.startFirstConversation', 'Start a conversation with a creator you follow')}</p>
                <Button size="sm" className="mt-4 rounded-xl" onClick={() => setIsNewConvOpen(true)}>
                  <PenSquare className="w-3.5 h-3.5 me-1.5" />
                  {t('messages.newConversation', 'New Conversation')}
                </Button>
              </div>
            ) : visibleConversations?.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 px-6 text-center text-muted-foreground">
                <MessageCircle className="w-8 h-8 mb-3 opacity-40" />
                <p className="font-medium text-sm">{t('messages.noUnread', 'No unread conversations')}</p>
              </div>
            ) : visibleConversations?.map((conv) => {
              const typedConv = conv as { id: number; isGroup?: boolean; groupName?: string; lastMessageContent?: string; lastMessageAt?: string; participants: Array<{ id: number; displayName?: string; avatarUrl?: string | null; username?: string; isAi?: boolean }> };
              const partner = typedConv.participants.find((p) => p.id !== currentUser?.id);
              const isActive = activeConvId === conv.id;

              return (
                <div
                  key={conv.id}
                  onClick={() => handleSelectConv(conv.id)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      handleSelectConv(conv.id);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  className={`w-full text-start p-4 flex items-center gap-3 hover:bg-muted/50 transition-colors border-b border-border/30 ${isActive ? 'bg-muted/80 border-s-4 border-l-primary' : 'border-s-4 border-l-transparent'}`}
                >
                  {conv.isGroup ? (
                    <Avatar className="w-12 h-12 border border-border/50">
                      <AvatarFallback className="bg-primary/20 text-primary"><Users className="w-5 h-5" /></AvatarFallback>
                    </Avatar>
                  ) : partner?.username ? (
                    <Link href={`/profile/${partner.username}`} onClick={event => event.stopPropagation()} className="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring">
                      <Avatar className="w-12 h-12 border border-border/50">
                        <AvatarImage src={partner.avatarUrl || ''} />
                        <AvatarFallback>{partner.displayName?.substring(0, 2)}</AvatarFallback>
                      </Avatar>
                    </Link>
                  ) : (
                    <Avatar className="w-12 h-12 border border-border/50">
                      <AvatarImage src={partner?.avatarUrl || ''} />
                      <AvatarFallback>{partner?.displayName?.substring(0, 2)}</AvatarFallback>
                    </Avatar>
                  )}
                  <div className="flex-1 overflow-hidden">
                    <div className="flex justify-between items-center mb-1">
                      {conv.isGroup || !partner?.username ? (
                        <h4 className="font-semibold text-sm truncate">{conv.isGroup ? conv.groupName : partner?.displayName}</h4>
                      ) : (
                        <Link href={`/profile/${partner.username}`} onClick={event => event.stopPropagation()} className="font-semibold text-sm truncate hover:text-primary transition-colors">
                          {partner.displayName}{partner.isAi && <AiBadge />}
                        </Link>
                      )}
                      {conv.lastMessage && (
                        <span className="text-[10px] text-muted-foreground whitespace-nowrap ms-2">
                          <Timestamp value={conv.lastMessage.createdAt} />
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {partner && mutedIds.has(partner.id) ? t("messages.muted", "Muted ·") : ''}{(conv.lastMessage as { deletedAt?: string | null } | null)?.deletedAt ? t("messages.messageDeleted", "Message deleted") : conv.lastMessage?.content || t('messages.sayHi', 'Say hi!')}
                    </p>
                    {(conv as { requestStatus?: string }).requestStatus === 'pending_request' && (
                      <p className="mt-1 text-[10px] font-medium text-primary">{t('messages.requestSent', 'Message request sent')}</p>
                    )}
                  </div>
                  {conv.unreadCount > 0 && (
                    <span className="bg-primary text-primary-foreground text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0">
                      {conv.unreadCount}
                    </span>
                  )}
                </div>
              );
            })}
            {conversationFolder === 'inbox' && hasMoreConversations && conversationList.length > 0 && (
              <div className="p-3 text-center">
                <Button type="button" variant="outline" size="sm" className="min-h-11 rounded-xl"
                  disabled={loadingMoreConvs} onClick={() => void loadMoreConversations()}>
                  {loadingMoreConvs ? t("settings.loading", "Loading…") : t("messages.loadMoreConversations", "Load more conversations")}
                </Button>
              </div>
            )}
          </ScrollArea>
        </div>

        {activeConv?.contextCard && (
          <div className="border-b border-border/50 bg-primary/5 px-6 py-2 text-xs">
            <span className="text-muted-foreground">{t('messages.conversationContext', 'Conversation context · ')}</span>
            <Link href={activeConv.contextCard.url} className="font-medium text-primary hover:underline">{activeConv.contextCard.title}</Link>
          </div>
        )}

        {/* Chat Area */}
        <div className={`${!activeConvId ? 'hidden md:flex' : 'flex'} min-h-0 min-w-0 flex-1 flex-col bg-background`}>
          {activeConvId ? (
            <>
              {/* Header */}
              <div className="min-h-16 border-b border-border/50 flex flex-wrap items-center px-3 sm:px-6 py-2 bg-card shrink-0 gap-2 sm:gap-3 shadow-sm z-10">
                <BackButton
                  iconOnly
                  label={t('messages.backToConversations', 'Back to conversations')}
                  className="mb-0 -ms-2 md:hidden"
                  onClick={() => {
                    setActiveConvId(null);
                    setLocalMessages([]);
                    setConversationFolder('inbox');
                    setLocation('/messages');
                  }}
                />
                {activeConv?.isGroup ? (
                  <Avatar className="w-9 h-9">
                    <AvatarFallback className="bg-primary/20 text-primary"><Users className="w-4 h-4" /></AvatarFallback>
                  </Avatar>
                ) : otherUser?.username ? (
                  <Link href={`/profile/${otherUser.username}`} className="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring">
                    <Avatar className="w-9 h-9">
                      <AvatarImage src={otherUser.avatarUrl || ''} />
                      <AvatarFallback>{otherUser.displayName?.substring(0, 2)}</AvatarFallback>
                    </Avatar>
                  </Link>
                ) : (
                  <Avatar className="w-9 h-9">
                    <AvatarImage src={otherUser?.avatarUrl || ''} />
                    <AvatarFallback>{otherUser?.displayName?.substring(0, 2)}</AvatarFallback>
                  </Avatar>
                )}
                <div className="min-w-0 flex-1">
                  {activeConv?.isGroup || !otherUser?.username ? (
                    <h3 className="truncate font-semibold text-foreground">{activeConv?.isGroup ? activeConv?.groupName : otherUser?.displayName}</h3>
                  ) : (
                    <Link href={`/profile/${otherUser.username}`} className="block truncate font-semibold text-foreground hover:text-primary transition-colors">
                      {otherUser.displayName}{(otherUser as { isAi?: boolean }).isAi && <AiBadge />}
                    </Link>
                  )}
                  {typingUsers.size > 0 ? (
                    <p className="text-xs text-primary animate-pulse">{t('messages.typing')}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">@{otherUser?.username}</p>
                  )}
                </div>
                {otherUser && !activeConv?.isGroup && (
                  <div className="ms-auto flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => void toggleMute(otherUser.id)}>
                      {mutedIds.has(otherUser.id) ? t('messages.unmute', 'Unmute') : t('messages.mute', 'Mute')}
                    </Button>
                    <ReportDialog targetType="user" targetId={otherUser.id} label={t('messages.report', 'Report')} className="h-8 px-2 text-xs" />
                    <Button size="sm" variant="ghost" className="h-8 px-2 text-xs text-destructive" onClick={() => void blockUser(otherUser.id)}>
                      {t('messages.block', 'Block')}
                    </Button>
                  </div>
                )}
                {(isOutgoingRequest || isClosedOutgoingRequest) && (
                  <p className="min-w-0 basis-full text-xs text-muted-foreground sm:ms-auto sm:basis-auto sm:text-end">
                    {isOutgoingRequest ? t("messages.yourMessageRequestIsAwaitingAcceptance", "Your message request is awaiting acceptance.") : t("messages.thisConversationIsUnavailable", "This conversation is unavailable.")}
                  </p>
                )}
              </div>

              {!socketConnected && (
                <div className="border-b border-border/50 bg-amber-500/10 px-4 py-2 text-center text-xs text-amber-700 dark:text-amber-300" role="status">
                  {t('messages.offline', 'You are offline. Messages will update when you reconnect.')}
                </div>
              )}
              {/* Messages */}
              <ScrollArea className="min-h-0 flex-1 p-2.5 sm:p-4">
                <div className="flex min-h-full flex-col justify-end">
                  {!activeConv && (
                    <div className="my-auto text-center text-sm text-muted-foreground">
                      {t('messages.conversationUnavailable', 'This conversation is unavailable in your inbox. Check Requests to review a message request.')}
                    </div>
                  )}
                  {shouldShowQueryError({ isError: isMsgsError, isFetching: isMsgsFetching, isLoading: isMsgsLoading, hasData: localMessages.length > 0 }) && activeConv && (
                    <div className="my-auto text-center text-sm text-destructive">
                      {t('messages.conversationLoadFailed', 'Could not load this conversation. Please try again.')}
                    </div>
                  )}
                  {hasOlder && localMessages.length > 0 && (
                    <div className="mb-2 flex justify-center">
                      <Button size="sm" variant="outline" className="h-8 rounded-full text-xs" disabled={loadingOlder} onClick={() => void loadOlder()}>
                        {loadingOlder ? t('messages.loadingOlder', 'Loading…') : t('messages.loadOlder', 'Load older messages')}
                      </Button>
                    </div>
                  )}
                  {isMsgsLoading && localMessages.length === 0 && (
                    <div className="text-center text-muted-foreground">{t('messages.loadingMessages')}</div>
                  )}
                  {!isMsgsLoading && !isMsgsError && localMessages.length === 0 && (
                    <div className="flex flex-col items-center text-center py-16 px-4"><div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3"><MessageCircle className="w-5 h-5 text-muted-foreground" /></div><p className="text-sm font-medium">{t('messages.noMessagesYet', 'No messages yet')}</p><p className="text-xs text-muted-foreground mt-1">{t('messages.startConversation', 'Start the conversation and say hello.')}</p></div>
                  )}
                  {localMessages.map((msg, index) => {
                    const isMine = msg.senderId === currentUser?.id;
                    const sender = msg.sender;
                    const messageSeenAt = msg.seenAt ? new Date(msg.seenAt) : null;
                    const showSeenLabel = isMine && msg.id === latestSeenMessage?.id && !!messageSeenAt;
                    // Consecutive same-sender messages group tightly;
                    // only the group's last bubble carries the time row
                    // (edited / reactions / sending always show theirs).
                    const grouped = isGroupedWithPrevious(localMessages[index - 1], msg);
                    const next = localMessages[index + 1];
                    const isGroupLast = !next || !isGroupedWithPrevious(msg, next);
                    const reactionCount = msg.deletedAt ? 0 : (msg.reactions?.length ?? 0);
                    const showMeta = isGroupLast || !!msg.pending || !!msg.editedAt
                      || reactionCount > 0 || showSeenLabel;
                    const editable = isMine && !msg.deletedAt && !msg.pending && msg.id > 0
                      && editingMessageId !== msg.id && canEditMessage(msg.createdAt, nowMs);
                    const menuOpen = openMenuId === msg.id;
                    const menuButtonClass = 'inline-flex min-h-8 items-center gap-1 rounded-full px-2 text-[11px] text-foreground/80 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
                    const menuButton = !msg.deletedAt && msg.content ? (
                      <button
                        type="button"
                        aria-label={t("messages.messageActions", "Message actions")}
                        aria-expanded={menuOpen}
                        onClick={() => setOpenMenuId(menuOpen ? null : msg.id)}
                        className="mb-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-70 hover:bg-muted hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ) : null;

                    return (
                      <div
                        key={msg.id}
                        className={`${MESSAGE_ROW_CLASS} ${index === 0 ? '' : grouped ? MESSAGE_GROUPED_GAP_CLASS : MESSAGE_NEW_GROUP_GAP_CLASS} ${isMine ? 'ms-auto justify-end' : 'me-auto justify-start'}`}
                      >
                        {!isMine && (grouped || !sender ? (
                          <span aria-hidden="true" className="w-6 shrink-0" />
                        ) : sender.username ? (
                          <Link href={`/profile/${sender.username}`} className="shrink-0 self-end rounded-full focus-visible:ring-2 focus-visible:ring-ring">
                            <Avatar className="h-6 w-6 border border-border/50">
                              <AvatarImage src={sender.avatarUrl || ''} />
                              <AvatarFallback className="text-[9px]">{sender.displayName?.substring(0, 2)}</AvatarFallback>
                            </Avatar>
                          </Link>
                        ) : (
                          <Avatar className="h-6 w-6 shrink-0 self-end border border-border/50">
                            <AvatarImage src={sender.avatarUrl || ''} />
                            <AvatarFallback className="text-[9px]">{sender.displayName?.substring(0, 2)}</AvatarFallback>
                          </Avatar>
                        ))}
                        {isMine && menuButton}
                        <div className={`flex min-w-0 flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                          <div
                            onContextMenu={(event) => {
                              if (msg.deletedAt) return;
                              event.preventDefault();
                              setOpenMenuId(msg.id);
                            }}
                            onTouchStart={() => startLongPress(msg)}
                            onTouchEnd={cancelLongPress}
                            onTouchMove={cancelLongPress}
                            onTouchCancel={cancelLongPress}
                            className={`${MESSAGE_BUBBLE_CLASS} ${editingMessageId === msg.id ? 'w-[min(300px,74vw)]' : ''} ${isMine ? `bg-primary text-primary-foreground ${grouped ? 'rounded-tr-md' : 'rounded-tr-sm'}` : `border border-border/50 bg-muted/60 text-foreground ${grouped ? 'rounded-tl-md' : 'rounded-tl-sm'}`}`}
                          >
                            {!grouped && !isMine && sender?.isAi && (
                              <p className="mb-0.5 flex items-center gap-1 text-[10px] leading-3 font-semibold text-violet-600 dark:text-violet-300">
                                
                                {t("messages.aIAccount", "AI account · @")}{sender.username}
                              </p>
                            )}
                            {!grouped && !isMine && sender?.isOfficialAccount && (
                              <p className="mb-0.5 flex items-center gap-1 text-[10px] leading-3 font-semibold text-blue-600 dark:text-blue-400">
                                <BadgeCheck className="h-3 w-3" /> {t('messages.officialAccount', 'Official QuillHive account')} · @{sender.username}
                              </p>
                            )}
                            {msg.deletedAt ? (
                              <p className="italic opacity-70">{t("messages.messageDeleted", "Message deleted")}</p>
                            ) : editingMessageId === msg.id ? (
                              <div className="space-y-1.5">
                                <textarea
                                  value={editingDraft}
                                  onChange={e => setEditingDraft(e.target.value)}
                                  rows={3}
                                  maxLength={5000}
                                  aria-label={t("messages.editMessage", "Edit message")}
                                  className="w-full min-w-0 rounded-lg bg-background px-2 py-1.5 text-[13px] leading-[18px] text-foreground"
                                />
                                <div className="flex justify-end gap-1.5">
                                  <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs"
                                    onClick={() => setEditingMessageId(null)}>{t("post.cancel", "Cancel")}</Button>
                                  <Button type="button" size="sm" className="h-8 px-2 text-xs"
                                    disabled={messageActingId === msg.id || !editingDraft.trim()}
                                    onClick={() => void saveMessageEdit(msg)}>{t("post.save", "Save")}</Button>
                                </div>
                              </div>
                            ) : (
                              <p className="whitespace-pre-wrap break-words">{renderMessageContent(msg.content)}</p>
                            )}
                            {showMeta && (
                              <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[10px] leading-3 opacity-80">
                                {reactionCount > 0 && (
                                  <span className="me-auto inline-flex items-center gap-1" aria-label={t("messages.reactionsCount", "{{v1}} reactions", { v1: reactionCount })}>
                                    {summarizeMessageReactions(msg.reactions).map(entry => (
                                      <span key={entry.kind} className="inline-flex items-center gap-0.5">
                                        <span aria-hidden="true" className="text-[11px] leading-none">{entry.emoji}</span>
                                        {entry.count}
                                      </span>
                                    ))}
                                  </span>
                                )}
                                {msg.editedAt && !msg.deletedAt && <span>edited</span>}
                                {msg.pending ? <span>{t("ui.sending", "Sending…")}</span> : <Timestamp value={msg.createdAt} />}
                                {isMine && (
                                  <span className="inline-flex items-center" title={msg.seenAt ? `${t('messages.seen', 'Seen')} ${formatPostTimestamp(msg.seenAt)?.title ?? ''}` : msg.deliveredAt ? t('messages.delivered', 'Delivered') : t('messages.sent', 'Sent')}>
                                    {msg.seenAt ? (
                                      <CheckCheck className="h-3 w-3 text-sky-200" aria-label={t('messages.seen', 'Seen')} />
                                    ) : msg.deliveredAt ? (
                                      <CheckCheck className="h-3 w-3 text-primary-foreground/80" aria-label={t('messages.delivered', 'Delivered')} />
                                    ) : (
                                      <Check className="h-3 w-3 text-primary-foreground/60" aria-label={t('messages.sent', 'Sent')} />
                                    )}
                                  </span>
                                )}
                              </div>
                            )}
                            {showSeenLabel && messageSeenAt && (
                              <div className="mt-0.5 text-end text-[10px] leading-3 text-primary-foreground/80">
                                {t('messages.seen', 'Seen')} <Timestamp value={messageSeenAt} />
                              </div>
                            )}
                          </div>
                          {menuOpen && !msg.deletedAt && (
                            <div
                              role="menu"
                              aria-label={t("messages.messageActions", "Message actions")}
                              className="mt-1 flex max-w-full flex-wrap items-center gap-0.5 rounded-2xl border border-border/60 bg-card px-1 py-0.5 shadow-sm"
                            >
                              <button type="button" role="menuitem" onClick={() => void copyMessage(msg)} className={menuButtonClass}>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />  {t("common.copy", "Copy")}
                              </button>
                              {!msg.pending && msg.id > 0 && MESSAGE_REACTIONS.map(entry => {
                                const active = (msg.reactions ?? []).some(
                                  r => r.userId === currentUser?.id && r.reaction === entry.kind,
                                );
                                const label = t(entry.labelKey, entry.fallback);
                                return (
                                  <button
                                    key={entry.kind}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { setOpenMenuId(null); void toggleReaction(msg, entry.kind); }}
                                    aria-pressed={active}
                                    aria-label={t("messages.reactWith", "React with {{v1}}", { v1: label })}
                                    title={label}
                                    data-testid={`message-reaction-${entry.kind}-${msg.id}`}
                                    className={`${menuButtonClass} ${active ? 'bg-primary/10 ring-1 ring-primary' : ''}`}
                                  >
                                    <span aria-hidden="true" className="text-sm leading-none">{entry.emoji}</span>
                                  </button>
                                );
                              })}
                              {editable && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => { setOpenMenuId(null); setEditingMessageId(msg.id); setEditingDraft(msg.content); }}
                                  aria-label={t("messages.editMessage", "Edit message")}
                                  className={menuButtonClass}
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />  {t("common.edit", "Edit")}
                                </button>
                              )}
                              {isMine && !msg.pending && msg.id > 0 && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={messageActingId === msg.id}
                                  onClick={() => { setOpenMenuId(null); void deleteOwnMessage(msg); }}
                                  aria-label={t("messages.deleteMessage", "Delete message")}
                                  className={menuButtonClass}
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />  {t("common.delete", "Delete")}
                                </button>
                              )}
                              {!isMine && msg.id > 0 && (
                                <ReportDialog targetType="message" targetId={msg.id} label={t('messages.report', 'Report')} className="h-8 px-2 text-[11px]" />
                              )}
                            </div>
                          )}
                        </div>
                        {!isMine && menuButton}
                      </div>
                    );
                  })}
                  {typingUsers.size > 0 && (
                    <div className="mt-2.5 flex justify-start me-auto">
                      <div className="bg-muted/60 border border-border/50 rounded-2xl rounded-tl-sm px-3 py-2">
                        <div className="flex gap-1 items-center h-3">
                          <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce [animation-delay:0ms]" />
                          <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce [animation-delay:150ms]" />
                          <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce [animation-delay:300ms]" />
                        </div>
                      </div>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>
              </ScrollArea>

              {/* Input */}
              {activeConv && (isOutgoingRequest && localMessages.length > 0) ? (
                  <div className="border-t border-border/50 bg-card px-4 py-3 text-center text-xs text-muted-foreground">
                    
                    {t("messages.youCanSendAnotherMessageAfter", "You can send another message after this request is accepted.")}
                  </div>
              ) : activeConv && isClosedOutgoingRequest ? (
                  <div className="border-t border-border/50 bg-card px-4 py-3 text-center text-xs text-muted-foreground">
                    
                    {t("messages.thisConversationIsUnavailable", "This conversation is unavailable.")}
                  </div>
              ) : activeConv ? (
                <div className="shrink-0 border-t border-border/50 bg-card p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:p-4">
                  <form
                    onSubmit={handleSend}
                    className="flex min-w-0 flex-wrap items-center gap-2 rounded-3xl border border-border/50 bg-muted/30 p-1.5 transition-colors focus-within:border-primary/50"
                  >
                    <AttachmentPicker
                      attachments={messageAttachments}
                      onChange={setMessageAttachments}
                      category="message"
                      max={5}
                      compact
                      iconOnly
                      label={t("messages.addAttachment", "Add attachment")}
                    />
                    <Input
                      placeholder={t('messages.typePlaceholder', 'Type a message...')}
                      value={messageText}
                      onChange={e => handleTyping(e.target.value)}
                      className="min-w-[120px] flex-1 border-0 bg-transparent px-2 focus-visible:ring-0"
                    />
                    <Button type="submit" size="icon" disabled={isSending || (!messageText.trim() && messageAttachments.length === 0)} className="rounded-full shrink-0 bg-primary hover:bg-primary/90 text-primary-foreground">
                      <Send className="w-4 h-4" />
                    </Button>
                  </form>
                </div>
              ) : null}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 text-center">
              <div className="w-20 h-20 bg-muted rounded-full flex items-center justify-center mb-4">
                <MessageCircle className="w-10 h-10 text-muted-foreground/50" />
              </div>
              <h3 className="text-xl font-medium text-foreground mb-2">{t('messages.yourMessages')}</h3>
              <p>{t('messages.selectConversation', 'Select a conversation or start a new one to connect with other creatives.')}</p>
            </div>
          )}
        </div>
      </div>

      <NewConversationModal
        open={isNewConvOpen}
        onClose={() => setIsNewConvOpen(false)}
        onConversationStart={handleConversationStart}
      />
    </AppLayout>
  );
}
