import type { LucideIcon } from "lucide-react";
import { useT } from "@/lib/i18n";

export interface AdminOverviewStat {
  label: string;
  value: number | string;
  detail?: string;
  icon?: LucideIcon;
}

export function AdminOverviewStats({ items }: { items: AdminOverviewStat[] }) {
  const t = useT();
  return (
    <section aria-label={t("admin.sectionOverview", "Section overview")} className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      {items.map(({ label, value, detail, icon: Icon }) => (
        <article key={label} className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
          <div className="flex items-center justify-between gap-3 text-xs font-medium text-muted-foreground">
            <span className="min-w-0 break-words">{label}</span>
            {Icon && <Icon aria-hidden="true" className="h-4 w-4 text-primary" />}
          </div>
          <p className="mt-1.5 truncate text-lg font-semibold tabular-nums sm:mt-2 sm:text-2xl">{typeof value === "number" ? value.toLocaleString() : value}</p>
          {detail && <p className="mt-1 text-xs text-muted-foreground">{detail}</p>}
        </article>
      ))}
    </section>
  );
}
