import { useEffect, useState } from "react";
import { Briefcase, Loader2, Send, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";

/**
 * Invite a candidate to one of your opportunities (or invite someone by
 * username from a job you own).
 *
 * Endpoint contract (invite-to-job landing concurrently; degrades honestly):
 *   GET  /api/jobs?scope=mine&limit=50   -> { jobs: [...] } (existing scope)
 *   POST /api/collaboration/invite-to-job { jobId, userId?, username?,
 *        message? (<= 500 chars) }
 *        fallbacks: POST /api/jobs/:id/invite, POST /api/jobs/:id/invites
 */

export interface InviteJobOption {
  id: number;
  title: string;
  isActive?: boolean;
}

export function asJobOptions(payload: unknown): InviteJobOption[] {
  const rows = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as any).jobs)
      ? (payload as any).jobs
      : [];
  return rows
    .filter((row: any) => row && typeof row.id === "number" && typeof row.title === "string")
    .map((row: any) => ({ id: row.id, title: row.title, isActive: row.isActive }));
}

async function fetchJson(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const res = await apiFetch(path, init);
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

const ABSENT = [404, 405, 501];

export async function sendJobInvite(input: {
  jobId: number;
  userId?: number;
  username?: string;
  message?: string;
}): Promise<{ ok: boolean; status: number; data: any }> {
  const body = {
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.username ? { username: input.username } : {}),
    ...(input.message ? { message: input.message } : {}),
  };
  const attempts = [
    { path: "/api/collaboration/invite-to-job", payload: { jobId: input.jobId, ...body } },
    { path: `/api/jobs/${input.jobId}/invite`, payload: body },
    { path: `/api/jobs/${input.jobId}/invites`, payload: body },
  ];
  let result: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
  for (const attempt of attempts) {
    result = await fetchJson(attempt.path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(attempt.payload),
    });
    if (result.ok || !ABSENT.includes(result.status)) break;
  }
  return result;
}

function errorText(result: { status: number; data: any }, fallback: string): string {
  const message = result.data?.error ?? result.data?.message;
  // Human message only, never a raw HTTP status code for the user.
  return typeof message === "string" && message.trim() ? message : fallback;
}

/**
 * Candidate view entry point: pick one of your opportunities to invite
 * this person to.
 */
export function InviteCandidateToJobButton({
  userId, username, displayName, className,
}: {
  userId: number;
  username?: string;
  displayName?: string;
  className?: string;
}) {
  const t = useT();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<InviteJobOption[] | null>(null);
  const [jobsError, setJobsError] = useState("");
  const [jobId, setJobId] = useState<string>("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const name = displayName || username || t("workspace.thisCandidate", "this candidate");

  useEffect(() => {
    if (!open || jobs !== null) return;
    let cancelled = false;
    (async () => {
      const result = await fetchJson("/api/jobs?scope=mine&limit=50");
      if (cancelled) return;
      if (result.ok) {
        const options = asJobOptions(result.data).filter((job) => job.isActive !== false);
        setJobs(options);
        if (options.length > 0) setJobId(String(options[0].id));
      } else {
        setJobs([]);
        setJobsError(errorText(result, t("workspace.inviteJobsFailed", "Could not load your opportunities.")));
      }
    })();
    return () => { cancelled = true; };
  }, [open, jobs, t]);

  async function send() {
    if (!jobId) return;
    setSending(true);
    const result = await sendJobInvite({
      jobId: Number(jobId),
      userId,
      username,
      message: message.trim() || undefined,
    });
    setSending(false);
    if (result.ok) {
      setOpen(false);
      setMessage("");
      toast({ title: t("workspace.inviteSent", "Invite sent to {{name}}.", { name }) });
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("workspace.inviteUnavailable", "Inviting candidates to a job is not available yet.")
          : errorText(result, t("workspace.inviteFailed", "Could not send that invite.")),
        variant: "destructive",
      });
    }
  }

  return (
    <>
      <Button
        type="button" size="sm" variant="outline"
        className={className ?? "min-h-11 gap-1.5 text-xs"}
        onClick={() => setOpen(true)}
        aria-label={t("workspace.inviteToJobLabel", "Invite {{name}} to one of your opportunities", { name })}
      >
        <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
        {t("workspace.inviteToJob", "Invite to job")}
      </Button>
      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setJobs(null); setJobsError(""); } }}>
        <DialogContent className="gap-5 rounded-2xl p-5 sm:max-w-md sm:p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Briefcase className="h-5 w-5 text-primary" aria-hidden="true" />
              {t("workspace.inviteToJobTitle", "Invite {{name}}", { name })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace.inviteToJobHint", "Choose one of your opportunities. They get a notification and can apply from there.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            {jobs === null ? (
              <Skeleton className="h-11 rounded-xl" aria-label={t("common.loading", "Loading…")} />
            ) : jobsError ? (
              <p role="alert" className="text-sm text-destructive">{jobsError}</p>
            ) : jobs.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("workspace.inviteNoJobs", "You have no active opportunities to invite them to. Post one from Workspace → Opportunities first.")}
              </p>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="invite-job-select">{t("workspace.inviteJobLabel", "Opportunity")}</Label>
                <select
                  id="invite-job-select"
                  value={jobId}
                  onChange={(e) => setJobId(e.target.value)}
                  className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  {jobs.map((job) => (
                    <option key={job.id} value={job.id}>{job.title}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="invite-job-message">{t("workspace.inviteMessageLabel", "Message (optional)")}</Label>
              <Textarea
                id="invite-job-message" rows={3} maxLength={500}
                value={message} onChange={(e) => setMessage(e.target.value)}
                placeholder={t("workspace.inviteMessagePlaceholder", "Why this opportunity fits them…")}
              />
            </div>
          </div>
          <DialogFooter className="gap-3 sm:gap-0">
            <Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => setOpen(false)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button
              type="button" className="min-h-11 w-full gap-1.5 sm:w-auto"
              disabled={sending || !jobId || !jobs?.length}
              onClick={() => void send()}
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              {t("workspace.inviteSend", "Send invite")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Job view entry point (owner only): invite someone by username to this job.
 */
export function InviteToThisJobButton({ jobId, jobTitle }: { jobId: number; jobTitle?: string }) {
  const t = useT();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  async function send() {
    const clean = username.trim().replace(/^@/, "");
    if (!clean) return;
    setSending(true);
    const result = await sendJobInvite({
      jobId,
      username: clean,
      message: message.trim() || undefined,
    });
    setSending(false);
    if (result.ok) {
      setOpen(false);
      setUsername("");
      setMessage("");
      toast({ title: t("workspace.inviteSent", "Invite sent to {{name}}.", { name: `@${clean}` }) });
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("workspace.inviteUnavailable", "Inviting candidates to a job is not available yet.")
          : errorText(result, t("workspace.inviteFailed", "Could not send that invite.")),
        variant: "destructive",
      });
    }
  }

  return (
    <>
      <Button
        type="button" size="sm" variant="outline" className="min-h-11 gap-1.5"
        onClick={() => setOpen(true)}
        aria-label={jobTitle
          ? t("workspace.inviteToThisJobLabel", "Invite someone to {{title}}", { title: jobTitle })
          : t("workspace.inviteToJob", "Invite to job")}
      >
        <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
        {t("workspace.inviteCandidate", "Invite candidate")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-5 rounded-2xl p-5 sm:max-w-md sm:p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Briefcase className="h-5 w-5 text-primary" aria-hidden="true" />
              {jobTitle
                ? t("workspace.inviteToThisJobLabel", "Invite someone to {{title}}", { title: jobTitle })
                : t("workspace.inviteCandidate", "Invite candidate")}
            </DialogTitle>
            <DialogDescription>
              {t("workspace.inviteByUsernameHint", "Enter their QuillHive username. They get a notification and can apply from there.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="invite-username">{t("workspace.inviteUsernameLabel", "Username")}</Label>
              <Input
                id="invite-username" className="min-h-11" maxLength={60}
                placeholder="@username"
                value={username} onChange={(e) => setUsername(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void send(); } }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-this-job-message">{t("workspace.inviteMessageLabel", "Message (optional)")}</Label>
              <Textarea
                id="invite-this-job-message" rows={3} maxLength={500}
                value={message} onChange={(e) => setMessage(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter className="gap-3 sm:gap-0">
            <Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => setOpen(false)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button
              type="button" className="min-h-11 w-full gap-1.5 sm:w-auto"
              disabled={sending || !username.trim()}
              onClick={() => void send()}
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              {t("workspace.inviteSend", "Send invite")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
