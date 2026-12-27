export interface CvEntry { title: string; organization: string; startYear?: number | null; endYear?: number | null; bullets: string[] }
export interface CvData {
  fullName: string; targetTitle: string; summary: string; email: string; phone: string;
  location: string; website: string; linkedin: string;
  includeEmail: boolean; includePhone: boolean; includeLocation: boolean; includeTrust: boolean;
  skills: string[]; experience: CvEntry[]; projects: CvEntry[]; education: CvEntry[];
  certifications: string[]; languages: string[]; trust: { score: number; level: string } | null;
}
export function exportableCv(cv: CvData): CvData {
  return { ...cv, email: cv.includeEmail ? cv.email : "", phone: cv.includePhone ? cv.phone : "",
    location: cv.includeLocation ? cv.location : "", trust: cv.includeTrust ? cv.trust : null };
}
export function cvFilename(cv: CvData, ext: string) {
  const name = cv.fullName.trim().split(/\s+/).filter(Boolean).join("-").replace(/[^A-Za-z0-9-]/g, "") || "QuillHive";
  return `${name}-CV.${ext}`;
}
export function completeness(cv: CvData): { score: number; tips: string[] } {
  const checks: Array<[boolean, string]> = [
    [Boolean(cv.targetTitle.trim()), "Add a target job title"],
    [cv.summary.trim().length >= 80, "Write a 2-3 line summary"],
    [cv.skills.length >= 5, "List at least 5 skills"],
    [cv.experience.length > 0, "Add experience"],
    [cv.experience.some(e => e.bullets.some(b => /\d/.test(b))), "Quantify a result with numbers"],
    [cv.education.length > 0, "Add education"],
    [Boolean(cv.includeEmail || cv.includePhone), "Include a contact method"],
  ];
  return { score: Math.round(checks.filter(c => c[0]).length / checks.length * 100),
    tips: checks.filter(c => !c[0]).map(c => c[1]) };
}
const STOP = new Set("the and for with you your our are will have has this that from they them then than into about work team role job years year experience required requirements skills ability strong good excellent including include includes using use used day days".split(" "));
const KNOWN = ["javascript","typescript","react","node.js","python","sql","postgresql","html","css","figma","photoshop","illustrator","seo","copywriting","content writing","resume writing","project management","customer service","data analysis","excel","microsoft office","social media","marketing","sales","accounting","video editing","ui design","ux design","graphic design","communication","leadership","teamwork","problem solving","time management","public speaking","research","editing","proofreading","translation","teaching","mentoring","budgeting","negotiation","presentation","wordpress","canva","google analytics","crm","hubspot","salesforce","aws","docker","git","api","rest api","testing","quality assurance"];
export function extractKeywords(jobText: string): string[] {
  const lower = ` ${jobText.toLowerCase()} `;
  const found = KNOWN.filter(k => lower.includes(k));
  const freq = new Map<string, number>();
  for (const w of jobText.toLowerCase().replace(/[^a-z0-9+#. ]/g, " ").split(/\s+/)) {
    if (w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  const repeated = [...freq.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).map(([w]) => w);
  return [...new Set([...found, ...repeated])].slice(0, 30);
}
export function keywordMatch(cv: CvData, keywords: string[]) {
  const hay = JSON.stringify(exportableCv(cv)).toLowerCase();
  const matched = keywords.filter(k => hay.includes(k.toLowerCase()));
  const missing = keywords.filter(k => !matched.includes(k));
  return { matched, missing, coverage: keywords.length ? Math.round(matched.length / keywords.length * 100) : 0 };
}
/** Ordered plain-text lines — single source for preview/PDF/DOCX reading order. */
export function cvLines(raw: CvData): Array<{ text: string; kind: "name" | "title" | "contact" | "heading" | "entry" | "body" | "bullet" }> {
  const cv = exportableCv(raw); const out: ReturnType<typeof cvLines> = [];
  if (cv.fullName) out.push({ text: cv.fullName, kind: "name" });
  if (cv.targetTitle) out.push({ text: cv.targetTitle, kind: "title" });
  const contact = [cv.email, cv.phone, cv.location, cv.website, cv.linkedin].filter(Boolean);
  if (contact.length) out.push({ text: contact.join(" | "), kind: "contact" });
  if (cv.trust) out.push({ text: `QuillHive Trust Score: ${cv.trust.score} (${cv.trust.level.replace(/_/g, " ")})`, kind: "contact" });
  const section = (h: string, lines: typeof out) => { if (lines.length) out.push({ text: h, kind: "heading" }, ...lines); };
  if (cv.summary.trim()) section("Summary", [{ text: cv.summary.trim(), kind: "body" }]);
  if (cv.skills.length) section("Skills", [{ text: cv.skills.join(", "), kind: "body" }]);
  const entries = (list: CvEntry[]) => list.flatMap(e => [
    { text: [e.title, e.organization].filter(Boolean).join(", ") + (e.startYear ? ` (${e.startYear} - ${e.endYear ?? "Present"})` : ""), kind: "entry" as const },
    ...e.bullets.filter(Boolean).map(b => ({ text: b, kind: "bullet" as const })),
  ]);
  section("Experience", entries(cv.experience));
  section("Projects", entries(cv.projects));
  section("Education", entries(cv.education));
  if (cv.certifications.length) section("Certifications", cv.certifications.map(c => ({ text: c, kind: "bullet" as const })));
  if (cv.languages.length) section("Languages", [{ text: cv.languages.join(", "), kind: "body" }]);
  return out;
}
const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7E]/g, "-");
function wrap(text: string, max: number): string[] {
  const words = text.split(/\s+/); const lines: string[] = []; let cur = "";
  for (const w of words) { if ((cur + " " + w).trim().length > max) { if (cur) lines.push(cur); cur = w; } else cur = (cur + " " + w).trim(); }
  if (cur) lines.push(cur); return lines.length ? lines : [""];
}
/** Dependency-free text-based PDF (Helvetica, selectable text, correct order). */
export function createCvPdf(cv: CvData): Blob {
  const pages: string[][] = [[]]; let y = 750;
  const style = { name: [20, 26], title: [12, 16], contact: [10, 14], heading: [13, 20], entry: [11, 15], body: [11, 15], bullet: [11, 15] } as const;
  for (const line of cvLines(cv)) {
    const [size, leading] = style[line.kind];
    const prefix = line.kind === "bullet" ? "- " : "";
    for (const part of wrap(prefix + line.text, line.kind === "name" ? 42 : 92)) {
      if (y < 60) { pages.push([]); y = 750; }
      const bold = ["name", "heading", "entry", "title"].includes(line.kind);
      pages[pages.length - 1].push(`BT /${bold ? "F2" : "F1"} ${size} Tf 56 ${y} Td (${esc(part)}) Tj ET`);
      y -= leading;
    }
    if (line.kind === "heading") y -= 2;
  }
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const font2 = 4 + pages.length * 2;
  pages.forEach((content, i) => {
    const stream = content.join("\n");
    objects[pageIds[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageIds[i] + 1} 0 R /Resources << /Font << /F1 3 0 R /F2 ${font2} 0 R >> >> >>`;
    objects[pageIds[i] + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objects[font2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";
  let pdf = "%PDF-1.4\n"; const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) { offsets[i] = pdf.length; pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n` +
    offsets.slice(1).map(o => `${String(o).padStart(10, "0")} 00000 n `).join("\n") +
    `\ntrailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([pdf], { type: "application/pdf" });
}
export async function createCvDocx(cv: CvData): Promise<Blob> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import("docx");
  const children = cvLines(cv).map(line => new Paragraph({
    heading: line.kind === "name" ? HeadingLevel.TITLE : line.kind === "heading" ? HeadingLevel.HEADING_1 : undefined,
    children: [new TextRun({ text: line.kind === "bullet" ? `- ${line.text}` : line.text,
      bold: ["title", "entry"].includes(line.kind), size: line.kind === "name" ? 40 : 22, font: "Calibri" })],
    spacing: { after: line.kind === "heading" ? 100 : 60 },
  }));
  return Packer.toBlob(new Document({ sections: [{ properties: { page: { margin: { top: 720, right: 900, bottom: 720, left: 900 } } }, children }] }));
}
