import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { AlertTriangle, ArrowRightLeft, Ban, Check, Search, UserMinus, Volume2, VolumeX } from "lucide-react";
import { Link } from "wouter";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { AiBadge } from "@/components/trust/AiBadge";
import { useAuthStore } from "@/store/auth";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";

type GroupRole = "owner" | "admin" | "moderator" | "member";
type MemberStatus = "active" | "pending" | "muted" | "banned";

interface Member {
  id: number;
  userId: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: GroupRole;
  joinedAt: string;
  status: MemberStatus;
  mutedUntil: string | null;
  trustScoreAtJoin: number | null;
  trustScore: number | null;
  isAi?: boolean;
  isAiUser?: boolean;
}

interface JoinRequest {
  id: number;
  userId: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
  joinedAt: string;
  trustScore: number | null;
  screeningAnswers: Record<string, string>;
  reviewReason?: string | null;
}

interface GroupMembersListProps {
  groupId: number;
}

const ROLES: GroupRole[] = ["admin", "moderator", "member"];


export function GroupMembersList({ groupId }: GroupMembersListProps) {
  const t = useT();
  const { token } = useAuthStore();
  const { toast } = useToast();
  const [members, setMembers] = useState<Member[]>([]);
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [myRole, setMyRole] = useState<GroupRole | null>(null);
  const [loading, setLoading] = useState(true);
  const [deletePosts, setDeletePosts] = useState(false);
  const [muteDuration, setMuteDuration] = useState("24h");
  const [memberQuery, setMemberQuery] = useState("");
  const [memberPage, setMemberPage] = useState(1);
  const [memberTotal, setMemberTotal] = useState<number | null>(null);
  const [warnTarget, setWarnTarget] = useState<Member | null>(null);
  const [warnReason, setWarnReason] = useState("");
  const [warning, setWarning] = useState(false);
  const [customMuteUntil, setCustomMuteUntil] = useState("");

  const load = async () => {
    try {
      const params = new URLSearchParams({ page: String(memberPage), limit: "20" });
      if (memberQuery.trim()) params.set("q", memberQuery.trim());
      const [membersResponse, roleResponse] = await Promise.all([
        apiFetch(`/api/groups/${groupId}/members?${params}`),
        token ? apiFetch(`/api/groups/${groupId}/my-role`) : Promise.resolve(null),
      ]);
      if (membersResponse.ok) {
        const data = await membersResponse.json() as { members?: Member[]; total?: number };
        let rows = Array.isArray(data.members) ? data.members : [];
        // Older backends ignore q/page and return everyone: filter here
        // so search still works, and only paginate when total is known.
        if (typeof data.total !== "number" && memberQuery.trim()) {
          const q = memberQuery.trim().toLowerCase();
          rows = rows.filter(member => member.username.toLowerCase().includes(q) || (member.displayName || "").toLowerCase().includes(q));
        }
        setMembers(rows);
        setMemberTotal(typeof data.total === "number" ? data.total : null);
      }
      if (roleResponse?.ok) {
        const data = await roleResponse.json() as { role: GroupRole | null };
        setMyRole(data.role);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, memberQuery ? 300 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, token, memberQuery, memberPage]);

  useEffect(() => {
    const canReviewRequests = myRole === "admin" || myRole === "owner";
    if (!canReviewRequests || !token) {
      setRequests([]);
      return;
    }
    void apiFetch(`/api/groups/${groupId}/join-requests`)
      .then(response => response.ok ? response.json() as Promise<{ requests?: JoinRequest[] }> : { requests: [] })
      .then(data => setRequests(Array.isArray(data.requests) ? data.requests : []));
  }, [groupId, myRole, token]);

  const updateRole = async (userId: number, role: GroupRole) => {
    const response = await apiFetch(`/api/groups/${groupId}/members/${userId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }),
    });
    if (!response.ok) return toast({ title: t("ui.couldNotUpdateRole", "Could not update role"), variant: "destructive" });
    setMembers(current => current.map(member => member.userId === userId ? { ...member, role } : member));
    toast({ title: t("ui.roleUpdated", "Role updated") });
  };

  const reviewRequest = async (request: JoinRequest, decision: "approve" | "reject" | "block") => {
    const response = await apiFetch(`/api/groups/${groupId}/join-requests/${request.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }),
    });
    if (!response.ok) return toast({ title: t("ui.couldNotReviewRequest", "Could not review request"), variant: "destructive" });
    setRequests(current => current.filter(item => item.id !== request.id));
    if (decision === "approve") {
      setMembers(current => [...current, { ...request, id: request.id, role: "member", status: "active", mutedUntil: null, trustScoreAtJoin: request.trustScore } as Member]);
    }
    toast({ title: decision === "approve" ? "Member approved" : decision === "block" ? "Applicant blocked" : "Request declined" });
  };

  const updateMemberStatus = async (member: Member, status: "active" | "muted") => {
    let mutedUntil: string | null = null;
    if (status === "muted") {
      const now = Date.now();
      const duration = muteDuration === "7d" ? 7 * 86400000 : muteDuration === "30d" ? 30 * 86400000 : 86400000;
      mutedUntil = muteDuration === "custom" && customMuteUntil ? new Date(customMuteUntil).toISOString() : new Date(now + duration).toISOString();
    }
    const response = await apiFetch(`/api/groups/${groupId}/members/${member.userId}/status`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status, mutedUntil }),
    });
    if (!response.ok) return toast({ title: t("ui.couldNotUpdateMemberStatus", "Could not update member status"), variant: "destructive" });
    setMembers(current => current.map(item => item.userId === member.userId ? { ...item, status, mutedUntil } : item));
  };

  const removeMember = async (member: Member, ban: boolean) => {
    const postsNotice = deletePosts ? " Their group posts will also be permanently deleted." : "";
    if (!window.confirm(t("ui.fromThisGroup", "{{v1}} @{{v2}} from this group?{{v3}}", { v1: ban ? "Ban" : "Remove", v2: member.username, v3: postsNotice }))) return;
    const response = await apiFetch(ban ? `/api/groups/${groupId}/bans` : `/api/groups/${groupId}/members/${member.userId}`, {
      method: ban ? "POST" : "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ban ? { userId: member.userId, deletePosts } : { deletePosts }),
    });
    if (!response.ok) return toast({ title: t("ui.couldNotUpdateMember", "Could not update member"), variant: "destructive" });
    setMembers(current => ban
      ? current.map(item => item.userId === member.userId ? { ...item, status: "banned" } : item)
      : current.filter(item => item.userId !== member.userId));
    toast({ title: ban ? "Member banned" : "Member removed" });
  };

  const unban = async (member: Member) => {
    const response = await apiFetch(`/api/groups/${groupId}/bans/${member.userId}`, { method: "DELETE" });
    if (!response.ok) return toast({ title: t("ui.couldNotUnbanMember", "Could not unban member"), variant: "destructive" });
    // Unbanning does not restore membership; they rejoin through the
    // normal join/invite path, so they leave the member list.
    setMembers(current => current.filter(item => item.userId !== member.userId));
  };

  const warnMember = async () => {
    if (!warnTarget || !warnReason.trim()) return;
    setWarning(true);
    try {
      const response = await apiFetch(`/api/groups/${groupId}/members/${warnTarget.userId}/warn`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: warnReason.trim() }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? "Could not warn this member.");
      toast({ title: t("ui.warningSentTo", "Warning sent to @{{v1}}", { v1: warnTarget.username }) });
      setWarnTarget(null);
      setWarnReason("");
    } catch (error) {
      toast({ title: t("ui.couldNotWarnMember", "Could not warn member"), description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally { setWarning(false); }
  };

  const transferOwnership = async (member: Member) => {
    if (!window.confirm(t("ui.transferOwnershipOfThisGroupTo", "Transfer ownership of this group to @{{v1}}? You will become an administrator.", { v1: member.username }))) return;
    const response = await apiFetch(`/api/groups/${groupId}/transfer-ownership`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: member.userId }),
    });
    if (!response.ok) return toast({ title: t("ui.couldNotTransferOwnership", "Could not transfer ownership"), variant: "destructive" });
    toast({ title: t("ui.groupOwnershipTransferred", "Group ownership transferred") });
    window.location.reload();
  };

  if (loading) return <div className="py-10 text-center text-sm text-muted-foreground">{t("ui.loadingMembers", "Loading members...")}</div>;

  const canManage = myRole === "admin" || myRole === "owner";
  const canModerate = canManage || myRole === "moderator";
  const memberRows = (list: Member[]) => list.length === 0
    ? <p className="border-y border-dashed py-8 text-center text-sm text-muted-foreground">{t("ui.noMembersInThisView", "No members in this view.")}</p>
    : <div className="divide-y divide-border">{list.map(member => <div key={member.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <Link href={`/u/${encodeURIComponent(member.username)}`} aria-label={t("ui.viewSProfile", "View {{v1}}'s profile", { v1: member.displayName || member.username })} className="shrink-0"><Avatar className="h-10 w-10"><AvatarImage src={member.avatarUrl ?? undefined} /><AvatarFallback>{(member.displayName || member.username || "?").slice(0, 1).toUpperCase()}</AvatarFallback></Avatar></Link>
        <div className="min-w-0"><span className="flex items-center gap-1.5"><Link href={`/u/${encodeURIComponent(member.username)}`} className="block truncate text-sm font-semibold hover:underline">{member.displayName || member.username}</Link><AiBadge isAi={Boolean(member.isAi ?? member.isAiUser)} /></span><Link href={`/u/${encodeURIComponent(member.username)}`} className="block truncate text-xs text-muted-foreground hover:underline">@{member.username}</Link></div>
        <Badge variant="secondary">{member.role === "owner" ? t("post.groupAdmin", "Group Admin") : member.role === "admin" ? t("nav.admin", "Admin") : member.role === "moderator" ? t("post.moderator", "Moderator") : t("profile.member", "Member")}</Badge>
      </div>
      {canModerate && member.role !== "owner" && <div className="flex flex-wrap items-center gap-2">
        {canManage && (myRole === "owner" || member.role !== "admin") && <Select value={member.role} onValueChange={value => void updateRole(member.userId, value as GroupRole)}><SelectTrigger className="h-9 w-32"><SelectValue /></SelectTrigger><SelectContent>{(myRole === "owner" ? ROLES : ROLES.filter(role => role !== "admin")).map(role => <SelectItem key={role} value={role} className="capitalize">{role}</SelectItem>)}</SelectContent></Select>}
        {myRole === "owner" && member.status === "active" && <Button size="sm" variant="outline" onClick={() => void transferOwnership(member)}><ArrowRightLeft className="me-1.5 h-4 w-4" />{t("ui.transferOwnership", "Transfer ownership")}</Button>}
        {member.status === "banned" && (myRole === "owner" || myRole === "admin" && ["member", "moderator"].includes(member.role)) ? <Button size="sm" variant="outline" onClick={() => void unban(member)}><Check className="me-1.5 h-4 w-4" />{t("ui.unban", "Unban")}</Button> : member.status !== "banned" && (myRole === "owner" || myRole === "admin" && ["member", "moderator"].includes(member.role) || myRole === "moderator" && member.role === "member") ? <>
          <Select value={muteDuration} onValueChange={setMuteDuration}><SelectTrigger className="h-9 w-28"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="24h">{t("ui.24Hours", "24 hours")}</SelectItem><SelectItem value="7d">{t("ui.7Days", "7 days")}</SelectItem><SelectItem value="30d">{t("ui.30Days", "30 days")}</SelectItem><SelectItem value="custom">{t("ui.custom", "Custom")}</SelectItem></SelectContent></Select>
          {muteDuration === "custom" && <Input aria-label={t("ui.muteUntil", "Mute until")} type="datetime-local" className="h-9 w-44" value={customMuteUntil} onChange={event => setCustomMuteUntil(event.target.value)} />}
          <Button size="sm" variant="outline" onClick={() => void updateMemberStatus(member, member.status === "muted" ? "active" : "muted")} title={member.status === "muted" ? t("ui.unmuteMember", "Unmute member") : t("ui.muteMember", "Mute member")}>{member.status === "muted" ? <Volume2 className="me-1.5 h-4 w-4" /> : <VolumeX className="me-1.5 h-4 w-4" />}{member.status === "muted" ? t("motion.unmute", "Unmute") : t("motion.mute", "Mute")}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setWarnTarget(member); setWarnReason(""); }}><AlertTriangle className="me-1.5 h-4 w-4" />{t("ui.warn", "Warn")}</Button>
          {(myRole === "owner" || myRole === "admin" && ["member", "moderator"].includes(member.role)) && <><Button size="sm" variant="ghost" onClick={() => void removeMember(member, false)}><UserMinus className="me-1.5 h-4 w-4" />{t("ui.remove", "Remove")}</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => void removeMember(member, true)}><Ban className="me-1.5 h-4 w-4" />{t("ui.ban", "Ban")}</Button></>}
        </> : null}
      </div>}
    </div>)}</div>;

  const pendingMembers = members.filter(member => member.status === "pending");
  const tabs = ["all", "admins", "pending", "muted", "banned"] as const;
  const totalPages = memberTotal != null ? Math.max(1, Math.ceil(memberTotal / 20)) : 1;
  return <section className="space-y-4" data-testid="group-members-list">
    <div className="relative max-w-md">
      <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={memberQuery} onChange={event => { setMemberQuery(event.target.value); setMemberPage(1); }} placeholder={t("ui.searchMembersByNameOrUsername", "Search members by name or username")} aria-label={t("ui.searchMembers", "Search members")} className="h-9 ps-9" />
    </div>
    {canManage && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={deletePosts} onChange={event => setDeletePosts(event.target.checked)} />{t("ui.deleteAllGroupPostsWhenRemoving", "Delete all group posts when removing or banning a member")}</label>}
    <Tabs defaultValue="all">
      <TabsList className="w-full justify-start overflow-x-auto">{tabs.map(tab => <TabsTrigger key={tab} value={tab} className="capitalize">{tab}{tab === "pending" && requests.length > 0 ? ` (${requests.length})` : ""}</TabsTrigger>)}</TabsList>
      <TabsContent value="all">{memberRows(members)}</TabsContent>
      <TabsContent value="admins">{memberRows(members.filter(member => member.role !== "member"))}</TabsContent>
      <TabsContent value="pending" className="space-y-5">
        {canManage && requests.length > 0 && <div className="divide-y divide-border border-y">{requests.map(request => <article key={request.id} className="space-y-3 py-4">
          <div className="flex flex-wrap items-center gap-3"><Link href={`/u/${encodeURIComponent(request.username)}`} aria-label={t("ui.viewSProfile", "View {{v1}}'s profile", { v1: request.displayName || request.username })} className="shrink-0"><Avatar className="h-10 w-10"><AvatarImage src={request.avatarUrl ?? undefined} /><AvatarFallback>{(request.displayName || request.username).slice(0, 1)}</AvatarFallback></Avatar></Link><div className="min-w-0 flex-1"><Link href={`/u/${encodeURIComponent(request.username)}`} className="text-sm font-semibold hover:underline">{request.displayName || request.username}</Link><p className="text-xs text-muted-foreground"><Link href={`/u/${encodeURIComponent(request.username)}`} className="hover:underline">@{request.username}</Link> {t("ui.applied", "· applied")} <Timestamp value={request.createdAt} mode="date" /></p></div></div>
          {request.reviewReason && request.reviewReason !== "member_request" && <p className="text-xs text-amber-700 dark:text-amber-300">{t("ui.manualReputationReviewRequested", "Manual reputation review requested:")} {request.reviewReason.replace("reputation_", "").replace(/_/g, " ")}.</p>}
          {Object.entries(request.screeningAnswers ?? {}).map(([question, answer]) => <div key={question} className="ps-13 text-sm"><p className="text-xs font-medium text-muted-foreground">{question}</p><p>{answer}</p></div>)}
          <div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => void reviewRequest(request, "approve")}><Check className="me-1.5 h-4 w-4" />{t("ui.approve", "Approve")}</Button><Button size="sm" variant="outline" onClick={() => void reviewRequest(request, "reject")}>{t("messages.decline", "Decline")}</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => void reviewRequest(request, "block")}><Ban className="me-1.5 h-4 w-4" />{t("ui.block", "Block")}</Button></div>
        </article>)}</div>}
        {pendingMembers.length > 0 && <div>{memberRows(pendingMembers)}</div>}
        {!requests.length && !pendingMembers.length && <p className="py-8 text-center text-sm text-muted-foreground">{t("ui.noPendingMembersOrJoinRequests", "No pending members or join requests.")}</p>}
      </TabsContent>
      <TabsContent value="muted">{memberRows(members.filter(member => member.status === "muted"))}</TabsContent>
      <TabsContent value="banned">{memberRows(members.filter(member => member.status === "banned"))}</TabsContent>
    </Tabs>
    {totalPages > 1 && <nav className="flex items-center justify-between border-t border-border pt-3" aria-label={t("ui.memberPages", "Member pages")}>
      <span className="text-sm text-muted-foreground">{t("ui.page", "Page")} {memberPage} {t("ui.of", "of")} {totalPages}</span>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" disabled={memberPage <= 1} onClick={() => setMemberPage(page => page - 1)}>{t("common.previous", "Previous")}</Button>
        <Button type="button" variant="outline" size="sm" disabled={memberPage >= totalPages} onClick={() => setMemberPage(page => page + 1)}>{t("common.next", "Next")}</Button>
      </div>
    </nav>}
    <Dialog open={Boolean(warnTarget)} onOpenChange={open => { if (!open) setWarnTarget(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("ui.warn_30df2c", "Warn @")}{warnTarget?.username}</DialogTitle>
          <DialogDescription>{t("ui.theyWillBeToldWhyA", "They will be told why. A warning does not mute or remove them.")}</DialogDescription>
        </DialogHeader>
        <Textarea value={warnReason} onChange={event => setWarnReason(event.target.value)} maxLength={500} placeholder={t("ui.reasonForThisWarning", "Reason for this warning")} aria-label={t("ui.warningReason", "Warning reason")} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setWarnTarget(null)}>{t("common.cancel", "Cancel")}</Button>
          <Button disabled={warning || !warnReason.trim()} onClick={() => void warnMember()}>{warning ? t("ui.sending", "Sending…") : t("ui.sendWarning", "Send warning")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}