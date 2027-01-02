import { useState, useEffect } from 'react';
import { useGetJobs } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  Briefcase, MapPin, DollarSign, Clock, Plus, Star, Pencil, Calendar,
  Sparkles, Zap, ChevronRight, Target, MoreHorizontal, Share2, Trash2, Flag,
} from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { Timestamp } from '@/lib/postTimestamp';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { apiFetch, getStoredToken } from '@/lib/api';
import { InviteToThisJobButton } from './InviteToJob';
import { PostJobDialog, type EditableJob } from './PostJobDialog';
import { Input } from '@/components/ui/input';
import { useAuthStore } from '@/store/auth';
import { ReportDialog } from '@/components/report/ReportDialog';
import { ApplyOpportunityActions } from '@/components/opportunities/ApplyOpportunityActions';
import { OpportunityShareDialog } from '@/components/opportunities/OpportunityShareDialog';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { jobTypeLabel } from './labels';
import { useToast } from '@/hooks/use-toast';
import { useT } from "@/lib/i18n";
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

type JobType = 'all' | 'freelance' | 'micro_contract' | 'full_time' | 'collaboration' | 'syndicate_funding';

interface MatchedJob {
  id: number;
  title: string;
  description: string;
  type: string;
  skills: string[];
  compensation?: string;
  remote: boolean;
  location?: string;
  isPaid: boolean;
  companyName?: string;
  applyUrl?: string;
  applyEmail?: string;
  isFeatured?: boolean;
  featuredUntil?: string;
  viewCount?: number;
  createdAt: string;
  author: { id: number; username: string; displayName: string; avatarUrl?: string; isAi?: boolean; trustBadge?: { isAi?: boolean } | null };
  matchScore: number;
  matchReasons: string[];
}

function MatchBadge({ score }: { score: number }) {
  const cfg =
    score >= 70 ? { label: `${score}% match`, cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' } :
    score >= 50 ? { label: `${score}% match`, cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30' } :
                  { label: `${score}% match`, cls: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30' };
  return (
    <Badge className={`border text-[10px] uppercase tracking-wider gap-1 shrink-0 ${cfg.cls}`}>
      <Target className="w-2.5 h-2.5" /> {cfg.label}
    </Badge>
  );
}

function BestMatchesSection({ onMatches }: { onMatches: (ids: number[]) => void }) {
  const t = useT();
  const [matches, setMatches] = useState<MatchedJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const token = getStoredToken();

  useEffect(() => {
    if (!token) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    apiFetch('/api/jobs/my-matches')
      .then(async response => {
        if (!response.ok) throw new Error('Could not load your best matches.');
        return response.json();
      })
      .then(data => {
        const jobs: MatchedJob[] = Array.isArray(data?.matches) ? data.matches : [];
        const shown = jobs.slice(0, 4);
        // Main list excludes these so a job never appears twice.
        onMatches(shown.map(j => j.id));
        setMatches(shown);
      })
      .catch(error => setError(error instanceof Error ? error.message : 'Could not load your best matches.'))
      .finally(() => setLoading(false));
  }, [attempt]);

  if (!token || (!loading && matches.length === 0 && !error)) return null;

  if (loading) return (
    <div className="mb-6">
      <Skeleton className="h-5 w-48 mb-3" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[0,1].map(i => <Skeleton key={i} className="h-24 rounded-xl" />)}
      </div>
    </div>
  );

  if (error) return (
    <div className="mb-6 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-center" role="alert">
      <p className="text-sm text-destructive">{error}</p>
      <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => setAttempt(value => value + 1)}>
        {t("common.retry", "Retry")}
      </Button>
    </div>
  );

  return (
    <div className="mb-6">
      <h3 className="text-sm font-semibold flex items-center gap-2 mb-3">
        <Sparkles className="w-4 h-4 text-primary" /> {t("ui.bestMatchesForYou", "Best matches for you")}
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {matches.map(job => {
          return (
            <div key={job.id} data-card className="bg-card border border-primary/20 rounded-xl p-4 sm:p-5 hover:border-primary/50 transition-all shadow-sm group flex flex-col gap-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <Badge variant="outline" className={`capitalize text-[10px] ${
                      job.type === 'commission'    ? 'bg-amber-500/10 text-amber-600 border-amber-500/20' :
                      job.type === 'collaboration' ? 'bg-violet-500/10 text-violet-600 border-violet-500/20' :
                                                     'bg-blue-500/10 text-blue-600 border-blue-500/20'
                    }`}>{jobTypeLabel(job.type)}</Badge>
                    <MatchBadge score={job.matchScore} />
                  </div>
                  <h4 className="font-semibold text-sm line-clamp-1">{job.title}</h4>
                </div>
                <Avatar className="w-8 h-8 rounded-lg shrink-0 border border-border">
                  <AvatarImage src={job.author.avatarUrl} />
                  <AvatarFallback className="rounded-lg text-[10px]">{job.author.displayName.slice(0,2)}</AvatarFallback>
                </Avatar>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">{job.description}</p>
              <div className="flex flex-wrap items-center justify-between gap-3 mt-auto">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  {job.compensation && <span className="text-accent font-medium flex items-center gap-0.5"><DollarSign className="w-3 h-3" />{job.compensation}</span>}
                  <span className="flex items-center gap-0.5"><MapPin className="w-3 h-3" />{job.remote ? t("ui.remote", "Remote") : job.location || t("ui.onsite", "Onsite")}</span>
                </div>
                <OpportunityShareDialog opportunityId={job.id} title={job.title} />
                <ApplyOpportunityActions jobId={job.id} title={job.title} compact externalHref={job.applyUrl || undefined} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function JobsPanel() {
  const t = useT();
  const [, setLocation] = useLocation();
  const { user } = useAuthStore();
  const { toast } = useToast();
  const token = getStoredToken();
  const [typeFilter, setTypeFilter] = useState<JobType>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [budgetMax, setBudgetMax] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const timer = window.setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const [showMine, setShowMine] = useState(false);
  const [shareJobId, setShareJobId] = useState<number | null>(null);
  const [postJobOpen, setPostJobOpen] = useState(false);
  const [editJob, setEditJob] = useState<EditableJob | null>(null);
  const [reportJobId, setReportJobId] = useState<number | null>(null);
  const [matchedIds, setMatchedIds] = useState<ReadonlySet<number>>(new Set());

  const { data, isLoading, isError, isFetching, refetch } = useGetJobs(
    {
      type: typeFilter === 'all' ? undefined : typeFilter as any,
      q: debouncedSearch || undefined,
      scope: showMine ? 'mine' : undefined,
      remote: remoteOnly ? 'true' : undefined,
      budgetMax: budgetMax ? Number(budgetMax) : undefined,
      budgetCurrency: 'USD',
      page,
      limit: 20,
    } as any,
    { request: { headers: token ? { Authorization: `Bearer ${token}` } : {} } }
  );
  const totalJobs = Number((data as any)?.total ?? 0);
  const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  // The API list is public-only by default (scope=mine for the owner's
  // management view), so counts/pages already match what is rendered,
  // no client-side hiding of closed rows.
  const visibleJobs = showMine ? jobs : jobs.filter(job => !matchedIds.has(job.id));
  const hasFilters = typeFilter !== 'all' || debouncedSearch !== '' || remoteOnly || budgetMax !== '';
  const clearFilters = () => {
    setTypeFilter('all'); setSearch(''); setDebouncedSearch('');
    setRemoteOnly(false); setBudgetMax(''); setPage(1);
  };

  return (
    <div className="space-y-5">
      <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <Tabs value={typeFilter} onValueChange={v => { setTypeFilter(v as JobType); setPage(1); }} className="min-w-0">
          <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1.5 p-1.5 text-xs sm:w-auto">
            <TabsTrigger value="all" className="min-h-9 px-2.5 text-xs">{t("motion.all", "All")}</TabsTrigger>
            <TabsTrigger value="freelance" className="min-h-9 px-2.5 text-xs">{t("ui.freelance", "Freelance")}</TabsTrigger>
            <TabsTrigger value="micro_contract" className="min-h-9 px-2.5 text-xs">{t("ui.contracts", "Contracts")}</TabsTrigger>
            <TabsTrigger value="full_time" className="min-h-9 px-2.5 text-xs">{t("ui.fullTime", "Full-Time")}</TabsTrigger>
            <TabsTrigger value="collaboration" className="min-h-9 px-2.5 text-xs">{t("ui.collaboration", "Collaboration")}</TabsTrigger>
            <TabsTrigger value="syndicate_funding" className="min-h-9 px-2.5 text-xs">{t("ui.funding", "Funding")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {user && (
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
            <Button type="button" aria-label={t("ui.postAnOpportunity", "Post an opportunity")} title={t("ui.postAnOpportunity", "Post an opportunity")} className="min-h-11 w-full shrink-0 gap-1.5 px-3 text-sm sm:min-h-10 sm:w-auto" onClick={() => { setEditJob(null); setPostJobOpen(true); }}>
              <Plus className="w-4 h-4" />
              <span>{t("ui.postAnOpportunity", "Post an opportunity")}</span>
            </Button>
            <Button
              type="button"
              variant={showMine ? 'default' : 'outline'}
              className="min-h-11 w-full shrink-0 text-sm sm:min-h-10 sm:w-auto"
              aria-pressed={showMine}
              onClick={() => { setShowMine(value => !value); setPage(1); }}
            >
              {t("ui.myOpportunities", "My opportunities")}
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_auto] sm:items-center">
        <Input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={t("ui.searchOpportunities", "Search opportunities…")}
          aria-label={t("ui.searchOpportunities", "Search opportunities…")}
          className="min-w-0"
        />
        <Input
          value={budgetMax}
          onChange={e => { setBudgetMax(e.target.value); setPage(1); }}
          type="number" min="0" placeholder={t("ui.maxBudgetUSD", "Max budget (USD)")}
          aria-label={t("ui.maxBudgetUSD", "Max budget (USD)")}
          className="w-full sm:w-36"
        />
        <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-input px-3 text-sm sm:min-h-10">
          <input type="checkbox" className="h-4 w-4 shrink-0" checked={remoteOnly} onChange={e => { setRemoteOnly(e.target.checked); setPage(1); }} />
          {t("ui.remoteOnly", "Remote only")}
        </label>
        {totalJobs > 0 && <span className="text-xs text-muted-foreground sm:col-span-3">{totalJobs} {t("ui.opportunities", "opportunities")}</span>}
      </div>

      <BestMatchesSection onMatches={(ids) => setMatchedIds(new Set(ids))} />

      <div className="space-y-4">
        {isLoading && Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="bg-card border border-border/50 rounded-xl p-4 sm:p-5 flex gap-4">
            <Skeleton className="w-10 h-10 rounded-xl shrink-0" />
            <div className="space-y-2 w-full">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-1/4" />
              <div className="flex gap-2"><Skeleton className="h-5 w-16" /><Skeleton className="h-5 w-16" /></div>
            </div>
          </div>
        ))}

        {shouldShowQueryError({ isError, isFetching, isLoading, hasData: visibleJobs.length > 0 }) && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-center" role="alert">
            <p className="text-sm text-destructive">{t("ui.couldNotLoadOpportunitiesPleaseTry", "Could not load opportunities. Please try again.")}</p>
            <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => void refetch()}>
              {t("common.retry", "Retry")}
            </Button>
          </div>
        )}

        {!isError && visibleJobs.map(job => {
          const j = job as any;
          const isFeatured = !!j.isFeatured && (!j.featuredUntil || new Date(j.featuredUntil) > new Date());
          const expiresAt = j.expiresAt ? new Date(j.expiresAt) : null;
          const isOwner = Number(job.author?.id ?? (job as any).authorId) === Number(user?.id);

          const handleDelete = async () => {
            if (!isOwner) return;
            const confirmed = window.confirm(t("ui.permanentlyDeleteThisOpportunityAndIts", "Permanently delete this opportunity and its applications? Any related message conversations will be kept but unlinked. This cannot be undone."));
            if (!confirmed) return;
            try {
              const token = getStoredToken();
              const res = await apiFetch(`/api/jobs/${job.id}`, {
                method: 'DELETE',
                headers: token ? { Authorization: `Bearer ${token}` } : {},
              });
              if (!res.ok) {
                const error = await res.json().catch(() => ({ error: t("ui.couldNotDeleteOpportunity", "Could not delete opportunity") }));
                throw new Error(error.error || 'Could not delete opportunity');
              }
              await refetch();
            } catch (error) {
              toast({ title: t("ui.couldNotDeleteThisOpportunityPlease", "Could not delete this opportunity. Please try again."), variant: 'destructive' });
            }
          };

          const handleToggleActive = async () => {
            if (!isOwner) return;
            try {
              const token = getStoredToken();
              const res = await apiFetch(`/api/jobs/${job.id}`, {
                method: 'PATCH',
                headers: {
                  'Content-Type': 'application/json',
                  ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({ isActive: !j.isActive }),
              });
              if (!res.ok) {
                const error = await res.json().catch(() => ({ error: t("ui.couldNotUpdateOpportunityStatus", "Could not update opportunity status") }));
                throw new Error(error.error || 'Could not update opportunity status');
              }
              await refetch();
            } catch (error) {
              toast({ title: t("ui.couldNotUpdateThisOpportunityPlease", "Could not update this opportunity. Please try again."), variant: 'destructive' });
            }
          };

          return (
            <div
              key={job.id}
              className={`bg-card border rounded-xl p-4 sm:p-5 transition-all group flex gap-4 ${
                isFeatured
                  ? 'border-amber-500/40 ring-1 ring-amber-500/20'
                  : 'border-border/60 hover:border-primary/40'
              }`}
            >
              <Link href={`/profile/${job.author.username}`} className="shrink-0">
                <Avatar className="w-11 h-11 rounded-xl border border-border">
                  <AvatarImage src={job.author.avatarUrl || ''} />
                  <AvatarFallback className="rounded-xl bg-primary/10 text-primary text-xs">{job.author.displayName.substring(0,2)}</AvatarFallback>
                </Avatar>
              </Link>

              <div className="flex-1 min-w-0">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={`text-[10px] ${j.isActive ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'border-muted-foreground/30 text-muted-foreground'}`}>
                    {j.isActive ? t("settings.activeStatus", "Active") : t("ui.closed", "Closed")}
                  </Badge>
                  {j.moderationStatus === 'under_review' && (
                    <Badge className="border border-amber-500/30 bg-amber-500/15 text-[10px] text-amber-700 dark:text-amber-300">{t("ui.underReview", "Under review")}</Badge>
                  )}
                  {isFeatured && (
                    <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[10px] gap-0.5">
                      <Star className="w-2.5 h-2.5 fill-current" /> {t("levels.featured", "Featured")}
                    </Badge>
                  )}
                  <Badge variant="outline" className={`capitalize text-[10px] ${
                    job.type === 'commission'    ? 'bg-amber-500/10 text-amber-600 border-amber-500/20' :
                    job.type === 'collaboration' ? 'bg-violet-500/10 text-violet-600 border-violet-500/20' :
                                                   'bg-blue-500/10 text-blue-600 border-blue-500/20'
                  }`}>{jobTypeLabel(job.type)}</Badge>
                </div>

                <h4 className="font-semibold text-sm mb-1 line-clamp-1"><Link href={`/opportunities/${job.id}`}>{job.title}</Link></h4>
                {j.companyName && <p className="text-xs text-muted-foreground">{t("ui.at", "at")} {j.companyName}</p>}

                <p className="text-xs text-muted-foreground mt-1">
                  {t("ui.postedBy", "Posted by")} {job.author.displayName} <AiBadge isAi={resolveIsAi(job.author)} />
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2 mt-2">{job.description}</p>
                {j.feeDetails && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground"><span className="font-medium text-foreground">{t("ui.feeTerms", "Fee terms:")}</span> {j.feeDetails}</p>}

                <div className="flex items-center gap-x-4 gap-y-2 text-xs text-muted-foreground mt-3 flex-wrap">
                  {j.compensation && <span className="text-foreground font-medium flex items-center gap-0.5"><DollarSign className="w-3 h-3" />{j.compensation}</span>}
                  <span className="flex items-center gap-0.5"><MapPin className="w-3 h-3" />{j.remote ? t("ui.remote", "Remote") : j.location || t("ui.onsite", "Onsite")}</span>
                  <span className="flex items-center gap-0.5"><Clock className="w-3 h-3" /><Timestamp value={job.createdAt} /></span>
                  {j.isActive && expiresAt && (
                    <span className="flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
                      <Calendar className="w-3 h-3" />{t("ui.availableUntil", "Available until")} {expiresAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
                  {isOwner ? (
                    <span className="flex flex-wrap items-center gap-3">
                      <span className="text-xs font-medium text-muted-foreground">{t("ui.yourOpportunity", "Your opportunity")}</span>
                      <Button asChild size="sm" variant="outline" className="min-h-11">
                        <Link href={`/workspace?tab=applications&jobId=${job.id}`}>{t("workspace.tabApplications", "Applications")}</Link>
                      </Button>
                      <InviteToThisJobButton jobId={job.id} jobTitle={job.title} />
                    </span>
                  ) : (
                    <ApplyOpportunityActions jobId={job.id} title={job.title} compact externalHref={j.applyUrl || undefined} />
                  )}
                  <div className="flex items-center gap-2">
                    {!isOwner && <Button type="button" size="sm" variant="ghost" className="h-8 gap-1.5 text-muted-foreground" onClick={() => setReportJobId(job.id)}>
                      <Flag className="h-3.5 w-3.5" /> {t("profile.report", "Report")}
                    </Button>}
                    {isOwner && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" aria-label={t("ui.moreActionsFor", "More actions for {{v1}}", { v1: job.title })}>
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => void handleToggleActive()}>
                            {j.isActive ? t("ui.closeOpportunity", "Close opportunity") : t("ui.reopenOpportunity", "Reopen opportunity")}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => { setEditJob(job as unknown as EditableJob); setPostJobOpen(true); }}>
                            <Pencil className="h-4 w-4" /> {t("common.edit", "Edit")}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setShareJobId(job.id)}>
                            <Share2 className="h-4 w-4" /> {t("common.share", "Share")}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setReportJobId(job.id)}>
                            <Flag className="h-4 w-4" /> {t("profile.report", "Report")}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => void handleDelete()} className="text-destructive focus:text-destructive">
                            <Trash2 className="h-4 w-4" /> {t("common.delete", "Delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                  <OpportunityShareDialog
                    opportunityId={job.id}
                    title={job.title}
                    open={shareJobId === job.id}
                    onOpenChange={open => setShareJobId(open ? job.id : null)}
                    hideTrigger
                  />
                  <ReportDialog
                    targetType="job"
                    targetId={job.id}
                    open={reportJobId === job.id}
                    onOpenChange={open => setReportJobId(open ? job.id : null)}
                    hideTrigger
                  />
                </div>
              </div>
            </div>
          );
        })}

        {totalJobs > 20 && (
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Button variant="outline" size="sm" className="min-h-10" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>{t("common.previous", "Previous")}</Button>
            <span className="text-xs text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {Math.ceil(totalJobs / 20)}</span>
            <Button variant="outline" size="sm" className="min-h-10" disabled={page >= Math.ceil(totalJobs / 20)} onClick={() => setPage(p => p + 1)}>{t("common.next", "Next")}</Button>
          </div>
        )}

        {!isLoading && !isError && jobs.length === 0 && (
          <div className="text-center py-12">
            <Briefcase className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">
              {hasFilters
                ? t("ui.noOpportunitiesMatchYourFilters", "No opportunities match your filters.")
                : showMine
                  ? t("ui.youHaveNotPostedAnyOpportunities", "You have not posted any opportunities yet.")
                  : t("ui.noOpportunitiesPostedYetBeThe", "No opportunities posted yet. Be the first, post what you need done.")}
            </p>
            {hasFilters ? (
              <Button type="button" variant="outline" size="sm" className="mt-4 min-h-10" onClick={clearFilters}>
                {t("search.clearFilters", "Clear filters")}
              </Button>
            ) : user ? (
              <Button type="button" variant="outline" size="sm" className="mt-4 min-h-10 gap-1.5" onClick={() => { setEditJob(null); setPostJobOpen(true); }}>
                <Plus className="w-3.5 h-3.5" /> {t("ui.postAnOpportunity", "Post an opportunity")}
              </Button>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">{t("ui.signInToPostAnOpportunity", "Sign in to post an opportunity or apply for one.")}</p>
            )}
          </div>
        )}
      </div>
      <PostJobDialog open={postJobOpen} onOpenChange={setPostJobOpen} job={editJob} onSaved={() => void refetch()} />
    </div>
  );
}
