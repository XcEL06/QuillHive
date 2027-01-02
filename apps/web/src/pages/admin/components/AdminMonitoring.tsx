import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { inspectTargetForReference, type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";
import { FlutterwaveProblemLines } from "@/components/payments/PaymentStatusCard";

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

export default function AdminMonitoring({ token, toast, currentUser }: AdminProps) {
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
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [payments, setPayments] = useState<any>(null);
  const [paymentsFailed, setPaymentsFailed] = useState(false);
  useEffect(() => {
    void Promise.all([fetchAdmin("/api/admin/monitoring/health"), fetchAdmin("/api/admin/monitoring/events")])
      .then(([h, e]) => { setHealth(h); setEvents(Array.isArray(e?.events) ? e.events : Array.isArray(e) ? e : []); })
      .catch((err) => toast({ title: t("admin.couldNotLoadMonitoring", "Could not load monitoring"), description: err.message, variant: "destructive" }));
    // logs load in the effect below (filter + pagination)
    // Payment configuration (missing variable NAMES only, never values).
    // Separate fetch: a failure here must not blank the rest of Monitoring,
    // and must not be reported as "payments not configured".
    void fetchAdmin("/api/health/payments")
      .then((data) => setPayments(data))
      .catch(() => setPaymentsFailed(true));
    void fetchAdmin("/api/admin/blocked-emails?limit=50")
      .then((data) => { setBlocked(Array.isArray(data?.rows) ? data.rows : []); setBlockedTotal(Number(data?.total) || 0); })
      .catch((err) => toast({ title: t("admin.couldNotLoadBlockedEmails", "Could not load blocked emails"), description: err.message, variant: "destructive" }));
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
        .catch((err) => { if (active) toast({ title: t("admin.couldNotLoadAdminLogs", "Could not load admin logs"), description: err.message, variant: "destructive" }); })
        .finally(() => { if (active) setLogsLoading(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [fetchAdmin, toast, logPage, logQuery, logAction]);
  const metrics = health?.metrics ?? {};
  const totals = health?.totals ?? {};
  const statusLabel = health?.status === "healthy" ? "Healthy" : health?.status === "degraded" ? "Needs attention" : health?.status === "warning" ? "Warning" : "Loading";

  return (
    <div className="space-y-6">
      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">{t("admin.systemHealth", "System health")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.serviceAvailabilityAndRecentRequestActivity", "Service availability and recent request activity.")}</p>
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


      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4" aria-label={t("admin.passkeysAndAuthenticator", "Passkeys and authenticator")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">{t("admin.passkeysAndAuthenticator", "Passkeys and authenticator")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.passkeyAuthenticatorConfigNote", "Why passkeys or authenticator codes can or cannot work. Hostnames and variable names only, secret values are never shown.")}</p>
          </div>
          <Badge variant={health?.security?.passkey?.status === "ok" && health?.security?.authenticator?.status === "ok" ? "outline" : "destructive"}>
            {!health?.security
              ? t("ui.loading", "Loading")
              : health.security.passkey.status === "error" || health.security.authenticator.status === "error"
                ? t("admin.needsAttention", "Needs attention")
                : health.security.passkey.status === "warning" || health.security.authenticator.status === "warning"
                  ? t("admin.checkWarnings", "Check warnings")
                  : t("admin.ready", "Ready")}
          </Badge>
        </div>
        {health?.security && (
          <div className="mt-4 space-y-3 text-sm">
            <p>
              <span className="font-medium">{t("admin.passkeyDomain", "Passkey domain:")}</span>{" "}
              <span className="font-mono text-xs">{health.security.passkey.rpId}</span>
              {" · "}
              <span className="font-medium">{t("admin.allowedSiteAddresses", "Allowed site addresses:")}</span>{" "}
              <span className="font-mono text-xs">{(health.security.passkey.allowedOrigins ?? []).join(", ")}</span>
              {" · "}
              <span className="font-medium">{t("admin.featureFlag", "Feature flag:")}</span>{" "}
              {health.security.passkey.flagEnabled === null
                ? t("admin.unknown", "unknown")
                : health.security.passkey.flagEnabled
                  ? t("settings.enabled", "Enabled")
                  : t("settings.disabled", "Disabled")}
            </p>
            <p>
              <span className="font-medium">{t("admin.authenticatorKeySource", "Authenticator encryption key:")}</span>{" "}
              <span className="font-mono text-xs">{health.security.authenticator.keySource}</span>
            </p>
            {[...(health.security.passkey.problems ?? []), ...(health.security.authenticator.problems ?? [])].map((line: string) => (
              <p key={line} role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">{line}</p>
            ))}
            {[...(health.security.passkey.warnings ?? []), ...(health.security.authenticator.warnings ?? [])].map((line: string) => (
              <p key={line} className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">{line}</p>
            ))}
          </div>
        )}
      </section>

      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4" aria-label={t("admin.payments", "Payments")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">{t("admin.payments", "Payments")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.whyPromotionsBoostAdsCanOr", "Why Promotions/Boost/Ads can or cannot take a payment. Variable names only, values are never shown.")}</p>
          </div>
          <Badge variant={payments?.status === "ok" ? "outline" : "destructive"}>
            {paymentsFailed ? t("admin.checkFailed", "Check failed") : !payments ? t("ui.loading", "Loading") : payments.status === "ok" ? t("admin.atLeastOneProviderReady", "At least one provider ready") : t("admin.notConfigured", "Not configured")}
          </Badge>
        </div>
        {paymentsFailed ? (
          <p className="mt-4 text-sm text-muted-foreground">{t("admin.couldNotLoadPaymentHealthFrom", "Could not load payment health from the API. This does not prove payments are unconfigured, refresh, and check the API is up.")}</p>
        ) : !payments ? (
          <p className="mt-4 text-sm text-muted-foreground">{t("admin.checkingPaymentConfiguration", "Checking payment configuration…")}</p>
        ) : (
          <div className="mt-5 space-y-4">
            {([
              {
                name: "Flutterwave",
                ready: payments.flutterwave?.checkout_ready,
                mode: payments.flutterwave?.mode,
                detail: t("admin.boostAdsCheckoutWorkspaceServicesWebhook", "Boost/Ads checkout {{v1}} · Workspace services {{v2}} · Webhook {{v3}} via {{v4}}", { v1: payments.flutterwave?.checkout_ready ? "ready" : "not ready", v2: payments.flutterwave?.workspace_ready ? "ready" : "not ready (also needs the encryption key)", v3: payments.flutterwave?.webhook_url_path, v4: payments.flutterwave?.webhook_env }),
                missing: payments.flutterwave?.missing_env ?? [],
                warnings: payments.flutterwave?.warnings ?? [],
                problems: payments.flutterwave?.problems ?? [],
                sources: payments.flutterwave?.sources ?? null,
                shadowed: payments.flutterwave?.shadowed_env ?? [],
                webhookUrl: payments.flutterwave?.webhook_url ?? null,
                precedence: payments.flutterwave?.precedence ?? null,
              },
              {
                name: "Stripe",
                ready: payments.stripe?.flows?.boost || payments.stripe?.flows?.ads || payments.stripe?.flows?.workspace,
                mode: payments.stripe?.mode,
                detail: t("admin.boostAdsWorkspaceWebhooks", "Boost {{v1}} · Ads {{v2}} · Workspace {{v3}} · Webhooks {{v4}}", { v1: payments.stripe?.flows?.boost ? "ready" : "not ready", v2: payments.stripe?.flows?.ads ? "ready" : "not ready", v3: payments.stripe?.flows?.workspace ? "ready" : "not ready", v4: (payments.stripe?.webhook_url_paths ?? []).join(", ") }),
                missing: payments.stripe?.missing_env ?? [],
                warnings: payments.stripe?.warnings ?? [],
                problems: [],
                sources: null,
                shadowed: [],
                webhookUrl: null,
                precedence: null,
              },
            ] as const).map((provider) => (
              <div key={provider.name} className="rounded-lg border border-border/60 bg-muted/20 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">{provider.name}</h3>
                  <Badge variant={provider.ready ? "outline" : "destructive"}>
                    {provider.ready ? t("admin.configured", "Configured{{v1}}", { v1: provider.mode && provider.mode !== "unconfigured" ? ` · ${provider.mode} mode` : "" }) : t("admin.notConfigured", "Not configured")}
                  </Badge>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{provider.detail}</p>
                {provider.missing.length > 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    
                    {t("admin.missingEnvironmentVariables", "Missing environment variables:")}{" "}
                    {provider.missing.map((name: string) => (
                      <code key={name} className="me-1.5 rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">{name}</code>
                    ))}
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">{t("admin.noRequiredVariablesMissing", "No required variables missing.")}</p>
                )}
                {provider.problems.length > 0 ? (
                  <FlutterwaveProblemLines problems={provider.problems} />
                ) : (
                  provider.warnings.map((warning: string) => (
                    <p key={warning} className="mt-2 text-xs text-amber-600 dark:text-amber-400">{warning}</p>
                  ))
                )}
                {provider.sources && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t("admin.flutterwaveEnvSources", "Variables in use (names only): public {{publicKey}}, secret {{secretKey}}, encryption {{encryptionKey}}, webhook {{webhookHash}}.", {
                      publicKey: provider.sources.publicKey ?? t("admin.notSet", "not set"),
                      secretKey: provider.sources.secretKey ?? t("admin.notSet", "not set"),
                      encryptionKey: provider.sources.encryptionKey ?? t("admin.notSet", "not set"),
                      webhookHash: provider.sources.webhookHash ?? t("admin.notSet", "not set"),
                    })}
                  </p>
                )}
                {provider.webhookUrl && (
                  <p className="mt-2 break-all text-xs text-muted-foreground">
                    {t("admin.flutterwaveWebhookUrl", "Register this exact webhook URL in Flutterwave dashboard Settings, Webhooks:")} {" "}
                    <code className="rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">{provider.webhookUrl}</code>
                  </p>
                )}
                {provider.precedence && (
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{provider.precedence}</p>
                )}
              </div>
            ))}
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p><span className="font-medium text-foreground">{t("admin.whereToSetThem", "Where to set them:")}</span> {payments.setup?.where}</p>
              <p><span className="font-medium text-foreground">{t("admin.testModeFirst", "Test mode first:")}</span> {payments.setup?.test_mode}</p>
              <p>{payments.setup?.flutterwave_webhook}</p>
              {payments.setup?.flutterwave_env && <p>{payments.setup.flutterwave_env}</p>}
              <p>{payments.setup?.stripe_webhooks}</p>
              <p>{t("admin.flutterwaveAliasesFLUTTERWAVEPUBLICKEYFLUTTERWAVE", "Flutterwave aliases FLUTTERWAVE_PUBLIC_KEY / FLUTTERWAVE_SECRET_KEY / FLUTTERWAVE_ENCRYPTION_KEY are also accepted; blank variables count as missing. After adding variables, redeploy/restart the API and re-check this section.")}</p>
            </div>
          </div>
        )}
      </section>

      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div>
            <h2 className="text-sm font-semibold">{t("admin.recentSystemEvents", "Recent system events")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.latestOperationalSecurityAndUserActivity", "Latest operational, security and user activity signals.")}</p>
          </div>
          <Badge variant="outline">{events.length} events</Badge>
        </div>
        {events.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("admin.noRecentSystemEvents", "No recent system events.")}</p>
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
                    {Object.entries(event.metadata).map(([key, value]) => {
                      const reference = key === "userId" ? inspectTargetForReference("user", Number(value))
                        : key === "postId" ? inspectTargetForReference("post", Number(value))
                        : key === "groupId" ? inspectTargetForReference("group", Number(value))
                        : null;
                      return (
                      <div key={key} className="flex gap-1">
                        <dt className="font-medium">{METADATA_LABELS[key] || key.replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase())}:</dt>
                        <dd className="break-all">{reference
                          ? <button type="button" onClick={() => setInspectTarget(reference)} className="font-medium text-primary hover:underline">{String(value)}</button>
                          : String(value)}</dd>
                      </div>
                      );
                    })}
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
            <h2 className="text-sm font-semibold">{t("admin.adminActionLog", "Admin action log")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.latestAuditedStaffActionsAcrossModeration", "Latest audited staff actions across moderation, money, settings, and support.")}</p>
          </div>
          <Badge variant="outline">{logsTotal.toLocaleString()} {t("ui.entries", "entries")}</Badge>
        </div>
        <div className="flex flex-wrap gap-2 pb-4">
          <Input value={logQuery} onChange={(event) => { setLogQuery(event.target.value); setLogPage(1); }} placeholder={t("admin.searchActionOrDetails", "Search action or details…")} className="max-w-xs" aria-label={t("admin.searchAdminLog", "Search admin log")} />
          <Input value={logAction} onChange={(event) => { setLogAction(event.target.value); setLogPage(1); }} placeholder={t("admin.exactActionEGUserBanned", "Exact action, e.g. user_banned")} className="max-w-xs" aria-label={t("admin.filterByExactAction", "Filter by exact action")} />
          {(logQuery || logAction) && <Button variant="outline" size="sm" onClick={() => { setLogQuery(""); setLogAction(""); setLogPage(1); }}>{t("search.clearFilters", "Clear filters")}</Button>}
        </div>
        {logsLoading ? <p className="py-8 text-center text-sm text-muted-foreground">{t("admin.loadingAdminActions", "Loading admin actions…")}</p> : logs.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{logQuery || logAction ? t("admin.noAdminActionsMatchTheseFilters", "No admin actions match these filters.") : t("ui.noAdminActionsRecordedYet", "No admin actions recorded yet.")}</p> : (
          <div className="divide-y divide-border/60">
            {logs.map((log) => {
              const target = inspectTargetForReference(log.targetType, log.targetId);
              return (
              <article key={log.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 text-sm">
                <span className="font-medium">{adminLabel(log.action)}</span>
                <span className="text-xs text-muted-foreground">
                  {log.adminId
                    ? <button type="button" onClick={() => setInspectTarget({ kind: "user", id: log.adminId })} className="font-medium text-primary hover:underline">{log.adminDisplayName || (log.adminUsername ? `@${log.adminUsername}` : t("ui.staff", "Staff"))}</button>
                    : log.adminDisplayName || (log.adminUsername ? `@${log.adminUsername}` : t("ui.staff", "Staff"))}
                  {log.targetType ? <> · {target
                    ? <button type="button" onClick={() => setInspectTarget(target)} className="font-medium text-primary hover:underline">{t("admin.inspect", "Inspect")} {adminLabel(log.targetType).toLowerCase()}{log.targetId ? ` #${log.targetId}` : ""}</button>
                    : `${adminLabel(log.targetType)}${log.targetId ? ` #${log.targetId}` : ""}`}</> : ""}
                </span>
                <Timestamp value={log.createdAt} mode="datetime" className="ms-auto text-xs text-muted-foreground" />
                {log.details && <p className="w-full truncate text-xs text-muted-foreground">{log.details}</p>}
              </article>
              );
            })}
          </div>
        )}
        <div className="flex items-center justify-between gap-3 pt-4">
          <p className="text-xs text-muted-foreground">{t("ui.page", "Page")} {logPage} {t("ui.of", "of")} {Math.max(1, Math.ceil(logsTotal / 50))} · {logsTotal.toLocaleString()}  {t("admin.matchingEntries", "matching entries")}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={logPage <= 1 || logsLoading} onClick={() => setLogPage((page) => page - 1)}>{t("common.previous", "Previous")}</Button>
            <Button variant="outline" size="sm" disabled={logPage * 50 >= logsTotal || logsLoading} onClick={() => setLogPage((page) => page + 1)}>{t("common.next", "Next")}</Button>
          </div>
        </div>
      </section>

      <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div>
            <h2 className="text-sm font-semibold">{t("admin.blockedEmailAttempts", "Blocked email attempts")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.disposableOrLowReputationAddressesRefused", "Disposable or low-reputation addresses refused at signup.")}</p>
          </div>
          <Badge variant="outline">{blockedTotal.toLocaleString()} attempts</Badge>
        </div>
        {blocked.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t("admin.noBlockedEmailAttempts", "No blocked email attempts.")}</p> : (
          <div className="divide-y divide-border/60">
            {blocked.map((row) => (
              <article key={row.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 text-sm">
                <span className="font-medium">{row.email}</span>
                <span className="text-xs text-muted-foreground">{row.reason}  {t("admin.reputation", "· reputation")} {row.reputationScore}</span>
                <Timestamp value={row.createdAt} mode="datetime" className="ms-auto text-xs text-muted-foreground" />
              </article>
            ))}
          </div>
        )}
      </section>
          <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
    </div>
  );
}
