import { useEffect, useState } from "react";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { useT } from "@/lib/i18n";

interface RetentionBucket {
  eligible: number;
  retained: number;
  rate: number | null;
}

interface RetentionData {
  weeks: number;
  definition: string;
  cohorts: Array<{
    cohortWeek: string;
    cohortSize: number;
    d1: RetentionBucket;
    d7: RetentionBucket;
    d30: RetentionBucket;
  }>;
  overall: {
    cohortSize: number;
    d1: RetentionBucket;
    d7: RetentionBucket;
    d30: RetentionBucket;
  };
}

function formatBucket(bucket: RetentionBucket | undefined): string {
  if (!bucket || bucket.rate === null) return "-";
  return `${bucket.rate}% (${bucket.retained}/${bucket.eligible})`;
}

/**
 * First-party D1/D7/D30 retention, aggregate only (AI accounts excluded
 * server-side). Rendered inside Monitoring; no per-user data exists in
 * the payload to display.
 */
export default function AdminRetention({ token }: { token: string | null }) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [data, setData] = useState<RetentionData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAdmin("/api/admin/retention?weeks=12")
      .then((result) => {
        if (!cancelled) setData(result as RetentionData);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load retention.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fetchAdmin]);

  return (
    <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
      <h2 className="text-sm font-semibold">{t("admin.retentionD1D7D30", "Retention (D1 / D7 / D30)")}</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        
        {t("admin.signupWeekCohortsFromFirstParty", "Signup-week cohorts from first-party activity only. AI accounts are excluded.")}
        {data ? ` ${data.definition}` : ""}
      </p>
      {error && <p className="mt-4 text-sm text-destructive">{error}</p>}
      {!error && !data && (
        <p className="mt-4 text-sm text-muted-foreground">{t("admin.loadingRetention", "Loading retention…")}</p>
      )}
      {data && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Cohort users (12 weeks)", String(data.overall.cohortSize)],
              ["D1 retained", formatBucket(data.overall.d1)],
              ["D7 retained", formatBucket(data.overall.d7)],
              ["D30 retained", formatBucket(data.overall.d30)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-border/60 p-3">
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
                <p className="mt-1 text-lg font-semibold">{value}</p>
              </div>
            ))}
          </div>
          {data.cohorts.length > 0 && (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-muted-foreground">
                    <th className="py-2 pe-3 font-medium">{t("admin.signupWeek", "Signup week")}</th>
                    <th className="py-2 pe-3 font-medium">{t("admin.nav.users", "Users")}</th>
                    <th className="py-2 pe-3 font-medium">D1</th>
                    <th className="py-2 pe-3 font-medium">D7</th>
                    <th className="py-2 font-medium">D30</th>
                  </tr>
                </thead>
                <tbody>
                  {data.cohorts.map((cohort) => (
                    <tr key={cohort.cohortWeek} className="border-b border-border/40">
                      <td className="py-2 pe-3">{cohort.cohortWeek}</td>
                      <td className="py-2 pe-3">{cohort.cohortSize}</td>
                      <td className="py-2 pe-3">{formatBucket(cohort.d1)}</td>
                      <td className="py-2 pe-3">{formatBucket(cohort.d7)}</td>
                      <td className="py-2">{formatBucket(cohort.d30)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
