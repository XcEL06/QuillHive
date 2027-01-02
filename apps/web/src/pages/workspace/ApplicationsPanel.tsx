import { useCallback, useEffect, useState } from "react";
import { Link, useSearch } from "wouter";
import { apiFetch, getStoredToken } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getInitials } from "@/lib/utils";
import { Inbox, MessageSquare, RefreshCw } from "lucide-react";
import { statusLabel } from "./labels";
import { useT } from "@/lib/i18n";

export interface WorkspaceApplication {
  id: number;
  jobId: number;
  applicantId: number;
  message: string | null;
  proposedBudget: number | null;
  proposedCurrency: string;
  status: "pending" | "accepted" | "rejected" | "cancelled" | "completed";
  conversationId: number | null;
  completionRequestedById: number | null;
  completedAt: string | null;
  createdAt: string;
  jobTitle: string;
  jobAuthorId: number;
  jobIsActive: boolean;
  applicant: { id: number; username: string; displayName: string; avatarUrl: string | null };
  isMine: boolean;
  isOwner: boolean;
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  accepted: "Accepted",
  rejected: "Rejected",
  cancelled: "Withdrawn / cancelled",
  completed: "Completed",
};
const PAGE_SIZE = 20;

/**
 * Applications inbox: owners review applicants for their opportunities
 * (accept/reject/cancel, completion), applicants track their own
 * applications (withdraw/cancel, completion, re-apply after a
 * rejection or withdrawal). Deep-linkable via
 * /workspace?tab=applications&jobId=<id>&role=owner|applicant
 */
export function ApplicationsPanel() {
  const t = useT();
  const { toast } = useToast();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const jobIdParam = params.get("jobId");
  const jobId = jobIdParam && /^\d+$/.test(jobIdParam) ? Number(jobIdParam) : null;
  const [role, setRole] = useState<"owner" | "applicant">(
    params.get("role") === "applicant" ? "applicant" : "owner",
  );
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [applications, setApplications] = useState<WorkspaceApplication[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const token = getStoredToken();

  const load = useCallback(async () => {
    if (!token) { setLoading(false); return; }
    setLoading(true);
    setError("");
    const query = new URLSearchParams({ role, page: String(page), limit: String(PAGE_SIZE) });
    if (status !== "all") query.set("status", status);
    if (jobId) query.set("jobId", String(jobId));
    try {
      const res = await apiFetch(`/api/jobs/applications?${query}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not load applications.");
      setApplications(Array.isArray(data?.applications) ? data.applications : []);
      setTotal(Number(data?.total ?? 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load applications.");
    } finally {
      setLoading(false);
    }
  }, [role, status, page, jobId, token]);

  useEffect(() => { void load(); }, [load]);

  const act = async (application: WorkspaceApplication, action: "accepted" | "rejected" | "cancelled") => {
    const verb = action === "accepted" ? "Accept" : action === "rejected" ? "Reject" : application.isMine ? "Withdraw" : "Cancel";
    if (!window.confirm(t("ui.thisApplicationFor", "{{v1}} this application for \"{{v2}}\"?", { v1: verb, v2: application.jobTitle }))) return;
    setBusyId(application.id);
    try {
      const res = await apiFetch(`/api/jobs/applications/${application.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not update this application.");
      toast({ title: t("ui.application2", "Application {{v1}}", { v1: action === "cancelled" && application.isMine ? "withdrawn" : action }) });
      await load();
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Could not update this application.", variant: "destructive" });
    } finally { setBusyId(null); }
  };

  const completion = async (application: WorkspaceApplication, action: "request" | "confirm") => {
    if (action === "confirm" && !window.confirm(t("ui.confirmTheWorkOnIsComplete", "Confirm the work on \"{{v1}}\" is complete?", { v1: application.jobTitle }))) return;
    setBusyId(application.id);
    try {
      const res = await apiFetch(`/api/jobs/applications/${application.id}/completion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not update completion.");
      toast({ title: data?.completed ? "Work marked complete" : "Completion requested, waiting for the other person to confirm" });
      await load();
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Could not update completion.", variant: "destructive" });
    } finally { setBusyId(null); }
  };

  if (!token) {
    return <Card className="p-8 text-center text-sm text-muted-foreground">{t("ui.signInToSeeYourApplications", "Sign in to see your applications.")}</Card>;
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <Tabs value={role} onValueChange={(v) => { setRole(v as "owner" | "applicant"); setPage(1); }} className="w-full sm:w-auto">
          <TabsList className="w-full sm:w-auto">
            <TabsTrigger value="owner" className="min-h-11 flex-1 sm:flex-none">{t("ui.applicantsToMe", "Applicants to me")}</TabsTrigger>
            <TabsTrigger value="applicant" className="min-h-11 flex-1 sm:flex-none">{t("ui.myApplications", "My applications")}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="space-y-1.5">
          <Label htmlFor="applications-status-filter">{t("ui.filterByStatus", "Filter by status")}</Label>
          <select
            id="applications-status-filter"
            value={status}
            onChange={(e) => { setStatus(e.target.value); setPage(1); }}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm sm:w-48"
          >
          <option value="all">{t("ui.allStatuses", "All statuses")}</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
        {jobId && (
          <span className="flex flex-wrap items-center gap-2 pb-1 text-xs leading-relaxed text-muted-foreground">
            {t("ui.showingApplicationsForOneOpportunity", "Showing applications for one opportunity.")}
            <Link href="/workspace?tab=applications" className="underline">{t("ui.showAll", "Show all")}</Link>
          </span>
        )}
        {total > 0 && <span className="pb-1 text-xs text-muted-foreground">{total} {t("ui.application", "application")}{total === 1 ? "" : "s"}</span>}
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5 sm:p-6" role="alert">
          <p className="text-sm text-destructive">{error}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" />{t("common.retry", "Retry")}
          </Button>
        </div>
      )}

      {loading && applications.length === 0 ? (
        <div className="space-y-4">{[0, 1].map(i => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      ) : !error && applications.length === 0 ? (
        <Card className="p-6 text-center sm:p-8">
          <Inbox className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="text-sm leading-relaxed text-muted-foreground">
            {status !== "all"
              ? t("ui.noApplicationsWithThisStatus", "No applications with this status.")
              : role === "owner"
                ? t("ui.noOneHasAppliedToYour", "No one has applied to your opportunities yet. Share an opportunity to get applicants.")
                : t("ui.youHaveNotAppliedToAny", "You have not applied to any opportunities yet. Browse opportunities and apply to one you can help with.")}
          </p>
          {status !== "all"
            ? <Button type="button" variant="outline" size="sm" className="mt-4 w-full sm:w-auto" onClick={() => { setStatus("all"); setPage(1); }}>{t("ui.clearFilter", "Clear filter")}</Button>
            : role === "owner"
              ? <Button asChild variant="outline" size="sm" className="mt-4 w-full sm:w-auto"><Link href="/workspace?tab=work">{t("ui.postAnOpportunity", "Post an opportunity")}</Link></Button>
              : <Button asChild variant="outline" size="sm" className="mt-4 w-full sm:w-auto"><Link href="/workspace?tab=work">{t("ui.browseOpportunities", "Browse opportunities")}</Link></Button>}
        </Card>
      ) : (
        <div className="space-y-4">
          {applications.map((application) => {
            const busy = busyId === application.id;
            const completionRequestedByMe = application.completionRequestedById != null
              && ((application.isMine && application.completionRequestedById === application.applicantId)
                || (application.isOwner && application.completionRequestedById === application.jobAuthorId));
            const completionAwaitingMe = application.status === "accepted"
              && application.completionRequestedById != null && !completionRequestedByMe;
            return (
              <Card key={application.id} className="space-y-4 p-5 sm:p-6">
                <div className="flex flex-wrap items-start gap-4">
                  <Link href={`/profile/${application.applicant.username}`} className="shrink-0">
                    <Avatar className="h-10 w-10">
                      {application.applicant.avatarUrl ? <AvatarImage src={application.applicant.avatarUrl} alt="" /> : null}
                      <AvatarFallback className="text-xs">{getInitials(application.applicant.displayName || application.applicant.username)}</AvatarFallback>
                    </Avatar>
                  </Link>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      {role === "owner"
                        ? <><Link href={`/profile/${application.applicant.username}`} className="font-semibold hover:text-primary">{application.applicant.displayName || application.applicant.username}</Link>{t("ui.appliedTo", "applied to")}</>
                        : t("ui.youAppliedTo", "You applied to")}
                      <Link href={`/opportunities/${application.jobId}`} className="font-semibold hover:text-primary">{application.jobTitle}</Link>
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {new Date(application.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                      {application.proposedBudget != null && <> {t("ui.proposed", "· Proposed")} {application.proposedCurrency} {application.proposedBudget}</>}
                      {!application.jobIsActive && <> {t("ui.opportunityClosed", "· Opportunity closed")}</>}
                    </p>
                    {application.message && <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{application.message}</p>}
                    {application.status === "accepted" && application.completionRequestedById != null && (
                      <p className="mt-2 text-xs font-medium leading-relaxed text-amber-600 dark:text-amber-400">
                        {completionAwaitingMe ? t("ui.theOtherPersonAskedToMark", "The other person asked to mark this complete, confirm when the work is done.") : t("ui.completionRequestedWaitingForTheOther", "Completion requested, waiting for the other person to confirm.")}
                      </p>
                    )}
                  </div>
                  <Badge variant="outline" className="shrink-0 text-[10px]">{statusLabel(application.status)}</Badge>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                  {application.isOwner && application.status === "pending" && (
                    <>
                      <Button size="sm" className="w-full sm:w-auto" disabled={busy} onClick={() => void act(application, "accepted")}>{t("messages.accept", "Accept")}</Button>
                      <Button size="sm" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => void act(application, "rejected")}>{t("ui.reject", "Reject")}</Button>
                    </>
                  )}
                  {(application.status === "pending" || application.status === "accepted") && (
                    <Button size="sm" variant="ghost" className="w-full text-destructive sm:w-auto" disabled={busy} onClick={() => void act(application, "cancelled")}>
                      {application.isMine ? t("ui.withdraw", "Withdraw") : t("common.cancel", "Cancel")}
                    </Button>
                  )}
                  {application.status === "accepted" && application.completionRequestedById == null && (
                    <Button size="sm" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => void completion(application, "request")}>{t("ui.requestCompletion", "Request completion")}</Button>
                  )}
                  {completionAwaitingMe && (
                    <Button size="sm" className="w-full sm:w-auto" disabled={busy} onClick={() => void completion(application, "confirm")}>{t("ui.confirmComplete", "Confirm complete")}</Button>
                  )}
                  {application.isMine && (application.status === "rejected" || application.status === "cancelled") && application.jobIsActive && (
                    <Button asChild size="sm" variant="outline" className="w-full sm:w-auto"><Link href={`/opportunities/${application.jobId}`}>{t("ui.reApply", "Re-apply")}</Link></Button>
                  )}
                  {application.conversationId && (
                    <Button asChild size="sm" variant="outline" className="w-full sm:w-auto">
                      <Link href={`/messages?conv=${application.conversationId}`}><MessageSquare className="mr-1.5 h-3.5 w-3.5" />{t("profile.message", "Message")}</Link>
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(p => Math.max(1, p - 1))}>{t("common.previous", "Previous")}</Button>
          <span className="text-xs text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {totalPages}</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages || loading} onClick={() => setPage(p => p + 1)}>{t("common.next", "Next")}</Button>
        </div>
      )}
    </div>
  );
}
