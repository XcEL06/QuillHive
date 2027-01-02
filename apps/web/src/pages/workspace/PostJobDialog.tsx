import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { apiFetch } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useI18n, useT } from "@/lib/i18n";

export interface EditableJob {
  id: number;
  title: string;
  description: string;
  type: string;
  skills?: string[];
  remote?: boolean;
  location?: string | null;
  isPaid?: boolean;
  budgetMin?: number | null;
  budgetMax?: number | null;
  budgetCurrency?: string | null;
  budgetPeriod?: string | null;
  companyName?: string | null;
  applyUrl?: string | null;
  applyEmail?: string | null;
  category?: string | null;
  feeDetails?: string | null;
  expiresAt?: string | null;
}

const JOB_TYPES = [
  { value: 'freelance', get label() { return useI18n.getState().t("ui.freelance", "Freelance"); } },
  { value: 'micro_contract', get label() { return useI18n.getState().t("ui.contract", "Contract"); } },
  { value: 'full_time', get label() { return useI18n.getState().t("ui.fullTime_c00a28", "Full-time"); } },
  { value: 'collaboration', get label() { return useI18n.getState().t("ui.collaboration", "Collaboration"); } },
  { value: 'syndicate_funding', get label() { return useI18n.getState().t("ui.funding", "Funding"); } },
];

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="text-sm font-semibold tracking-tight">{children}</h3>;
}

/**
 * Post / edit a Workspace opportunity. Lives inside Workspace, the
 * standalone Jobs/Opportunities pages were removed. Budget is structured
 * (min/max/currency/period); the compensation text is derived server-side
 * and never parsed back.
 */
export function PostJobDialog({
  open, onOpenChange, job, onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job?: EditableJob | null;
  onSaved: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState('freelance');
  const [skills, setSkills] = useState('');
  const [remote, setRemote] = useState(true);
  const [location, setLocation] = useState('');
  const [isPaid, setIsPaid] = useState(true);
  const [budgetMin, setBudgetMin] = useState('');
  const [budgetMax, setBudgetMax] = useState('');
  const [budgetCurrency, setBudgetCurrency] = useState('USD');
  const [budgetPeriod, setBudgetPeriod] = useState<'fixed' | 'hourly'>('fixed');
  const [companyName, setCompanyName] = useState('');
  const [applyEmail, setApplyEmail] = useState('');
  const [applyUrl, setApplyUrl] = useState('');
  const [category, setCategory] = useState('');
  const [feeDetails, setFeeDetails] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle(job?.title ?? '');
    setDescription(job?.description ?? '');
    setType(job?.type ?? 'freelance');
    setSkills((job?.skills ?? []).join(', '));
    setRemote(job?.remote ?? true);
    setLocation(job?.location ?? '');
    setIsPaid(job?.isPaid ?? true);
    setBudgetMin(job?.budgetMin != null ? String(job.budgetMin) : '');
    setBudgetMax(job?.budgetMax != null ? String(job.budgetMax) : '');
    setBudgetCurrency(job?.budgetCurrency ?? 'USD');
    setBudgetPeriod(job?.budgetPeriod === 'hourly' ? 'hourly' : 'fixed');
    setCompanyName(job?.companyName ?? '');
    setApplyEmail(job?.applyEmail ?? '');
    setApplyUrl(job?.applyUrl ?? '');
    setCategory(job?.category ?? '');
    setFeeDetails(job?.feeDetails ?? '');
    setExpiresAt(job?.expiresAt ? new Date(job.expiresAt).toISOString().slice(0, 10)
      : new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10));
  }, [open, job]);

  const numOrNull = (v: string) => {
    const n = Number(v);
    return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const min = numOrNull(budgetMin);
    const max = numOrNull(budgetMax);
    if (min != null && max != null && max < min) {
      toast({ title: t("ui.maximumBudgetMustBeAtLeast", "Maximum budget must be at least the minimum."), variant: 'destructive' });
      return;
    }
    if (isPaid && (budgetMin.trim() || budgetMax.trim()) && !/^[A-Za-z]{3}$/.test(budgetCurrency.trim())) {
      toast({ title: t("ui.currencyMustBeA3Letter", "Currency must be a 3-letter code, e.g. USD or NGN."), variant: 'destructive' });
      return;
    }
    if (applyUrl.trim() && !/^https?:\/\//i.test(applyUrl.trim())) {
      toast({ title: t("ui.applyURLMustStartWithHttp", "Apply URL must start with http:// or https://"), variant: 'destructive' });
      return;
    }
    const expiryDate = expiresAt ? new Date(`${expiresAt}T23:59:59`) : null;
    if (!expiryDate || Number.isNaN(expiryDate.getTime()) || expiryDate <= new Date()) {
      toast({ title: t("ui.chooseAFutureEndDateFor", "Choose a future end date for this opportunity."), variant: 'destructive' });
      return;
    }
    if (expiryDate.getTime() > Date.now() + 366 * 24 * 60 * 60_000) {
      toast({ title: t("ui.theEndDateMustBeWithin", "The end date must be within one year."), variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const body = {
        title: title.trim(),
        description: description.trim(),
        type,
        skills: skills.split(',').map(s => s.trim()).filter(Boolean).slice(0, 30),
        remote,
        location: location.trim() || null,
        isPaid,
        budgetMin: isPaid ? min : null,
        budgetMax: isPaid ? max : null,
        budgetCurrency: isPaid && (min != null || max != null) ? budgetCurrency.toUpperCase().slice(0, 3) : null,
        budgetPeriod: isPaid && (min != null || max != null) ? budgetPeriod : null,
        companyName: companyName.trim() || null,
        applyEmail: applyEmail.trim() || null,
        applyUrl: applyUrl.trim() || null,
        category: category.trim() || null,
        feeDetails: feeDetails.trim() || null,
        expiresAt: expiryDate.toISOString(),
      };
      const res = await apiFetch(job ? `/api/jobs/${job.id}` : '/api/jobs', {
        method: job ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not save this opportunity.');
      // Honest outcome: a scam-flagged listing is held for review and
      // is NOT live, so never toast "posted" for it.
      if (data?.moderationStatus === 'under_review' || data?.isApproved === false) {
        toast({
          title: t("ui.submittedForReview", "Submitted for review"),
          description: t("ui.yourListingMentionsUpfrontFeeLanguage", "Your listing mentions upfront-fee language, so it is being reviewed and is not visible to others yet. Edit it to remove that language if it was a mistake."),
        });
      } else {
        toast({ title: job ? 'Opportunity updated' : 'Opportunity posted to Workspace' });
      }
      onOpenChange(false);
      onSaved();
    } catch (err: any) {
      toast({ title: err?.message || 'Could not save this opportunity.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] gap-5 overflow-y-auto p-5 sm:max-w-lg sm:p-6">
        <DialogHeader className="space-y-2 pe-8 text-start">
          <DialogTitle>{job ? t("ui.editOpportunity", "Edit opportunity") : t("ui.postANeed", "Post a need")}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t("ui.thisAppearsInWorkspaceWhereCreators", "This appears in Workspace, where creators can find and apply to it.")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-6">
          <section className="space-y-4">
            <SectionHeading>{t("ui.listingDetails", "Listing details")}</SectionHeading>
            <div className="space-y-2">
              <Label htmlFor="job-title">{t("cv.entryTitle", "Title")}</Label>
              <Input id="job-title" value={title} onChange={e => setTitle(e.target.value)} required maxLength={180} placeholder={t("ui.eGIllustratorForAChildren", "e.g. Illustrator for a children's book")} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="job-description">{t("series.description", "Description")}</Label>
              <Textarea id="job-description" value={description} onChange={e => setDescription(e.target.value)} required rows={5} placeholder={t("ui.whatDoYouNeedWhatDoes", "What do you need, what does done look like, any deadlines?")} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="job-type">{t("write.typeLabel", "Type")}</Label>
                <select id="job-type" value={type} onChange={e => setType(e.target.value)} className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-base sm:min-h-10 sm:text-sm">
                  {JOB_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="job-company">{t("ui.companyProjectOptional", "Company / project (optional)")}</Label>
                <Input id="job-company" value={companyName} onChange={e => setCompanyName(e.target.value)} maxLength={200} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="job-skills">{t("ui.skillsCommaSeparated", "Skills (comma-separated)")}</Label>
              <Input id="job-skills" value={skills} onChange={e => setSkills(e.target.value)} placeholder={t("ui.illustrationStorytelling", "illustration, storytelling")} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="job-category">{t("ui.categoryOptional", "Category (optional)")}</Label>
                <Input id="job-category" value={category} onChange={e => setCategory(e.target.value)} maxLength={80} placeholder={t("ui.eGWritingDesignTech", "e.g. Writing, Design, Tech")} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="job-expires">{t("ui.applicationsClose", "Applications close")}</Label>
                <Input id="job-expires" type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} required />
              </div>
            </div>
          </section>

          <section className="space-y-4 border-t border-border/60 pt-5">
            <SectionHeading>{t("ui.compensation", "Compensation")}</SectionHeading>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-input px-3 text-sm">
                <input type="checkbox" className="h-4 w-4 shrink-0" checked={remote} onChange={e => setRemote(e.target.checked)} /> {t("ui.remote", "Remote")}
              </label>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-input px-3 text-sm">
                <input type="checkbox" className="h-4 w-4 shrink-0" checked={isPaid} onChange={e => setIsPaid(e.target.checked)} /> {t("ui.paid_e0010a", "Paid")}
              </label>
            </div>
            {!remote && (
              <div className="space-y-2">
                <Label htmlFor="job-location">{t("cv.location", "Location")}</Label>
                <Input id="job-location" value={location} onChange={e => setLocation(e.target.value)} maxLength={200} />
              </div>
            )}
            {isPaid && (
              <div className="grid grid-cols-2 gap-3 sm:gap-4">
                <div className="space-y-2">
                  <Label htmlFor="job-budget-min">{t("ui.budgetMin", "Budget min")}</Label>
                  <Input id="job-budget-min" type="number" min="0" step="0.01" value={budgetMin} onChange={e => setBudgetMin(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="job-budget-max">{t("ui.budgetMax", "Budget max")}</Label>
                  <Input id="job-budget-max" type="number" min="0" step="0.01" value={budgetMax} onChange={e => setBudgetMax(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="job-budget-currency">{t("income.currency", "Currency")}</Label>
                  <Input id="job-budget-currency" value={budgetCurrency} onChange={e => setBudgetCurrency(e.target.value.toUpperCase())} maxLength={3} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="job-budget-period">{t("ui.per", "Per")}</Label>
                  <select id="job-budget-period" value={budgetPeriod} onChange={e => setBudgetPeriod(e.target.value as 'fixed' | 'hourly')} className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-base sm:min-h-10 sm:text-sm">
                    <option value="fixed">{t("ui.project", "Project")}</option>
                    <option value="hourly">{t("ui.hour", "Hour")}</option>
                  </select>
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="job-fee-details">{t("ui.feePaymentTermsOptional", "Fee & payment terms (optional)")}</Label>
              <Textarea id="job-fee-details" value={feeDetails} onChange={e => setFeeDetails(e.target.value)} rows={2} maxLength={2000}
                placeholder={t("ui.howAndWhenYouPayE", "How and when you pay, e.g. half on start, half on delivery. Shown to you and to accepted applicants, never ask applicants to pay to apply.")} />
            </div>
          </section>

          <section className="space-y-4 border-t border-border/60 pt-5">
            <SectionHeading>{t("ui.apply", "Apply")}</SectionHeading>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="job-apply-email">{t("ui.applyEmailOptional", "Apply email (optional)")}</Label>
                <Input id="job-apply-email" type="email" value={applyEmail} onChange={e => setApplyEmail(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="job-apply-url">{t("ui.applyURLOptional", "Apply URL (optional)")}</Label>
                <Input id="job-apply-url" type="url" value={applyUrl} onChange={e => setApplyUrl(e.target.value)} placeholder="https://…" />
              </div>
            </div>
          </section>

          <DialogFooter className="gap-3 pt-1 sm:space-x-0">
            <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => onOpenChange(false)}>{t("common.cancel", "Cancel")}</Button>
            <Button type="submit" className="w-full sm:w-auto" disabled={saving || !title.trim() || !description.trim()}>
              {saving ? t("settings.trustSaving", "Saving…") : job ? t("settings.save", "Save changes") : t("ui.postToWorkspace", "Post to Workspace")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
