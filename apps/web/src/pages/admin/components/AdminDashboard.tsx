import { useEffect, useState } from "react";
import {
  Activity, ArrowDownRight, ArrowUpRight, BookOpen, Briefcase, CircleDollarSign,
  Download, FileText, Flag, Globe2, LifeBuoy, RefreshCw, ShieldCheck, UserPlus, Users,
} from "lucide-react";
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { inspectTargetForReference, type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";
import { useFeature } from "@/lib/features";

type Dashboard = {
  generatedAt: string;
  rangeDays: number;
  granularity: string;
  kpis: Record<string, number | null>;
  money: Record<string, number>;
  queues: Record<string, number>;
  series: Array<{ bucket: string; signups: number; posts: number }>;
  signupsByCountry: Array<{ country: string | null; signups: number; sharePercent: number }>;
  countryNote: string;
  recentAdminActions: Array<{ action: string; targetType: string; targetId?: number | null; adminId?: number | null; adminUsername: string; createdAt: string }>;
  featureFlags: { enabled: number; total: number; enabledKeys: string[] };
  health: { api: string; uptimeSeconds: number };
};
type Retention = { overall?: { d1: { rate: number | null }; d7: { rate: number | null }; d30: { rate: number | null } } };

const RANGES = [7, 30, 90, 365] as const;
const fmt = (v: number | null | undefined) => (v == null ? "-" : Number(v).toLocaleString());
const money = (cents: number | undefined) =>
  cents == null ? "-" : `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const countryName = (code: string | null) => {
  if (!code) return "Unknown";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

export default function AdminDashboard({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const fetchAdmin = useAdminFetch(token);
  const [range, setRange] = useState<number>(30);
  const [data, setData] = useState<Dashboard | null>(null);
  const [retention, setRetention] = useState<Retention | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void Promise.allSettled([
      fetchAdmin(`/api/admin/dashboard?range=${range}${refreshKey ? "&refresh=1" : ""}`),
      fetchAdmin("/api/admin/retention?weeks=12"),
    ]).then(([dash, ret]) => {
      if (!active) return;
      if (dash.status === "fulfilled") setData(dash.value);
      else toast({ title: t("ui.dashboardDataUnavailable", "Dashboard data unavailable"), description: t("ui.refreshOrOpenTheRelevantTab", "Refresh or open the relevant tab to retry."), variant: "destructive" });
      if (ret.status === "fulfilled") setRetention(ret.value);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fetchAdmin, toast, range, refreshKey]);

  const downloadCsv = async () => {
    try {
      const res = await apiFetch(`/api/admin/dashboard/signups.csv?range=${range}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Export failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `quillhive-signups-${range}d.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: t("ui.cSVExportFailed", "CSV export failed"), variant: "destructive" });
    }
  };

  const k = data?.kpis ?? {};
  const change = k.signupsChangePercent;
  const cards = [
    ["Total users", k.totalUsers, Users, data ? `Excl. ${fmt(k.aiUsers)} AI · ${fmt(k.officialAccounts)} official` : "Unavailable", "users"],
    ["Signups today", k.signupsToday, UserPlus, `7d ${fmt(k.signups7d)} · 30d ${fmt(k.signups30d)}`, "users"],
    [t("admin.signupsD", "Signups · {{v1}}d", { v1: range }), k.signupsRange, UserPlus, change == null ? "No previous-period baseline" : `${change >= 0 ? "+" : ""}${change}% vs previous ${range}d`, "users"],
    ["Active sign-ins", k.dau, Activity, t("admin.dAUWAUMAU", "DAU · WAU {{v1}} · MAU {{v2}}", { v1: fmt(k.wau), v2: fmt(k.mau) }), "monitoring"],
    ["Published posts", k.totalPosts, FileText, `${fmt(k.postsRange)} in last ${range}d`, "content"],
    ["Groups", k.totalGroups, Users, "Archived excluded", "groups"],
    ["Open jobs", k.openJobs, Briefcase, `${fmt(k.applicationsRange)} applications · ${range}d`, "opportunities"],
    ["Platform revenue (Boost+Ads)", undefined, CircleDollarSign, data ? `${t("admin.boostAds", "Boost {{v1}} · Ads {{v2}}", { v1: money(data.money.boostRevenueCents), v2: money(data.money.adsRevenueCents) })} · not user earnings` : "Unavailable", "revenue"],
  ] as const;
  // Creator withdrawals are earnings UI: hidden while creator_income is
  // off, unless a real pending record still needs admin settlement.
  // Boost/Ad refund credits are platform money and always shown.
  const showWithdrawalsQueue = creatorIncomeEnabled || (data?.queues.withdrawalsPending ?? 0) > 0;
  const queues = [
    ["Reports pending", data?.queues.reportsPending, Flag, "trust"],
    ["Support open", data?.queues.supportOpen, LifeBuoy, "support"],
    ["Library awaiting approval", data?.queues.libraryPending, BookOpen, "content"],
    ...(showWithdrawalsQueue ? [["Withdrawals pending", data?.queues.withdrawalsPending, CircleDollarSign, "revenue"]] as const : []),
    ["Boost/Ad refund owed", undefined, CircleDollarSign, "revenue"],
    ["Bans in force", k.bansInForce, ShieldCheck, "users"],
  ] as const;
  const maxCountry = Math.max(1, ...(data?.signupsByCountry ?? []).map((c) => c.signups));
  const cardAccents = [
    "bg-violet-500/10 text-violet-600 dark:text-violet-400",
    "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    "bg-sky-500/10 text-sky-600 dark:text-sky-400",
    "bg-amber-500/10 text-amber-600 dark:text-amber-400",
    "bg-rose-500/10 text-rose-600 dark:text-rose-400",
    "bg-teal-500/10 text-teal-600 dark:text-teal-400",
    "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
    "bg-lime-600/10 text-lime-700 dark:text-lime-400",
  ];

  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-primary/20 bg-gradient-to-br from-primary/10 via-background to-background p-3 sm:p-4">
      <div className="min-w-0">
        <h2 className="text-base font-semibold tracking-tight sm:text-lg">{t("ui.platformOverview", "Platform overview")}</h2>
        <p className="mt-0.5 max-w-xl text-xs text-muted-foreground sm:text-sm">
          {t("ui.signupsCountriesActivityQueuesAndMoney", "Signups, countries, activity, queues and money, aggregate only, AI accounts excluded from people metrics.")}
          {data ? t("ui.updated", "Updated {{v1}}.", { v1: new Date(data.generatedAt).toLocaleTimeString() }) : ""}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-border/70 p-0.5" role="group" aria-label={t("ui.dateRange", "Date range")}>
          {RANGES.map((r) => (
            <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}
              className={`min-h-9 rounded-md px-3 text-xs font-medium ${range === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted/40"}`}>
              {r === 365 ? "1y" : `${r}d`}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={downloadCsv}><Download className="me-2 h-4 w-4" />{t("ui.signupsCSV", "Signups CSV")}</Button>
        <Button size="sm" variant="outline" onClick={() => setRefreshKey((v) => v + 1)} disabled={loading}>
          <RefreshCw className={`me-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />{t("ui.refresh", "Refresh")}
        </Button>
      </div>
    </div>

    <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      {cards.map(([label, value, Icon, hint, section], index) => (
        <Link key={label} href={`/admin?section=${section}`} className="group min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md sm:p-4">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${cardAccents[index % cardAccents.length]}`}><Icon className="h-4 w-4" /></span>
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-lg font-bold tracking-tight tabular-nums sm:text-2xl">
            {label.startsWith("Platform revenue") ? (data ? money(data.money.boostRevenueCents + data.money.adsRevenueCents) : "-") : fmt(value as number | undefined)}
            {label.startsWith("Signups ·") && change != null && (change >= 0
              ? <ArrowUpRight className="h-4 w-4 text-emerald-600" />
              : <ArrowDownRight className="h-4 w-4 text-rose-600" />)}
          </p>
          <p className="mt-1 break-words text-[11px] leading-snug text-muted-foreground">{hint}</p>
        </Link>
      ))}
    </div>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)]">
      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="text-sm font-semibold">{t("ui.signupsPosts", "Signups & posts")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("ui.newSignupsVsPublishedPostsPer", "New signups vs published posts, per")} {adminLabel(data?.granularity, "Day").toLowerCase()} {t("ui.last", "· last")} {range} {t("ui.daysRealUsersOnly", "days · real users only")}</p>
        </div>
        <div className="h-52 p-2 sm:h-64 sm:p-3">
          {loading && !data ? <div className="h-full animate-pulse rounded-md bg-muted/50" />
            : !data?.series.length ? <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{t("ui.noActivityDataIsAvailable", "No activity data is available.")}</div>
            : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="adminSignupsFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#7c3aed" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#7c3aed" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="adminPostsFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#16a34a" stopOpacity={0.3} />
                      <stop offset="100%" stopColor="#16a34a" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="bucket" tickFormatter={(d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} width={36} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                  <Tooltip labelFormatter={(d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Area type="monotone" dataKey="signups" name="New signups" stroke="#7c3aed" fill="url(#adminSignupsFill)" strokeWidth={2.5} dot={false} activeDot={{ r: 3.5 }} />
                  <Area type="monotone" dataKey="posts" name="Published posts" stroke="#16a34a" fill="url(#adminPostsFill)" strokeWidth={2.5} dot={false} activeDot={{ r: 3.5 }} />
                </AreaChart>
              </ResponsiveContainer>
            )}
        </div>
      </section>

      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Globe2 className="h-4 w-4 text-primary" />{t("ui.signupsByCountry", "Signups by country")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("ui.last_d55b30", "Last")} {range} {t("ui.daysTopCountries", "days · top countries")}</p>
        </div>
        <div className="space-y-2.5 p-3 sm:p-4">
          {(data?.signupsByCountry ?? []).length === 0
            ? <p className="text-sm text-muted-foreground">{loading ? t("settings.loading", "Loading…") : t("ui.noSignupsInThisPeriodYet", "No signups in this period yet.")}</p>
            : data!.signupsByCountry.map((c) => (
              <div key={c.country ?? "unknown"}>
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium">{c.country ? `${countryName(c.country)} (${c.country})` : t("ui.unknown", "Unknown")}</span>
                  <span className="tabular-nums text-muted-foreground">{c.signups.toLocaleString()} · {c.sharePercent}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-primary" style={{ width: `${Math.max(2, (c.signups / maxCountry) * 100)}%` }} />
                </div>
              </div>
            ))}
          {data && <p className="pt-1 text-[11px] leading-snug text-muted-foreground">{data.countryNote}</p>}
        </div>
      </section>
    </div>

    <div className="grid gap-4 lg:grid-cols-3">
      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3"><h3 className="text-sm font-semibold">{t("ui.queuesNeedingAttention", "Queues needing attention")}</h3><p className="mt-0.5 text-xs text-muted-foreground">{t("ui.workWaitingOnStaffHighestFirst", "Work waiting on staff, highest first. Open a queue to act on it.")}</p></div>
        <div className="divide-y divide-border/60">
          {queues.map(([label, value, Icon, section]) => (
            <Link key={label} href={`/admin?section=${section}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/20">
              <span className="flex items-center gap-2 text-sm"><Icon className="h-4 w-4 text-primary" />{label}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${(typeof value === "number" && value > 0) || (label === "Boost/Ad refund owed" && (data?.money.refundOwedCents ?? 0) > 0) ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-muted text-muted-foreground"}`}>
                {label === "Boost/Ad refund owed" ? (data ? money(data.money.refundOwedCents) : "-") : fmt(value)}
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="text-sm font-semibold">{t("ui.retention", "Retention")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("ui.signupCohortsLast12WeeksAI", "Signup cohorts, last 12 weeks · AI excluded")}</p>
        </div>
        <div className="grid grid-cols-3 divide-x divide-border/60 text-center">
          {(["d1", "d7", "d30"] as const).map((h) => (
            <div key={h} className="px-2 py-3 sm:py-4">
              <p className="text-lg font-bold tabular-nums sm:text-xl">{retention?.overall?.[h]?.rate == null ? "-" : `${retention.overall[h].rate}%`}</p>
              <div className="mx-auto mt-1.5 h-1.5 w-full max-w-16 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400" style={{ width: `${Math.min(100, Math.max(0, retention?.overall?.[h]?.rate ?? 0))}%` }} />
              </div>
              <p className="mt-1.5 text-[11px] font-medium text-muted-foreground">{h === "d1" ? t("ui.day1", "Day 1") : h === "d7" ? t("ui.day7", "Day 7") : t("ui.day30", "Day 30")}</p>
            </div>
          ))}
        </div>
        <div className="border-t border-border/60 px-4 py-3 text-xs text-muted-foreground">
          {t("ui.featureFlags", "Feature flags:")} <span className="font-medium text-foreground">{data ? t("ui.ofEnabled", "{{v1}} of {{v2}} enabled", { v1: data.featureFlags.enabled, v2: data.featureFlags.total }) : "-"}</span>
          {data && data.featureFlags.enabledKeys.length > 0 && <span className="mt-1 block break-words">{data.featureFlags.enabledKeys.map((key) => adminLabel(key)).join(" · ")}</span>}
          <span className="mt-2 block">{t("ui.aPIHealth", "API health:")} <span className="font-medium text-foreground">{adminLabel(data?.health.api)}</span>
            {data ? ` · uptime ${Math.floor(data.health.uptimeSeconds / 3600)}h ${Math.floor((data.health.uptimeSeconds % 3600) / 60)}m` : ""}</span>
        </div>
      </section>

      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3"><h3 className="text-sm font-semibold">{t("ui.recentAdminActions", "Recent admin actions")}</h3><p className="mt-0.5 text-xs text-muted-foreground">{t("ui.latestAuditLoggedStaffActivityIncluding", "Latest audit-logged staff activity, including inspections.")}</p></div>
        <div className="divide-y divide-border/60">
          {(data?.recentAdminActions ?? []).length === 0
            ? <p className="px-4 py-3 text-sm text-muted-foreground">{loading ? t("settings.loading", "Loading…") : t("ui.noAdminActionsRecordedYet", "No admin actions recorded yet.")}</p>
            : data!.recentAdminActions.map((a, i) => {
              const target = inspectTargetForReference(a.targetType, a.targetId);
              return (
              <div key={i} className="px-4 py-2.5 text-xs">
                <p className="text-sm">{a.adminId
                  ? <button type="button" onClick={() => setInspectTarget({ kind: "user", id: a.adminId! })} className="font-medium text-primary hover:underline">@{a.adminUsername}</button>
                  : <span className="font-medium">@{a.adminUsername}</span>} · {adminLabel(a.action)}</p>
                <p className="mt-0.5 text-muted-foreground">{target
                  ? <button type="button" onClick={() => setInspectTarget(target)} className="font-medium text-primary hover:underline">{t("admin.inspect", "Inspect")} {adminLabel(a.targetType).toLowerCase()}{a.targetId ? ` #${a.targetId}` : ""}</button>
                  : adminLabel(a.targetType)} · {new Date(a.createdAt).toLocaleString()}</p>
              </div>
              );
            })}
        </div>
      </section>
    </div>
      <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
  </div>;
}
