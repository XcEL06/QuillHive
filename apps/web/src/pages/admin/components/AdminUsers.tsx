import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Search, ChevronLeft, ChevronRight, Send, ShieldAlert, Ban, ChevronDown, ChevronUp, Eye, RotateCcw } from "lucide-react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { AdminOverviewStats } from "./AdminOverviewStats";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { adminLabel } from "./adminLabels";
import { useT } from "@/lib/i18n";

export default function AdminUsers({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [users, setUsers] = useState<any[]>([]);
  const [totalUsers, setTotalUsers] = useState(0);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [noticeUser, setNoticeUser] = useState<any | null>(null);
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [restrictingUser, setRestrictingUser] = useState<any | null>(null);
  const [restrictionDays, setRestrictionDays] = useState<1 | 7 | 30>(7);
  const [restrictionReason, setRestrictionReason] = useState("");
  const [submittingRestriction, setSubmittingRestriction] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [clusters, setClusters] = useState<any[]>([]);
  const [clustersLoading, setClustersLoading] = useState(true);
  const [openCluster, setOpenCluster] = useState<string | null>(null);
  const [banningCluster, setBanningCluster] = useState<string | null>(null);
  const [changingBanId, setChangingBanId] = useState<number | null>(null);
  const [revivingId, setRevivingId] = useState<number | null>(null);
  const [showDeletedAccounts, setShowDeletedAccounts] = useState(false);
  const [banningUser, setBanningUser] = useState<any | null>(null);
  const [banReason, setBanReason] = useState("");
  const [submittingBan, setSubmittingBan] = useState(false);
  const [roleUser, setRoleUser] = useState<any | null>(null);
  const [nextRole, setNextRole] = useState<"user" | "moderator" | "admin">("user");
  const [changingRole, setChangingRole] = useState(false);
  const [moderatingUser, setModeratingUser] = useState<{ user: any; kind: "warn" | "strike" } | null>(null);
  const [moderationReason, setModerationReason] = useState("");
  const [strikeSeverity, setStrikeSeverity] = useState(3);
  const [submittingModeration, setSubmittingModeration] = useState(false);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      const query = search.trim();
      const queryParam = query.length >= 2 ? `&q=${encodeURIComponent(query)}` : "";
      const deletedParam = showDeletedAccounts ? "&deleted=true" : "";
      void fetchAdmin(`/api/admin/users?page=${page}&limit=25${queryParam}${deletedParam}`)
        .then((data) => {
          if (!active) return;
          setUsers(data.users ?? data);
          setTotalUsers(Number(data.total ?? data.users?.length ?? 0));
        })
        .catch((error) => {
          if (active) toast({ title: "Could not load users", description: error.message, variant: "destructive" });
        })
        .finally(() => { if (active) setLoading(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [fetchAdmin, toast, page, search, showDeletedAccounts, refreshKey]);
  const canBan = currentUser.role === "admin" || currentUser.role === "super_admin";
  useEffect(() => {
    if (!canBan) { setClustersLoading(false); return; }
    setClustersLoading(true); void fetchAdmin("/api/admin/suspicious-clusters").then((d) => setClusters(d.clusters ?? [])).catch((err) => toast({ title: "Could not load suspicious clusters", description: err.message, variant: "destructive" })).finally(() => setClustersLoading(false)); }, [fetchAdmin, toast]);

  const banAll = async (cluster: any) => {
    const activeAccounts = cluster.accounts.filter((account: any) => !account.isBanned);
    if (!activeAccounts.length) return;
    const reason = window.prompt(`Ban all ${activeAccounts.length} active accounts in this cluster indefinitely? They will be signed out and shown this reason. Reason (at least 10 characters):`, "Suspicious signup cluster: multiple accounts created together in violation of platform rules.");
    if (!reason || reason.trim().length < 10) return;
    if (!window.confirm(`Ban ${activeAccounts.length} accounts indefinitely? This signs them out immediately. Each can be restored individually later.`)) return;
    setBanningCluster(cluster.id);
    try {
      const results = await Promise.allSettled(activeAccounts.map((account: any) => fetchAdmin(`/api/admin/users/${account.id}/ban`, { method: "POST", body: JSON.stringify({ action: "ban", reason: reason.trim() }) })));
      const bannedIds = new Set(activeAccounts.filter((_: any, i: number) => results[i].status === "fulfilled").map((a: any) => a.id));
      const failed = results.length - bannedIds.size;
      setClusters((current) => current.map((item) => item.id === cluster.id ? { ...item, accounts: item.accounts.map((account: any) => bannedIds.has(account.id) ? { ...account, isBanned: true } : account) } : item));
      if (failed > 0) {
        toast({ title: "Some cluster accounts could not be banned", description: `${bannedIds.size} banned, ${failed} failed. Review the remaining accounts individually.`, variant: "destructive" });
      } else {
        toast({ title: "Cluster accounts banned", description: `${bannedIds.size} account${bannedIds.size === 1 ? "" : "s"} banned.` });
      }
    } finally {
      setBanningCluster(null);
    }
  };
  const unbanAccount = async (account: any) => {
    if (!window.confirm(`Restore @${account.username}? They will be able to sign in again immediately. Their ban reason is cleared.`)) return;
    setChangingBanId(account.id);
    try {
      const result = await fetchAdmin(`/api/admin/users/${account.id}/ban`, { method: "POST", body: JSON.stringify({ action: "unban" }) });
      setUsers((current) => current.map((user) => user.id === account.id ? {
        ...user, isBanned: Boolean(result.isBanned), bannedAt: null, bannedUntil: null, banReason: null,
      } : user));
      setClusters((current) => current.map((cluster) => ({
        ...cluster,
        accounts: cluster.accounts.map((user: any) => user.id === account.id ? { ...user, isBanned: Boolean(result.isBanned) } : user),
      })));
      toast({ title: "Account restored", description: `@${account.username} can now sign in.` });
    } catch (error) {
      toast({ title: "Could not restore account", description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setChangingBanId(null);
    }
  };
  const banAccount = async () => {
    if (!banningUser || banReason.trim().length < 10) return;
    setSubmittingBan(true);
    try {
      const result = await fetchAdmin(`/api/admin/users/${banningUser.id}/ban`, {
        method: "POST",
        body: JSON.stringify({ action: "ban", reason: banReason.trim() }),
      });
      setUsers((current) => current.map((user) => user.id === banningUser.id ? {
        ...user, isBanned: true, bannedAt: new Date().toISOString(), bannedUntil: null, banReason: result.banReason ?? banReason.trim(),
      } : user));
      toast({ title: "Account banned indefinitely", description: `@${banningUser.username} has been signed out and will see the reason.` });
      setBanningUser(null);
      setBanReason("");
    } catch (error) {
      toast({ title: "Could not ban account", description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setSubmittingBan(false);
    }
  };
  const changeRole = async () => {
    if (!roleUser || nextRole === roleUser.role) return;
    const consequence = nextRole === "admin"
      ? "Admins can ban users, manage content, money, support and settings."
      : nextRole === "moderator"
        ? "Moderators can review reports, warn/strike and limit reach, but cannot ban, see money, or change settings."
        : "They lose all staff access immediately.";
    if (!window.confirm(`Change @${roleUser.username} from ${adminLabel(roleUser.role)} to ${adminLabel(nextRole)}? ${consequence} Their sessions are signed out.`)) return;
    setChangingRole(true);
    try {
      const updated = await fetchAdmin(`/api/admin/users/${roleUser.id}/role`, {
        method: "PATCH",
        body: JSON.stringify({ role: nextRole }),
      });
      setUsers((current) => current.map((user) => user.id === roleUser.id ? { ...user, role: updated.role } : user));
      toast({ title: "Role changed", description: `@${roleUser.username} is now ${adminLabel(updated.role)}.` });
      setRoleUser(null);
    } catch (error) {
      toast({ title: "Could not change role", description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setChangingRole(false);
    }
  };
  const submitModeration = async () => {
    if (!moderatingUser || moderationReason.trim().length < 5) return;
    const { user, kind } = moderatingUser;
    setSubmittingModeration(true);
    try {
      await fetchAdmin(kind === "warn" ? `/api/admin/users/${user.id}/warn` : `/api/admin/users/${user.id}/strikes`, {
        method: "POST",
        body: JSON.stringify(kind === "warn"
          ? { reason: moderationReason.trim() }
          : { reason: moderationReason.trim(), severity: strikeSeverity }),
      });
      toast({
        title: kind === "warn" ? "Warning issued" : "Strike issued",
        description: kind === "warn"
          ? `@${user.username} has been notified of the warning.`
          : `@${user.username} received a severity ${strikeSeverity}/10 strike on their record.`,
      });
      setModeratingUser(null);
      setModerationReason("");
    } catch (error) {
      toast({ title: `Could not issue ${kind}`, description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setSubmittingModeration(false);
    }
  };
  const temporarilyRestrictUser = async () => {
    if (!restrictingUser || restrictionReason.trim().length < 10) return;
    setSubmittingRestriction(true);
    try {
      const result = await fetchAdmin(`/api/admin/users/${restrictingUser.id}/temporary-restriction`, {
        method: "POST",
        body: JSON.stringify({ durationDays: restrictionDays, reason: restrictionReason.trim() }),
      });
      setUsers((current) => current.map((user) => user.id === restrictingUser.id ? { ...user, ...result } : user));
      setClusters((current) => current.map((cluster) => ({
        ...cluster,
        accounts: cluster.accounts.map((user: any) => user.id === restrictingUser.id ? { ...user, isBanned: true } : user),
      })));
      toast({
        title: "Temporary restriction applied",
        description: `@${restrictingUser.username} cannot sign in until ${new Date(result.bannedUntil).toLocaleString()}.`,
      });
      setRestrictingUser(null);
      setRestrictionReason("");
    } catch (error) {
      toast({ title: "Could not restrict account", description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setSubmittingRestriction(false);
    }
  };
  const reviveAccount = async (account: any) => {
    if (currentUser.role !== "super_admin" || !account.isDeleted) return;
    const confirmed = window.confirm(
      `Revive @${account.username}? Their saved profile and follower relationships will return, and trust starts over. Permanently deleted posts, Sparks, polls, opportunities, and applications will not return. They will need to reset their password.`
    );
    if (!confirmed) return;
    setRevivingId(account.id);
    try {
      await fetchAdmin(`/api/admin/users/${account.id}/revive`, { method: "POST" });
      setUsers((current) => current.filter((user) => user.id !== account.id));
      setTotalUsers((current) => Math.max(0, current - 1));
      toast({ title: "Account revived", description: `@${account.username} can reset their password using their original email.` });
    } catch (error) {
      toast({ title: "Could not revive account", description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setRevivingId(null);
    }
  };
  const sendNotice = async () => {
    if (!noticeUser || !notice.trim()) return;
    setSending(true);
    try {
      await fetchAdmin(`/api/admin/users/${noticeUser.id}/notice`, { method: "POST", body: JSON.stringify({ message: notice.trim() }) });
      toast({ title: "Notice sent", description: `Delivered to ${noticeUser.displayName || noticeUser.username}.` });
      setNoticeUser(null);
      setNotice("");
    } catch (err: any) {
      toast({ title: "Could not send notice", description: err.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  };
  const filtered = users;
  const bannedVisible = users.filter((u) => u.isBanned).length;
  return <>
    <AdminOverviewStats items={[
      { label: "Total accounts", value: totalUsers, detail: showDeletedAccounts ? "Deleted-account tombstones" : "All non-deleted accounts" },
      { label: "Banned on this page", value: bannedVisible, detail: `Page ${page} · ${users.length} records loaded` },
      { label: "Flagged signup clusters", value: clusters.length, detail: "Shared signup IP hash signals" },
      { label: "Matching accounts", value: totalUsers, detail: search.trim().length >= 2 ? "Across all accounts" : "Current directory" },
    ]} />
    {canBan && <section className="space-y-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3"><ShieldAlert className="mt-0.5 h-5 w-5 text-amber-600" /><div><h2 className="text-sm font-semibold">Suspicious clusters</h2><p className="mt-1 text-xs text-muted-foreground">Three or more accounts sharing a signup IP hash within 24 hours.</p></div></div>
        <Badge variant="outline" className="border-amber-500/40">{clusters.length} flagged</Badge>
      </div>
      {clustersLoading ? <div className="h-16 animate-pulse rounded-lg bg-muted" /> : clusters.length === 0 ? <p className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">No suspicious account clusters found.</p> : <div className="space-y-3">{clusters.map((cluster) => { const expanded = openCluster === cluster.id; return <div key={cluster.id} className="rounded-lg border border-border/70 bg-background"><div className="flex flex-wrap items-center justify-between gap-3 p-4"><div><p className="text-sm font-semibold">{cluster.accountCount} accounts in one 24-hour window</p><p className="mt-1 text-xs text-muted-foreground">{t("ui.started", "Started")} <Timestamp value={cluster.firstCreatedAt} mode="datetime" /></p></div><div className="flex items-center gap-2"><Button variant="outline" size="sm" onClick={() => setOpenCluster(expanded ? null : cluster.id)}>{expanded ? <ChevronUp className="me-1.5 h-4 w-4" /> : <ChevronDown className="me-1.5 h-4 w-4" />}Review individually</Button><Button variant="destructive" size="sm" disabled={banningCluster === cluster.id || cluster.accounts.every((account: any) => account.isBanned)} onClick={() => void banAll(cluster)}><Ban className="me-1.5 h-4 w-4" />{banningCluster === cluster.id ? "Banning..." : "Ban all"}</Button></div></div>{expanded && <div className="border-t border-border/70 divide-y divide-border/60">{cluster.accounts.map((account: any) => <div key={account.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><button type="button" onClick={() => setInspectTarget({ kind: "user", id: account.id })} className="min-w-0 text-start hover:underline"><span className="block truncate text-sm font-medium">{account.displayName || account.username}</span><span className="block truncate text-xs text-muted-foreground">@{account.username} · Inspect</span></button><div className="flex items-center gap-2">{account.usedReferralCode && <Badge variant="outline" className="text-[10px]">Referral used</Badge>}<Badge variant={account.isBanned ? "destructive" : "secondary"} className="text-[10px]">{account.isBanned ? "Banned" : t("settings.activeStatus", "Active")}</Badge></div></div>)}</div>}</div>; })}</div>}
    </section>}
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-semibold sm:text-lg">Account directory</h2>
        <p className="text-xs text-muted-foreground">Search any account and inspect it inline — profile, posts, activity, trust and actions, without leaving Admin.</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm"><Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search username or email across accounts" className="ps-9" /></div>
        <div className="flex items-center gap-3">
          {currentUser.role === "super_admin" && (
            <Button variant="outline" size="sm" onClick={() => { setShowDeletedAccounts((value) => !value); setPage(1); }}>
              {showDeletedAccounts ? "Show active accounts" : "Deleted accounts"}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">{totalUsers.toLocaleString()} {showDeletedAccounts ? "deleted accounts" : "matching accounts"}</p>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
        <div className="hidden grid-cols-[minmax(0,1fr)_120px_100px_130px_minmax(0,300px)] gap-4 border-b border-border/70 bg-muted/30 px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground lg:grid"><span>User</span><span>{t("ui.trustScore", "Trust score")}</span><span>Role</span><span>{t("footer.status", "Status")}</span><span>{t("ui.actions", "Actions")}</span></div>
        {loading ? <div className="space-y-3 p-5">{[1, 2, 3, 4].map((row) => <div key={row} className="h-12 animate-pulse rounded bg-muted" />)}</div> : filtered.length === 0 ? <div className="p-12 text-center"><p className="text-sm font-medium">{t("mention.noUsers", "No users found")}</p><p className="mt-1 text-xs text-muted-foreground">Try a different search.</p></div> : <div className="divide-y divide-border/60">{filtered.map((u) => { const protectedAccount = u.id === currentUser.id || u.role === "super_admin" || (u.role === "admin" && currentUser.role !== "super_admin"); const userContent = <div className="flex min-w-0 items-center gap-3"><div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{u.displayName?.[0] ?? u.username?.[0] ?? "?"}</div><div className="min-w-0"><p className="truncate text-sm font-medium">{u.displayName || t("ui.unnamedUser", "Unnamed user")}{u.isOfficialAccount && <Badge variant="secondary" className="ms-2 text-[10px]">{t("post.official", "Official")}</Badge>}</p><p className="truncate text-xs text-muted-foreground">@{u.username} · {u.email}</p></div></div>; return <div key={u.id} className="grid gap-2 px-3 py-3 sm:px-5 lg:grid-cols-[minmax(0,1fr)_120px_100px_130px_minmax(0,300px)] lg:items-center lg:gap-4 lg:py-4"><button type="button" onClick={() => setInspectTarget({ kind: "user", id: u.id })} aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: u.displayName || u.username })} className="min-w-0 text-start hover:underline">{userContent}{u.isDeleted && <p className="mt-1 ps-12 text-[10px] text-muted-foreground">{t("ui.deleted", "Deleted")} <Timestamp value={u.deletedAt} mode="datetime" /></p>}</button><div><p className="text-sm font-semibold tabular-nums">{Math.round(Number(u.uti) || 0)} / 100</p><p className="text-[10px] text-muted-foreground">{adminLabel(u.creatorLevel, "New Voice")}</p></div><Badge variant="outline" className="w-fit text-[10px]">{adminLabel(u.role)}</Badge><div><Badge variant={u.isDeleted ? "outline" : u.isBanned ? "destructive" : "secondary"} className="w-fit text-[10px]">{u.isDeleted ? t("ui.deleted", "Deleted") : u.isBanned && u.bannedUntil ? "Temporarily restricted" : u.isBanned ? "Banned" : t("settings.activeStatus", "Active")}</Badge>{u.isBanned && u.bannedUntil && <p className="mt-1 text-[10px] text-muted-foreground">Until <Timestamp value={u.bannedUntil} mode="datetime" /></p>}</div><div className="flex flex-wrap gap-1"><Button variant="outline" size="sm" className="h-8" onClick={() => setInspectTarget({ kind: "user", id: u.id })}><Eye className="me-1 h-3.5 w-3.5" />Inspect</Button>{u.isDeleted && currentUser.role === "super_admin" ? <Button variant="outline" size="sm" className="h-8" disabled={revivingId === u.id} onClick={() => void reviveAccount(u)}><RotateCcw className="me-1 h-3.5 w-3.5" />{revivingId === u.id ? "Reviving..." : "Revive"}</Button> : canBan && !protectedAccount && <>{u.isBanned ? <Button variant="outline" size="sm" className="h-8" disabled={changingBanId === u.id} onClick={() => void unbanAccount(u)}><Ban className="me-1 h-3.5 w-3.5" />{changingBanId === u.id ? "Working…" : "Restore"}</Button> : <><Button variant="destructive" size="sm" className="h-8" disabled={changingBanId === u.id} onClick={() => { setBanReason(""); setBanningUser(u); }}><Ban className="me-1 h-3.5 w-3.5" />Ban indefinitely</Button><Button variant="outline" size="sm" className="h-8" onClick={() => { setRestrictionDays(7); setRestrictionReason(""); setRestrictingUser(u); }}>Restrict</Button></>}</>}{!u.isDeleted && !protectedAccount && <><Button variant="outline" size="sm" className="h-8" onClick={() => { setModerationReason(""); setModeratingUser({ user: u, kind: "warn" }); }}>{t("ui.warn", "Warn")}</Button><Button variant="outline" size="sm" className="h-8" onClick={() => { setModerationReason(""); setStrikeSeverity(3); setModeratingUser({ user: u, kind: "strike" }); }}>Strike</Button></>}
{currentUser.role === "super_admin" && !u.isDeleted && u.id !== currentUser.id && u.role !== "super_admin" && <Button variant="outline" size="sm" className="h-8" onClick={() => { setNextRole(u.role === "admin" || u.role === "moderator" ? u.role : "user"); setRoleUser(u); }}>Role</Button>}
{currentUser.role === "super_admin" && !u.isDeleted && <Button variant="outline" size="sm" className="h-8" onClick={() => setNoticeUser(u)}><Send className="me-1 h-3.5 w-3.5" />Notice</Button>}</div></div>; })}</div>}
      </div>
      <div className="flex items-center justify-end gap-2"><Button variant="outline" size="sm" disabled={page === 1 || loading} onClick={() => setPage((current) => current - 1)}><ChevronLeft className="me-1 h-4 w-4" />{t("common.previous", "Previous")}</Button><span className="text-xs text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {Math.max(1, Math.ceil(totalUsers / 25))}</span><Button variant="outline" size="sm" disabled={page * 25 >= totalUsers || loading} onClick={() => setPage((current) => current + 1)}>{t("common.next", "Next")}<ChevronRight className="ms-1 h-4 w-4" /></Button></div>
    </section>
    <Dialog open={!!banningUser} onOpenChange={(open) => { if (!open && !submittingBan) setBanningUser(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ban @{banningUser?.username} indefinitely?</DialogTitle>
          <DialogDescription>They are signed out immediately and cannot sign in again until an admin restores the account. They will see the reason below. Use Restrict instead for a timed ban.</DialogDescription>
        </DialogHeader>
        <label className="space-y-2 text-sm font-medium">
          Reason (shown to the user)
          <Textarea value={banReason} onChange={(event) => setBanReason(event.target.value)} minLength={10} maxLength={1000} rows={4} placeholder="Why is this account being banned?" />
        </label>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => setBanningUser(null)} disabled={submittingBan}>{t("common.cancel", "Cancel")}</Button>
          <Button size="sm" variant="destructive" onClick={() => void banAccount()} disabled={submittingBan || banReason.trim().length < 10}>
            {submittingBan ? "Banning…" : "Ban indefinitely"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!roleUser} onOpenChange={(open) => { if (!open && !changingRole) setRoleUser(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Change role for @{roleUser?.username}</DialogTitle>
          <DialogDescription>Current role: {adminLabel(roleUser?.role)}. Super admin cannot be assigned here. Changing role signs out their sessions and is audit-logged.</DialogDescription>
        </DialogHeader>
        <label className="space-y-2 text-sm font-medium">
          New role
          <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={nextRole} onChange={(event) => setNextRole(event.target.value as typeof nextRole)}>
            <option value="user">User — no staff access</option>
            <option value="moderator">Moderator — reports, warn/strike, reach limits</option>
            <option value="admin">Admin — bans, content, money, support, settings</option>
          </select>
        </label>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => setRoleUser(null)} disabled={changingRole}>{t("common.cancel", "Cancel")}</Button>
          <Button size="sm" onClick={() => void changeRole()} disabled={changingRole || nextRole === roleUser?.role}>
            {changingRole ? "Changing…" : "Change role"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!moderatingUser} onOpenChange={(open) => { if (!open && !submittingModeration) setModeratingUser(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{moderatingUser?.kind === "warn" ? t("ui.warn", "Warn") : "Issue strike to"} @{moderatingUser?.user?.username}</DialogTitle>
          <DialogDescription>{moderatingUser?.kind === "warn"
            ? "The user is notified and a severity 1 strike is recorded on their moderation history."
            : "A strike is recorded on their moderation history and counts toward trust and repeat-offence decisions. The user can appeal it."}</DialogDescription>
        </DialogHeader>
        <label className="space-y-2 text-sm font-medium">
          {t("strikes.reason", "Reason")}
          <Textarea value={moderationReason} onChange={(event) => setModerationReason(event.target.value)} minLength={5} maxLength={1000} rows={4} placeholder="What rule was broken?" />
        </label>
        {moderatingUser?.kind === "strike" && (
          <label className="space-y-2 text-sm font-medium">
            Severity (1–10)
            <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={strikeSeverity} onChange={(event) => setStrikeSeverity(Number(event.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((value) => <option key={value} value={value}>{value}{value === 1 ? " — minor" : value === 10 ? " — most serious" : ""}</option>)}
            </select>
          </label>
        )}
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => setModeratingUser(null)} disabled={submittingModeration}>{t("common.cancel", "Cancel")}</Button>
          <Button size="sm" variant={moderatingUser?.kind === "strike" ? "destructive" : "default"} onClick={() => void submitModeration()} disabled={submittingModeration || moderationReason.trim().length < 5}>
            {submittingModeration ? "Working…" : moderatingUser?.kind === "warn" ? "Issue warning" : "Issue strike"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {currentUser.role === "super_admin" && <Dialog open={!!noticeUser} onOpenChange={(open) => { if (!open) { setNoticeUser(null); setNotice(""); } }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Send official notice</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">This will notify {noticeUser?.displayName || noticeUser?.username} in QuillHive and by email.</p>
        <Textarea value={notice} onChange={(event) => setNotice(event.target.value)} placeholder="Write your message..." maxLength={5000} rows={5} />
        <DialogFooter><Button size="sm" variant="outline" onClick={() => setNoticeUser(null)}>{t("common.cancel", "Cancel")}</Button><Button size="sm" onClick={() => void sendNotice()} disabled={sending || !notice.trim()}><Send className="me-2 h-4 w-4" />{sending ? t("legal.contact.sending", "Sending...") : "Send"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
    <Dialog open={!!restrictingUser} onOpenChange={(open) => { if (!open && !submittingRestriction) setRestrictingUser(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Temporarily restrict account</DialogTitle>
          <DialogDescription>
            @{restrictingUser?.username} will be signed out and unable to sign in until the restriction expires. They will see the reason and expiry when they try to sign in.
          </DialogDescription>
        </DialogHeader>
        <label className="space-y-2 text-sm font-medium">
          {t("ui.duration", "Duration")}
          <select
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            value={restrictionDays}
            onChange={(event) => setRestrictionDays(Number(event.target.value) as 1 | 7 | 30)}
          >
            <option value={1}>{t("ui.1Day", "1 day")}</option>
            <option value={7}>{t("ui.7Days", "7 days")}</option>
            <option value={30}>{t("ui.30Days", "30 days")}</option>
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium">
          Reason (shown to the user)
          <Textarea value={restrictionReason} onChange={(event) => setRestrictionReason(event.target.value)} minLength={10} maxLength={1000} rows={4} />
        </label>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => setRestrictingUser(null)} disabled={submittingRestriction}>{t("common.cancel", "Cancel")}</Button>
          <Button size="sm" variant="destructive" onClick={() => void temporarilyRestrictUser()} disabled={submittingRestriction || restrictionReason.trim().length < 10}>
            {submittingRestriction ? "Applying…" : "Apply restriction"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <AdminInspectDrawer
      target={inspectTarget}
      onClose={() => setInspectTarget(null)}
      onChanged={() => setRefreshKey((value) => value + 1)}
      token={token}
      toast={toast}
      currentUser={currentUser}
    />
  </>;
}