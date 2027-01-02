import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import { useT } from "@/lib/i18n";

export default function AdminSettings({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const canManageSettings = currentUser.role === "super_admin";
  useEffect(() => { void fetchAdmin("/api/admin/settings").then(setSettings).catch((err) => toast({ title: t("admin.couldNotLoadSettings", "Could not load settings"), description: err.message, variant: "destructive" })); }, [fetchAdmin, toast]);
  const save = async () => {
    setSaving(true);
    try {
      const updated = await fetchAdmin("/api/admin/settings", { method: "PATCH", body: JSON.stringify(settings) });
      setSettings(updated);
      toast({ title: t("admin.settingsSaved", "Settings saved") });
    } catch (err) {
      toast({ title: t("admin.couldNotSaveSettings", "Could not save settings"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };
  return <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
    <div className="mb-4">
      <h2 className="text-base font-semibold sm:text-lg">{t("admin.generalSettings", "General settings")}</h2>
      <p className="text-xs text-muted-foreground">{t("admin.coreSwitchesForTheWholePlatform", "Core switches for the whole platform. Saving applies them immediately.")}</p>
    </div>
    <div className="space-y-3">
      {Object.entries(settings).map(([key, value]) => (
        <div key={key} className="flex items-center justify-between gap-4">
          <span className="text-sm">{adminLabel(key)}</span>
          <Switch checked={value === "true"} disabled={!canManageSettings || saving} onCheckedChange={(enabled) => setSettings(current => ({ ...current, [key]: String(enabled) }))} aria-label={t("admin.enable", "Enable {{v1}}", { v1: adminLabel(key) })} />
        </div>
      ))}
    </div>
    {canManageSettings ? <Button size="sm" className="mt-4" onClick={() => void save()} disabled={saving}>{saving ? t("common.saving", "Saving...") : t("ui.saveSettings", "Save settings")}</Button> : <p className="mt-4 text-sm text-muted-foreground">{t("admin.onlySuperAdminsCanChangeGeneral", "Only the QuillHive team can change general settings.")}</p>}
  </section>;
}