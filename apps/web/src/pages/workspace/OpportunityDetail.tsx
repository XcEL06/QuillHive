import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";
import { AppLayout } from "@/components/layout/AppLayout";
import { BackButton } from "@/components/ui/BackButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { apiFetch } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { getInitials } from "@/lib/utils";
import { jobTypeLabel } from "./labels";
import { ApplyOpportunityActions } from "@/components/opportunities/ApplyOpportunityActions";
import { OpportunityShareDialog } from "@/components/opportunities/OpportunityShareDialog";
import { ReportDialog } from "@/components/report/ReportDialog";
import { InviteToThisJobButton } from "./InviteToJob";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { Briefcase, Calendar, Clock, DollarSign, Flag, MapPin } from "lucide-react";
import { useT } from "@/lib/i18n";

interface Opportunity {
  id: number;
  title: string;
  description: string;
  type: string;
  category: string | null;
  skills: string[];
  compensation: string | null;
  feeDetails: string | null;
  remote: boolean;
  location: string | null;
  companyName: string | null;
  applyUrl: string | null;
  applyEmail: string | null;
  isActive: boolean;
  moderationStatus: string;
  expiresAt: string | null;
  createdAt: string;
  authorId: number;
  author: {
    id: number; username: string; displayName: string; avatarUrl: string | null;
    trustTier: string | null;
  } | null;
}

/**
 * ID-preserving opportunity detail: /opportunities/:id (share links land
 * here, not on the generic Workspace list). Contact email / fee terms
 * are only rendered when the API returns them (owner or accepted
 * applicant).
 */
export default function OpportunityDetail() {
  const t = useT();
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const { user } = useAuthStore();
  const [job, setJob] = useState<Opportunity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reportOpen, setReportOpen] = useState(false);

  useEffect(() => {
    if (!Number.isInteger(id) || id <= 0) { setLoading(false); setError(t("ui.thisOpportunityLinkIsNotValid", "This opportunity link is not valid.")); return; }
    let cancelled = false;
    setLoading(true);
    setError("");
    apiFetch(`/api/jobs/${id}`)
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(res.status === 404 ? "This opportunity is no longer available." : data?.error ?? "Could not load this opportunity.");
        if (!cancelled) setJob(data);
      })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not load this opportunity."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id, attempt]);

  const isOwner = !!job && Number(user?.id) === Number(job.authorId);

  return (
    <AppLayout>
      <div className="mx-auto w-full max-w-3xl py-6">
        <BackButton />
        {loading ? (
          <div className="space-y-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-4 w-1/3" /><Skeleton className="h-40 rounded-xl" /></div>
        ) : error || !job ? (
          <Card className="p-10 text-center">
            <Briefcase className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{error || t("ui.thisOpportunityIsNoLongerAvailable", "This opportunity is no longer available.")}</p>
            <div className="mt-4 flex justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setAttempt(a => a + 1)}>{t("common.retry", "Retry")}</Button>
              <Button asChild size="sm"><Link href="/workspace?tab=work">{t("ui.browseOpportunities", "Browse opportunities")}</Link></Button>
            </div>
          </Card>
        ) : (
          <Card className="space-y-4 p-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="text-[10px]">{job.isActive ? t("settings.activeStatus", "Active") : t("ui.closed", "Closed")}</Badge>
              <Badge variant="outline" className="text-[10px] capitalize">{jobTypeLabel(job.type)}</Badge>
              {job.category && <Badge variant="secondary" className="text-[10px]">{job.category}</Badge>}
              {isOwner && job.moderationStatus === "under_review" && (
                <Badge className="border border-amber-500/30 bg-amber-500/15 text-[10px] text-amber-700 dark:text-amber-300">{t("ui.underReviewNotVisibleToOthers", "Under review — not visible to others yet")}</Badge>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight">{job.title}</h1>
            {job.companyName && <p className="text-sm text-muted-foreground">{t("ui.at", "at")} {job.companyName}</p>}
            {job.author && (
              <Link href={`/profile/${job.author.username}`} className="flex items-center gap-2 text-sm font-medium hover:text-primary">
                <Avatar className="h-8 w-8">
                  {job.author.avatarUrl ? <AvatarImage src={job.author.avatarUrl} alt="" /> : null}
                  <AvatarFallback className="text-[10px]">{getInitials(job.author.displayName || job.author.username)}</AvatarFallback>
                </Avatar>
                {job.author.displayName}
                <AiBadge isAi={resolveIsAi(job.author)} />
              </Link>
            )}
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{job.description}</p>
            {job.skills?.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {job.skills.map(skill => <span key={skill} className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">{skill}</span>)}
              </div>
            )}
            {job.feeDetails && (
              <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">{t("ui.feeTerms", "Fee terms:")}</span> {job.feeDetails}</p>
            )}
            {job.applyEmail && (
              <p className="text-sm text-muted-foreground">{t("ui.contact", "Contact:")} <a className="underline" href={`mailto:${job.applyEmail}`}>{job.applyEmail}</a></p>
            )}
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {job.compensation && <span className="flex items-center gap-0.5 font-medium text-foreground"><DollarSign className="h-3 w-3" />{job.compensation}</span>}
              <span className="flex items-center gap-0.5"><MapPin className="h-3 w-3" />{job.remote ? t("ui.remote", "Remote") : job.location || t("ui.onsite", "Onsite")}</span>
              <span className="flex items-center gap-0.5"><Clock className="h-3 w-3" />{t("ui.posted", "Posted")} {new Date(job.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span>
              {job.isActive && job.expiresAt && (
                <span className="flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
                  <Calendar className="h-3 w-3" />{t("ui.availableUntil", "Available until")} {new Date(job.expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
              {isOwner ? (
                <>
                  <span className="text-xs font-medium text-muted-foreground">{t("ui.yourOpportunity", "Your opportunity")}</span>
                  <Button asChild size="sm" variant="outline" className="min-h-11">
                    <Link href={`/workspace?tab=applications&jobId=${job.id}`}>{t("ui.viewApplications", "View applications")}</Link>
                  </Button>
                  <InviteToThisJobButton jobId={job.id} jobTitle={job.title} />
                </>
              ) : (
                <ApplyOpportunityActions jobId={job.id} title={job.title} closed={!job.isActive} externalHref={job.applyUrl || undefined} />
              )}
              <OpportunityShareDialog opportunityId={job.id} title={job.title} />
              {!isOwner && (
                <Button type="button" size="sm" variant="ghost" className="gap-1.5 text-muted-foreground" onClick={() => setReportOpen(true)}>
                  <Flag className="h-3.5 w-3.5" /> {t("profile.report", "Report")}
                </Button>
              )}
            </div>
            <ReportDialog targetType="job" targetId={job.id} open={reportOpen} onOpenChange={setReportOpen} hideTrigger />
            <p className="text-xs text-muted-foreground">
              {t("ui.staySafeQuillHiveDoesNotProcess", "Stay safe: QuillHive does not process or hold payment for Workspace work. Never pay a fee to apply.")}
            </p>
          </Card>
        )}
      </div>
    </AppLayout>
  );
}
