import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import AdminRetention from "./AdminRetention";
import { adminLabel } from "./adminLabels";
import { useT } from "@/lib/i18n";

const EVENT_LABELS: Record<string, string> = {
  SYSTEM_ERROR: "Application error",
  DB_FAILURE: "Database issue",
  UPLOAD_FAILURE: "Upload failure",
  PUSH_FAILURE: "Notification delivery issue",
  SECURITY_ALERT: "Security alert",
  USER_EVENT: "User activity",
  ENGAGEMENT_METRIC: "Engagement update",
};

const METADATA_LABELS: Record<string, string> = {
  country: "Country",
  count: "Count",
  duration: "Duration",
  errorMessage: "Error detail",
  errorName: "Error type",
  groupId: "Group",
  ipMasked: "Masked IP",
  limit: "Limit",
  method: "Method",
  postId: "Post",
  reason: "Reason",
  route: "Route",
  service: "Service",
  source: "Source",
  statusCode: "Status code",
  threshold: "Threshold",
  type: "Activity",
  userId: "User ID",
  username: "Username",
};

function formatUptime(milliseconds: number) {
  const totalMinutes = Math.floor(milliseconds / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function severityVariant(severity: string) {
  if (severity === "critical" || severity === "high") return "destructive" as const;
  if (severity === "medium") return "secondary" as const;
  return "outline" as const;
}

export default function AdminMonitoring({ token, toast }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [health, setHealth] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logQuery, setLogQuery] = useState("");
  const [logAction, setLogAction] = useState("");
  const [logPage, setLogPage] = useState(1);
  const [logsLoading, setLogsLoading] = useState(false);
  const [blocked, setBlocked] = useState<any[]>([]);
  const [blockedTotal, setBlockedTotal] = useState(0);
  useEffect(() => {
    void Promise.all([fetchAdmin("/api/admin/monitoring/health"), fetchAdmin("/api/admin/monitoring/events")])
      .then(([h, e]) => { setHealth(h); setEvents(Array.isArray(e?.events) ? e.events : Array.isArray(e) ? e : []); })
      .catch((err) => toast({ title: "Could not load monitoring", description: err.message, variant: "destructive" }));
    // logs load in the effect below (filter + pagination)
    void fetchAdmin("/api/admin/blocked-emails?limit=50")
      .then((data) => { setBlocked(Array.isArray(data?.rows) ? data.rows : []); setBlockedTotal(Number(data?.total) || 0); })
      .catch((err) => toast({ title: "Could not load blocked emails", description: err.message, variant: "destructive" }));
  }, [fetchAdmin, toast]);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLogsLoading(true);
      const params = new URLSearchParams({ page: String(logPage), limit: "50" });
      if (logQuery.trim()) params.set("q", logQuery.trim());
      if (logAction.trim()) params.set("action", logAction.trim());
      void fetchAdmin(`/api/admin/logs?${params}`)
        .then((data) => { if (active) { setLogs(Array.isArray(data?.logs) ? data.logs : []); setLogsTotal(Number(data?.total) || 0); } })
        .catch((err) => { if (active) toast({ title: "Could not load admin logs", description: err.message, variant: "destructive" }); })
        .finally(() => { if (active) setLogsLoading(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [fetchAdmin, toast, logPage, logQuery, logAction]);
  const metrics = health?.metrics ?? {};
  const totals = health?.totals ?? {};
  const statusLabel = health?.status === "healthy" ? "Healthy" : health?.status === "degraded" ? "Needs attention" : health?.status === "warning" ? "Warning" : "Loading";

  return (
    <div className="space-y-6">
      <AdminRetention token={token} />
      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">System health</h2>
            <p className="mt-1 text-xs text-muted-foreground">Service availability and recent request activity.</p>
          </div>
          <Badge variant={health?.status === "healthy" ? "outline" : "destructive"} className="capitalize">{statusLabel}</Badge>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
          {[
            ["Running for", health ? formatUptime(health.uptimeMs ?? 0) : "--"],
            ["Requests, last 5 minutes", metrics.requests5m ?? 0],
            ["Errors, last 5 minutes", metrics.errors5m ?? 0],
            ["Recent error rate", `${Number(metrics.errorRatePct ?? 0).toFixed(1)}%`],
            ["Total application errors", totals.errors ?? 0],
            ["Upload failures", totals.uploadFailures ?? 0],
            ["Notification failures", totals.pushFailures ?? 0],
            ["Signups, last 5 minutes", metrics.signups5m ?? 0],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div>
            <h2 className="text-sm font-semibold">Recent system events</h2>
            <p className="mt-1 text-xs text-muted-foreground">Latest operational, security and user activity signals.</p>
          </div>
          <Badge variant="outline">{events.length} events</Badge>
        </div>
        {events.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No recent system events.</p>
        ) : (
          <div className="divide-y divide-border/60">
            {events.map((event, index) => (
              <article key={`${event.timestamp}-${event.type}-${index}`} className="space-y-2 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={severityVariant(event.severity)} >{adminLabel(event.severity, "Information")}</Badge>
                  <h3 className="text-sm font-medium">{EVENT_LABELS[event.type] || "System event"}</h3>
                  <Timestamp value={event.timestamp} mode="datetime" className="ms-auto text-xs text-muted-foreground" />
                </div>
                <p className="text-sm leading-relaxed text-muted-foreground">{event.message || "No additional description."}</p>
                {event.metadata && Object.entries(event.metadata).length > 0 && (
                  <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {Object.entries(event.metadata).map(([key, value]) => (
                      <div key={key} className="flex gap-1">
                        <dt className="font-medium">{METADATA_LABELS[key] || key.replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase())}:</dt>
                        <dd className="break-all">{String(value)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div>
            <h2 className="text-sm font-semibold">Admin action log</h2>
            <p className="mt-1 text-xs text-muted-foreground">Latest audited staff actions across moderation, money, settings, and support.</p>
          </div>
          <Badge variant="outline">{logsTotal.toLocaleString()} {t("ui.entries", "entries")}</Badge>
        </div>
        <div className="flex flex-wrap gap-2 pb-4">
          <Input value={logQuery} onChange={(event) => { setLogQuery(event.target.value); setLogPage(1); }} placeholder="Search action or details…" className="max-w-xs" aria-label="Search admin log" />
          <Input value={logAction} onChange={(event) => { setLogAction(event.target.value); setLogPage(1); }} placeholder="Exact action, e.g. user_banned" className="max-w-xs" aria-label="Filter by exact action" />
          {(logQuery || logAction) && <Button variant="outline" size="sm" onClick={() => { setLogQuery(""); setLogAction(""); setLogPage(1); }}>{t("search.clearFilters", "Clear filters")}</Button>}
        </div>
        {logsLoading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading admin actions…</p> : logs.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{logQuery || logAction ? "No admin actions match these filters." : t("ui.noAdminActionsRecordedYet", "No admin actions recorded yet.")}</p> : (
          <div className="divide-y divide-border/60">
            {logs.map((log) => (
              <article key={log.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 text-sm">
                <span className="font-medium">{adminLabel(log.action)}</span>
                <span className="text-xs text-muted-foreground">
                  {log.adminDisplayName || (log.adminUsername ? `@${log.adminUsername}` : t("ui.staff", "Staff"))}
                  {log.targetType ? ` · ${adminLabel(log.targetType)}${log.targetId ? ` #${log.targetId}` : ""}` : ""}
                </span>
                <Timestamp value={log.createdAt} mode="datetime" className="ms-auto text-xs text-muted-foreground" />
                {log.details && <p className="w-full truncate text-xs text-muted-foreground">{log.details}</p>}
              </article>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-3 pt-4">
          <p className="text-xs text-muted-foreground">{t("ui.page", "Page")} {logPage} {t("ui.of", "of")} {Math.max(1, Math.ceil(logsTotal / 50))} · {logsTotal.toLocaleString()} matching entries</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={logPage <= 1 || logsLoading} onClick={() => setLogPage((page) => page - 1)}>{t("common.previous", "Previous")}</Button>
            <Button variant="outline" size="sm" disabled={logPage * 50 >= logsTotal || logsLoading} onClick={() => setLogPage((page) => page + 1)}>{t("common.next", "Next")}</Button>
          </div>
        </div>
      </section>

      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div>
            <h2 className="text-sm font-semibold">Blocked email attempts</h2>
            <p className="mt-1 text-xs text-muted-foreground">Disposable or low-reputation addresses refused at signup.</p>
          </div>
          <Badge variant="outline">{blockedTotal.toLocaleString()} attempts</Badge>
        </div>
        {blocked.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No blocked email attempts.</p> : (
          <div className="divide-y divide-border/60">
            {blocked.map((row) => (
              <article key={row.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 text-sm">
                <span className="font-medium">{row.email}</span>
                <span className="text-xs text-muted-foreground">{row.reason} · reputation {row.reputationScore}</span>
                <Timestamp value={row.createdAt} mode="datetime" className="ms-auto text-xs text-muted-foreground" />
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}