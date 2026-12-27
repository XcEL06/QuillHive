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
  { value: 'freelance', label: 'Freelance' },
  { value: 'micro_contract', label: 'Contract' },
  { value: 'full_time', label: 'Full-time' },
  { value: 'collaboration', label: 'Collaboration' },
  { value: 'syndicate_funding', label: 'Funding' },
];

/**
 * Post / edit a Workspace opportunity. Lives inside Workspace — the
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
      toast({ title: 'Maximum budget must be at least the minimum.', variant: 'destructive' });
      return;
    }
    if (isPaid && (budgetMin.trim() || budgetMax.trim()) && !/^[A-Za-z]{3}$/.test(budgetCurrency.trim())) {
      toast({ title: 'Currency must be a 3-letter code, e.g. USD or NGN.', variant: 'destructive' });
      return;
    }
    if (applyUrl.trim() && !/^https?:\/\//i.test(applyUrl.trim())) {
      toast({ title: 'Apply URL must start with http:// or https://', variant: 'destructive' });
      return;
    }
    const expiryDate = expiresAt ? new Date(`${expiresAt}T23:59:59`) : null;
    if (!expiryDate || Number.isNaN(expiryDate.getTime()) || expiryDate <= new Date()) {
      toast({ title: 'Choose a future end date for this opportunity.', variant: 'destructive' });
      return;
    }
    if (expiryDate.getTime() > Date.now() + 366 * 24 * 60 * 60_000) {
      toast({ title: 'The end date must be within one year.', variant: 'destructive' });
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
          title: 'Submitted for review',
          description: 'Your listing mentions upfront-fee language, so it is being reviewed and is not visible to others yet. Edit it to remove that language if it was a mistake.',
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{job ? 'Edit opportunity' : 'Post a need'}</DialogTitle>
          <DialogDescription>
            This appears in Workspace, where creators can find and apply to it.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="job-title">Title</Label>
            <Input id="job-title" value={title} onChange={e => setTitle(e.target.value)} required maxLength={180} placeholder="e.g. Illustrator for a children's book" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-description">Description</Label>
            <Textarea id="job-description" value={description} onChange={e => setDescription(e.target.value)} required rows={5} placeholder="What do you need, what does done look like, any deadlines?" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="job-type">Type</Label>
              <select id="job-type" value={type} onChange={e => setType(e.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                {JOB_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-company">Company / project (optional)</Label>
              <Input id="job-company" value={companyName} onChange={e => setCompanyName(e.target.value)} maxLength={200} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-skills">Skills (comma-separated)</Label>
            <Input id="job-skills" value={skills} onChange={e => setSkills(e.target.value)} placeholder="illustration, storytelling" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="job-category">Category (optional)</Label>
              <Input id="job-category" value={category} onChange={e => setCategory(e.target.value)} maxLength={80} placeholder="e.g. Writing, Design, Tech" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-expires">Applications close</Label>
              <Input id="job-expires" type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} required />
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={remote} onChange={e => setRemote(e.target.checked)} /> Remote
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={isPaid} onChange={e => setIsPaid(e.target.checked)} /> Paid
            </label>
          </div>
          {!remote && (
            <div className="space-y-1.5">
              <Label htmlFor="job-location">Location</Label>
              <Input id="job-location" value={location} onChange={e => setLocation(e.target.value)} maxLength={200} />
            </div>
          )}
          {isPaid && (
            <div className="grid grid-cols-4 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="job-budget-min">Budget min</Label>
                <Input id="job-budget-min" type="number" min="0" step="0.01" value={budgetMin} onChange={e => setBudgetMin(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="job-budget-max">Budget max</Label>
                <Input id="job-budget-max" type="number" min="0" step="0.01" value={budgetMax} onChange={e => setBudgetMax(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="job-budget-currency">Currency</Label>
                <Input id="job-budget-currency" value={budgetCurrency} onChange={e => setBudgetCurrency(e.target.value.toUpperCase())} maxLength={3} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="job-budget-period">Per</Label>
                <select id="job-budget-period" value={budgetPeriod} onChange={e => setBudgetPeriod(e.target.value as 'fixed' | 'hourly')} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="fixed">Project</option>
                  <option value="hourly">Hour</option>
                </select>
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="job-fee-details">Fee &amp; payment terms (optional)</Label>
            <Textarea id="job-fee-details" value={feeDetails} onChange={e => setFeeDetails(e.target.value)} rows={2} maxLength={2000}
              placeholder="How and when you pay, e.g. half on start, half on delivery. Shown to you and to accepted applicants — never ask applicants to pay to apply." />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="job-apply-email">Apply email (optional)</Label>
              <Input id="job-apply-email" type="email" value={applyEmail} onChange={e => setApplyEmail(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-apply-url">Apply URL (optional)</Label>
              <Input id="job-apply-url" type="url" value={applyUrl} onChange={e => setApplyUrl(e.target.value)} placeholder="https://…" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving || !title.trim() || !description.trim()}>
              {saving ? 'Saving…' : job ? 'Save changes' : 'Post to Workspace'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
