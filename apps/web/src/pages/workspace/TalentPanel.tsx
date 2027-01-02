import { useState, useEffect, useCallback, useRef } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Link } from 'wouter';
import { apiFetch, apiUrl, getStoredToken } from '@/lib/api';
import { useFeature } from '@/lib/features';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/hooks/use-toast';
import { getInitials } from '@/lib/utils';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { InviteCandidateToJobButton } from './InviteToJob';
import { statusLabel } from './labels';
import { RatingSummary } from '@/components/reviews/Stars';
import { useLocation } from 'wouter';
import {
  Search, Award, Clock, MessageCircle, ChevronRight, Users2, Zap, RefreshCw,
} from 'lucide-react';
import { useT } from "@/lib/i18n";

interface SkillBadge { skill: string; endorsements: number }
interface Creator {
  user: { id: number; username: string; displayName: string; avatarUrl: string | null; bio: string | null; isAi?: boolean; trustBadge?: { isAi?: boolean } | null };
  availability: {
    status: string; availableFor: string[]; hoursPerWeek: number | null;
    ratePerHour: number | null; currency: string; timezone: string | null;
    publicNote: string | null; updatedAt: string;
  };
  skills: SkillBadge[]; totalEndorsements: number; affinityScore: number;
}

const STATUS_COLORS: Record<string, string> = {
  available: 'bg-emerald-500/15 text-emerald-600 border-emerald-200 dark:border-emerald-800',
  open_to_opportunities: 'bg-blue-500/15 text-blue-600 border-blue-200 dark:border-blue-800',
};

interface ReviewAggregate { average: number | null; count: number }

function CreatorCard({ creator, onMessage, messaging, showRate, rating }: { creator: Creator; onMessage: () => void; messaging: boolean; showRate: boolean; rating?: ReviewAggregate }) {
  const t = useT();
  const { user, availability, skills, totalEndorsements, affinityScore } = creator;
  const topSkills = skills.slice(0, 3);

  return (
    <div data-card className="group rounded-xl border border-border bg-card transition-colors flex flex-col overflow-hidden">
      <div className="flex items-start gap-3 p-5 sm:p-6">
        <Link href={`/profile/${user.username}`}>
          <Avatar className="h-12 w-12 shrink-0 ring-2 ring-transparent group-hover:ring-primary/30 transition-all">
            {user.avatarUrl ? <AvatarImage src={user.avatarUrl} alt={user.displayName} /> : null}
            <AvatarFallback className="bg-primary/10 text-primary font-semibold">
              {getInitials(user.displayName || user.username || '?')}
            </AvatarFallback>
          </Avatar>
        </Link>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <Link href={`/profile/${user.username}`} className="font-semibold text-sm text-foreground hover:text-primary transition-colors truncate">
              {user.displayName || user.username}
            </Link>
            <AiBadge isAi={resolveIsAi(user)} />
            {affinityScore > 0.1 && (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-950/40 px-1.5 py-0.5 rounded-full border border-violet-200 dark:border-violet-800">
                <Zap className="w-2 h-2" /> {t("ui.match", "Match")}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">@{user.username}</p>

          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            <span className={`inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${STATUS_COLORS[availability.status] ?? STATUS_COLORS.available}`}>
              <span className="w-1 h-1 rounded-full bg-current inline-block" />
              {statusLabel(availability.status)}
            </span>
            {availability.hoursPerWeek && (
              <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                <Clock className="w-3 h-3" />{availability.hoursPerWeek}{t("ui.hWk", "h/wk")}
              </span>
            )}
            {showRate && availability.ratePerHour && (
              <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                {availability.currency} {availability.ratePerHour}{t("ui.hr", "/hr")}
              </span>
            )}
          </div>
          {rating && rating.count > 0 && (
            <div className="mt-1.5">
              <RatingSummary average={rating.average} count={rating.count} className="text-xs" />
            </div>
          )}
        </div>

        <div className="text-right shrink-0 hidden sm:block">
          <div className="flex items-center gap-1 text-amber-500 text-sm font-semibold">
            <Award className="w-3.5 h-3.5" />{totalEndorsements}
          </div>
          <p className="text-[10px] text-muted-foreground">{t("opportunities.endorsements", "endorsements")}</p>
        </div>
      </div>

      {(availability.publicNote || user.bio) && (
        <div className="px-5 pb-3 sm:px-6">
          <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">{availability.publicNote || user.bio}</p>
        </div>
      )}

      {topSkills.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-5 pb-4 sm:px-6">
          {topSkills.map(({ skill, endorsements }) => (
            <span key={skill} className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-primary/8 text-primary border border-primary/20 font-medium">
              {skill}
              {endorsements > 0 && <span className="bg-primary/15 rounded-full px-1 text-[8px] font-bold">{endorsements}</span>}
            </span>
          ))}
          {skills.length > 3 && <span className="text-[10px] text-muted-foreground py-0.5">+{skills.length - 3} {t("dashboard.moreBoosts", "more")}</span>}
        </div>
      )}

      <div className="mt-auto flex flex-col gap-3 px-5 pb-5 sm:flex-row sm:flex-wrap sm:px-6 sm:pb-6">
        <Link href={`/profile/${user.username}`} className="min-w-0 w-full sm:w-auto sm:flex-1">
          <Button variant="outline" size="sm" className="h-auto min-h-8 w-full whitespace-normal py-2 text-center text-xs leading-tight">
            {t("ui.viewProfile", "View Profile")} <ChevronRight className="w-3 h-3" />
          </Button>
        </Link>
        <Button size="sm" variant="outline" className="h-auto min-h-8 w-full min-w-0 gap-1 whitespace-normal py-2 text-xs leading-tight sm:w-auto sm:flex-1" onClick={onMessage} disabled={messaging}>
          <MessageCircle className="w-3 h-3" /> {messaging ? t("ui.opening", "Opening…") : t("profile.message", "Message")}
        </Button>
        <InviteCandidateToJobButton
          userId={user.id}
          username={user.username}
          displayName={user.displayName}
          className="h-auto min-h-11 w-full min-w-0 gap-1 whitespace-normal py-2 text-xs leading-tight sm:w-auto sm:flex-1"
        />
      </div>
    </div>
  );
}

function CreatorCardSkeleton() {
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <Skeleton className="h-12 w-12 rounded-full shrink-0" />
        <div className="flex-1">
          <Skeleton className="h-3.5 w-28 mb-1.5" />
          <Skeleton className="h-3 w-20 mb-1.5" />
          <Skeleton className="h-5 w-24 rounded-full" />
        </div>
      </div>
      <Skeleton className="h-3 w-full" />
      <div className="flex gap-1"><Skeleton className="h-4 w-14 rounded-full" /><Skeleton className="h-4 w-16 rounded-full" /></div>
      <div className="flex gap-2"><Skeleton className="h-8 flex-1 rounded-lg" /><Skeleton className="h-8 w-16 rounded-lg" /></div>
    </div>
  );
}

export function TalentPanel() {
  const t = useT();
  const { toast } = useToast();
  const creatorIncomeEnabled = useFeature('creator_income_enabled');
  const { user } = useAuthStore();
  const [, setLocation] = useLocation();
  const token = getStoredToken();

  const [creators, setCreators] = useState<Creator[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [offset, setOffset] = useState(0);
  const LIMIT = 12;

  const [skillFilter, setSkillFilter] = useState('');
  const [availableForFilter, setAvailableForFilter] = useState('all');
  const [maxRate, setMaxRate] = useState('');
  const [messagingUserId, setMessagingUserId] = useState<number | null>(null);
  // Own availability (status/hours are not earnings: editable while
  // creator income is off; the rate field only shows when it is on).
  const [availStatus, setAvailStatus] = useState('available');
  const [availHours, setAvailHours] = useState('');
  const [availRate, setAvailRate] = useState('');
  const [availCurrency, setAvailCurrency] = useState('USD');
  const [availPublic, setAvailPublic] = useState(true);
  const [availSaving, setAvailSaving] = useState(false);
  useEffect(() => {
    if (!token || !user) return;
    let cancelled = false;
    apiFetch('/api/users/me/availability')
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled || !data || !data.status || data.status === 'unknown') return;
        setAvailStatus(data.status);
        setAvailHours(data.hoursPerWeek != null ? String(data.hoursPerWeek) : '');
        setAvailRate(data.ratePerHour != null ? String(data.ratePerHour) : '');
        setAvailCurrency(data.currency || 'USD');
        setAvailPublic(data.isPublic !== false);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, user?.id]);
  const saveAvailability = async () => {
    const hoursValue = availHours.trim() ? Number(availHours) : undefined;
    const rateValue = creatorIncomeEnabled && availRate.trim() ? Number(availRate) : undefined;
    if (hoursValue !== undefined && (!Number.isInteger(hoursValue) || hoursValue < 1 || hoursValue > 80)) {
      toast({ title: t("ui.hoursPerWeekMustBeBetween", "Hours per week must be between 1 and 80."), variant: 'destructive' }); return;
    }
    if (rateValue !== undefined && (!Number.isFinite(rateValue) || rateValue <= 0 || !/^[A-Za-z]{3}$/.test(availCurrency.trim()))) {
      toast({ title: t("ui.rateMustBePositiveWithA", "Rate must be positive with a 3-letter currency code."), variant: 'destructive' }); return;
    }
    setAvailSaving(true);
    try {
      const res = await apiFetch('/api/users/me/availability', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: availStatus, hoursPerWeek: hoursValue,
          ratePerHour: rateValue, currency: availCurrency.toUpperCase(),
          isPublic: availPublic,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'Could not save availability.');
      toast({ title: t("workspace.services.availabilitySaved", "Availability saved") });
      void fetchCreators(true);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not save availability.', variant: 'destructive' });
    } finally { setAvailSaving(false); }
  };
  const requestSequence = useRef(0);

  const handleMessage = async (userId: number) => {
    if (!token) {
      toast({ title: t("ui.signInToMessageCreators", "Sign in to message creators") });
      return;
    }
    setMessagingUserId(userId);
    try {
      const res = await apiFetch('/api/messages/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json() as { conversationId?: number; error?: string };
      if (!res.ok || !Number.isInteger(data.conversationId) || !data.conversationId) {
        throw new Error(data.error ?? 'Could not open this conversation.');
      }
      setLocation(`/messages?conv=${data.conversationId}`);
    } catch (error) {
      toast({ title: t("ui.couldNotOpenMessage", "Could not open message"), description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setMessagingUserId(null);
    }
  };

  const fetchCreators = useCallback(async (reset = false) => {
    const requestId = ++requestSequence.current;
    setLoading(true);
    setLoadError('');
    const params = new URLSearchParams({
      limit: String(LIMIT),
      offset: String(reset ? 0 : offset),
    });
    if (skillFilter.trim()) params.set('skill', skillFilter.trim());
    if (availableForFilter !== 'all') params.set('availableFor', availableForFilter);
    if (maxRate && creatorIncomeEnabled) { params.set('maxRate', maxRate); params.set('maxRateCurrency', 'USD'); }

    try {
      const res = await fetch(apiUrl(`/api/opportunities?${params}`), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json().catch(() => null) as { creators?: Creator[]; total?: number; error?: string } | null;
      if (!res.ok) throw new Error('Could not load people open to work. Please try again.');
      if (requestId !== requestSequence.current) return;
      if (reset) {
        setCreators(Array.isArray(data?.creators) ? data.creators : []);
        setOffset(LIMIT);
      } else {
        setCreators(prev => [...prev, ...(Array.isArray(data?.creators) ? data.creators : [])]);
        setOffset(prev => prev + LIMIT);
      }
      setTotal(data?.total ?? 0);
    } catch (error) {
      if (requestId === requestSequence.current) {
        const message = error instanceof Error ? error.message : 'Could not load talent. Check your connection and try again.';
        setLoadError(message);
        toast({ title: t("ui.failedToLoadTalent", "Failed to load talent"), description: message, variant: 'destructive' });
      }
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, [skillFilter, availableForFilter, maxRate, offset, token, creatorIncomeEnabled]);

  useEffect(() => {
    requestSequence.current += 1;
    setOffset(0);
    setCreators([]);
    setTotal(0);
    setLoadError('');
    setLoading(true);
    const debounce = window.setTimeout(() => void fetchCreators(true), 250);
    return () => window.clearTimeout(debounce);
  }, [skillFilter, availableForFilter, maxRate, token, creatorIncomeEnabled]);

  const hasMore = creators.length < total;

  const [ratings, setRatings] = useState<Record<number, ReviewAggregate>>({});
  const creatorIdsKey = creators.map((c) => c.user.id).join(',');
  useEffect(() => {
    const ids = creatorIdsKey ? creatorIdsKey.split(',').map(Number).filter((id) => !(id in ratings)) : [];
    if (!ids.length) return;
    let cancelled = false;
    // One batched request per page of cards (server caps at 50 ids).
    apiFetch(`/api/reviews/aggregates?ids=${ids.slice(0, 50).join(',')}`)
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.aggregates) return;
        setRatings((prev) => ({ ...prev, ...data.aggregates }));
      })
      .catch(() => { /* rating chip is decorative; cards still work */ });
    return () => { cancelled = true; };
    // ratings intentionally read for the missing-id filter only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creatorIdsKey]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="min-w-0 flex-1 space-y-1.5">
          <Label htmlFor="talent-skill-filter">{t("ui.searchBySkill", "Search by skill…")}</Label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="talent-skill-filter"
              placeholder={t("ui.searchBySkill", "Search by skill…")}
              value={skillFilter}
              onChange={e => setSkillFilter(e.target.value)}
              className="h-10 pl-9 text-sm"
            />
          </div>
        </div>
        {creatorIncomeEnabled && (
          <div className="space-y-1.5">
            <Label htmlFor="talent-max-rate">{t("ui.maxHr", "Max $/hr")}</Label>
            <Input
              id="talent-max-rate"
              value={maxRate}
              onChange={e => setMaxRate(e.target.value)}
              type="number" min="0" placeholder={t("ui.maxHr", "Max $/hr")}
              className="h-10 w-full text-sm sm:w-32"
            />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="talent-available-for">{t("opportunities.availableFor", "Available for…")}</Label>
          <Select value={availableForFilter} onValueChange={setAvailableForFilter}>
            <SelectTrigger id="talent-available-for" className="h-10 w-full text-xs sm:w-44">
              <SelectValue placeholder={t("opportunities.availableFor", "Available for…")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("saved.allTypes", "All types")}</SelectItem>
              <SelectItem value="freelance">{t("ui.freelance", "Freelance")}</SelectItem>
              <SelectItem value="commission">{t("ui.commission", "Commission")}</SelectItem>
              <SelectItem value="collaboration">{t("ui.collaboration", "Collaboration")}</SelectItem>
              <SelectItem value="full-time">{t("ui.fullTime_c00a28", "Full-time")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {user && (
        <div className="space-y-4 rounded-xl border border-border bg-card p-5 sm:p-6">
          <h3 className="text-sm font-semibold">{t("ui.yourAvailability", "Your availability")}</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("ui.letPeopleFindYouForOpportunities", "Let people find you for opportunities.")} {creatorIncomeEnabled ? '' : t("ui.ratesAndPaidServicesStayOff", "Rates and paid services stay off until creator earnings are enabled, your status, hours and skills still show.")}
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="talent-availability-status">{t("ui.availabilityStatus", "Availability status")}</Label>
              <select id="talent-availability-status" value={availStatus} onChange={e => setAvailStatus(e.target.value)} className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-base sm:min-h-10 sm:text-sm">
                <option value="available">{t("workspace.services.available", "Available")}</option>
                <option value="open_to_opportunities">{t("settings.hireMeButton", "Open to opportunities")}</option>
                <option value="busy">{t("ui.busy", "Busy")}</option>
                <option value="unavailable">{t("ui.unavailable", "Unavailable")}</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="talent-availability-hours">{t("workspace.services.hoursPerWeek", "Hours / week")}</Label>
              <Input id="talent-availability-hours" value={availHours} onChange={e => setAvailHours(e.target.value)} type="number" min="1" max="80" placeholder={t("workspace.services.hoursPerWeek", "Hours / week")} className="h-10 w-full text-sm" />
            </div>
            {creatorIncomeEnabled && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="talent-availability-rate">{t("workspace.services.ratePerHour", "Rate / hour")}</Label>
                  <Input id="talent-availability-rate" value={availRate} onChange={e => setAvailRate(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.ratePerHour", "Rate / hour")} className="h-10 w-full text-sm" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="talent-availability-currency">{t("ui.rateCurrency", "Rate currency")}</Label>
                  <Input id="talent-availability-currency" value={availCurrency} onChange={e => setAvailCurrency(e.target.value.toUpperCase())} maxLength={3} className="h-10 w-full text-sm" />
                </div>
              </>
            )}
            <label className="flex min-h-11 items-center gap-2.5 text-sm">
              <input type="checkbox" checked={availPublic} onChange={e => setAvailPublic(e.target.checked)} />
              {t("workspace.services.publicAvailability", "Show publicly")}
            </label>
            <Button size="sm" variant="outline" className="w-full self-center sm:w-auto sm:justify-self-end" disabled={availSaving} onClick={() => void saveAvailability()}>
              {availSaving ? t("settings.trustSaving", "Saving…") : t("workspace.services.saveAvailability", "Save availability")}
            </Button>
          </div>
        </div>
      )}

      {total > 0 && (
        <p className="text-xs text-muted-foreground">{total.toLocaleString()} {t("ui.creatorsOpenToOpportunities", "creators open to opportunities")}</p>
      )}

      {loadError && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5 sm:p-6" role="alert">
        <p className="text-sm leading-relaxed text-destructive">{loadError}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void fetchCreators(true)} disabled={loading}>
          <RefreshCw className={`mr-2 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />{t("common.retry", "Retry")}
        </Button>
      </div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {loading && creators.length === 0
          ? Array.from({ length: 4 }).map((_, i) => <CreatorCardSkeleton key={i} />)
          : creators.map(c => <CreatorCard key={c.user.id} creator={c} onMessage={() => handleMessage(c.user.id)} messaging={messagingUserId === c.user.id} showRate={creatorIncomeEnabled} rating={ratings[c.user.id]} />)
        }
      </div>

      {!loading && !loadError && creators.length === 0 && (
        <div className="px-4 py-12 text-center">
          <Users2 className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">
            {(skillFilter.trim() || availableForFilter !== 'all' || maxRate)
              ? t("ui.noCreatorsMatchYourFilters", "No creators match your filters.")
              : t("ui.noCreatorsAreOpenToOpportunities", "No creators are open to opportunities yet. Set your availability above to be the first.")}
          </p>
          {(skillFilter.trim() || availableForFilter !== 'all' || maxRate) && (
            <Button variant="outline" size="sm" className="mt-4 w-full sm:w-auto" onClick={() => { setSkillFilter(''); setAvailableForFilter('all'); setMaxRate(''); }}>
              {t("search.clearFilters", "Clear filters")}
            </Button>
          )}
        </div>
      )}

      {hasMore && !loadError && (
        <div className="text-center pt-2">
          <Button variant="outline" size="sm" className="w-full sm:w-auto" onClick={() => fetchCreators(false)} disabled={loading}>
            {loading ? t("settings.loading", "Loading…") : t("common.loadMore", "Load more")}
          </Button>
        </div>
      )}
    </div>
  );
}
