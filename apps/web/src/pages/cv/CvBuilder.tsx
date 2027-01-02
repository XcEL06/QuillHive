import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useFeature, useFeatureFlagState } from "@/lib/features";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { AppLayout } from "@/components/layout/AppLayout";
import { BackButton } from "@/components/ui/BackButton";
import { CvData, CvEntry, completeness, createCvDocx, createCvPdf, cvFilename, cvLines, extractKeywords, keywordMatch } from "@/lib/cv";

const blankEntry = (): CvEntry => ({ title: "", organization: "", startYear: null, endYear: null, bullets: [] });
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob); const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function CvBuilder() {
  const t = useT(); const { toast } = useToast();
  const { enabled, loaded: flagsLoaded } = useFeatureFlagState("profile_cv_enabled");
  const premiumOnly = useFeature("profile_cv_premium_only");
  const [cv, setCv] = useState<CvData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [jobText, setJobText] = useState("");
  useEffect(() => { if (!enabled) return;
    let cancelled = false;
    setError("");
    apiFetch("/api/users/me/cv").then(async r => { const d = await r.json().catch(() => null);
      if (!r.ok || !d?.cv) throw new Error(d?.error || "Could not load CV"); if (!cancelled) setCv(d.cv); })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [enabled, attempt]);
  const keywords = useMemo(() => extractKeywords(jobText), [jobText]);
  const match = useMemo(() => cv ? keywordMatch(cv, keywords) : null, [cv, keywords]);
  const meter = useMemo(() => cv ? completeness(cv) : null, [cv]);
  if (!flagsLoaded) return <AppLayout><main className="mx-auto max-w-3xl p-6">{t("common.loading", "Loading...")}</main></AppLayout>;
  if (!enabled) return <AppLayout><main className="mx-auto max-w-3xl p-6"><h1 className="text-2xl font-bold">{t("cv.title", "CV Builder")}</h1><p className="mt-2 text-muted-foreground">{t("cv.disabled", "CV downloads are not available yet.")}</p></main></AppLayout>;
  if (error && !cv) return <AppLayout><main className="mx-auto max-w-3xl p-6"><p role="alert" className="text-destructive">{error}</p><Button type="button" variant="outline" className="mt-4 min-h-11" onClick={() => setAttempt(a => a + 1)}>{t("common.retry", "Retry")}</Button></main></AppLayout>;
  if (!cv || !meter) return <AppLayout><main className="mx-auto max-w-3xl p-6">{t("common.loading", "Loading...")}</main></AppLayout>;
  const set = (patch: Partial<CvData>) => setCv({ ...cv, ...patch });
  const save = async () => {
    const { email: _e, trust: _t, ...rest } = cv;
    const r = await apiFetch("/api/users/me/cv", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cv: rest }) });
    toast({ title: r.ok ? t("cv.saved", "CV saved") : t("cv.saveFailed", "Could not save CV"), variant: r.ok ? undefined : "destructive" });
  };
  const entryEditor = (label: string, key: "experience" | "projects" | "education") => (
    <section className="space-y-3"><h2 className="font-semibold">{label}</h2>
      {cv[key].map((e, i) => <div key={i} className="space-y-2 rounded-lg border p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <Input aria-label={t("ui.title", "{{v1}} title", { v1: label })} value={e.title} placeholder={t("cv.entryTitle", "Title")} onChange={ev => { const list = [...cv[key]]; list[i] = { ...e, title: ev.target.value }; set({ [key]: list } as Partial<CvData>); }} />
          <Input aria-label={t("ui.organization", "{{v1}} organization", { v1: label })} value={e.organization} placeholder={t("cv.organization", "Organization")} onChange={ev => { const list = [...cv[key]]; list[i] = { ...e, organization: ev.target.value }; set({ [key]: list } as Partial<CvData>); }} />
          <Input aria-label={t("ui.startYear", "Start year")} type="number" value={e.startYear ?? ""} placeholder="2022" onChange={ev => { const list = [...cv[key]]; list[i] = { ...e, startYear: ev.target.value ? Number(ev.target.value) : null }; set({ [key]: list } as Partial<CvData>); }} />
          <Input aria-label={t("ui.endYear", "End year")} type="number" value={e.endYear ?? ""} placeholder={t("cv.present", "Present")} onChange={ev => { const list = [...cv[key]]; list[i] = { ...e, endYear: ev.target.value ? Number(ev.target.value) : null }; set({ [key]: list } as Partial<CvData>); }} />
        </div>
        <Textarea aria-label={t("ui.bullets", "{{v1}} bullets", { v1: label })} value={e.bullets.join("\n")} placeholder={t("cv.bulletsHint", "One achievement per line: action + task + result")} onChange={ev => { const list = [...cv[key]]; list[i] = { ...e, bullets: ev.target.value.split("\n") }; set({ [key]: list } as Partial<CvData>); }} />
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" disabled={i === 0} onClick={() => { const list = [...cv[key]]; [list[i-1], list[i]] = [list[i], list[i-1]]; set({ [key]: list } as Partial<CvData>); }}>↑</Button>
          <Button type="button" variant="outline" size="sm" disabled={i === cv[key].length - 1} onClick={() => { const list = [...cv[key]]; [list[i+1], list[i]] = [list[i], list[i+1]]; set({ [key]: list } as Partial<CvData>); }}>↓</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => set({ [key]: cv[key].filter((_, j) => j !== i) } as Partial<CvData>)}>{t("common.remove", "Remove")}</Button>
        </div></div>)}
      <Button type="button" variant="outline" size="sm" onClick={() => set({ [key]: [...cv[key], blankEntry()] } as Partial<CvData>)}>{t("cv.addEntry", "Add entry")}</Button>
    </section>
  );
  const toggle = (label: string, key: "includeEmail" | "includePhone" | "includeLocation" | "includeTrust") => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cv[key]} onChange={e => set({ [key]: e.target.checked } as Partial<CvData>)} />{label}</label>
  );
  return <AppLayout><BackButton fallback="/profile" /><main className="mx-auto grid max-w-6xl gap-8 p-6 lg:grid-cols-2">
    <div className="space-y-6">
      <header><h1 className="text-2xl font-bold">{t("cv.title", "CV Builder")}</h1>
        <p className="text-sm text-muted-foreground">{t("cv.intro", "Auto-filled from your profile, settings and Workspace. Edits here are CV-only and never change your profile.")}{premiumOnly ? ` ${t("cv.premium", "Premium members only.")}` : ""}</p>
        <div className="mt-3 h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" style={{ width: `${meter.score}%` }} /></div>
        <p className="mt-1 text-sm">{t("cv.completeness", "Completeness")}: {meter.score}%{meter.tips.length ? `, ${meter.tips.join("; ")}` : ""}</p></header>
      <section className="space-y-2">
        <Input aria-label={t("cv.fullName", "Full name")} value={cv.fullName} onChange={e => set({ fullName: e.target.value })} placeholder={t("cv.fullName", "Full name")} />
        <Input aria-label={t("cv.targetTitle", "Target job title")} value={cv.targetTitle} onChange={e => set({ targetTitle: e.target.value })} placeholder={t("cv.targetTitle", "Target job title")} />
        <Textarea aria-label={t("ui.summary", "Summary")} value={cv.summary} onChange={e => set({ summary: e.target.value })} placeholder={t("cv.summary", "Professional summary")} />
        <Input aria-label={t("ui.phone", "Phone")} value={cv.phone} onChange={e => set({ phone: e.target.value })} placeholder={t("cv.phone", "Phone (CV only)")} />
        <Input aria-label={t("cv.location", "Location")} value={cv.location} onChange={e => set({ location: e.target.value })} placeholder={t("cv.location", "Location")} />
        <Input aria-label={t("settings.website", "Website")} value={cv.website} onChange={e => set({ website: e.target.value })} placeholder={t("settings.website", "Website")} />
        <Input aria-label={t("ui.linkedIn", "LinkedIn")} value={cv.linkedin} onChange={e => set({ linkedin: e.target.value })} placeholder={t("ui.linkedIn", "LinkedIn")} />
        <div className="flex flex-wrap gap-4">{toggle(t("cv.includeEmail", "Include email"), "includeEmail")}{toggle(t("cv.includePhone", "Include phone"), "includePhone")}{toggle(t("cv.includeLocation", "Include location"), "includeLocation")}{cv.trust ? toggle(t("cv.includeTrust", "Include Trust Score"), "includeTrust") : null}</div>
      </section>
      <section className="space-y-2"><h2 className="font-semibold">{t("cv.skills", "Skills")}</h2>
        <Textarea aria-label={t("common.skills", "Skills")} value={cv.skills.join(", ")} onChange={e => set({ skills: e.target.value.split(",").map(x => x.trim()).filter(Boolean) })} /></section>
      {entryEditor(t("cv.experience", "Experience"), "experience")}
      {entryEditor(t("cv.projects", "Projects"), "projects")}
      {entryEditor(t("cv.education", "Education"), "education")}
      <section className="space-y-2"><h2 className="font-semibold">{t("cv.certifications", "Certifications")}</h2>
        <Textarea aria-label={t("cv.certifications", "Certifications")} value={cv.certifications.join("\n")} onChange={e => set({ certifications: e.target.value.split("\n").filter(Boolean) })} />
        <h2 className="font-semibold">{t("cv.languages", "Languages")}</h2>
        <Input aria-label={t("cv.languages", "Languages")} value={cv.languages.join(", ")} onChange={e => set({ languages: e.target.value.split(",").map(x => x.trim()).filter(Boolean) })} /></section>
      <section className="space-y-2 rounded-lg border p-4"><h2 className="font-semibold">{t("cv.keywords", "Keyword match")}</h2>
        <Textarea aria-label={t("ui.jobDescription", "Job description")} value={jobText} onChange={e => setJobText(e.target.value)} placeholder={t("cv.pasteJob", "Paste a job description to check keyword coverage")} />
        {match && keywords.length > 0 && <div className="space-y-2 text-sm">
          <p>{t("cv.coverage", "Coverage")}: {match.coverage}%</p>
          <p>{t("cv.matched", "Already in your CV")}: {match.matched.join(", ") || "-"}</p>
          <p>{t("cv.missing", "Missing, add only if true for you")}:</p>
          <div className="flex flex-wrap gap-2">{match.missing.map(k => <label key={k} className="flex items-center gap-1 rounded border px-2 py-1"><input type="checkbox" onChange={e => { if (e.target.checked) set({ skills: [...cv.skills, k] }); }} />{k}</label>)}</div>
        </div>}</section>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void save()}>{t("cv.save", "Save CV")}</Button>
        <Button onClick={() => download(createCvPdf(cv), cvFilename(cv, "pdf"))}>{t("cv.downloadPdf", "Download PDF")}</Button>
        <Button variant="outline" onClick={() => void createCvDocx(cv).then(b => download(b, cvFilename(cv, "docx")))}>{t("cv.downloadDocx", "Download DOCX")}</Button>
      </div>
    </div>
    <section aria-label={t("cv.preview", "Preview")} className="h-fit rounded-lg border bg-white p-8 text-black shadow-sm lg:sticky lg:top-6">
      {cvLines(cv).map((line, i) => line.kind === "name" ? <h2 key={i} className="text-2xl font-bold">{line.text}</h2>
        : line.kind === "heading" ? <h3 key={i} className="mt-5 border-b pb-1 text-base font-bold uppercase tracking-wide">{line.text}</h3>
        : line.kind === "entry" ? <p key={i} className="mt-3 font-semibold">{line.text}</p>
        : line.kind === "bullet" ? <p key={i} className="ml-4 text-sm">- {line.text}</p>
        : <p key={i} className={line.kind === "title" ? "font-semibold" : "text-sm"}>{line.text}</p>)}
    </section>
  </main></AppLayout>;
}
