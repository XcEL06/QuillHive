import type { AdminProps } from "./types";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Link } from "wouter";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { useT } from "@/lib/i18n";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { adminLabel } from "./adminLabels";

/**
 * Read-only view of public Chains. There is no admin moderation API
 * for chains yet, and the whole feature sits behind chains_enabled
 * (off by default), say so plainly instead of showing an empty list
 * that looks like "no chains exist".
 */
export default function AdminChains({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [chains, setChains] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const features = await fetchAdmin("/api/admin/settings/features").catch(() => null);
      if (features && features.chains_enabled === false) {
        setDisabled(true);
        setChains([]);
        return;
      }
      setDisabled(false);
      const data = await fetchAdmin("/api/chains?limit=50");
      setChains(Array.isArray(data?.chains) ? data.chains : []);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Request failed";
      if (/feature_disabled|disabled/i.test(message)) setDisabled(true);
      else {
        setError(message);
        toast({ title: t("ui.couldNotLoadChains", "Could not load chains"), description: message, variant: "destructive" });
      }
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [fetchAdmin]);
  return <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
    <div className="flex items-center justify-between border-b border-border/70 px-5 py-4"><div><h2 className="text-sm font-semibold">{t("nav.chains", "Chains")}</h2><p className="mt-1 text-xs text-muted-foreground">{t("ui.readOnlyListOfPublicChains", "Read-only list of public chains. Chain moderation controls do not exist yet.")}</p></div><button type="button" onClick={() => void load()} aria-label={t("ui.refresh", "Refresh")} title={t("ui.refresh", "Refresh")} className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />{t("ui.refresh", "Refresh")}</button></div>
    {loading ? <p className="p-8 text-sm text-muted-foreground">{t("ui.loadingChains", "Loading chains...")}</p>
      : disabled ? <div className="p-8 text-center text-sm text-muted-foreground"><p className="font-medium text-foreground">{t("ui.chainsAreTurnedOff", "Chains are turned off")}</p><p className="mt-1">{t("ui.theChainsFeatureSwitchIsOff", "The Chains feature switch is off, so users cannot see or join chains and there is nothing to moderate.")} <Link href="/admin?section=features" className="text-primary hover:underline">{t("ui.openFeatureFlags", "Open feature flags")}</Link> {t("ui.toEnableIt", "to enable it.")}</p></div>
      : error ? <p className="p-8 text-center text-sm text-destructive">{t("ui.couldNotLoadChains_c8573c", "Could not load chains:")} {error}</p>
      : chains.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t("ui.chainsAreEnabledButNoPublic", "Chains are enabled, but no public chains exist yet.")}</p>
      : <div className="divide-y divide-border/60">{chains.map((chain) => <div key={chain.id} className="px-5 py-4 text-sm"><div className="flex items-center justify-between gap-4"><div className="min-w-0"><p className="truncate font-medium">{chain.title}</p><p className="mt-1 truncate text-xs text-muted-foreground">{chain.creatorId
        ? <button type="button" onClick={() => setInspectTarget({ kind: "user", id: chain.creatorId })} aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: chain.creatorName ?? chain.creatorUsername ?? t("ui.unknownCreator", "Unknown creator") })} title={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: chain.creatorName ?? chain.creatorUsername ?? t("ui.unknownCreator", "Unknown creator") })} className="font-medium text-primary hover:underline">{chain.creatorName ?? chain.creatorUsername ?? t("ui.unknownCreator", "Unknown creator")}</button>
        : chain.creatorName ?? chain.creatorUsername ?? t("ui.unknownCreator", "Unknown creator")} · {chain.entryCount ?? 0}/{chain.maxEntries ?? "-"} {t("ui.entries", "entries")}</p></div><span className="shrink-0 rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-medium text-primary">{chain.isComplete ? t("ui.complete", "Complete") : t("settings.activeStatus", "Active")}</span></div>{(chain.description || chain.prompt) && <details className="mt-2"><summary className="cursor-pointer text-xs font-medium text-primary">{t("admin.viewChainDetailsInAdmin", "View chain details in Admin")}</summary><div className="mt-2 space-y-1 rounded-md bg-muted/30 p-3 text-xs text-muted-foreground">{chain.category && <p>{t("admin.category", "Category:")} {adminLabel(chain.category)}</p>}{chain.description && <p className="whitespace-pre-wrap break-words">{chain.description}</p>}{chain.prompt && <p className="whitespace-pre-wrap break-words">{t("admin.prompt", "Prompt:")} {chain.prompt}</p>}{typeof chain.totalViews === "number" && <p>{chain.totalViews.toLocaleString()} views</p>}</div></details>}</div>)}</div>}
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
  </section>;
}
