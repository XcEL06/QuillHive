import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Eye, LockKeyhole, Search, Shield, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

type Row = Record<string, any>;

export default function AdminMaster({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [overview, setOverview] = useState<Row | null>(null);
  const [kind, setKind] = useState<"users" | "groups">("users");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Row[]>([]);
  const [selection, setSelection] = useState<{ kind: "user" | "group"; id: number } | null>(null);
  const [detail, setDetail] = useState<Row | null>(null);
  const [conversations, setConversations] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);

  useEffect(() => {
    void Promise.all([fetchAdmin("/api/admin/master/overview"), fetchAdmin("/api/admin/master/conversations")])
      .then(([summary, dmMetadata]) => {
        setOverview(summary);
        setConversations(Array.isArray(dmMetadata.conversations) ? dmMetadata.conversations : []);
      })
      .catch((error) => toast({ title: t("admin.couldNotLoadMasterDashboard", "Could not load master dashboard"), description: error.message, variant: "destructive" }));
  }, [fetchAdmin, toast]);

  const search = async () => {
    const term = query.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    setLoading(true);
    try {
      const data = await fetchAdmin(`/api/admin/master/${kind}?q=${encodeURIComponent(term)}`);
      setResults(Array.isArray(data[kind]) ? data[kind] : []);
    } catch (error) {
      toast({ title: t("admin.searchFailed", "Search failed"), description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const openDetail = async (next: { kind: "user" | "group"; id: number }) => {
    setSelection(next);
    setDetail(null);
    try {
      setDetail(await fetchAdmin(`/api/admin/master/${next.kind === "user" ? "users" : "groups"}/${next.id}`));
    } catch (error) {
      setSelection(null);
      toast({ title: t("admin.couldNotOpenRecord", "Could not open record"), description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    }
  };

  return <div className="space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><Shield className="h-5 w-5 text-primary" /><h2 className="text-base font-semibold sm:text-lg">{t("admin.masterDashboard", "Master dashboard")}</h2><Badge variant="outline">{t("admin.superAdminOnly", "QuillHive team only")}</Badge></div><p className="mt-1 text-sm text-muted-foreground">{t("admin.unrestrictedProfileAndGroupInspectionDirect", "Unrestricted profile and group inspection. Direct-message bodies are never retrieved or shown. Every sensitive read here (search, user/group detail, conversations) is audit-logged.")}</p></div></header>
    <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      <Metric label={t("admin.accounts", "Accounts")} value={overview?.users?.total} icon={<Users className="h-4 w-4" />} />
      <Metric label={t("admin.bannedAccounts", "Banned accounts")} value={overview?.users?.banned} />
      <Metric label={t("nav.groups", "Groups")} value={overview?.groups?.total} detail={`${overview?.groups?.private ?? 0} private`} />
      <Metric label={t("admin.postsSparks", "Posts & Sparks")} value={overview?.content?.total} detail={`${overview?.content?.sparks ?? 0} Sparks`} />
    </div>
    <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h3 className="font-semibold">{t("admin.inspectAnyAccountOrGroup", "Inspect any account or group")}</h3><p className="mt-1 text-xs text-muted-foreground">{t("admin.privacySettingsMembershipPublicationStateAnd", "Privacy settings, membership, publication state, and visibility are bypassed on these server-authorized queries.")}</p></div><div className="flex gap-2">
        <Button size="sm" variant={kind === "users" ? "default" : "outline"} onClick={() => { setKind("users"); setResults([]); setSelection(null); setDetail(null); }}>{t("admin.profiles", "Profiles")}</Button>
        <Button size="sm" variant={kind === "groups" ? "default" : "outline"} onClick={() => { setKind("groups"); setResults([]); setSelection(null); setDetail(null); }}>{t("nav.groups", "Groups")}</Button>
      </div></div>
      <form className="mt-4 flex gap-2" onSubmit={(event) => { event.preventDefault(); void search(); }}><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={kind === "users" ? "Username, display name, or email" : "Group name or slug"} /><Button size="sm" type="submit" disabled={loading}><Search className="me-2 h-4 w-4" />{t("common.search", "Search")}</Button></form>
      {results.length > 0 && <div className="mt-4 grid gap-2 md:grid-cols-2">{results.map((row) => <button key={row.id} onClick={() => void openDetail({ kind: kind === "users" ? "user" : "group", id: row.id })} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3 text-start hover:bg-muted/30"><span className="min-w-0"><span className="block truncate text-sm font-medium">{row.displayName ?? row.name ?? row.username}</span><span className="block truncate text-xs text-muted-foreground">{kind === "users" ? `@${row.username} · ${row.email} · ${adminLabel(row.profileVisibility)}` : `${row.slug} · ${adminLabel(row.privacy)} · ${adminLabel(row.type)}`}</span></span><Eye className="h-4 w-4 shrink-0 text-primary" /></button>)}</div>}
      {loading && <p className="py-4 text-sm text-muted-foreground">{t("ui.searching", "Searching…")}</p>}
      {!loading && query.trim().length >= 2 && results.length === 0 && <p className="py-4 text-sm text-muted-foreground">{t("admin.noMatchingRecords", "No matching records.")}</p>}
    </section>
    {selection && detail && <InspectionDetail kind={selection.kind} data={detail} onInspectPost={(id) => setInspectTarget({ kind: "post", id })} onInspectUser={(id) => setInspectTarget({ kind: "user", id })} />}
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
    <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
      <div className="flex items-start gap-3"><span className="rounded-lg bg-primary/10 p-2 text-primary"><LockKeyhole className="h-4 w-4" /></span><div><h3 className="font-semibold">{t("admin.directMessageMetadataOnly", "Direct-message metadata only")}</h3><p className="mt-1 text-xs text-muted-foreground">{t("admin.theAPISelectsConversationIDsParticipants", "The API selects conversation IDs, participants, counts, and activity timestamps only. It never queries message content.")}</p></div></div>
      <div className="mt-4 divide-y divide-border/60">{conversations.length === 0 ? <p className="py-4 text-sm text-muted-foreground">{t("admin.noConversationsFound", "No conversations found.")}</p> : conversations.map((conversation) => <div key={conversation.id} className="grid gap-1 py-3 sm:grid-cols-[1fr_auto_auto] sm:items-center"><p className="text-sm font-medium">{conversation.isGroup ? conversation.groupName || t("admin.groupConversation", "Group conversation #{{v1}}", { v1: conversation.id }) : t("admin.conversation", "Conversation #{{v1}}", { v1: conversation.id })}</p><p className="text-xs text-muted-foreground">{conversation.participants.length ? conversation.participants.map((participant: Row, index: number) => <span key={participant.userId ?? index}>{index > 0 ? ", " : ""}{participant.userId ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: participant.userId })}>{participant.displayName || `@${participant.username}`}</button> : participant.displayName || `@${participant.username}`}</span>) : t("admin.noParticipants", "No participants")}</p><p className="text-xs tabular-nums text-muted-foreground">{Number(conversation.messageCount).toLocaleString()}  {t("admin.messages", "messages ·")} <Timestamp value={conversation.lastActivity} mode="datetime" /></p></div>)}</div>
    </section>
  </div>;
}

function Metric({ label, value, detail, icon }: { label: string; value?: number; detail?: string; icon?: React.ReactNode }) {
  return <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4"><div className="flex items-center justify-between text-xs text-muted-foreground"><span>{label}</span>{icon}</div><p className="mt-2 text-lg font-semibold sm:text-2xl tabular-nums">{value == null ? "-" : Number(value).toLocaleString()}</p>{detail && <p className="mt-1 text-xs text-muted-foreground">{detail}</p>}</div>;
}

function InspectionDetail({ kind, data, onInspectPost, onInspectUser }: { kind: "user" | "group"; data: Row; onInspectPost: (id: number) => void; onInspectUser: (id: number) => void }) {
  const t = useT();
  if (kind === "user") {
    const trustScore = data.trustScore ?? {};
    const isPlatformTrusted = data.user.role === "super_admin" || data.user.isOfficialAccount;
    const level = isPlatformTrusted ? "Luminary" : adminLabel(trustScore.creatorLevel, "New Voice");
    return <section className="space-y-4 min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
      <div>
        <h3 className="text-lg font-semibold">{t("admin.fullProfile", "Full profile:")} {data.user.displayName} <span className="font-normal text-muted-foreground">@{data.user.username}</span></h3>
        <p className="text-xs text-muted-foreground">{t("admin.includesPrivateProfileFieldsAndRestricted", "Includes private profile fields and restricted, unpublished, Spark, and group posts (up to 100 latest). Credentials and authentication secrets are excluded.")}</p>
      </div>
      <DataGrid value={data.user} />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label={t("ui.trustScore", "Trust score")} value={Math.round(isPlatformTrusted ? 100 : Number(trustScore.uti) || 0)} detail={`/ 100 · ${level}`} />
        <Metric label={t("profile.followers", "Followers")} value={data.activity.followers} />
        <Metric label={t("common.following", "Following")} value={data.activity.following} />
        <Metric label={t("dashboard.comments", "Comments")} value={data.activity.comments} />
      </div>
      {data.creatorProfile && <Listing title={t("admin.creatorProfile", "Creator profile")} rows={[data.creatorProfile]} />}
      <section className="rounded-lg border border-border/70 p-3">
        <h4 className="text-sm font-semibold">{t("admin.postsAndSparks", "Posts and Sparks (")}{data.posts.length})</h4>
        {data.posts.length === 0 ? <p className="py-4 text-xs text-muted-foreground">{t("admin.noPostsOrSparksFound", "No posts or Sparks found.")}</p> : <div className="mt-2 divide-y divide-border/60">
          {data.posts.map((post: Row) => <div key={post.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0"><span className="block truncate text-sm font-medium">{post.title || `${post.type || "Post"} #${post.id}`}</span><span className="text-xs text-muted-foreground">{post.isPublished ? t("library.publishedOn", "Published") : t("write.draft", "Draft")} · {adminLabel(post.type)} · <Timestamp value={post.createdAt} mode="datetime" /></span></span>
            <button type="button" onClick={() => onInspectPost(post.id)} className="shrink-0 text-xs font-medium text-primary hover:underline">{t("ui.inspectPost", "Inspect post")}</button>
          </div>)}
        </div>}
      </section>
      <Listing title={t("admin.boostHistory", "Boost history ({{v1}})", { v1: data.boosts.length })} rows={data.boosts} bodyKey="adminNote" />
      <Listing title={t("admin.workHistory", "Work history ({{v1}})", { v1: data.workHistory.length })} rows={data.workHistory} />
      <Listing title={t("admin.education", "Education ({{v1}})", { v1: data.education.length })} rows={data.education} />
    </section>;
  }
  return <section className="space-y-4 min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4"><div><h3 className="text-lg font-semibold">{t("admin.fullGroup", "Full group:")} {data.group.name}</h3><p className="text-xs text-muted-foreground">{t("admin.privateSettingsPostsUpTo100", "Private settings, posts (up to 100 latest), and member roster (up to 300 latest) are included, along with moderation and join-request metadata.")}</p></div><DataGrid value={data.group} /><Metric label={t("ui.members", "Members")} value={data.memberCount} /><Listing title={t("admin.groupPosts", "Group posts ({{v1}})", { v1: data.posts.length })} rows={data.posts} bodyKey="content" onInspectPost={onInspectPost} onInspectUser={onInspectUser} /><Listing title={t("admin.postDetails", "Post details ({{v1}})", { v1: data.postDetails.length })} rows={data.postDetails} /><Listing title={t("admin.members", "Members ({{v1}})", { v1: data.members.length })} rows={data.members} onInspectUser={onInspectUser} /><Listing title={t("admin.joinRequests", "Join requests ({{v1}})", { v1: data.joinRequests.length })} rows={data.joinRequests} onInspectUser={onInspectUser} /><Listing title={t("admin.groupBans", "Group bans ({{v1}})", { v1: data.bans.length })} rows={data.bans} onInspectUser={onInspectUser} /><Listing title={t("admin.inviteMetadata", "Invite metadata ({{v1}})", { v1: data.invites.length })} rows={data.invites} /><Listing title={t("admin.recentActivity", "Recent activity ({{v1}})", { v1: data.activity.length })} rows={data.activity} /></section>;
}

function fieldLabel(key: string): string {
  const spaced = key.replace(/([A-Z])/g, " $1").replace(/_/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function fieldValue(field: unknown): string {
  if (field === null || field === undefined || field === "") return "-";
  if (typeof field === "boolean") return field ? "Yes" : "No";
  if (typeof field === "number") return field.toLocaleString();
  if (typeof field === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(field)) {
      const date = new Date(field);
      if (!Number.isNaN(date.getTime())) return date.toLocaleString();
    }
    // Enum-like values (super_admin, pending_payment…) get proper names.
    if (/^[a-z]+(_[a-z]+)+$/.test(field)) return adminLabel(field);
    return field;
  }
  if (Array.isArray(field)) return field.length ? field.map((item) => fieldValue(item)).join(", ") : "-";
  return Object.entries(field as Row).map(([key, value]) => `${fieldLabel(key)}: ${fieldValue(value)}`).join(" · ") || "-";
}

function DataGrid({ value }: { value: Row }) {
  return (
    <dl className="grid gap-2 rounded-lg bg-muted/20 p-3 sm:grid-cols-2 lg:grid-cols-3">
      {Object.entries(value).map(([key, field]) => (
        <div key={key} className="min-w-0">
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{fieldLabel(key)}</dt>
          <dd className="break-words text-xs">{fieldValue(field)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Listing({ title, rows, bodyKey, onInspectPost, onInspectUser }: { title: string; rows: Row[]; bodyKey?: string; onInspectPost?: (id: number) => void; onInspectUser?: (id: number) => void }) {
  const t = useT();
  return (
    <details className="rounded-lg border border-border/70 p-3">
      <summary className="cursor-pointer text-sm font-semibold">{title}</summary>
      <div className="mt-3 max-h-[32rem] space-y-2 overflow-y-auto">
        {rows.map((row, index) => (
          <details key={row.id ?? index} className="rounded-md bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs font-medium">
              {row.title ?? row.displayName ?? row.username ?? t("admin.record", "Record {{v1}}", { v1: row.id ?? index + 1 })}
              {row.createdAt ? <> · <Timestamp value={row.createdAt} mode="datetime" /></> : null}
            </summary>
            <div className="mt-2 space-y-2">
              {(onInspectPost && row.id && row.title !== undefined) || (onInspectUser && (row.userId || row.authorId)) ? (
                <span className="flex flex-wrap gap-3 text-xs">
                  {onInspectPost && row.id && row.title !== undefined && <button type="button" className="font-medium text-primary hover:underline" onClick={() => onInspectPost(row.id)}>{t("ui.inspectPost", "Inspect post")}</button>}
                  {onInspectUser && (row.authorId || row.userId) && <button type="button" className="font-medium text-primary hover:underline" onClick={() => onInspectUser(row.authorId || row.userId)}>{t("admin.inspect", "Inspect")} {row.authorId ? "author" : "account"}</button>}
                </span>
              ) : null}
              {bodyKey && row[bodyKey] ? <p className="whitespace-pre-wrap break-words text-xs">{String(row[bodyKey])}</p> : null}
              <DataGrid value={Object.fromEntries(Object.entries(row).filter(([key]) => key !== bodyKey))} />
            </div>
          </details>
        ))}
        {rows.length === 0 && <p className="text-xs text-muted-foreground">{t("admin.noRecords", "No records.")}</p>}
      </div>
    </details>
  );
}
