import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSocketEvent } from "@/hooks/useSocket";
import { useToast } from "@/hooks/use-toast";
import { useAuthStore } from "@/store/auth";
import { useLocation } from "wouter";
import { apiFetch } from "@/lib/api";
import {
  Heart, MessageCircle, UserPlus, AtSign, Users, AlertCircle,
  Info, Zap, Trophy, TrendingUp, Bookmark, Star, BookOpen, BadgeCheck,
} from "lucide-react";
import { OFFICIAL_NOTICE_WARNING } from "@/lib/official-notice";
import { useT } from "@/lib/i18n";

interface NotificationPayload {
  id: number;
  type: string;
  message: string;
  title?: string | null;
  category: string;
  postId?: number | null;
  groupId?: number | null;
  url?: string | null;
  actor?: {
    id: number;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
  };
}

function getNotifIcon(type: string): React.ReactNode {
  const cls = "w-4 h-4";
  switch (type) {
    case "like": return <Heart className={`${cls} text-rose-500 fill-current`} />;
    case "comment":
    case "reply": return <MessageCircle className={`${cls} text-blue-500`} />;
    case "follow": return <UserPlus className={`${cls} text-primary`} />;
    case "mention": return <AtSign className={`${cls} text-amber-500`} />;
    case "group_invite": return <Users className={`${cls} text-emerald-500`} />;
    case "admin_action": return <AlertCircle className={`${cls} text-rose-600`} />;
    case "official_notice": return <BadgeCheck className={`${cls} text-amber-600`} />;
    case "system": return <Info className={`${cls} text-violet-500`} />;
    case "achievement":
    case "milestone":
    case "streak_milestone": return <Trophy className={`${cls} text-amber-500`} />;
    case "trending":
    case "trending_notif": return <TrendingUp className={`${cls} text-emerald-500`} />;
    case "library_save": return <Bookmark className={`${cls} text-violet-500`} />;
    case "library_feature": return <Star className={`${cls} text-amber-400`} />;
    case "library_entry": return <BookOpen className={`${cls} text-indigo-500`} />;
    default: return <Zap className={`${cls} text-muted-foreground`} />;
  }
}

function getNotifLink(notif: NotificationPayload): string {
  if (notif.type === "official_notice") {
    return `/notifications?notice=${encodeURIComponent(notif.id)}`;
  }
  if (notif.type === "draft_reminder" && notif.postId) {
    return `/write?draftId=${notif.postId}`;
  }
  if (notif.type === "follow" && notif.actor?.username) {
    return `/u/${encodeURIComponent(notif.actor.username)}`;
  }
  if ((notif.type === "group_invite" || notif.type.startsWith("group_")) && notif.groupId) return `/groups/${notif.groupId}`;
  if (["comment", "comment_like", "reply"].includes(notif.type) && notif.postId) {
    return notif.url?.startsWith(`/post/${notif.postId}#comment-`)
      ? notif.url
      : `/post/${notif.postId}#comments`;
  }
  if (["like", "mention", "quote", "share", "highlight"].includes(notif.type) && notif.postId) return `/post/${notif.postId}`;
  if (notif.url?.startsWith("/") && !notif.url.startsWith("//")) return notif.url;
  if (notif.postId) return `/post/${notif.postId}`;
  if (notif.groupId) return `/groups/${notif.groupId}`;
  if (notif.type.startsWith("library_")) return "/library";
  return "/notifications";
}

export function NotificationToast() {
  const t = useT();
  const { isAuthenticated } = useAuthStore();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [location, setLocation] = useLocation();

  const shouldSkip = location.startsWith("/notifications");

  const handleNotif = useCallback(
    (data: NotificationPayload) => {
      if (shouldSkip) return;
      if (!data || !data.type) return;
      if (data.type === "message") return;

      const link = getNotifLink(data);
      const actorName = data.actor?.displayName || data.actor?.username || "";
      const isOfficialNotice = data.type === "official_notice";
      const heading = data.title || actorName || "QuillHive";
      const title = isOfficialNotice
        ? <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-100"><BadgeCheck className="h-4 w-4" /> {data.title || t("ui.officialQuillHiveNotice", "Official QuillHive notice")}</span>
        : heading;
      // Stored messages are verb-only and the heading carries the actor
      // name; strip a legacy "Jane liked…" prefix so it never renders
      // as "Jane / Jane liked…".
      const verbMessage = actorName && data.message.startsWith(`${actorName} `)
        ? data.message.slice(actorName.length + 1)
        : data.message;
      const description = isOfficialNotice
        ? <div className="space-y-2"><p>{data.message}</p><p className="border-t border-amber-500/20 pt-2 text-xs text-amber-900/80 dark:text-amber-100/80">{OFFICIAL_NOTICE_WARNING}</p></div>
        : verbMessage === heading
          ? actorName || verbMessage
          : verbMessage;

      toast({
        title,
        description,
        className: isOfficialNotice
          ? "border-amber-500/40 bg-amber-50 text-amber-950 dark:border-amber-400/30 dark:bg-amber-950/40 dark:text-amber-50"
          : undefined,
        duration: 4000,
        action: link
          ? {
              altText: "View",
              onClick: async () => {
                if (data.id) {
                  try {
                    // apiFetch sends the freshest token and refreshes on
                    // 401; a raw fetch with a captured token failed once
                    // the 15-minute access token expired.
                    const response = await apiFetch(`/api/notifications/${data.id}/read`, {
                      method: "PATCH",
                    });
                    if (!response.ok) throw new Error("Could not mark notification as read");
                  } catch (error) {
                    console.error("Could not mark notification as read", error);
                  } finally {
                    void queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
                    void queryClient.invalidateQueries({ queryKey: ["/api/notifications/count"] });
                  }
                }
                setLocation(link);
              },
            } as any
          : undefined,
      });
    },
    [queryClient, setLocation, shouldSkip, toast],
  );

  useSocketEvent<NotificationPayload>("notification:new", handleNotif);

  useEffect(() => {
    if (!isAuthenticated) return;
  }, [isAuthenticated]);

  return null;
}
