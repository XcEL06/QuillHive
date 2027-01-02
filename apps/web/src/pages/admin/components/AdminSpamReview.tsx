import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { AlertTriangle, Ban, Check, RefreshCw, ShieldAlert, UserRound, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { AdminOverviewStats } from "./AdminOverviewStats";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

interface ReviewFlag {
  id: number;
  userId: number;
  ruleKey: string;
  reason: string;
  evidence: Record<string, unknown>;
  createdAt: string;
  username: string;
  displayName: string;
  isBanned: boolean;
  accountCreatedAt: string;
}

const ACTIONS = [
  ["dismiss", "common.dismiss", "Dismiss", Check],
  ["warn", "ui.warn", "Warn", AlertTriangle],
  ["strike", "admin.issueStrike", "Issue strike", Zap],
  ["ban", "admin.banIndefinitely", "Ban indefinitely", Ban],
] as const;

export default function AdminSpamReview({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [flags, setFlags] = useState<ReviewFlag[]>([]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);

  const refresh = async () => {
    const data = await fetchAdmin("/api/admin/spam-review");
    setFlags(Array.isArray(data.flags) ? data.flags : []);
  };

  useEffect(() => {
    let active = true;
    void fetchAdmin("/api/admin/spam-review")
      .then((data) => { if (active) setFlags(Array.isArray(data.flags) ? data.flags : []); })
      .catch((error) => toast({ title: t("admin.couldNotLoadReviewQueue", "Could not load review queue"), description: error.message, variant: "destructive" }))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fetchAdmin, toast]);

  const decide = async (flag: ReviewFlag, decision: typeof ACTIONS[number][0]) => {
    const reason = reasons[flag.id]?.trim() || flag.reason;
    const consequences: Record<string, string> = {
      dismiss: t("admin.dismissThisFlagForNoAction", "Dismiss this flag for @{{v1}}? No action is taken and the flag leaves the queue.", { v1: flag.username }),
      warn: t("admin.warnTheyAreNotifiedAndA", "Warn @{{v1}}? They are notified and a strike is recorded. Reason: {{v2}}", { v1: flag.username, v2: reason }),
      strike: t("admin.issueAStrikeToItIs", "Issue a strike to @{{v1}}? It is recorded on their moderation history and they can appeal. Reason: {{v2}}", { v1: flag.username, v2: reason }),
      ban: t("admin.banIndefinitelyTheyAreSignedOut", "Ban @{{v1}} indefinitely? They are signed out immediately and shown this reason: {{v2}}", { v1: flag.username, v2: reason }),
    };
    if (!window.confirm(consequences[decision])) return;
    setBusyId(flag.id);
    try {
      await fetchAdmin(`/api/admin/spam-review/${flag.id}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision, reason }),
      });
      setFlags((current) => current.filter((item) => item.id !== flag.id));
      toast({ title: decision === "dismiss" ? "Flag dismissed" : `${decision === "strike" ? "Strike issued" : decision === "ban" ? "Account banned" : "Warning issued"}` });
    } catch (error) {
      toast({ title: t("admin.couldNotApplyModerationDecision", "Could not apply moderation decision"), description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  return <section className="space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-base font-semibold sm:text-lg">{t("admin.nav.spamReview", "Spam & scam review")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("admin.heuristicSignalsAreReviewLeadsOnly", "Heuristic signals are review leads only. No account is restricted unless an admin chooses an action.")}</p></div>
      <Button size="sm" variant="outline" onClick={() => void refresh().catch((error) => toast({ title: t("admin.couldNotRefreshQueue", "Could not refresh queue"), description: error.message, variant: "destructive" }))}><RefreshCw className="me-2 h-4 w-4" />{t("admin.refreshScan", "Refresh scan")}</Button>
    </header>
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-muted-foreground"><AlertTriangle className="me-2 inline h-4 w-4 text-amber-500" />{t("admin.patternsCanProduceFalsePositivesInspect", "Patterns can produce false positives. Inspect the evidence and choose dismiss, warn, strike, or ban for each flag.")}</div>
    <AdminOverviewStats items={[
      { label: t("admin.pendingFlags", "Pending flags"), value: flags.length, detail: "Current review queue" },
      { label: t("admin.affectedAccounts", "Affected accounts"), value: new Set(flags.map((flag) => flag.userId)).size },
      { label: t("admin.alreadyBanned", "Already banned"), value: flags.filter((flag) => flag.isBanned).length },
      { label: t("admin.signalTypes", "Signal types"), value: new Set(flags.map((flag) => flag.ruleKey)).size },
    ]} />
    {loading ? <p className="py-12 text-center text-sm text-muted-foreground">{t("admin.scanningRecentActivity", "Scanning recent activity…")}</p> : flags.length === 0 ? <div className="rounded-xl border border-dashed border-border p-12 text-center"><ShieldAlert className="mx-auto h-8 w-8 text-muted-foreground" /><p className="mt-3 font-medium">{t("admin.queueIsClear", "Queue is clear")}</p><p className="mt-1 text-sm text-muted-foreground">{t("admin.noPendingHeuristicFlagsWereFound", "No pending heuristic flags were found.")}</p></div> : (
      <div className="space-y-4">{flags.map((flag) => (
        <article key={flag.id} className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="rounded-lg bg-amber-500/10 p-2 text-amber-600"><ShieldAlert className="h-4 w-4" /></span>
              <div className="min-w-0"><p className="font-semibold">{flag.displayName || t("admin.account2", "Account #{{v1}}", { v1: flag.userId })} <span className="font-normal text-muted-foreground">@{flag.username}</span></p><p className="mt-1 text-sm">{flag.reason}</p><div className="mt-2 flex flex-wrap gap-2"><Badge variant="outline">{adminLabel(flag.ruleKey)}</Badge>{flag.isBanned && <Badge variant="destructive">{t("admin.alreadyBanned", "Already banned")}</Badge>}<span className="text-xs text-muted-foreground">{t("admin.accountCreated", "Account created")} <Timestamp value={flag.accountCreatedAt} mode="datetime" /></span></div></div>
            </div>
            <button type="button" className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted" aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: `@${flag.username}` })} title={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: `@${flag.username}` })} onClick={() => setInspectTarget({ kind: "user", id: flag.userId })}><UserRound className="h-3.5 w-3.5" />{t("ui.inspectAccount", "Inspect account")}</button>
          </div>
          <details className="mt-4 rounded-lg bg-muted/30 p-3">
            <summary className="cursor-pointer text-xs font-medium">{t("admin.whatTriggeredThisFlag", "What triggered this flag?")}</summary>
            <EvidenceSummary evidence={flag.evidence} onInspectPost={(postId) => setInspectTarget({ kind: "post", id: postId })} />
          </details>
          <Textarea value={reasons[flag.id] ?? flag.reason} onChange={(event) => setReasons((current) => ({ ...current, [flag.id]: event.target.value }))} aria-label={t("admin.decisionReasonFor", "Decision reason for @{{v1}}", { v1: flag.username })} className="mt-4 min-h-16" />
          <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5" role="group" aria-label={`${t("ui.actions", "Actions")}: @${flag.username}`}>{ACTIONS.map(([decision, labelKey, fallback, Icon]) => <Button key={decision} size="sm" className="h-8 px-2.5 text-xs" variant={decision === "ban" ? "destructive" : decision === "dismiss" ? "outline" : "default"} disabled={busyId === flag.id} aria-label={`${t(labelKey, fallback)}: @${flag.username}`} title={`${t(labelKey, fallback)}: @${flag.username}`} onClick={() => void decide(flag, decision)}><Icon className="me-1 h-3.5 w-3.5" aria-hidden="true" />{busyId === flag.id ? t("settings.working", "Working…") : t(labelKey, fallback)}</Button>)}</div>
        </article>
      ))}</div>
    )}
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} onChanged={() => void refresh().catch(() => {})} token={token} toast={toast} currentUser={currentUser} />
  </section>;
}

function EvidenceSummary({ evidence, onInspectPost }: { evidence: Record<string, unknown>; onInspectPost: (postId: number) => void }) {
  const t = useT();
  const postIds = Array.isArray(evidence.postIds)
    ? evidence.postIds.filter((id): id is number => Number.isInteger(id))
    : Number.isInteger(evidence.postId) ? [evidence.postId as number] : [];
  const observations = [
    typeof evidence.links === "number" ? t("admin.externalLinksDetected", "{{v1}} external links detected", { v1: evidence.links }) : null,
    typeof evidence.followsInWindow === "number" ? t("admin.followsInAShortTime", "{{v1}} follows in a short time", { v1: evidence.followsInWindow }) : null,
    typeof evidence.accountAgeHours === "number" ? t("admin.accountWasHoursOldWhenFlagged", "Account was {{v1}} hours old when flagged", { v1: evidence.accountAgeHours }) : null,
    typeof evidence.detectedAt === "string" ? t("admin.signalRecorded", "Signal recorded {{v1}}", { v1: new Date(evidence.detectedAt).toLocaleString() }) : null,
  ].filter((value): value is string => Boolean(value));

  return <div className="mt-3 space-y-2 text-xs text-muted-foreground">
    {observations.length > 0 ? <ul className="list-disc space-y-1 ps-4">{observations.map((observation) => <li key={observation}>{observation}</li>)}</ul> : <p>{t("admin.theReviewSignalIsBasedOn", "The review signal is based on the pattern named above.")}</p>}
    {postIds.length > 0 && <div className="flex flex-wrap gap-x-3 gap-y-1">
      <span>{t("admin.relatedPosts", "Related posts:")}</span>
      {postIds.map((postId) => <button key={postId} type="button" onClick={() => onInspectPost(postId)} className="font-medium text-primary hover:underline">{t("admin.inspectPost", "Inspect post #")}{postId}</button>)}
    </div>}
  </div>;
}
