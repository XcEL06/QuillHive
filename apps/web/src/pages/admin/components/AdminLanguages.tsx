import { useEffect, useState } from "react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { useT } from "@/lib/i18n";

/**
 * Read-only catalogue of the languages the API offers. There are no
 * admin controls to add/remove languages, the list is defined in
 * code, so this page says that instead of pretending to manage it.
 */
export default function AdminLanguages({ token, toast }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [languages, setLanguages] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void fetchAdmin("/api/languages")
      .then((d) => setLanguages(Array.isArray(d?.languages) ? d.languages : Array.isArray(d) ? d : []))
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Request failed");
        toast({ title: t("admin.couldNotLoadLanguages", "Could not load languages"), description: err.message, variant: "destructive" });
      })
      .finally(() => setLoading(false));
  }, [fetchAdmin, toast]);
  return <section className="min-w-0 rounded-xl border border-border/70 bg-background p-3 shadow-sm sm:p-4">
    <h2 className="text-sm font-semibold">{t("cv.languages", "Languages")}</h2>
    <p className="mt-1 text-xs text-muted-foreground">{t("admin.readOnlyThe", "Read-only: the")} {languages.length}  {t("admin.languagesBelowAreDefinedInCode", "languages below are defined in code and offered for profiles and translation. There is no admin switch to add or remove a language.")}</p>
    {loading ? <p className="mt-4 text-sm text-muted-foreground">{t("admin.loadingLanguages", "Loading languages...")}</p>
      : error ? <p className="mt-4 text-sm text-destructive">{t("admin.couldNotLoadLanguages2", "Could not load languages:")} {error}</p>
      : languages.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">{t("admin.theAPIReturnedNoLanguages", "The API returned no languages.")}</p>
      : <div className="mt-4 grid gap-3 sm:grid-cols-2">{languages.map((language) => <div key={language.code ?? language.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 p-3 text-sm"><span>{language.name ?? language.code}</span>{language.code && <span className="font-mono text-xs text-muted-foreground">{language.code}</span>}</div>)}</div>}
  </section>;
}
