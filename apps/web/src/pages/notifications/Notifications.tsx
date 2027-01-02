import { useState, useCallback, useEffect } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppLayout } from '@/components/layout/AppLayout';
import { usePageTitle } from '@/hooks/usePageTitle';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Bell, Heart, MessageCircle, UserPlus, AtSign, Users, CheckCheck, Trash2, AlertCircle, Info, Zap, BadgeCheck } from 'lucide-react';
import { Timestamp } from '@/lib/postTimestamp';
import { Link, useSearch } from 'wouter';
import { useSocketEvent } from '@/hooks/useSocket';
import { apiFetch } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { clsx } from 'clsx';
import { useI18n, useT } from '@/lib/i18n';
import { OFFICIAL_NOTICE_WARNING } from '@/lib/official-notice';
import { enablePushNotifications } from '@/hooks/usePushNotifications';
import { useAuthStore } from '@/store/auth';
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

const FILTER_TABS = [
  { key: 'all', get label() { return useI18n.getState().t("motion.all", "All"); } },
  { key: 'unread', get label() { return useI18n.getState().t("messages.unread", "Unread"); } },
  { key: 'mentions', get label() { return useI18n.getState().t("ui.mentions", "Mentions"); } },
  { key: 'social', get label() { return useI18n.getState().t("ui.social", "Social"); } },
  { key: 'opportunities', get label() { return useI18n.getState().t("admin.nav.opportunities", "Opportunities"); } },
  { key: 'system', get label() { return useI18n.getState().t("admin.nav.system", "System"); } },
] as const;
type NotificationFilter = (typeof FILTER_TABS)[number]['key'];

/** Legacy rows stored "Jane liked your post" and the UI prepends the
 * actor name, rendering "Jane Jane…". Strip the stored prefix. */
function verbOnlyMessage(notif: any): string {
  const message = String(notif.message ?? '');
  const names = [notif.actor?.displayName, notif.actor?.username]
    .filter((n): n is string => Boolean(n));
  for (const name of names) {
    if (message.startsWith(`${name} `)) {
      const rest = message.slice(name.length + 1).trimStart();
      if (rest && /^[a-z]/.test(rest)) return rest;
    }
  }
  return message;
}

const PAGE_SIZE = 50;

export default function Notifications() {
  usePageTitle('Notifications');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const t = useT();
  const search = useSearch();
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [pushState, setPushState] = useState<'idle' | 'working' | 'done' | 'denied' | 'unavailable'>('idle');
  const { user } = useAuthStore();
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const requestedNoticeId = new URLSearchParams(search).get('notice');

  // Cursor-paginated list through apiFetch (fresh token + refresh on 401).
  // Previously only the newest 50 were ever reachable, and a failed load
  // rendered as "You're all caught up!".
  const {
    data, isLoading, isError, isFetching, refetch, fetchNextPage, hasNextPage, isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['/api/notifications', filter],
    initialPageParam: undefined as { id: number; createdAt: string } | undefined,
    queryFn: async ({ pageParam }) => {
      // Composite (createdAt, id) cursor: aggregated rows bump createdAt
      // while keeping their id, so an id-only cursor skipped/duplicated.
      const cursor = pageParam
        ? `&before=${pageParam.id}&beforeAt=${encodeURIComponent(pageParam.createdAt)}`
        : '';
      const res = await apiFetch(`/api/notifications?limit=${PAGE_SIZE}&filter=${filter}${cursor}`);
      if (!res.ok) throw new Error('Could not load notifications');
      return res.json() as Promise<any[]>;
    },
    getNextPageParam: (lastPage) =>
      lastPage.length === PAGE_SIZE
        ? { id: lastPage[lastPage.length - 1].id, createdAt: lastPage[lastPage.length - 1].createdAt }
        : undefined,
  });
  const { data: countData } = useQuery({
    queryKey: ['/api/notifications/count'],
    queryFn: async () => {
      const res = await apiFetch('/api/notifications/count');
      if (!res.ok) throw new Error('Could not load unread count');
      return res.json() as Promise<{ unread: number }>;
    },
  });

  useSocketEvent<any>('notification:new', useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
    queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
  }, [queryClient]));

  const handleMarkAllRead = async () => {
    setIsMarkingAllRead(true);
    try {
      const res = await apiFetch('/api/notifications/read-all', { method: 'PATCH' });
      if (!res.ok) throw new Error('Could not mark notifications as read');
      await queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
      await queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
      toast({ title: t('notifications.markedAllRead') });
    } catch (error) {
      console.error('Could not mark notifications as read', error);
      toast({ title: t('notifications.markAllReadError', 'Could not mark notifications as read'), variant: 'destructive' });
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm(t("ui.dismissThisNotification", "Dismiss this notification?"))) return;
    setDeletingIds(s => new Set([...s, id]));
    try {
      // apiFetch: API origin + fresh token. A relative fetch 404'd in
      // production, where the web app and API are different origins.
      const res = await apiFetch(`/api/notifications/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Could not delete notification');
      queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
      queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
    } catch {
      toast({ title: t('notifications.deleteFailed'), variant: 'destructive' });
    } finally {
      setDeletingIds(s => { const next = new Set(s); next.delete(id); return next; });
    }
  };

  const getIcon = (type: string) => {
    const cls = 'p-1.5 text-white rounded-full absolute -bottom-1 -end-1 ring-2 ring-background';
    switch (type) {
      case 'like': return <div className={`${cls} bg-rose-500`}><Heart className="w-3 h-3 fill-current" /></div>;
      case 'comment': return <div className={`${cls} bg-blue-500`}><MessageCircle className="w-3 h-3 fill-current" /></div>;
      case 'follow': return <div className={`${cls} bg-primary`}><UserPlus className="w-3 h-3" /></div>;
      case 'mention': return <div className={`${cls} bg-amber-500`}><AtSign className="w-3 h-3" /></div>;
      case 'group_invite': return <div className={`${cls} bg-emerald-500`}><Users className="w-3 h-3" /></div>;
      case 'admin_action': return <div className={`${cls} bg-rose-600`}><AlertCircle className="w-3 h-3" /></div>;
      case 'official_notice': return <div className={`${cls} bg-amber-600`}><BadgeCheck className="w-3 h-3" /></div>;
      case 'system': return <div className={`${cls} bg-violet-500`}><Info className="w-3 h-3" /></div>;
      default: return <div className={`${cls} bg-muted-foreground`}><Zap className="w-3 h-3" /></div>;
    }
  };

  const getLink = (notif: any) => {
    if (notif.type === 'official_notice') return `/notifications?notice=${encodeURIComponent(notif.id)}`;
    if (notif.type === 'draft_reminder' && notif.postId) return `/write?draftId=${notif.postId}`;
    if (notif.type === 'follow' && notif.actor?.username) return `/u/${encodeURIComponent(notif.actor.username)}`;
    if ((notif.type === 'group_invite' || notif.type.startsWith('group_')) && notif.groupId) return `/groups/${notif.groupId}`;
    if (['comment', 'comment_like', 'reply'].includes(notif.type) && notif.postId) {
      return typeof notif.url === 'string' && notif.url.startsWith(`/post/${notif.postId}#comment-`)
        ? notif.url
        : `/post/${notif.postId}#comments`;
    }
    if (['like', 'mention', 'quote', 'share', 'highlight'].includes(notif.type) && notif.postId) return `/post/${notif.postId}`;
    if (notif.url?.startsWith('/') && !notif.url.startsWith('//')) return notif.url;
    if (notif.postId) return `/post/${notif.postId}`;
    if (notif.groupId) return `/groups/${notif.groupId}`;
    return '/notifications';
  };

  const markNotificationRead = (notif: any) => {
    if (notif.isRead) return;
    void apiFetch(`/api/notifications/${notif.id}/read`, { method: 'PATCH' }).then(res => {
      if (!res.ok) throw new Error('Could not mark notification as read');
      queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
      queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
    }).catch((error) => {
      queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
      queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
      toast({ title: t("ui.couldNotMarkNotificationAsRead", "Could not mark notification as read"), variant: 'destructive' });
      console.error('Could not mark notification as read', error);
    });
  };

  const handleMarkUnread = async (notif: any) => {
    try {
      const res = await apiFetch(`/api/notifications/${notif.id}/unread`, { method: 'PATCH' });
      if (!res.ok) throw new Error('Could not mark notification as unread');
      queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
      queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
    } catch {
      toast({ title: t("ui.couldNotMarkNotificationAsUnread", "Could not mark notification as unread"), variant: 'destructive' });
    }
  };

  const handleEnablePush = async () => {
    if (!user?.id) return;
    setPushState('working');
    const result = await enablePushNotifications(user.id);
    if (result === 'subscribed') {
      setPushState('done');
      toast({ title: t("ui.pushNotificationsOnForThisDevice", "Push notifications on for this device") });
    } else if (result === 'denied') {
      setPushState('denied');
      toast({ title: t("ui.notificationsAreBlockedInYourBrowser", "Notifications are blocked in your browser settings"), variant: 'destructive' });
    } else {
      setPushState('unavailable');
      toast({ title: t("ui.pushNotificationsAreNotAvailableOn", "Push notifications are not available on this device"), variant: 'destructive' });
    }
  };

  const allNotifs: any[] = data?.pages.flat() ?? [];
  useEffect(() => {
    if (isLoading || !requestedNoticeId) return;
    document.getElementById(`notification-${requestedNoticeId}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [isLoading, requestedNoticeId, data]);
  const unreadCount = countData?.unread ?? allNotifs.filter((n: any) => !n.isRead).length;

  return (
    <AppLayout>
      <div className="max-w-3xl mx-auto pt-4 pb-20">
        <BackButton fallback="/" />
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <h1 className="text-2xl font-bold leading-tight text-foreground sm:text-3xl">{t('notifications.title')}</h1>
          {unreadCount > 0 && (
            <Button
              variant="ghost"
              onClick={handleMarkAllRead}
              disabled={isMarkingAllRead}
              className="max-w-full whitespace-normal text-primary hover:text-primary/80 hover:bg-primary/10"
            >
              <CheckCheck className="w-4 h-4 me-2" /> {t('notifications.markAllRead')}
            </Button>
          )}
        </div>

        <div className="hide-scrollbar mb-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t("ui.notificationFilters", "Notification filters")}>
          {FILTER_TABS.map(tab => (
            <Button
              key={tab.key}
              role="tab"
              aria-selected={filter === tab.key}
              variant={filter === tab.key ? 'default' : 'outline'}
              size="sm"
              onClick={() => setFilter(tab.key)}
            >
              {tab.label}
            </Button>
          ))}
          {typeof Notification !== 'undefined' && Notification.permission !== 'granted' && pushState !== 'done' && (
            <Button
              variant="ghost"
              size="sm"
              className="ms-auto"
              onClick={handleEnablePush}
              disabled={pushState === 'working'}
            >
              <Bell className="w-4 h-4 me-2" />
              {pushState === 'working' ? t("ui.enabling", "Enabling…") : t("ui.enablePushOnThisDevice", "Enable push on this device")}
            </Button>
          )}
        </div>

        <div className="bg-card border border-border/50 rounded-2xl overflow-hidden shadow-sm divide-y divide-border/50">
          {isLoading && Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="p-5 flex gap-4">
              <Skeleton className="w-12 h-12 rounded-full shrink-0" />
              <div className="space-y-2 w-full"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/4" /></div>
            </div>
          ))}

          {shouldShowQueryError({ isError, isFetching, isLoading, hasData: allNotifs.length > 0 }) && (
            <div className="p-12 text-center text-muted-foreground">
              <Bell className="w-12 h-12 mx-auto mb-3 opacity-20" />
              <p>{t('notifications.loadError', 'Could not load your notifications.')}</p>
              <Button variant="outline" className="mt-4" onClick={() => void refetch()}>{t('common.tryAgain', 'Try again')}</Button>
            </div>
          )}

          {!shouldShowQueryLoading({ isLoading, isFetching, hasData: allNotifs.length > 0 }) && !isError && allNotifs.length === 0 && (
            <div className="p-12 text-center text-muted-foreground">
              <Bell className="w-12 h-12 mx-auto mb-3 opacity-20" />
              <p>{t('notifications.allCaughtUp', "You're all caught up!")}</p>
            </div>
          )}

          {allNotifs.map((notif: any) => (
            <div
              key={notif.id}
              id={`notification-${notif.id}`}
              tabIndex={notif.type === 'official_notice' ? -1 : undefined}
              className={clsx(
                'flex items-start gap-3 p-3 sm:gap-4 sm:p-5 hover:bg-muted/50 transition-colors group',
                !notif.isRead && 'bg-primary/5',
                notif.type === 'official_notice' && 'border-s-4 border-l-amber-500 bg-amber-50/60 ring-1 ring-inset ring-amber-500/15 dark:bg-amber-950/20',
                notif.type === 'official_notice' && String(notif.id) === requestedNoticeId && 'outline outline-2 outline-offset-2 outline-amber-500'
              )}
            >
              <div className="flex-1 flex items-start gap-4 min-w-0">
                <div className="relative shrink-0">
                  {notif.actor?.username ? <Link href={`/u/${encodeURIComponent(notif.actor.username)}`} onClick={() => markNotificationRead(notif)} aria-label={t("ui.viewSProfile", "View {{v1}}'s profile", { v1: notif.actor.displayName || notif.actor.username })}>
                    <Avatar className="w-12 h-12 border border-border">
                      <AvatarImage src={notif.actor?.avatarUrl || ''} />
                      <AvatarFallback>{notif.actor?.displayName?.substring(0, 2) ?? 'S'}</AvatarFallback>
                    </Avatar>
                  </Link> : <Avatar className="w-12 h-12 border border-border">
                    <AvatarImage src={notif.actor?.avatarUrl || ''} />
                    <AvatarFallback>{notif.actor?.displayName?.substring(0, 2) ?? 'S'}</AvatarFallback>
                  </Avatar>}
                  {getIcon(notif.type)}
                </div>

                <div className="flex-1 min-w-0 pt-1">
                  <p className="text-sm text-foreground/90 leading-snug">
                    {notif.type === 'official_notice'
                      ? <Link href={getLink(notif)} onClick={() => markNotificationRead(notif)} className="hover:text-primary hover:underline">
                          <span className="block font-semibold text-foreground">{notif.title || t("ui.officialQuillHiveNotice", "Official QuillHive notice")}</span>
                          <span className="block whitespace-pre-wrap">{notif.message}</span>
                        </Link>
                      : notif.type === 'like' && notif.groupCount > 1
                      ? <Link href={getLink(notif)} onClick={() => markNotificationRead(notif)} className="hover:text-primary hover:underline">{notif.title || t("ui.peopleLikedYourPost", "{{v1}} people liked your post", { v1: notif.groupCount })}</Link>
                      : notif.title && notif.title !== notif.message
                      ? <Link href={getLink(notif)} onClick={() => markNotificationRead(notif)} className="hover:text-primary hover:underline">
                          <span className="block font-semibold text-foreground">{notif.title}</span>
                          <span className="block">{verbOnlyMessage(notif)}</span>
                        </Link>
                      : <>
                          {notif.actor?.username ? (
                            <Link href={`/u/${encodeURIComponent(notif.actor.username)}`} onClick={() => markNotificationRead(notif)} className="font-bold text-foreground hover:text-primary hover:underline">
                              {notif.actor.displayName ?? notif.actor.username}
                            </Link>
                          ) : notif.actor?.displayName ? (
                            <span className="font-bold text-foreground">{notif.actor.displayName}</span>
                          ) : (
                            <span className="font-bold text-foreground">{notif.type === 'birthday' ? 'QuillHive' : t("admin.nav.system", "System")}</span>
                          )}{' '}<Link href={getLink(notif)} onClick={() => markNotificationRead(notif)} className="hover:text-primary hover:underline">{verbOnlyMessage(notif)}</Link>
                        </>}
                  </p>

                  <div className="flex items-center gap-2 mt-1.5">
                    {notif.type === 'official_notice' && <Badge className="bg-amber-600 px-2 py-0 text-[10px] text-white hover:bg-amber-600">{t("ui.officialNotice", "Official notice")}</Badge>}
                    <p className="text-xs text-muted-foreground font-medium">
                      <Timestamp value={notif.createdAt} />
                    </p>
                  </div>
                  {notif.type === 'official_notice' && (
                    <p className="mt-3 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed text-amber-950/80 dark:text-amber-100/80">
                      {OFFICIAL_NOTICE_WARNING}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                {!notif.isRead && <div className="w-2 h-2 rounded-full bg-primary mt-1" />}
                {notif.isRead && (
                  <button
                    onClick={() => handleMarkUnread(notif)}
                    className="p-1 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                    title={t("ui.markAsUnread", "Mark as unread")}
                    aria-label={t("ui.markAsUnread", "Mark as unread")}
                  >
                    <Bell className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => handleDelete(notif.id)}
                  disabled={deletingIds.has(notif.id)}
                  className="p-1 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                  title={t('notifications.dismiss')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {hasNextPage && (
          <div className="flex justify-center mt-6">
            <Button
              variant="outline"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
            >
              {isFetchingNextPage ? t('common.loading', 'Loading…') : t('common.loadMore', 'Load more')}
            </Button>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
