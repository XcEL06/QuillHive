import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import {
  Plus, Trash2, DollarSign,
  FileText, Users, Sparkles, Copy, Check
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api';
import { useT } from "@/lib/i18n";
import { useFeature } from "@/lib/features";

interface Milestone {
  id: string;
  title: string;
  description: string;
  amount: string;
}

interface Collaborator {
  displayName: string;
  share: number;
}

interface SmartProjectDraftProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  defaultTitle?: string;
  collaborators?: Collaborator[];
}

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

export function SmartProjectDraft({ open, onOpenChange, defaultTitle = '', collaborators = [] }: SmartProjectDraftProps) {
  const t = useT();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const { toast } = useToast();
  const [projectTitle, setProjectTitle] = useState(defaultTitle);
  const [currency, setCurrency]         = useState('USD');
  const [totalBudget, setTotalBudget]   = useState('');
  const [milestones, setMilestones]     = useState<Milestone[]>([
    { id: uid(), title: t("ui.discoveryBrief", "Discovery & Brief"), description: t("ui.scopeAlignmentReferenceGatheringProjectKick", "Scope alignment, reference gathering, project kick-off"), amount: '' },
    { id: uid(), title: t("ui.delivery", "Delivery"),          description: t("ui.completedDeliverableSubmittedForReview", "Completed deliverable submitted for review"),              amount: '' },
  ]);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const addMilestone = () =>
    setMilestones(prev => [...prev, { id: uid(), title: '', description: '', amount: '' }]);

  const removeMilestone = (id: string) =>
    setMilestones(prev => prev.filter(m => m.id !== id));

  const updateMilestone = (id: string, field: keyof Milestone, value: string) =>
    setMilestones(prev => prev.map(m => m.id === id ? { ...m, [field]: value } : m));

  const totalAllocated = milestones.reduce((sum, m) => sum + (parseFloat(m.amount) || 0), 0);
  const totalVal        = parseFloat(totalBudget) || 0;
  const remainingBudget = totalVal - totalAllocated;

  const autoSplit = () => {
    if (!totalVal || milestones.length === 0) return;
    const each = (totalVal / milestones.length).toFixed(2);
    setMilestones(prev => prev.map(m => ({ ...m, amount: each })));
  };

  const generateContractText = () => {
    const lines = [
      `SMART PROJECT AGREEMENT - QuillHive`,
      ``,
      `Project: ${projectTitle || '(untitled)'}`,
      t("ui.totalBudget2", "Total Budget: {{v1}} {{v2}}", { v1: currency, v2: totalBudget || '0' }),
      `Platform Commission: 0% (QuillHive charges no take-rate)`,
      ``,
      `MILESTONES`,
      ...milestones.map((m, i) => `  ${i + 1}. ${m.title} - ${currency} ${m.amount || '0'}\n     ${m.description}`),
    ];

    if (collaborators.length > 1) {
      lines.push(``, `FEE SPLIT`);
      collaborators.forEach(c => lines.push(`  • ${c.displayName}: ${c.share}%`));
    }

    lines.push(
      ``,
      `PAYMENT TERMS`,
      `  QuillHive does not hold escrow for this draft; payment is arranged directly between the parties.`,
      `  Standard processor fee (≈2.9% + $0.30) applied at payout.`,
      `  Zero platform commission by QuillHive.`,
      ``,
      t("ui.generatedViaQuillHiveSmartProjectDraft", "Generated {{v1}} via QuillHive Smart Project Draft", { v1: new Date().toLocaleDateString() })
    );
    return lines.join('\n');
  };

  const saveDraft = async () => {
    setSaving(true);
    try {
      const body = JSON.stringify({
        title: projectTitle,
        currency,
        totalBudget: totalVal || null,
        milestones: milestones.map(m => ({
          title: m.title,
          description: m.description,
          amount: m.amount ? Number(m.amount) : null,
        })),
        collaborators,
      });
      const res = await apiFetch(
        draftId ? `/api/collaboration/project-drafts/${draftId}` : "/api/collaboration/project-drafts",
        { method: draftId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not save draft");
      if (data?.draft?.id) setDraftId(data.draft.id);
      toast({ title: t("ui.draftSaved", "Draft saved") });
      onOpenChange(false);
    } catch (error) {
      toast({
        title: t("ui.couldNotSaveDraft", "Could not save draft"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const copyContract = () => {
    navigator.clipboard.writeText(generateContractText()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      toast({ title: t("ui.contractCopiedToClipboard", "Contract copied to clipboard") });
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="px-5 pt-5 pb-5 border-b border-border/60 sm:px-6 sm:pt-6">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-500 flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5 text-white" />
            </div>
            <div>
              <DialogTitle className="text-lg font-bold">{t("ui.smartProjectDraft", "Smart Project Draft")}</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {t("ui.milestonesAndFeeSplitSavedTo", "Milestones and fee split, saved to your account")}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="px-5 py-5 space-y-6 sm:px-6 sm:py-6">
          {/* Project Title + Budget */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div className="space-y-2">
              <Label className="text-xs font-semibold">{t("ui.projectTitle", "Project Title")}</Label>
              <Input
                value={projectTitle}
                onChange={e => setProjectTitle(e.target.value)}
                placeholder={t("ui.eGBrandNarrativeVideo", "e.g. Brand Narrative Video")}
                className="h-11 rounded-xl text-sm sm:h-10"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold">{t("ui.totalBudget", "Total Budget")}</Label>
              <div className="flex gap-3">
                <select
                  value={currency}
                  onChange={e => setCurrency(e.target.value)}
                  className="min-h-11 w-20 rounded-xl border border-border/60 bg-background px-2 text-base sm:min-h-10 sm:text-sm"
                >
                  {['USD', 'EUR', 'GBP', 'CAD'].map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <Input
                  type="number"
                  min={0}
                  placeholder="0.00"
                  value={totalBudget}
                  onChange={e => setTotalBudget(e.target.value)}
                  className="h-11 min-w-0 rounded-xl flex-1 text-sm sm:h-10"
                />
              </div>
            </div>
          </div>

          {/* Collaborator split (if multi-creator) */}
          {collaborators.length > 1 && (
            <div className="rounded-xl border border-border/60 bg-muted/30 p-5 sm:p-6">
              <div className="flex items-center gap-2 mb-4">
                <Users className="w-4 h-4 text-primary" />
                <p className="text-sm font-semibold">{t("ui.autoSplitForCollective", "Auto-Split for Collective")}</p>
              </div>
              <div className="space-y-3">
                {collaborators.map(c => {
                  const amount = totalVal ? ((c.share / 100) * totalVal).toFixed(2) : '-';
                  return (
                    <div key={c.displayName} className="flex flex-wrap items-center justify-between gap-3 text-sm">
                      <span className="font-medium">{c.displayName}</span>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="text-[10px]">{c.share}%</Badge>
                        <span className="text-muted-foreground">{currency} {amount}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Milestones */}
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Label className="text-sm font-semibold">{t("ui.milestonesDeliverables", "Milestones & Deliverables")}</Label>
              <div className="flex flex-wrap gap-3">
                {totalVal > 0 && (
                  <Button type="button" size="sm" variant="outline" onClick={autoSplit} className="min-h-11 px-3 text-xs rounded-lg gap-1 sm:min-h-9">
                    <Sparkles className="w-3 h-3" /> {t("ui.autoSplit", "Auto-split")}
                  </Button>
                )}
                <Button type="button" size="sm" variant="outline" onClick={addMilestone} className="min-h-11 px-3 text-xs rounded-lg gap-1 min-w-[44px] sm:min-h-9">
                  <Plus className="w-3 h-3" /> {t("settings.add", "Add")}
                </Button>
              </div>
            </div>
            {milestones.map((m, idx) => (
              <div key={m.id} className="rounded-xl border border-border/60 bg-card p-5 space-y-3 sm:p-6">
                <div className="flex items-start justify-between gap-3">
                  <span className="text-xs font-semibold text-muted-foreground mt-0.5">#{idx + 1}</span>
                  <div className="flex-1 space-y-3 min-w-0">
                    <Input
                      placeholder={t("ui.milestoneTitle", "Milestone title")}
                      value={m.title}
                      onChange={e => updateMilestone(m.id, 'title', e.target.value)}
                      className="h-11 rounded-lg text-sm sm:h-10"
                    />
                    <Textarea
                      placeholder={t("ui.whatMustBeDelivered", "What must be delivered?")}
                      value={m.description}
                      onChange={e => updateMilestone(m.id, 'description', e.target.value)}
                      className="rounded-lg p-3 text-sm leading-relaxed min-h-[72px]"
                    />
                    <div className="flex items-center gap-3">
                      <DollarSign className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <Input
                        type="number"
                        min={0}
                        placeholder={t("income.amount", "Amount")}
                        value={m.amount}
                        onChange={e => updateMilestone(m.id, 'amount', e.target.value)}
                        className="h-11 min-w-0 flex-1 rounded-lg text-sm sm:h-10 sm:w-32 sm:flex-none"
                      />
                      <span className="text-xs text-muted-foreground">{currency}</span>
                    </div>
                  </div>
                  {milestones.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeMilestone(m.id)}
                      className="text-muted-foreground hover:text-destructive transition-colors p-1 min-w-[44px] min-h-[44px] flex shrink-0 items-center justify-center rounded-lg"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {totalVal > 0 && (
              <div className={`flex flex-wrap justify-between gap-3 text-xs px-1 font-medium ${remainingBudget < 0 ? 'text-rose-500' : 'text-muted-foreground'}`}>
                <span>{t("ui.allocated", "Allocated:")} {currency} {totalAllocated.toFixed(2)}</span>
                <span>{t("ui.remaining_c2221b", "Remaining:")} {currency} {remainingBudget.toFixed(2)}</span>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-2xl border border-border/60 bg-card p-5 sm:p-6">
            <p className="text-sm font-semibold">{t("ui.noEscrowIsHeld", "No escrow is held")}</p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {creatorIncomeEnabled
                ? t("ui.thisDraftRecordsMilestonesAndThe", "This draft records milestones and the fee split only. QuillHive does not collect or hold payment for it, arrange payment directly, or use a paid service listing in Workspace, where the buyer pays QuillHive through the gateway and earnings stay pending in QuillHive's ledger until completion.")
                : t("ui.thisDraftRecordsMilestonesEarningsOff", "This draft records milestones and the fee split only. QuillHive does not collect or hold Workspace earnings right now, and paid service checkout is switched off. Arrange any payment directly with the other party.")}
            </p>
          </div>

          <p className="text-xs leading-relaxed text-muted-foreground border-t border-border pt-4">
            {t("ui.quillHiveHelpsYouDiscoverAndConnect", "QuillHive helps you discover and connect with opportunities. Any payment arrangement is made directly between you and the other party, QuillHive does not process, hold, or guarantee any payment made outside the platform. Always verify who you're working with before sending money or sensitive information.")}
          </p>

          {/* Actions */}
          <div className="flex flex-col gap-3 pt-1 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              onClick={copyContract}
              className="h-11 w-full rounded-xl gap-2 text-sm sm:flex-1"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
              {copied ? t("common.copied", "Copied!") : t("ui.copyContract", "Copy Contract")}
            </Button>
            <Button
              type="button"
              onClick={() => void saveDraft()}
              disabled={saving}
              className="h-11 w-full rounded-xl text-sm sm:flex-1"
            >
              {saving ? t("settings.trustSaving", "Saving…") : t("ui.saveDraft", "Save Draft")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
