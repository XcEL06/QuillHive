export interface CvEntry { title: string; organization: string; startYear?: number | null; endYear?: number | null; bullets: string[] }
export interface CvData {
  fullName: string; targetTitle: string; summary: string;
  email: string; phone: string; location: string; website: string; linkedin: string;
  includeEmail: boolean; includePhone: boolean; includeLocation: boolean; includeTrust: boolean;
  skills: string[]; experience: CvEntry[]; projects: CvEntry[]; education: CvEntry[];
  certifications: string[]; languages: string[];
  trust: { score: number; level: string } | null;
}
const s = (v: unknown) => typeof v === "string" ? v.trim() : "";
const arr = (v: unknown) => Array.isArray(v) ? v : [];
const bullets = (v: unknown) => s(v) ? s(v).split(/\r?\n/).map(x => x.replace(/^[-•]\s*/, "").trim()).filter(Boolean) : [];
export function assembleCv(auto: any, saved: any): CvData {
  const u = auto.user ?? {};
  const base: CvData = {
    fullName: s(u.displayName), targetTitle: s(u.headline), summary: s(u.bio),
    email: s(u.email), phone: "", location: [s(u.location), s(u.country)].filter(Boolean).join(", "),
    website: s(u.website), linkedin: s(u.linkedin),
    includeEmail: false, includePhone: false, includeLocation: Boolean(u.showLocation),
    includeTrust: false,
    skills: [...new Set(arr(auto.skills).map(s).filter(Boolean))],
    experience: arr(auto.workHistory).map((e: any) => ({ title: s(e.title), organization: s(e.organization), startYear: e.startYear ?? null, endYear: e.endYear ?? null, bullets: bullets(e.description) })),
    projects: arr(auto.portfolio).map((e: any) => ({ title: s(e.title), organization: s(e.category), bullets: [...bullets(e.description), ...(s(e.evidenceUrl) ? [s(e.evidenceUrl)] : [])] })),
    education: arr(auto.educationHistory).map((e: any) => ({ title: [s(e.degree), s(e.field)].filter(Boolean).join(", "), organization: s(e.school), startYear: e.startYear ?? null, endYear: e.endYear ?? null, bullets: bullets(e.description) })),
    certifications: [], languages: s(u.lang) && s(u.lang) !== "en" ? [s(u.lang)] : [],
    trust: auto.trust ?? null,
  };
  if (!saved || typeof saved !== "object") return base;
  // Saved CV-only overrides win; contact identity fields stay owner-sourced.
  return { ...base, ...saved, email: base.email, trust: base.trust,
    includeEmail: saved.includeEmail === true, includePhone: saved.includePhone === true,
    includeTrust: saved.includeTrust === true };
}
/** Fields actually exported — privacy gate in one place. */
export function exportableCv(cv: CvData): CvData {
  return { ...cv,
    email: cv.includeEmail ? cv.email : "",
    phone: cv.includePhone ? cv.phone : "",
    location: cv.includeLocation ? cv.location : "",
    trust: cv.includeTrust ? cv.trust : null };
}
