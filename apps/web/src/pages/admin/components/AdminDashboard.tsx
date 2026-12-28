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
  recentAdminActions: Array<{ action: string; targetType: string; adminUsername: string; createdAt: string }>;
  featureFlags: { enabled: number; total: number; enabledKeys: string[] };
  health: { api: string; uptimeSeconds: number };
};
type Retention = { overall?: { d1: { rate: number | null }; d7: { rate: number | null }; d30: { rate: number | null } } };

const RANGES = [7, 30, 90, 365] as const;
const fmt = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString());
const money = (cents: number | undefined) =>
  cents == null ? "—" : `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const countryName = (code: string | null) => {
  if (!code) return "Unknown";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

export default function AdminDashboard({ token, toast }: AdminProps) {
  const fetchAdmin = useAdminFetch(token);
  const [range, setRange] = useState<number>(30);
  const [data, setData] = useState<Dashboard | null>(null);
  const [retention, setRetention] = useState<Retention | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void Promise.allSettled([
      fetchAdmin(`/api/admin/dashboard?range=${range}${refreshKey ? "&refresh=1" : ""}`),
      fetchAdmin("/api/admin/retention?weeks=12"),
    ]).then(([dash, ret]) => {
      if (!active) return;
      if (dash.status === "fulfilled") setData(dash.value);
      else toast({ title: "Dashboard data unavailable", description: "Refresh or open the relevant tab to retry.", variant: "destructive" });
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
      toast({ title: "CSV export failed", variant: "destructive" });
    }
  };

  const k = data?.kpis ?? {};
  const change = k.signupsChangePercent;
  const cards = [
    ["Total users", k.totalUsers, Users, data ? `Excl. ${fmt(k.aiUsers)} AI · ${fmt(k.officialAccounts)} official` : "Unavailable", "users"],
    ["Signups today", k.signupsToday, UserPlus, `7d ${fmt(k.signups7d)} · 30d ${fmt(k.signups30d)}`, "users"],
    [`Signups · ${range}d`, k.signupsRange, UserPlus, change == null ? "No previous-period baseline" : `${change >= 0 ? "+" : ""}${change}% vs previous ${range}d`, "users"],
    ["Active sign-ins", k.dau, Activity, `DAU · WAU ${fmt(k.wau)} · MAU ${fmt(k.mau)}`, "monitoring"],
    ["Published posts", k.totalPosts, FileText, `${fmt(k.postsRange)} in last ${range}d`, "content"],
    ["Groups", k.totalGroups, Users, "Archived excluded", "groups"],
    ["Open jobs", k.openJobs, Briefcase, `${fmt(k.applicationsRange)} applications · ${range}d`, "opportunities"],
    ["Revenue (Boost+Ads)", undefined, CircleDollarSign, data ? `Boost ${money(data.money.boostRevenueCents)} · Ads ${money(data.money.adsRevenueCents)}` : "Unavailable", "revenue"],
  ] as const;
  const queues = [
    ["Reports pending", data?.queues.reportsPending, Flag, "trust"],
    ["Support open", data?.queues.supportOpen, LifeBuoy, "support"],
    ["Library awaiting approval", data?.queues.libraryPending, BookOpen, "content"],
    ["Withdrawals pending", data?.queues.withdrawalsPending, CircleDollarSign, "revenue"],
    ["Refund owed", undefined, CircleDollarSign, "revenue"],
    ["Bans in force", k.bansInForce, ShieldCheck, "users"],
  ] as const;
  const maxCountry = Math.max(1, ...(data?.signupsByCountry ?? []).map((c) => c.signups));

  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold">Platform overview</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Signups, countries, activity, queues and money — aggregate only, AI accounts excluded from people metrics.
          {data ? ` Updated ${new Date(data.generatedAt).toLocaleTimeString()}.` : ""}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-border/70 p-0.5" role="group" aria-label="Date range">
          {RANGES.map((r) => (
            <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}
              className={`min-h-9 rounded-md px-3 text-xs font-medium ${range === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted/40"}`}>
              {r === 365 ? "1y" : `${r}d`}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={downloadCsv}><Download className="me-2 h-4 w-4" />Signups CSV</Button>
        <Button size="sm" variant="outline" onClick={() => setRefreshKey((v) => v + 1)} disabled={loading}>
          <RefreshCw className={`me-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh
        </Button>
      </div>
    </div>

    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(([label, value, Icon, hint, section]) => (
        <Link key={label} href={`/admin?section=${section}`} className="rounded-lg border border-border/70 bg-background p-4 transition-colors hover:border-primary/40 hover:bg-muted/20">
          <div className="flex items-center justify-between gap-3"><p className="text-xs font-medium text-muted-foreground">{label}</p><Icon className="h-4 w-4 text-primary" /></div>
          <p className="mt-2 flex items-center gap-1.5 text-2xl font-semibold tabular-nums">
            {label.startsWith("Revenue") ? (data ? money(data.money.boostRevenueCents + data.money.adsRevenueCents) : "—") : fmt(value as number | undefined)}
            {label.startsWith("Signups ·") && change != null && (change >= 0
              ? <ArrowUpRight className="h-4 w-4 text-emerald-600" />
              : <ArrowDownRight className="h-4 w-4 text-rose-600" />)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
        </Link>
      ))}
    </div>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)]">
      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="text-sm font-semibold">Signups & posts</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Per {data?.granularity ?? "day"} · last {range} days · real users only</p>
        </div>
        <div className="h-64 p-3">
          {loading && !data ? <div className="h-full animate-pulse rounded-md bg-muted/50" />
            : !data?.series.length ? <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No activity data is available.</div>
            : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="bucket" tickFormatter={(d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} width={36} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                  <Tooltip labelFormatter={(d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Area type="monotone" dataKey="signups" name="Signups" stroke="#5b21b6" fill="#5b21b6" fillOpacity={0.14} strokeWidth={2} />
                  <Area type="monotone" dataKey="posts" name="Posts" stroke="#16a34a" fill="#16a34a" fillOpacity={0.1} strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            )}
        </div>
      </section>

      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Globe2 className="h-4 w-4 text-primary" />Signups by country</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Last {range} days · top countries</p>
        </div>
        <div className="space-y-2.5 p-4">
          {(data?.signupsByCountry ?? []).length === 0
            ? <p className="text-sm text-muted-foreground">{loading ? "Loading…" : "No signups in this period yet."}</p>
            : data!.signupsByCountry.map((c) => (
              <div key={c.country ?? "unknown"}>
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <span>{c.country ? `${countryName(c.country)} (${c.country})` : "Unknown"}</span>
                  <span className="tabular-nums text-muted-foreground">{c.signups.toLocaleString()} · {c.sharePercent}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-primary" style={{ width: `${(c.signups / maxCountry) * 100}%` }} />
                </div>
              </div>
            ))}
          {data && <p className="pt-1 text-[11px] leading-snug text-muted-foreground">{data.countryNote}</p>}
        </div>
      </section>
    </div>

    <div className="grid gap-4 lg:grid-cols-3">
      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3"><h3 className="text-sm font-semibold">Queues needing attention</h3></div>
        <div className="divide-y divide-border/60">
          {queues.map(([label, value, Icon, section]) => (
            <Link key={label} href={`/admin?section=${section}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/20">
              <span className="flex items-center gap-2 text-sm"><Icon className="h-4 w-4 text-primary" />{label}</span>
              <span className="text-sm font-semibold tabular-nums">
                {label === "Refund owed" ? (data ? money(data.money.refundOwedCents) : "—") : fmt(value)}
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="text-sm font-semibold">Retention</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Signup cohorts, last 12 weeks · AI excluded</p>
        </div>
        <div className="grid grid-cols-3 divide-x divide-border/60 text-center">
          {(["d1", "d7", "d30"] as const).map((h) => (
            <div key={h} className="px-2 py-4">
              <p className="text-xl font-semibold tabular-nums">{retention?.overall?.[h]?.rate == null ? "—" : `${retention.overall[h].rate}%`}</p>
              <p className="mt-1 text-xs uppercase text-muted-foreground">{h}</p>
            </div>
          ))}
        </div>
        <div className="border-t border-border/60 px-4 py-3 text-xs text-muted-foreground">
          Feature flags: <span className="font-medium text-foreground">{data ? `${data.featureFlags.enabled} of ${data.featureFlags.total} enabled` : "—"}</span>
          {data && data.featureFlags.enabledKeys.length > 0 && <span className="mt-1 block break-words">{data.featureFlags.enabledKeys.join(", ")}</span>}
          <span className="mt-2 block">API health: <span className="font-medium text-foreground">{data?.health.api ?? "—"}</span>
            {data ? ` · uptime ${Math.floor(data.health.uptimeSeconds / 3600)}h ${Math.floor((data.health.uptimeSeconds % 3600) / 60)}m` : ""}</span>
        </div>
      </section>

      <section className="rounded-lg border border-border/70 bg-background">
        <div className="border-b border-border/60 px-4 py-3"><h3 className="text-sm font-semibold">Recent admin actions</h3></div>
        <div className="divide-y divide-border/60">
          {(data?.recentAdminActions ?? []).length === 0
            ? <p className="px-4 py-3 text-sm text-muted-foreground">{loading ? "Loading…" : "No admin actions recorded yet."}</p>
            : data!.recentAdminActions.map((a, i) => (
              <div key={i} className="px-4 py-2.5 text-xs">
                <p className="text-sm"><span className="font-medium">@{a.adminUsername}</span> · {a.action.replace(/_/g, " ")}</p>
                <p className="mt-0.5 text-muted-foreground">{a.targetType} · {new Date(a.createdAt).toLocaleString()}</p>
              </div>
            ))}
        </div>
      </section>
    </div>
  </div>;
}
