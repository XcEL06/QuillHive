import { useState } from 'react';
import { Flag } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { apiUrl, getStoredToken, apiFetch } from '@/lib/api';
import { useT, useI18n } from "@/lib/i18n";

type ReportTarget = 'post' | 'comment' | 'user' | 'message' | 'job' | 'group' | 'library_entry' | 'series' | 'chain' | 'service' | 'portfolio_item' | 'other';

type ReportDialogProps = {
  targetType: ReportTarget;
  targetId: number;
  label?: string;
  className?: string;
};

const reasons = [
  { value: 'scam_fraud', get label() { return useI18n.getState().t("ui.scamFraud", "Scam/Fraud"); } },
  { value: 'impersonation', get label() { return useI18n.getState().t("ui.fakeProfile", "Fake profile"); } },
  { value: 'harassment', get label() { return useI18n.getState().t("ui.harassment", "Harassment"); } },
  { value: 'spam', get label() { return useI18n.getState().t("ui.spam", "Spam"); } },
  { value: 'other', get label() { return useI18n.getState().t("profile.otherIdentity", "Other"); } },
] as const;

export function ReportDialog({
  targetType,
  targetId,
  label = 'Report',
  className,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}: ReportDialogProps & { open?: boolean; onOpenChange?: (open: boolean) => void; hideTrigger?: boolean }) {
  const t = useT();
  const { toast } = useToast();
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const [reason, setReason] = useState<(typeof reasons)[number]['value']>('spam');
  const [details, setDetails] = useState('');
  const [sending, setSending] = useState(false);

  const submit = async () => {
    setSending(true);
    try {
      const response = await apiFetch('/api/support/report', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(getStoredToken() ? { Authorization: `Bearer ${getStoredToken()}` } : {}),
        },
        body: JSON.stringify({ targetType, targetId, reason, category: reason, details: details.trim() || undefined }),
      });
      if (!response.ok) throw new Error('Could not submit report');
      setOpen(false);
      setDetails('');
      toast({ title: t("post.reportSubmitted", "Report submitted"), description: t("ui.thanksOurTeamWillReviewIt", "Thanks. Our team will review it.") });
    } catch {
      toast({ title: t("ui.couldNotSubmitReport", "Could not submit report"), variant: 'destructive' });
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {!hideTrigger && <Button type="button" variant="outline" size="sm" className={className} onClick={() => setOpen(true)}>
        <Flag className="me-1.5 h-3.5 w-3.5" /> {label}
      </Button>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("profile.report", "Report")} {targetType.replace(/_/g, ' ')}</DialogTitle>
            <DialogDescription>{t("ui.chooseAReasonAndAddContext", "Choose a reason and add context if helpful.")}</DialogDescription>
          </DialogHeader>
          <label className="space-y-1.5 text-sm font-medium">
            {t("strikes.reason", "Reason")}
            <select value={reason} onChange={(event) => setReason(event.target.value as typeof reason)} className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base sm:min-h-10 sm:text-sm">
              {reasons.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <Textarea value={details} onChange={(event) => setDetails(event.target.value)} placeholder={t("ui.optionalDetails", "Optional details")} maxLength={2_000} rows={4} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("common.cancel", "Cancel")}</Button>
            <Button type="button" onClick={() => void submit()} disabled={sending}>{sending ? t("legal.contact.sending", "Sending...") : t("ui.sendReport", "Send report")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
