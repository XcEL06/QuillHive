import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CalendarDays, Heart, Megaphone, MessageCircle, RefreshCw, Search, Send } from "lucide-react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useI18n, useT } from "@/lib/i18n";

type CommunicationMode = "message" | "notification" | "broadcast" | "announcement";
type Recipient = {
  id: number;
  username: string;
  displayName: string;
  email: string;
};

type Announcement = {
  id: number;
  historyId: string;
  postId: number | null;
  kind: "announcement" | "broadcast";
  title: string;
  content: string;
  createdAt: string;
  likesCount: number | null;
  commentsCount: number | null;
  isBoosted: boolean;
};

const MODES: Array<{ key: CommunicationMode; label: string }> = [
  { key: "message", get label() { return useI18n.getState().t("ui.messageASpecificUser", "Message a specific user"); } },
  { key: "notification", get label() { return useI18n.getState().t("ui.notifyASpecificUser", "Notify a specific user"); } },
  { key: "broadcast", get label() { return useI18n.getState().t("ui.broadcastNotificationToAllUsers", "Broadcast notification to all users"); } },
  { key: "announcement", get label() { return useI18n.getState().t("ui.publishFeedAnnouncementNotifyEveryone", "Publish feed announcement + notify everyone"); } },
];

export default function AdminCommunications({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [mode, setMode] = useState<CommunicationMode>("message");
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [search, setSearch] = useState("");
  const [users, setUsers] = useState<Recipient[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [userSearchError, setUserSearchError] = useState<string | null>(null);
  const [selectedUser, setSelectedUser] = useState<Recipient | null>(null);
  const [content, setContent] = useState("");
  const [title, setTitle] = useState("");
  const [interactions, setInteractions] = useState({
    commentsEnabled: true,
    likesEnabled: true,
    repostsEnabled: true,
    sharingEnabled: true,
  });
  const [sending, setSending] = useState(false);
  const [confirmBroadcast, setConfirmBroadcast] = useState(false);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [announcementOffset, setAnnouncementOffset] = useState<number | null>(0);
  const [announcementsLoading, setAnnouncementsLoading] = useState(false);
  const [announcementsError, setAnnouncementsError] = useState<string | null>(null);
  const [expandedAnnouncementId, setExpandedAnnouncementId] = useState<string | null>(null);

  const loadAnnouncements = useCallback(async (offset: number | null = 0) => {
    if (offset === null) return;
    setAnnouncementsLoading(true);
    setAnnouncementsError(null);
    try {
      const data = await fetchAdmin(`/api/admin/communications/announcements?limit=20&offset=${offset}`);
      const loaded = Array.isArray(data.announcements) ? data.announcements as Announcement[] : [];
      setAnnouncements(current => offset === 0 ? loaded : [...current, ...loaded]);
      setAnnouncementOffset(data.nextOffset ?? null);
    } catch (error) {
      setAnnouncementsError(error instanceof Error ? error.message : "Could not load announcement history.");
    } finally {
      setAnnouncementsLoading(false);
    }
  }, [fetchAdmin]);

  useEffect(() => {
    void loadAnnouncements();
  }, [loadAnnouncements]);

  useEffect(() => {
    if (mode === "broadcast" || mode === "announcement" || search.trim().length < 2) {
      setUsers([]);
      setSearchingUsers(false);
      setUserSearchError(null);
      return;
    }
    let cancelled = false;
    setSearchingUsers(true);
    setUserSearchError(null);
    const timer = window.setTimeout(() => {
      void fetchAdmin(`/api/admin/users?q=${encodeURIComponent(search.trim())}&limit=30`)
        .then((data) => {
          if (!cancelled) setUsers(data.users ?? []);
        })
        .catch((error: Error) => {
          if (!cancelled) {
            setUsers([]);
            setUserSearchError(error.message);
          }
        })
        .finally(() => {
          if (!cancelled) setSearchingUsers(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fetchAdmin, mode, search]);

  const send = async (selectedMode: CommunicationMode) => {
    const isMassCommunication = selectedMode === "broadcast" || selectedMode === "announcement";
    if (!content.trim() || (!isMassCommunication && !selectedUser) ||
      (selectedMode === "announcement" && !title.trim())) return;
    setSending(true);
    try {
      const result = await fetchAdmin("/api/admin/communications", {
        method: "POST",
        body: JSON.stringify({
          mode: selectedMode,
          ...(!isMassCommunication ? { userId: selectedUser!.id } : {}),
          ...(selectedMode !== "message" && title.trim() ? { title: title.trim() } : {}),
          content: content.trim(),
          ...(selectedMode === "announcement" ? interactions : {}),
        }),
      });
      setContent("");
      setTitle("");
      if (selectedMode === "message") {
        toast({
          title: t("ui.platformMessageSent", "Platform message sent"),
          description: t("admin.conversationWasCreatedWithQuillhiveAs", "Conversation #{{v1}} was created with @quillhive as the sender.", { v1: result.conversationId }),
        });
      } else if (selectedMode === "notification") {
        toast({ title: t("ui.quillHiveNotificationSent", "QuillHive notification sent"), description: t("ui.itWasSavedAndPushedThrough", "It was saved and pushed through the live notification channel.") });
      } else if (selectedMode === "announcement") {
        void loadAnnouncements();
        toast({
          title: t("ui.announcementPublished", "Announcement published"),
          description: t("admin.feedPostIsLiveNotificationDelivery", "Feed post #{{v1}} is live; notification delivery is queued as job {{v2}}.", { v1: result.postId, v2: result.jobId }),
        });
      } else if (selectedMode === "broadcast") {
        void loadAnnouncements();
        toast({ title: t("ui.broadcastQueued", "Broadcast queued"), description: t("admin.backgroundJobIsProcessingUsersIn", "Background job {{v1}} is processing users in batches.", { v1: result.jobId }) });
      }
    } catch (error: any) {
      toast({ title: t("ui.couldNotSendCommunication", "Could not send communication"), description: error.message, variant: "destructive" });
    } finally {
      setSending(false);
      setConfirmBroadcast(false);
    }
  };

  const isBroadcast = mode === "broadcast";
  const isAnnouncement = mode === "announcement";
  const isMassCommunication = isBroadcast || isAnnouncement;
  const recipientLabel = selectedUser
    ? `${selectedUser.displayName || selectedUser.username} (@${selectedUser.username})`
    : "";

  return <>
    <section className="mx-auto mb-5 max-w-3xl space-y-4 min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{t("ui.announcementHistory", "Announcement history")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("ui.feedAnnouncementsAllUserBroadcastsAnd", "Feed announcements, all-user broadcasts, and current announcement engagement.")}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void loadAnnouncements()} disabled={announcementsLoading}>
          <RefreshCw className={`me-2 h-3.5 w-3.5 ${announcementsLoading ? "animate-spin" : ""}`} />
          {t("ui.refresh", "Refresh")}
        </Button>
      </header>

      {announcementsError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3" role="alert">
          <p className="text-sm text-destructive">{t("ui.couldNotLoadAnnouncementHistory", "Could not load announcement history:")} {announcementsError}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadAnnouncements()}>{t("common.tryAgain", "Try again")}</Button>
        </div>
      )}

      {announcements.length === 0 && announcementsLoading ? (
        <p className="text-sm text-muted-foreground">{t("ui.loadingAnnouncements", "Loading announcements…")}</p>
      ) : announcements.length === 0 && !announcementsError ? (
        <p className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">{t("ui.noAnnouncementsOrBroadcastsHaveBeen", "No announcements or broadcasts have been sent yet.")}</p>
      ) : (
        <div className="divide-y divide-border/60 rounded-lg border border-border/60">
          {announcements.map(announcement => {
            const isExpanded = expandedAnnouncementId === announcement.historyId;
            return (
              <article key={announcement.historyId} className="p-4">
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-label={`${announcement.title} · ${isExpanded ? t("ui.hideDetails", "Hide details") : t("ui.viewDetails", "View details")}`}
                  title={announcement.title}
                  onClick={() => setExpandedAnnouncementId(isExpanded ? null : announcement.historyId)}
                  className="flex w-full min-w-0 flex-col gap-3 text-start sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{announcement.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1"><CalendarDays className="h-3 w-3" />{new Date(announcement.createdAt).toLocaleString()}</span>
                      {announcement.kind === "broadcast" ? (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary">{t("ui.notificationBroadcast", "Notification broadcast")}</span>
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-1"><Heart className="h-3 w-3" />{announcement.likesCount} {t("post.likes", "likes")}</span>
                          <span className="inline-flex items-center gap-1"><MessageCircle className="h-3 w-3" />{announcement.commentsCount} {t("post.comments", "comments")}</span>
                        </>
                      )}
                      {announcement.isBoosted && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">{t("post.boosted", "Boosted")}</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-medium text-primary">{isExpanded ? t("ui.hideDetails", "Hide details") : t("ui.viewDetails", "View details")}</span>
                </button>
                {isExpanded && (
                  <div className="mt-4 space-y-3 border-t border-border/60 pt-3">
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{announcement.content}</p>
                    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                      {announcement.postId !== null && (
                        <>
                          <div className="flex flex-wrap gap-4 text-muted-foreground">
                            <span className="inline-flex items-center gap-1.5"><Heart className="h-4 w-4" />{announcement.likesCount} {t("post.likes", "likes")}</span>
                            <span className="inline-flex items-center gap-1.5"><MessageCircle className="h-4 w-4" />{announcement.commentsCount} {t("post.comments", "comments")}</span>
                          </div>
                          <button type="button" onClick={() => setInspectTarget({ kind: "post", id: announcement.postId! })} className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
                            {t("ui.inspectAnnouncementPost", "Inspect announcement post")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {announcementOffset !== null && announcements.length > 0 && (
        <div className="text-center">
          <Button type="button" variant="outline" size="sm" onClick={() => void loadAnnouncements(announcementOffset)} disabled={announcementsLoading}>
            {announcementsLoading ? t("settings.loading", "Loading…") : t("ui.loadMoreAnnouncements", "Load more announcements")}
          </Button>
        </div>
      )}
    </section>

    <section className="mx-auto max-w-3xl space-y-5 min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-5">
      <header>
        <h2 className="font-semibold">{t("ui.platformCommunications", "Platform communications")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("ui.recipientsWillSee", "Recipients will see")} <strong>@quillhive</strong> {t("ui.asTheOfficialSenderNotYour", "as the official sender, not your personal account.")}
        </p>
      </header>

      <div className="grid min-w-0 gap-2 sm:grid-cols-2" role="group" aria-label={t("ui.communicationType", "Communication type")}>
        {MODES.map(({ key, label }) => (
          <Button size="sm"
            key={key}
            type="button"
            variant={mode === key ? "default" : "outline"}
            aria-pressed={mode === key}
            onClick={() => {
              setMode(key);
              setSelectedUser(null);
              setSearch("");
            }}
            className="h-auto min-h-10 w-full min-w-0 whitespace-normal break-words px-2 py-2 text-center text-xs leading-snug"
          >
            {label}
          </Button>
        ))}
      </div>

      {!isMassCommunication && (
        <div className="space-y-2">
          <Label htmlFor="communication-user-search">{t("ui.recipient", "Recipient")}</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              id="communication-user-search"
              className="ps-9"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setSelectedUser(null);
              }}
              placeholder={t("ui.searchByUsernameOrEmail", "Search by username or email")}
              autoComplete="off"
            />
          </div>
          {selectedUser && (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
              {t("ui.selected_e8418a", "Selected:")} <span className="font-medium">{recipientLabel}</span> · {selectedUser.email}{" "}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: selectedUser.id })}>{t("ui.inspectAccount", "Inspect account")}</button>
            </p>
          )}
          {searchingUsers && (
            <p className="text-xs text-muted-foreground" role="status">{t("ui.searchingUsers", "Searching users…")}</p>
          )}
          {userSearchError && (
            <p className="text-xs text-destructive" role="alert">{t("ui.couldNotSearchUsers", "Could not search users:")} {userSearchError}</p>
          )}
          {search.trim().length >= 2 && users.length > 0 && (
            <div className="max-h-52 overflow-y-auto rounded-md border border-border" role="listbox" aria-label={t("ui.matchingUsers", "Matching users")}>
              {users.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  className="flex w-full flex-col items-start border-b border-border/60 px-3 py-2 text-start last:border-b-0 hover:bg-muted"
                  onClick={() => {
                    setSelectedUser(user);
                    setSearch("");
                    setUsers([]);
                  }}
                >
                  <span className="text-sm font-medium">{user.displayName || user.username} · @{user.username}</span>
                  <span className="text-xs text-muted-foreground">{user.email}</span>
                </button>
              ))}
            </div>
          )}
          {search.trim().length >= 2 && !searchingUsers && !userSearchError && users.length === 0 && !selectedUser && (
            <p className="text-xs text-muted-foreground">{t("ui.noMatchingUsersTryAUsername", "No matching users. Try a username or email address.")}</p>
          )}
        </div>
      )}

      {mode !== "message" && (
        <div className="space-y-2">
          <Label htmlFor="communication-title">{isAnnouncement ? t("ui.announcementTitle", "Announcement title") : t("ui.notificationTitleOptional", "Notification title (optional)")}</Label>
          <Input
            id="communication-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={180}
            placeholder={t("ui.aMessageFromTheQuillHiveTeam", "A message from the QuillHive team")}
          />
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="communication-content">{isAnnouncement ? t("ui.announcementText", "Announcement text") : isBroadcast ? t("ui.notificationBody", "Notification body") : mode === "message" ? t("ui.messageBody", "Message body") : t("ui.notificationBody", "Notification body")}</Label>
        <Textarea
          id="communication-content"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          maxLength={5000}
          rows={7}
          placeholder={isAnnouncement ? t("ui.writeTheAnnouncementToPublishIn", "Write the announcement to publish in the feed...") : isBroadcast ? t("ui.writeTheNotificationForAllUsers", "Write the notification for all users...") : t("ui.writeAMessageFromQuillHive", "Write a message from QuillHive...")}
        />
        <p className="text-end text-xs text-muted-foreground">{content.length}/5000</p>
      </div>

      {isAnnouncement && (
        <fieldset className="space-y-3 rounded-lg border border-border p-4">
          <legend className="px-1 text-sm font-medium">{t("ui.allowInteractionsOnThisAnnouncement", "Allow interactions on this announcement")}</legend>
          {([
            ["commentsEnabled", "Comments and replies"],
            ["likesEnabled", "Likes (including comment likes)"],
            ["repostsEnabled", "Reposts"],
            ["sharingEnabled", "Sharing"],
          ] as const).map(([key, label]) => (
            <label key={key} className="flex min-w-0 cursor-pointer items-start gap-2 text-sm leading-snug">
              <input
                type="checkbox"
                checked={interactions[key]}
                onChange={(event) => setInteractions(current => ({ ...current, [key]: event.target.checked }))}
                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
              />
              <span className="min-w-0 break-words">{label}</span>
            </label>
          ))}
        </fieldset>
      )}

      {isMassCommunication ? (
        <Button size="sm"
          type="button"
          onClick={() => setConfirmBroadcast(true)}
          disabled={sending || !content.trim() || (isAnnouncement && !title.trim())}
          variant={isBroadcast ? "destructive" : "default"}
          className="w-full sm:w-auto"
        >
          <Megaphone className="me-2 h-4 w-4" />{isAnnouncement ? t("ui.reviewAnnouncement", "Review announcement") : t("ui.reviewBroadcast", "Review broadcast")}
        </Button>
      ) : (
        <Button size="sm" type="button" onClick={() => void send(mode)} disabled={sending || !selectedUser || !content.trim()} className="w-full sm:w-auto">
          <Send className="me-2 h-4 w-4" />
          {sending ? t("legal.contact.sending", "Sending...") : mode === "message" ? t("ui.sendPlatformMessage", "Send platform message") : t("ui.sendNotification", "Send notification")}
        </Button>
      )}
    </section>

    <AlertDialog open={confirmBroadcast} onOpenChange={setConfirmBroadcast}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{isAnnouncement ? t("ui.publishThisAnnouncementAndNotifyEveryone", "Publish this announcement and notify everyone?") : t("ui.broadcastThisNotificationToEveryone", "Broadcast this notification to everyone?")}</AlertDialogTitle>
          <AlertDialogDescription>
            {isAnnouncement
              ? t("ui.thisWillPublishAQuillHiveFeed", "This will publish a QuillHive feed post and queue a notification for all non-deleted users. Interaction settings apply to the post.")
              : t("ui.thisNotificationWillBeDeliveredTo", "This notification will be delivered to all non-deleted users in batches, with @quillhive shown as the sender. This action cannot be undone.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="max-h-32 overflow-y-auto rounded-md border border-border bg-muted/30 p-3 text-sm">
          {isAnnouncement && <p className="mb-2 font-semibold">{title}</p>}
          {content}
        </div>
        {isAnnouncement && (
          <p className="text-xs text-muted-foreground">
            {t("ui.enabled", "Enabled:")} {Object.entries(interactions).filter(([, enabled]) => enabled).map(([key]) => ({
              commentsEnabled: "comments",
              likesEnabled: "likes",
              repostsEnabled: "reposts",
              sharingEnabled: "sharing",
            }[key])).join(", ") || t("ui.noInteractions", "no interactions")}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={sending}>{t("common.cancel", "Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={sending}
            onClick={(event) => {
              event.preventDefault();
              void send(isAnnouncement ? "announcement" : "broadcast");
            }}
            className={!isAnnouncement ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
          >
            {sending ? t("write.publishing", "Publishing...") : isAnnouncement ? t("ui.publishAndNotify", "Publish and notify") : t("ui.confirmBroadcast", "Confirm broadcast")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
  </>;
}
