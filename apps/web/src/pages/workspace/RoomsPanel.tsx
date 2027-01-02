import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  ArrowLeft, CheckCircle2, DoorOpen, Handshake, ListChecks, Loader2,
  MessageSquare, Plus, RefreshCw, Send, Users, XCircle,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { Timestamp } from "@/lib/postTimestamp";
import { getInitials } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/**
 * Collaboration rooms, reachable from Workspace → Rooms.
 *
 * Endpoint contract (all live; sections still degrade honestly on error):
 *   GET    /api/collaboration/rooms                 -> [room] | { rooms }
 *   POST   /api/collaboration/rooms                 { requestId, title, brief }
 *          (existing contract: a room grows out of an accepted
 *          collaboration request; a title-only create is attempted when no
 *          request is chosen and any refusal is shown, never faked)
 *   GET    /api/collaboration/rooms/:id             -> room detail (optional)
 *   PATCH  /api/collaboration/rooms/:id             { title, brief, status }
 *   GET    /api/collaboration/rooms/:id/messages    -> [message] | { messages }
 *   POST   /api/collaboration/rooms/:id/messages    { content }
 *   GET    /api/collaboration/rooms/:id/tasks       -> [task] | { tasks }
 *   POST   /api/collaboration/rooms/:id/tasks       { title }
 *   PATCH  /api/collaboration/rooms/:id/tasks/:taskId { status | done }
 *   POST   /api/collaboration/rooms/:id/members     { username }
 *   GET    /api/collaboration/requests/received|sent (existing; accepted
 *          requests without a room are offered in the create dialog)
 * Room/member/message/task rows are read defensively.
 */

export interface RoomMember {
  id?: number;
  userId?: number;
  username?: string;
  displayName?: string;
  avatarUrl?: string | null;
  isAi?: boolean;
  role?: string;
  user?: RoomMember | null;
}

export interface CollaborationRoom {
  id: number;
  requestId?: number | null;
  opportunityApplicationId?: number | null;
  title: string;
  brief?: string;
  status?: string;
  createdById?: number;
  createdAt?: string;
  updatedAt?: string;
  members?: RoomMember[];
  otherUser?: RoomMember | null;
  request?: {
    id: number;
    senderId?: number;
    receiverId?: number;
    sender?: RoomMember | null;
    receiver?: RoomMember | null;
  } | null;
  opportunity?: { id: number; jobId?: number; title?: string; status?: string } | null;
  [key: string]: unknown;
}

interface RoomMessage {
  id: number;
  content?: string;
  body?: string;
  createdAt?: string;
  authorId?: number;
  author?: RoomMember | null;
  sender?: RoomMember | null;
}

interface RoomTask {
  id: number;
  title: string;
  status?: string;
  done?: boolean;
  completedAt?: string | null;
  assignee?: RoomMember | null;
}

interface AcceptedRequest {
  id: number;
  senderId: number;
  receiverId: number;
  message?: string;
  status: string;
  sender?: RoomMember | null;
  receiver?: RoomMember | null;
}

export function asRoomList(payload: unknown): CollaborationRoom[] {
  if (Array.isArray(payload)) return payload as CollaborationRoom[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["rooms", "items", "results"]) {
      if (Array.isArray(record[key])) return record[key] as CollaborationRoom[];
    }
  }
  return [];
}

function asList<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) return record[key] as T[];
    }
  }
  return [];
}

export function roomMembers(room: CollaborationRoom): RoomMember[] {
  const members: RoomMember[] = [];
  const seen = new Set<string>();
  const push = (member: RoomMember | null | undefined) => {
    if (!member) return;
    const flat = member.user ?? member;
    const key = String(flat.id ?? flat.userId ?? flat.username ?? "");
    if (!key || seen.has(key)) return;
    seen.add(key);
    members.push({ ...flat, role: member.role });
  };
  (room.members ?? []).forEach(push);
  push(room.otherUser);
  push(room.request?.sender);
  push(room.request?.receiver);
  return members;
}

async function fetchJson(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const res = await apiFetch(path, init);
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function errorText(result: { status: number; data: any }, fallback: string): string {
  const message = result.data?.error ?? result.data?.message;
  // Human message only, never a raw HTTP status code for the user.
  return typeof message === "string" && message.trim() ? message : fallback;
}

const ABSENT = [404, 405, 501];

function MemberChip({ member }: { member: RoomMember }) {
  const name = member.displayName || member.username || "Member";
  const chip = (
    <>
      <Avatar className="h-6 w-6">
        {member.avatarUrl && <AvatarImage src={member.avatarUrl} alt="" />}
        <AvatarFallback className="text-[9px]">{getInitials(name)}</AvatarFallback>
      </Avatar>
      <span className="text-xs font-medium">{name}</span>
      <AiBadge isAi={resolveIsAi(member)} />
      {member.role && <span className="text-[10px] text-muted-foreground">({member.role})</span>}
    </>
  );
  return member.username ? (
    <Link
      href={`/profile/${member.username}`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 hover:border-primary/40"
    >
      {chip}
    </Link>
  ) : (
    <span className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-2.5 py-1">{chip}</span>
  );
}

type SectionState<T> =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: T[] };

function RoomDetail({
  room, onBack, onRoomChange,
}: {
  room: CollaborationRoom;
  onBack: () => void;
  onRoomChange: (room: CollaborationRoom) => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [detail, setDetail] = useState<CollaborationRoom>(room);
  const [title, setTitle] = useState(room.title);
  const [brief, setBrief] = useState(room.brief ?? "");
  const [saving, setSaving] = useState(false);
  const [messages, setMessages] = useState<SectionState<RoomMessage>>({ kind: "loading" });
  const [tasks, setTasks] = useState<SectionState<RoomTask>>({ kind: "loading" });
  const [messageDraft, setMessageDraft] = useState("");
  const [taskDraft, setTaskDraft] = useState("");
  const [inviteUsername, setInviteUsername] = useState("");
  const [acting, setActing] = useState<string | null>(null);
  const [messageCursor, setMessageCursor] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [taskAssigneeId, setTaskAssigneeId] = useState<string>("");
  const [inviteResults, setInviteResults] = useState<RoomMember[]>([]);

  const closed = detail.status === "completed" || detail.status === "cancelled";

  const loadSection = useCallback(async <T,>(
    path: string,
    keys: string[],
    set: (state: SectionState<T>) => void,
  ) => {
    set({ kind: "loading" });
    const result = await fetchJson(path);
    if (result.ok) set({ kind: "ready", rows: asList<T>(result.data, keys) });
    else if (ABSENT.includes(result.status)) set({ kind: "unavailable" });
    else set({ kind: "error", message: errorText(result, t("workspace.roomsSectionFailed", "Could not load this section.")) });
  }, [t]);

  const loadMessages = useCallback(async () => {
    setMessages({ kind: "loading" });
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}/messages`);
    if (result.ok) {
      setMessages({ kind: "ready", rows: asList<RoomMessage>(result.data, ["messages", "items"]) });
      setMessageCursor(result.data?.hasMore && Number.isInteger(result.data?.nextCursor) ? result.data.nextCursor : null);
    } else if (ABSENT.includes(result.status)) setMessages({ kind: "unavailable" });
    else setMessages({ kind: "error", message: errorText(result, t("workspace.roomsSectionFailed", "Could not load this section.")) });
  }, [room.id, t]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await fetchJson(`/api/collaboration/rooms/${room.id}`);
      if (cancelled || !result.ok) return;
      const fresh = (result.data?.room ?? result.data) as CollaborationRoom;
      if (fresh && typeof fresh === "object" && fresh.id === room.id) {
        setDetail((prev) => ({ ...prev, ...fresh }));
        setTitle(fresh.title ?? room.title);
        setBrief(fresh.brief ?? room.brief ?? "");
      }
    })();
    void loadMessages();
    void loadSection<RoomTask>(`/api/collaboration/rooms/${room.id}/tasks`, ["tasks", "items"], setTasks);
    return () => { cancelled = true; };
  }, [room.id, room.title, room.brief, loadSection, loadMessages]);


  async function loadOlderMessages() {
    if (messageCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}/messages?before=${messageCursor}`);
    setLoadingOlder(false);
    if (result.ok) {
      const older = asList<RoomMessage>(result.data, ["messages", "items"]);
      setMessages((prev) => prev.kind === "ready"
        ? { kind: "ready", rows: [...older.filter((m) => !prev.rows.some((r) => r.id === m.id)), ...prev.rows] }
        : prev);
      setMessageCursor(result.data?.hasMore && Number.isInteger(result.data?.nextCursor) ? result.data.nextCursor : null);
    } else {
      toast({ title: errorText(result, t("workspace.roomOlderFailed", "Could not load older messages.")), variant: "destructive" });
    }
  }

  // Invite search reuses people search (excludes you and blocked accounts);
  // picking a result fills the username the members endpoint expects.
  useEffect(() => {
    const q = inviteUsername.trim().replace(/^@/, "");
    if (q.length < 2) { setInviteResults([]); return; }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await fetchJson(`/api/users/search?q=${encodeURIComponent(q)}&limit=6`);
      if (cancelled) return;
      setInviteResults(result.ok && Array.isArray(result.data)
        ? result.data.filter((u: any) => u?.username && !(roomMembers(detail).some((m) => m.username === u.username)))
        : []);
    }, 350);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // detail members only filter results; re-searching on member change is wasteful.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inviteUsername]);

  async function saveRoom(status?: "completed" | "cancelled") {
    setSaving(true);
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        status
          ? { status }
          : { title: title.trim(), brief, splitSuggestion: (detail as any).splitSuggestion ?? undefined },
      ),
    });
    setSaving(false);
    if (result.ok) {
      const updated = { ...detail, ...(result.data?.room ?? result.data ?? {}), title: title.trim(), brief, ...(status ? { status } : {}) };
      setDetail(updated);
      onRoomChange(updated);
      toast({ title: status ? t("workspace.roomClosed", "Room closed.") : t("workspace.roomSaved", "Room updated.") });
    } else {
      toast({ title: errorText(result, t("workspace.roomSaveFailed", "Could not update this room.")), variant: "destructive" });
    }
  }

  async function postMessage() {
    const content = messageDraft.trim();
    if (!content) return;
    setActing("message");
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    setActing(null);
    if (result.ok) {
      setMessageDraft("");
      void loadMessages();
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("workspace.roomMessagesUnavailable", "Room messages are not available yet. Use Messages to talk meanwhile.")
          : errorText(result, t("workspace.roomMessageFailed", "Could not send that message.")),
        variant: "destructive",
      });
    }
  }

  async function addTask() {
    const titleText = taskDraft.trim();
    if (!titleText) return;
    setActing("task");
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: titleText,
        ...(taskAssigneeId ? { assigneeId: Number(taskAssigneeId) } : {}),
      }),
    });
    setActing(null);
    if (result.ok) {
      setTaskDraft("");
      setTaskAssigneeId("");
      void loadSection<RoomTask>(`/api/collaboration/rooms/${room.id}/tasks`, ["tasks", "items"], setTasks);
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("workspace.roomTasksUnavailable", "Room tasks are not available yet.")
          : errorText(result, t("workspace.roomTaskFailed", "Could not add that task.")),
        variant: "destructive",
      });
    }
  }

  async function toggleTask(task: RoomTask) {
    const done = !(task.done || task.status === "done" || task.status === "completed");
    setActing(`task-${task.id}`);
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ done, status: done ? "done" : "open" }),
    });
    setActing(null);
    if (result.ok) {
      setTasks((prev) => prev.kind === "ready"
        ? { kind: "ready", rows: prev.rows.map((row) => row.id === task.id ? { ...row, done, status: done ? "done" : "open" } : row) }
        : prev);
    } else {
      toast({ title: errorText(result, t("workspace.roomTaskFailed", "Could not update that task.")), variant: "destructive" });
    }
  }

  async function inviteMember() {
    const username = inviteUsername.trim().replace(/^@/, "");
    if (!username) return;
    setActing("invite");
    const result = await fetchJson(`/api/collaboration/rooms/${room.id}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username }),
    });
    setActing(null);
    if (result.ok) {
      setInviteUsername("");
      setInviteResults([]);
      // Adding is immediate (no pending invite): refresh members so the
      // new person shows in the room straight away.
      if (Array.isArray(result.data?.members)) {
        setDetail((prev) => ({ ...prev, members: result.data.members }));
      } else {
        const fresh = await fetchJson(`/api/collaboration/rooms/${room.id}`);
        if (fresh.ok) {
          const freshRoom = (fresh.data?.room ?? fresh.data) as CollaborationRoom;
          if (freshRoom?.id === room.id) setDetail((prev) => ({ ...prev, ...freshRoom }));
        }
      }
      toast({
        title: result.data?.alreadyMember
          ? t("workspace.roomAlreadyMember", "@{{username}} is already in this room.", { username })
          : t("workspace.roomMemberAdded", "@{{username}} added to this room.", { username }),
      });
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("workspace.roomInviteUnavailable", "Inviting more people to a room is not available yet.")
          : errorText(result, t("workspace.roomInviteFailed", "Could not invite that person.")),
        variant: "destructive",
      });
    }
  }

  const members = roomMembers(detail);

  return (
    <div className="space-y-6">
      <Button type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5" onClick={onBack}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t("workspace.roomsBack", "All rooms")}
      </Button>

      <Card className="space-y-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="flex items-center gap-2 text-lg font-bold">
            <DoorOpen className="h-5 w-5 text-primary" aria-hidden="true" />
            {detail.title}
          </h3>
          <Badge variant={closed ? "secondary" : "outline"} className="text-[11px] capitalize">
            {detail.status ?? t("dashboard.active", "active")}
          </Badge>
        </div>
        {detail.opportunity?.title && (
          <p className="text-sm text-muted-foreground">
            {t("workspace.roomForJob", "For opportunity: {{title}}", { title: detail.opportunity.title })}
          </p>
        )}

        <div>
          <p className="mb-3 flex items-center gap-1.5 text-sm font-medium">
            <Users className="h-4 w-4" aria-hidden="true" />
            {t("workspace.roomMembers", "Members")}
          </p>
          {members.length > 0 ? (
            <div className="flex flex-wrap gap-2.5">
              {members.map((member, i) => <MemberChip key={String(member.id ?? member.username ?? i)} member={member} />)}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("workspace.roomMembersUnknown", "Member list is not available for this room yet.")}
            </p>
          )}
          {!closed && (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Label htmlFor="room-invite-username" className="sr-only">
                {t("workspace.roomInviteLabel", "Invite by username")}
              </Label>
              <Input
                id="room-invite-username"
                className="min-h-11 w-full sm:max-w-56"
                placeholder={t("workspace.roomInvitePlaceholder", "@username")}
                value={inviteUsername}
                onChange={(e) => setInviteUsername(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void inviteMember(); } }}
              />
              <Button
                type="button" variant="outline" size="sm" className="min-h-11 w-full gap-1.5 sm:w-auto"
                disabled={acting === "invite" || !inviteUsername.trim()}
                onClick={() => void inviteMember()}
              >
                {acting === "invite" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {t("workspace.roomInvite", "Invite to room")}
              </Button>
            </div>
          )}
          {!closed && inviteResults.length > 0 && (
            <ul className="mt-3 space-y-2 sm:max-w-md" aria-label={t("workspace.roomInviteResults", "People you can invite")}>
              {inviteResults.map((person) => (
                <li key={String(person.id ?? person.username)}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => { setInviteUsername(person.username ?? ""); setInviteResults([]); }}
                  >
                    <Avatar className="h-9 w-9 shrink-0">
                      {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
                      <AvatarFallback className="text-[10px]">{getInitials(person.displayName || person.username || "?")}</AvatarFallback>
                    </Avatar>
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {person.displayName || person.username}{" "}
                      <span className="text-xs text-muted-foreground">@{person.username}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="room-title">{t("workspace.roomTitle", "Room title")}</Label>
            <Input id="room-title" className="min-h-11" maxLength={200} value={title} disabled={closed} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="room-brief">{t("workspace.roomBrief", "Project brief")}</Label>
            <Textarea id="room-brief" rows={5} maxLength={20000} value={brief} disabled={closed} onChange={(e) => setBrief(e.target.value)} />
          </div>
          {!closed && (
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={saving || !title.trim()} onClick={() => void saveRoom()}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {t("common.save", "Save")}
              </Button>
              <Button type="button" variant="outline" size="sm" className="min-h-11 w-full gap-1.5 sm:w-auto" disabled={saving} onClick={() => void saveRoom("completed")}>
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {t("workspace.roomComplete", "Mark completed")}
              </Button>
              <Button
                type="button" variant="ghost" size="sm"
                className="min-h-11 w-full gap-1.5 text-destructive hover:text-destructive sm:w-auto"
                disabled={saving}
                onClick={() => {
                  if (window.confirm(t("workspace.roomCancelConfirm", "Cancel this room? It becomes read-only."))) {
                    void saveRoom("cancelled");
                  }
                }}
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                {t("workspace.roomCancel", "Cancel room")}
              </Button>
            </div>
          )}
        </div>
      </Card>

      <Card className="space-y-5 p-5 sm:p-6">
        <h4 className="flex items-center gap-2 font-semibold">
          <ListChecks className="h-4 w-4 text-primary" aria-hidden="true" />
          {t("workspace.roomTasks", "Tasks")}
        </h4>
        {tasks.kind === "loading" && <Skeleton className="h-16 rounded-xl" aria-label={t("common.loading", "Loading…")} />}
        {tasks.kind === "unavailable" && (
          <p className="text-sm text-muted-foreground">{t("workspace.roomTasksUnavailable", "Room tasks are not available yet.")}</p>
        )}
        {tasks.kind === "error" && (
          <p role="alert" className="text-sm text-destructive">{tasks.message}</p>
        )}
        {tasks.kind === "ready" && tasks.rows.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("workspace.roomTasksEmpty", "No tasks yet. Add the first one below.")}</p>
        )}
        {tasks.kind === "ready" && tasks.rows.length > 0 && (
          <ul className="space-y-3">
            {tasks.rows.map((task) => {
              const done = task.done || task.status === "done" || task.status === "completed";
              return (
                <li key={task.id} className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    id={`room-task-${task.id}`}
                    className="h-5 w-5 shrink-0"
                    checked={!!done}
                    disabled={closed || acting === `task-${task.id}`}
                    onChange={() => void toggleTask(task)}
                  />
                  <label
                    htmlFor={`room-task-${task.id}`}
                    className={`min-h-11 flex-1 py-2 text-sm ${done ? "text-muted-foreground line-through" : ""}`}
                  >
                    {task.title}
                    {task.assignee && (
                      <span className="block text-xs text-muted-foreground">
                        {t("workspace.roomTaskAssignee", "Assigned to {{name}}", { name: task.assignee.displayName || task.assignee.username || "" })}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {!closed && tasks.kind !== "unavailable" && (
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Label htmlFor="room-new-task" className="sr-only">{t("workspace.roomNewTask", "New task")}</Label>
            <Input
              id="room-new-task" className="min-h-11 w-full sm:w-auto sm:flex-1 sm:basis-48" maxLength={200}
              placeholder={t("workspace.roomNewTask", "New task")}
              value={taskDraft} onChange={(e) => setTaskDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addTask(); } }}
            />
            <Label htmlFor="room-task-assignee" className="sr-only">{t("workspace.roomTaskAssignTo", "Assign to")}</Label>
            <select
              id="room-task-assignee"
              value={taskAssigneeId}
              onChange={(e) => setTaskAssigneeId(e.target.value)}
              className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm sm:w-auto"
            >
              <option value="">{t("workspace.roomTaskUnassigned", "Unassigned")}</option>
              {members.filter((m) => Number.isInteger(m.id ?? m.userId)).map((m) => (
                <option key={String(m.id ?? m.userId)} value={m.id ?? m.userId}>
                  {m.displayName || m.username}
                </option>
              ))}
            </select>
            <Button type="button" size="sm" className="min-h-11 w-full gap-1.5 sm:w-auto" disabled={acting === "task" || !taskDraft.trim()} onClick={() => void addTask()}>
              {acting === "task" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              {t("workspace.roomAddTask", "Add task")}
            </Button>
          </div>
        )}
      </Card>

      <Card className="space-y-5 p-5 sm:p-6">
        <h4 className="flex items-center gap-2 font-semibold">
          <MessageSquare className="h-4 w-4 text-primary" aria-hidden="true" />
          {t("workspace.roomMessages", "Room messages")}
        </h4>
        {messages.kind === "loading" && <Skeleton className="h-16 rounded-xl" aria-label={t("common.loading", "Loading…")} />}
        {messages.kind === "unavailable" && (
          <p className="text-sm text-muted-foreground">
            {t("workspace.roomMessagesUnavailable", "Room messages are not available yet. Use Messages to talk meanwhile.")}
          </p>
        )}
        {messages.kind === "error" && (
          <p role="alert" className="text-sm text-destructive">{messages.message}</p>
        )}
        {messages.kind === "ready" && messages.rows.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("workspace.roomMessagesEmpty", "No messages in this room yet.")}</p>
        )}
        {messages.kind === "ready" && messageCursor !== null && (
          <Button type="button" variant="outline" size="sm" className="min-h-11 w-full sm:w-auto" disabled={loadingOlder} onClick={() => void loadOlderMessages()}>
            {loadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {t("workspace.roomOlderMessages", "Load older messages")}
          </Button>
        )}
        {messages.kind === "ready" && messages.rows.length > 0 && (
          <ul className="max-h-80 space-y-4 overflow-y-auto pe-1">
            {messages.rows.map((message) => {
              const author = message.author ?? message.sender;
              return (
                <li key={message.id} className="rounded-xl bg-muted/40 p-4">
                  <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                    {author?.displayName || author?.username || t("workspace.roomMember", "Member")}
                    <AiBadge isAi={resolveIsAi(author)} />
                    {message.createdAt && (
                      <span className="font-normal text-muted-foreground">
                        <Timestamp value={message.createdAt} />
                      </span>
                    )}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{message.content ?? message.body ?? ""}</p>
                </li>
              );
            })}
          </ul>
        )}
        {!closed && messages.kind !== "unavailable" && (
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Label htmlFor="room-new-message" className="sr-only">{t("workspace.roomNewMessage", "Message the room")}</Label>
            <Input
              id="room-new-message" className="min-h-11 w-full sm:w-auto sm:flex-1 sm:basis-48" maxLength={2000}
              placeholder={t("workspace.roomNewMessage", "Message the room…")}
              value={messageDraft} onChange={(e) => setMessageDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void postMessage(); } }}
            />
            <Button type="button" size="sm" className="min-h-11 w-full gap-1.5 sm:w-auto" disabled={acting === "message" || !messageDraft.trim()} onClick={() => void postMessage()}>
              {acting === "message" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
              {t("workspace.roomSend", "Send")}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

export function RoomsPanel() {
  const t = useT();
  const { toast } = useToast();
  const { user, isAuthenticated } = useAuthStore();
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "error"; message: string }
    | { kind: "ready"; rooms: CollaborationRoom[]; accepted: AcceptedRequest[] }
  >({ kind: "loading" });
  const [selected, setSelected] = useState<CollaborationRoom | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createBrief, setCreateBrief] = useState("");
  const [createRequestId, setCreateRequestId] = useState<string>("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    const [roomsResult, received, sent] = await Promise.all([
      fetchJson("/api/collaboration/rooms"),
      fetchJson("/api/collaboration/requests/received"),
      fetchJson("/api/collaboration/requests/sent"),
    ]);
    if (!roomsResult.ok) {
      setState({
        kind: "error",
        message: ABSENT.includes(roomsResult.status)
          ? t("workspace.roomsUnavailable", "Collaboration rooms are not available yet.")
          : errorText(roomsResult, t("workspace.roomsFailed", "Could not load your rooms.")),
      });
      return;
    }
    const requests = [
      ...asList<AcceptedRequest>(received.data, ["requests", "items"]),
      ...asList<AcceptedRequest>(sent.data, ["requests", "items"]),
    ].filter((request) => request.status === "accepted");
    setState({ kind: "ready", rooms: asRoomList(roomsResult.data), accepted: requests });
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  async function createRoom() {
    if (!createTitle.trim()) {
      toast({ title: t("workspace.roomTitleRequired", "Give the room a title."), variant: "destructive" });
      return;
    }
    setCreating(true);
    const requestId = createRequestId ? Number(createRequestId) : undefined;
    const result = await fetchJson("/api/collaboration/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(requestId ? { requestId } : {}),
        title: createTitle.trim(),
        brief: createBrief.trim() || undefined,
      }),
    });
    setCreating(false);
    if (result.ok) {
      const room = (result.data?.room ?? result.data) as CollaborationRoom;
      setCreateOpen(false);
      setCreateTitle("");
      setCreateBrief("");
      setCreateRequestId("");
      toast({ title: t("workspace.roomCreated", "Room created.") });
      if (room && typeof room === "object" && room.id) {
        setState((prev) => prev.kind === "ready"
          ? { ...prev, rooms: [room, ...prev.rooms.filter((r) => r.id !== room.id)] }
          : prev);
        setSelected(room);
      } else {
        void load();
      }
    } else {
      toast({
        title: errorText(
          result,
          requestId
            ? t("workspace.roomCreateFailed", "Could not create that room.")
            : t("workspace.roomCreateNeedsRequest", "Rooms start from an accepted collaboration request. Pick one above, or accept a request in Collaborate first."),
        ),
        variant: "destructive",
      });
    }
  }

  if (!isAuthenticated) {
    return (
      <Card className="p-5 text-center sm:p-6">
        <DoorOpen className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">
          {t("workspace.roomsSignIn", "Sign in to see your collaboration rooms.")}
        </p>
      </Card>
    );
  }

  if (selected) {
    return (
      <RoomDetail
        room={selected}
        onBack={() => { setSelected(null); void load(); }}
        onRoomChange={(updated) => {
          setSelected(updated);
          setState((prev) => prev.kind === "ready"
            ? { ...prev, rooms: prev.rooms.map((r) => (r.id === updated.id ? updated : r)) }
            : prev);
        }}
      />
    );
  }

  const rooms = state.kind === "ready" ? state.rooms : [];
  const roomRequestIds = new Set(rooms.map((room) => room.requestId).filter(Boolean));
  const availableRequests = state.kind === "ready"
    ? state.accepted.filter((request) => !roomRequestIds.has(request.id))
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t("workspace.roomsSubtitle", "Shared spaces for work you are doing together: brief, members, tasks and messages.")}
        </p>
        <Button type="button" size="sm" className="min-h-11 w-full gap-1.5 sm:w-auto" onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("workspace.roomCreate", "New room")}
        </Button>
      </div>

      {state.kind === "loading" && (
        <div className="space-y-4" aria-busy="true" aria-label={t("common.loading", "Loading…")}>
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
        </div>
      )}

      {state.kind === "error" && (
        <Card role="alert" className="p-5 text-center sm:p-6">
          <DoorOpen className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">{state.message}</p>
          <Button type="button" variant="outline" size="sm" className="mt-4 min-h-11 gap-1.5" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {t("common.retry", "Retry")}
          </Button>
        </Card>
      )}

      {state.kind === "ready" && rooms.length === 0 && (
        <Card className="p-5 text-center sm:p-6">
          <Handshake className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium">{t("workspace.roomsEmptyTitle", "No rooms yet")}</p>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
            {availableRequests.length > 0
              ? t("workspace.roomsEmptyWithRequests", "You have accepted collaborations without a room. Create one to share a brief, tasks and messages.")
              : t("workspace.roomsEmpty", "Rooms open automatically when a collaboration request is accepted. Send or accept one in Collaborate to get started.")}
          </p>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-center">
            <Button type="button" size="sm" className="min-h-11 w-full gap-1.5 sm:w-auto" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t("workspace.roomCreate", "New room")}
            </Button>
            <Button asChild variant="outline" size="sm" className="min-h-11 w-full sm:w-auto">
              <Link href="/workspace?tab=collaborate">{t("workspace.tabCollaborate", "Collaborate")}</Link>
            </Button>
          </div>
        </Card>
      )}

      {state.kind === "ready" && rooms.length > 0 && (
        <ul className="space-y-4">
          {rooms.map((room) => {
            const members = roomMembers(room);
            return (
              <li key={room.id}>
                <Card className="p-5 transition-colors hover:border-primary/40 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <button
                      type="button"
                      className="min-h-11 min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
                      onClick={() => setSelected(room)}
                      aria-label={`${t("workspace.roomOpen", "Open room")}: ${room.title}`}
                    >
                      <span className="flex items-center gap-2 font-semibold">
                        <DoorOpen className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate">{room.title}</span>
                      </span>
                      {room.brief && (
                        <span className="mt-2 line-clamp-2 block text-sm leading-relaxed text-muted-foreground">{room.brief}</span>
                      )}
                      <span className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
                        {members.length > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <Users className="h-3 w-3" aria-hidden="true" />
                            {members.map((m) => m.displayName || m.username).filter(Boolean).join(", ")}
                          </span>
                        )}
                        {room.opportunity?.title && <span>{room.opportunity.title}</span>}
                        {room.updatedAt && <Timestamp value={room.updatedAt} />}
                      </span>
                    </button>
                    <Badge variant={room.status === "completed" || room.status === "cancelled" ? "secondary" : "outline"} className="text-[11px] capitalize">
                      {room.status ?? t("dashboard.active", "active")}
                    </Badge>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="gap-5 rounded-2xl p-5 sm:max-w-md sm:p-6">
          <DialogHeader>
            <DialogTitle>{t("workspace.roomCreateTitle", "Create a collaboration room")}</DialogTitle>
            <DialogDescription>
              {t("workspace.roomCreateHint", "Pick an accepted collaboration to build the room around, then add a title and brief.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="room-create-request">{t("workspace.roomCreateRequest", "Accepted collaboration")}</Label>
              <select
                id="room-create-request"
                value={createRequestId}
                onChange={(e) => setCreateRequestId(e.target.value)}
                className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                <option value="">{t("workspace.roomCreateNoRequest", "No collaboration selected")}</option>
                {availableRequests.map((request) => {
                  const other = request.senderId === user?.id ? request.receiver : request.sender;
                  const name = other?.displayName || other?.username || `#${request.id}`;
                  return (
                    <option key={request.id} value={request.id}>
                      {t("workspace.roomCreateWith", "With {{name}}", { name })}
                    </option>
                  );
                })}
              </select>
              {availableRequests.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  {t("workspace.roomCreateNoRequests", "No accepted collaborations without a room yet. You can still try creating a room, but it may need an accepted collaboration first.")}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="room-create-title">{t("workspace.roomTitle", "Room title")}</Label>
              <Input
                id="room-create-title" className="min-h-11" maxLength={200}
                value={createTitle} onChange={(e) => setCreateTitle(e.target.value)}
                placeholder={t("workspace.roomTitlePlaceholder", "e.g. Launch article series")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="room-create-brief">{t("workspace.roomBrief", "Project brief")}</Label>
              <Textarea
                id="room-create-brief" rows={4} maxLength={20000}
                value={createBrief} onChange={(e) => setCreateBrief(e.target.value)}
                placeholder={t("workspace.roomBriefPlaceholder", "What are you making together, and by when?")}
              />
            </div>
          </div>
          <DialogFooter className="gap-3 sm:gap-0">
            <Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => setCreateOpen(false)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={creating || !createTitle.trim()} onClick={() => void createRoom()}>
              {creating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("workspace.roomCreate", "New room")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
