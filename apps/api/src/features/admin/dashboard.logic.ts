// Pure helpers for the standard admin dashboard, DB-free for unit tests.

export const DASHBOARD_RANGES = [7, 30, 90, 365] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];
export type DashboardGranularity = "day" | "week" | "month";

export function parseDashboardRange(value: unknown): DashboardRange {
  const n = Number(value);
  return (DASHBOARD_RANGES as readonly number[]).includes(n) ? (n as DashboardRange) : 30;
}

export function parseGranularity(value: unknown, range: DashboardRange): DashboardGranularity {
  if (value === "day" || value === "week" || value === "month") {
    // Guard against absurd bucket counts (365 daily points is fine,
    // but a year of days is noise; month over 7 days is one bar).
    if (value === "day" && range > 90) return "week";
    if (value === "month" && range < 90) return "day";
    return value;
  }
  return range <= 90 ? "day" : "week";
}

/** Percent change vs previous equal-length period; null when no baseline. */
export function percentChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export interface SignupCountryRow {
  country: string | null;
  signups: number;
}

/** Aggregate-only CSV: bucket,country,signups. No per-user rows ever. */
export function signupsCsv(rows: Array<{ bucket: string; country: string | null; signups: number }>): string {
  const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ["bucket,country,signups"];
  for (const row of rows) {
    lines.push([escape(row.bucket), escape(row.country ?? "Unknown"), String(Math.max(0, Math.trunc(row.signups)))].join(","));
  }
  return lines.join("\n") + "\n";
}

export function countryShare(rows: SignupCountryRow[]): Array<SignupCountryRow & { sharePercent: number }> {
  const total = rows.reduce((sum, r) => sum + Math.max(0, r.signups), 0);
  return rows.map((r) => ({
    ...r,
    sharePercent: total > 0 ? Math.round((Math.max(0, r.signups) / total) * 1000) / 10 : 0,
  }));
}
