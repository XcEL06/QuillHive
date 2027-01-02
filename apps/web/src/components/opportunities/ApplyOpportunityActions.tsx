import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { getStoredToken, apiFetch } from "@/lib/api";
import { ChevronDown, MessageSquare, Send } from "lucide-react";
import { useT } from "@/lib/i18n";

type ApplyMode = "apply" | "apply_and_message";

/**
 * Apply / re-apply actions. Status comes from the applications API
 * (scoped to this job): pending/accepted/completed show their state,
 * rejected/withdrawn applications can re-apply. Both plain Apply and
 * Apply + discuss fee go through a confirmation dialog first, nothing
 * is sent on the first click.
 */
export function ApplyOpportunityActions({ jobId, title, compact = false, externalHref, closed = false }: { jobId: number; title: string; compact?: boolean; externalHref?: string; closed?: boolean }) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ApplyMode>("apply");
  const [message, setMessage] = useState("");
  const [budget, setBudget] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [sending, setSending] = useState(false);
  const [appliedLocally, setAppliedLocally] = useState(false);
  const { data: applications = [] } = useQuery({
    queryKey: ["/api/jobs/applications", jobId],
    queryFn: async () => {
      const response = await apiFetch(`/api/jobs/applications?role=applicant&jobId=${jobId}&limit=5`);
      if (!response.ok) throw new Error("Could not load application status");
      const data = await response.json();
      return Array.isArray(data?.applications) ? data.applications : [];
    },
    enabled: Boolean(getStoredToken()),
    staleTime: 30_000,
  });
  const mine = applications.find((application: any) => application.jobId === jobId && application.isMine);
  const status: string | null = appliedLocally ? "pending" : mine?.status ?? null;
  const canReapply = status === "rejected" || status === "cancelled";
  const settled = status === "pending" || status === "accepted" || status === "completed";

  const openConfirm = (nextMode: ApplyMode) => {
    if (!getStoredToken()) { toast({ title: t("ui.signInToApply", "Sign in to apply"), variant: "destructive" }); return; }
    setMode(nextMode);
    setOpen(true);
  };

  const submit = async () => {
    if (closed || settled) return;
    if (mode === "apply_and_message" && !message.trim()) return;
    const proposedBudget = budget.trim() ? Number(budget) : undefined;
    if (proposedBudget !== undefined && (!Number.isFinite(proposedBudget) || proposedBudget <= 0)) {
      toast({ title: t("ui.proposedFeeMustBeAPositive", "Proposed fee must be a positive amount."), variant: "destructive" });
      return;
    }
    if (proposedBudget !== undefined && !/^[A-Za-z]{3}$/.test(currency.trim())) {
      toast({ title: t("ui.currencyMustBeA3Letter_b8d22e", "Currency must be a 3-letter code."), variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const res = await apiFetch(`/api/jobs/${jobId}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          message: message.trim() || undefined,
          proposedBudget,
          proposedCurrency: currency.trim().toUpperCase() || "USD",
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not apply");
      setAppliedLocally(true);
      void queryClient.invalidateQueries({ queryKey: ["/api/jobs/applications"] });
      toast({
        title: canReapply ? "Application re-sent" : mode === "apply" ? "Application sent" : "Application and message sent",
        description: t("ui.trackItUnderWorkspaceApplications", "Track it under Workspace → Applications."),
      });
      setOpen(false);
      setMessage("");
      setBudget("");
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not apply", variant: "destructive" });
    } finally { setSending(false); }
  };

  return <>
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
      {settled ? (
        <span className="flex items-center gap-2">
          <Badge variant="secondary">{status === "pending" ? t("ui.applied_733d43", "Applied") : status === "accepted" ? t("ui.accepted", "Accepted") : t("ui.completed", "Completed")}</Badge>
          <Link href="/workspace?tab=applications&role=applicant" className="text-[11px] underline">{t("ui.track", "Track")}</Link>
        </span>
      ) : closed ? <Badge variant="outline">{t("ui.closed", "Closed")}</Badge> : <>
        {canReapply && <Badge variant="outline">{status === "rejected" ? t("ui.rejected", "Rejected") : t("ui.withdrawn", "Withdrawn")}</Badge>}
        <div className="flex items-center">
          <Button size={compact ? "sm" : "default"} title={t("ui.applyIfYouCanDoThis", "Apply if you can do this work.")} aria-label={t("ui.applyIfYouCanDoThis_a80094", "Apply if you can do this work")} className="gap-1 whitespace-normal rounded-e-none text-center leading-tight" onClick={() => openConfirm("apply")} disabled={sending}>
            <Send className="h-3.5 w-3.5" /> {canReapply ? t("ui.reApply", "Re-apply") : t("ui.apply", "Apply")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size={compact ? "sm" : "default"} className="rounded-s-none border-s border-primary-foreground/20 px-2" disabled={sending} aria-label={t("ui.moreApplicationOptions", "More application options")}>
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => openConfirm("apply_and_message")}>
                <MessageSquare className="h-4 w-4" /> {t("ui.applyDiscussFee", "Apply + discuss fee")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <span className="basis-full text-[11px] leading-relaxed text-muted-foreground">
          {canReapply ? t("ui.youCanApplyAgainYourPrevious", "You can apply again, your previous application was closed.") : t("ui.applyIfYouCanDoThis", "Apply if you can do this work.")}
        </span>
      </>}
      {externalHref && !closed && <a href={externalHref} target={externalHref.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer" className="text-[10px] text-muted-foreground underline">{t("ui.externalApplication", "External application")}</a>}
    </div>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="gap-5 p-5 sm:max-w-lg sm:p-6">
        <DialogHeader className="space-y-2 pe-8 text-start">
          <DialogTitle>{canReapply ? t("ui.reApply", "Re-apply") : t("ui.apply", "Apply")} {t("ui.for", "for")} {title}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {mode === "apply"
              ? t("ui.confirmYourApplicationThePosterWill", "Confirm your application. The poster will see your profile and any note you add, nothing is sent until you confirm.")
              : t("ui.yourApplicationAndAMessageThread", "Your application and a message thread with the poster will be sent together.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor={`apply-message-${jobId}`}>{t("ui.messageToThePoster", "Message to the poster")}{mode === "apply" ? t("settings.optional", "(optional)") : ""}</Label>
            <Textarea id={`apply-message-${jobId}`} rows={5} value={message} onChange={(event) => setMessage(event.target.value)} placeholder={t("ui.introduceYourselfDiscussTheScopeAnd", "Introduce yourself, discuss the scope, and ask or propose a fee...")} />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-4">
            <div className="space-y-2"><Label htmlFor={`apply-budget-${jobId}`}>{t("ui.proposedFeeOrRate", "Proposed fee or rate")}</Label><Input id={`apply-budget-${jobId}`} type="number" min="0" step="0.01" value={budget} onChange={(event) => setBudget(event.target.value)} placeholder={t("common.optional", "Optional")} /></div>
            <div className="space-y-2"><Label htmlFor={`apply-currency-${jobId}`}>{t("income.currency", "Currency")}</Label><Input id={`apply-currency-${jobId}`} maxLength={3} value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} /></div>
          </div>
          <p className="rounded-md bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">{t("ui.neverPayAFeeToApply", "Never pay a fee to apply for work. QuillHive does not hold payment for Workspace work, agree scope and payment timing with the poster directly.")}</p>
        </div>
        <DialogFooter className="gap-3 pt-1 sm:space-x-0">
          <Button variant="outline" className="w-full sm:w-auto" onClick={() => setOpen(false)}>{t("common.cancel", "Cancel")}</Button>
          <Button className="w-full sm:w-auto" onClick={() => void submit()} disabled={sending || (mode === "apply_and_message" && !message.trim())}>
            <Send className="me-2 h-4 w-4" />{sending ? t("legal.contact.sending", "Sending...") : mode === "apply" ? t("ui.confirmApplication", "Confirm application") : t("ui.applyDiscussFee", "Apply + discuss fee")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
