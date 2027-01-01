import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

const CREATOR_LEVELS: Record<string, string> = {
  new_voice: "New voice",
  rising: "Rising creator",
  established: "Established creator",
  featured: "Featured creator",
  luminary: "Luminary",
};

export default function AdminTrust({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const canManageModeration = currentUser.role === "admin" || currentUser.role === "super_admin";
  const fetchAdmin = useAdminFetch(token);
  const [insights, setInsights] = useState<any>(null);
  const [scores, setScores] = useState<any[]>([]);
  const [totalAccounts, setTotalAccounts] = useState(0);
  const [accountsPage, setAccountsPage] = useState(1);
  const [moderation, setModeration] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    void Promise.all([
      fetchAdmin("/api/admin/insights"),
      fetchAdmin(`/api/admin/trust/accounts?page=${accountsPage}&limit=100`),
      fetchAdmin("/api/admin/trust/moderation"),
    ]).then(([nextInsights, accountResponse, moderationResponse]) => {
      setInsights(nextInsights);
      setScores(Array.isArray(accountResponse?.rows) ? accountResponse.rows : []);
      setTotalAccounts(Number(accountResponse?.total) || 0);
      setModeration(moderationResponse);
    }).catch((err) => {
      setLoadError(err instanceof Error ? err.message : "Could not load trust and moderation data.");
      toast({ title: "Could not load trust data", description: err.message, variant: "destructive" });
    }).finally(() => setLoading(false));
  }, [fetchAdmin, toast, accountsPage, loadAttempt]);

  const accountsById = new Map(scores.map((account) => [account.userId, account]));
  const suspiciousUsers = Array.isArray(insights?.suspiciousUsers) ? insights.suspiciousUsers : [];
  const reportedPosts = Array.isArray(insights?.mostReportedPosts) ? insights.mostReportedPosts : [];
  const trendingTopics = Array.isArray(insights?.trendingTopics) ? insights.trendingTopics : [];

  const reviewStrikeAppeal = async (strikeId: number, status: "upheld" | "overturned") => {
    const note = window.prompt("Enter a review note (at least 5 characters):")?.trim();
    if (!note || note.length < 5) return;
    try {
      await fetchAdmin(`/api/admin/trust/strikes/${strikeId}/appeal`, {
        method: "PATCH",
        body: JSON.stringify({ status, note }),
      });
      toast({ title: "Appeal reviewed" });
      setLoadAttempt((attempt) => attempt + 1);
    } catch (error) {
      toast({ title: "Could not review appeal", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  const reviewReport = async (reportId: number, action: "resolve" | "dismiss") => {
    if (!window.confirm(action === "resolve"
      ? `Resolve report #${reportId}? It leaves the pending queue as actioned; the reported content itself is not changed by resolving.`
      : `Dismiss report #${reportId}? It leaves the pending queue with no action taken.`)) return;
    try {
      await fetchAdmin(`/api/admin/reports/${reportId}/${action}`, { method: "PATCH", body: JSON.stringify({}) });
      toast({ title: action === "resolve" ? "Report resolved" : "Report dismissed" });
      setLoadAttempt((attempt) => attempt + 1);
    } catch (error) {
      toast({ title: `Could not ${action} report`, description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  const resolveTrustCorrection = async (userId: number) => {
    const note = window.prompt("Enter a correction review note (at least 5 characters):")?.trim();
    if (!note || note.length < 5) return;
    try {
      await fetchAdmin(`/api/admin/trust/users/${userId}/dispute`, {
        method: "PATCH",
        body: JSON.stringify({ isDisputed: false, disputeReason: note }),
      });
      toast({ title: "Trust correction request resolved" });
      setLoadAttempt((attempt) => attempt + 1);
    } catch (error) {
      toast({ title: "Could not resolve correction request", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <header>
        <h2 className="text-base font-semibold">Trust and moderation overview</h2>
        <p className="mt-1 text-sm text-muted-foreground">Trust scores summarize recorded creator activity. Low scores are review signals, not automatic moderation decisions.</p>
        <Button type="button" size="sm" variant="outline" className="mt-3" disabled={loading} onClick={() => setLoadAttempt(attempt => attempt + 1)}>Refresh trust and moderation</Button>
      </header>
      {loading && <p className="text-sm text-muted-foreground" role="status">Loading trust and moderation data…</p>}
      {loadError && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">Some trust and moderation data could not be loaded: {loadError}</div>}

      <div className="grid grid-cols-2 gap-2 sm:gap-4">
        <Metric label="Accounts below 30 trust" value={insights?.suspiciousCount} detail="May need a closer look" />
        <Metric label="Accounts below 20 trust" value={insights?.trustAnomalies} detail="Very low trust scores" />
      </div>

      <section className="space-y-4">
        <SectionHeading title="Moderation activity" description="Plain-language review context from reports, strikes, bans, spam patterns, and trust events. Direct messages are not included." />
        <div className="grid gap-5 xl:grid-cols-2">
          <ModerationList title={t("ui.pendingReports", "Pending reports")} empty="No reports are waiting for review." rows={moderation?.reports} render={(row: any) => {
            return <><p className="text-sm font-medium">{row.reason || t("post.reportSubmitted", "Report submitted")} <span className="font-normal text-muted-foreground">· {adminLabel(row.category, "Other")}</span></p><p className="mt-1 text-xs text-muted-foreground">Reported {adminLabel(row.targetType).toLowerCase()} {row.target?.title ? `“${row.target.title}”` : `#${row.targetId}`} · {adminLabel(row.priority)} {t("ui.priority_b98829", "priority")}{row.reporter?.username ? ` · by @${row.reporter.username}` : ""}</p>{row.target?.excerpt && <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-muted/30 p-2 text-xs text-muted-foreground">{row.target.excerpt}</p>}{row.targetType === "comment" && row.target?.content && <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-muted/30 p-2 text-xs text-muted-foreground">{row.target.content}</p>}{row.targetType === "message" && <p className="mt-1 rounded-md bg-muted/30 p-2 text-xs text-muted-foreground">Message from {row.target?.sender?.username ? `@${row.target.sender.username}` : "a user"} — private-message content is never shown in Admin; act on the report reason and sender record.</p>}{(row.targetType === "post" || row.targetType === "user") && <button type="button" className="mt-1 block text-xs font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: row.targetType, id: row.targetId })}>Inspect {adminLabel(row.targetType).toLowerCase()}</button>}<div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={() => void reviewReport(row.id, "resolve")}>{t("ui.resolve", "Resolve")}</Button><Button size="sm" variant="ghost" onClick={() => void reviewReport(row.id, "dismiss")}>{t("common.dismiss", "Dismiss")}</Button></div></>;
          }} />
          <ModerationList title="Open spam & scam flags" empty="No heuristic flags are waiting for review." rows={moderation?.spamFlags} render={(row: any) => <><p className="text-sm font-medium">{row.reason}</p><p className="mt-1 text-xs text-muted-foreground">{adminLabel(row.ruleKey)} · {row.user?.displayName || `Account #${row.userId}`}</p>{row.userId && <button type="button" className="mt-1 block text-xs font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.userId })}>{t("ui.inspectAccount", "Inspect account")}</button>}</>} />
          <ModerationList title="Recent strikes" empty="No moderation strikes have been issued." rows={moderation?.strikes} render={(row: any) => <><p className="text-sm font-medium">{row.reason}</p><p className="mt-1 text-xs text-muted-foreground">{row.user?.displayName || `Account #${row.userId}`} · severity {row.severity}/10 · issued <Timestamp value={row.createdAt} mode="datetime" /></p>{row.appealText && <div className="mt-2 rounded-md bg-muted/40 p-2 text-xs"><p className="font-medium">Appeal · {adminLabel(row.appealStatus)}</p><p className="mt-1 whitespace-pre-wrap">{row.appealText}</p>{row.appealStatus === "pending" && canManageModeration && <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={() => void reviewStrikeAppeal(row.id, "upheld")}>Uphold</Button><Button size="sm" onClick={() => void reviewStrikeAppeal(row.id, "overturned")}>Overturn</Button></div>}</div>}{row.userId && <button type="button" className="mt-1 block text-xs font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.userId })}>{t("ui.inspectAccount", "Inspect account")}</button>}</>} />
          <ModerationList title="Banned accounts" empty="No currently banned accounts." rows={moderation?.bannedUsers} render={(row: any) => <><p className="text-sm font-medium">{row.displayName || `Account #${row.id}`} <span className="font-normal text-muted-foreground">@{row.username}</span></p><p className="mt-1 text-xs text-muted-foreground">Banned <Timestamp value={row.bannedAt} mode="datetime" /></p><button type="button" className="mt-1 block text-xs font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.id })}>{t("ui.inspectAccount", "Inspect account")}</button></>} />
          <ModerationList title="Trust signals" empty="No recent behavior or trust signals." rows={moderation?.trustSignals} render={(row: any) => <><p className="text-sm font-medium">{adminLabel(row.label)}</p><p className="mt-1 text-xs text-muted-foreground">{row.user?.displayName || `Account #${row.userId}`} · {row.detail} · <Timestamp value={row.createdAt} mode="datetime" /></p>{row.userId && <button type="button" className="mt-1 block text-xs font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.userId })}>{t("ui.inspectAccount", "Inspect account")}</button>}</>} />
        </div>
      </section>

      <div className="grid gap-6 xl:grid-cols-2">
        <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
          <SectionHeading title="Accounts to review" description="Lowest trust scores, shown as review signals." />
          <div className="mt-4 divide-y divide-border/60">
            {suspiciousUsers.filter((user: any) => {
              const account = accountsById.get(user.id);
              return account?.role !== "super_admin" && !account?.isOfficialAccount;
            }).length === 0 ? <EmptyState>There are no accounts in this review range.</EmptyState> : suspiciousUsers.filter((user: any) => {
              const account = accountsById.get(user.id);
              return account?.role !== "super_admin" && !account?.isOfficialAccount;
            }).map((user: any) => (
              <div key={user.id} className="flex items-center justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{user.displayName || `Account #${user.id}`}</p>
                  {user.username && <p className="text-xs text-muted-foreground">@{user.username}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-sm font-semibold tabular-nums">{Math.round(accountsById.get(user.id)?.uti ?? user.uti ?? 0)} / 100</span>
                  <button type="button" onClick={() => setInspectTarget({ kind: "user", id: user.id })} className="text-xs font-medium text-primary hover:underline">Inspect</button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
          <SectionHeading title="Posts with pending reports" description="Posts with the most reports still awaiting review." />
          <div className="mt-4 divide-y divide-border/60">
            {reportedPosts.length === 0 ? <EmptyState>No posts have pending reports.</EmptyState> : reportedPosts.map((post: any) => (
              <div key={post.postId} className="flex items-center justify-between gap-4 py-3">
                <span className="text-sm font-medium">{t("ui.post_8ae5f2", "Post #")}{post.postId}</span>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">{post.reportCount} {t("dashboard.pending", "pending")} {post.reportCount === 1 ? "report" : t("admin.reports", "reports")}</span>
                  <button type="button" onClick={() => setInspectTarget({ kind: "post", id: post.postId })} className="text-xs font-medium text-primary hover:underline">{t("ui.inspectPost", "Inspect post")}</button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4 xl:col-span-2">
          <SectionHeading title="Trust score breakdown" description={`All ${totalAccounts.toLocaleString()} accounts, including new users without an activity record. Trust score is earned from existing grading rules; official and super admin accounts are displayed at the platform trust maximum.`} />
          <div className="mt-4 overflow-x-auto rounded-lg border border-border/60">
            <table className="w-full min-w-[760px] text-start text-xs">
              <thead className="bg-muted/30 text-muted-foreground"><tr>
                <th className="px-3 py-2">{t("settings.account", "Account")}</th><th className="px-3 py-2">{t("ui.trustScore", "Trust score")}</th><th className="px-3 py-2">Creator level</th>
                <th className="px-3 py-2">{t("trust.componentContentValue", "Content value")}</th><th className="px-3 py-2">{t("trust.componentConsistency", "Consistency")}</th><th className="px-3 py-2">{t("trust.componentCommunity", "Community trust")}</th><th className="px-3 py-2">{t("trust.componentImpact", "Content impact")}</th>
                <th className="px-3 py-2">Correction</th>
              </tr></thead>
              <tbody className="divide-y divide-border/60">
                {scores.map((score) => {
                  const platformTrusted = score.role === "super_admin" || score.isOfficialAccount;
                  const creatorLevel = platformTrusted ? "luminary" : score.creatorLevel ?? "new_voice";
                  return <tr key={score.userId}>
                    <td className="px-3 py-2"><button type="button" onClick={() => setInspectTarget({ kind: "user", id: score.userId })} className="font-medium text-primary hover:underline">{score.displayName || (score.username ? `@${score.username}` : `Account #${score.userId}`)}</button>{platformTrusted && <Badge variant="secondary" className="ms-2 text-[10px]">{score.role === "super_admin" ? "Super admin" : t("post.official", "Official")}</Badge>}</td>
                    <td className="px-3 py-2 font-semibold tabular-nums">{Math.round(score.uti ?? 0)} / 100</td>
                    <td className="px-3 py-2">{CREATOR_LEVELS[creatorLevel] || "New voice"}</td>
                    <td className="px-3 py-2 tabular-nums">{Math.round(score.cvs ?? 0)}</td>
                    <td className="px-3 py-2 tabular-nums">{Math.round(score.bcs ?? 0)}</td>
                    <td className="px-3 py-2 tabular-nums">{Math.round(score.cts ?? 0)}</td>
                    <td className="px-3 py-2 tabular-nums">{Math.round(score.avgCis ?? 0)}</td>
                    <td className="px-3 py-2">{score.isDisputed ? <div><p className="max-w-48 text-[10px] text-muted-foreground">{score.disputeReason || "Correction requested"}</p>{canManageModeration && <Button type="button" size="sm" variant="outline" className="mt-1 h-7" onClick={() => void resolveTrustCorrection(score.userId)}>{t("ui.resolve", "Resolve")}</Button>}</div> : "—"}</td>
                  </tr>;
                })}
                {scores.length === 0 && <tr><td colSpan={8}><EmptyState>No trust scores are available.</EmptyState></td></tr>}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2"><span className="text-xs text-muted-foreground">{t("ui.page", "Page")} {accountsPage} · {scores.length} accounts shown</span><Button type="button" size="sm" variant="outline" disabled={accountsPage <= 1} onClick={() => setAccountsPage(page => page - 1)}>{t("common.previous", "Previous")}</Button><Button type="button" size="sm" variant="outline" disabled={accountsPage * 100 >= totalAccounts} onClick={() => setAccountsPage(page => page + 1)}>{t("common.next", "Next")}</Button></div>
        </section>

        <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4 xl:col-span-2">
          <SectionHeading title={t("ui.trendingTopics", "Trending topics")} description="Topics with the most published posts." />
          {trendingTopics.length === 0 ? <EmptyState>No topic activity is available.</EmptyState> : (
            <div className="mt-4 flex flex-wrap gap-2">
              {trendingTopics.map((topic: any) => <span key={topic.slug} className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-sm">{topic.name}<span className="ms-2 text-xs text-muted-foreground">{topic.postCount ?? 0} {t("home.posts", "posts")}</span></span>)}
            </div>
          )}
        </section>
      </div>
      <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} onChanged={() => setLoadAttempt((attempt) => attempt + 1)} token={token} toast={toast} currentUser={currentUser} />
    </div>
  );
}

function Metric({ label, value, detail }: { label: string; value?: number; detail: string }) {
  return <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4"><p className="text-xs font-medium text-muted-foreground">{label}</p><p className="mt-2 text-lg font-semibold sm:text-2xl tabular-nums">{value == null ? "--" : value.toLocaleString()}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></div>;
}

function SectionHeading({ title, description }: { title: string; description: string }) {
  return <div><h3 className="text-sm font-semibold">{title}</h3><p className="mt-1 text-xs text-muted-foreground">{description}</p></div>;
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

function ModerationList({ title, empty, rows, render }: {
  title: string;
  empty: string;
  rows?: any[];
  render: (row: any) => React.ReactNode;
}) {
  const items = Array.isArray(rows) ? rows : [];
  return <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
    <h3 className="text-sm font-semibold">{title} <Badge variant="outline" className="ms-1">{items.length}</Badge></h3>
    {items.length === 0 ? <EmptyState>{empty}</EmptyState> : <div className="mt-3 divide-y divide-border/60">
      {items.map((row) => <article key={row.id} className="py-3 first:pt-0 last:pb-0">{render(row)}</article>)}
    </div>}
  </section>;
}