import { describe, expect, it } from "vitest";
import { completeness, createCvPdf, cvFilename, cvLines, extractKeywords, keywordMatch, CvData } from "@/lib/cv";
const cv: CvData = { fullName: "Ada Lovelace", targetTitle: "Resume Writer", summary: "Resume writer helping clients land interviews with ATS-friendly CVs and measurable results.",
  email: "ada@example.com", phone: "123", location: "Lagos", website: "", linkedin: "",
  includeEmail: false, includePhone: false, includeLocation: true, includeTrust: false,
  skills: ["Resume Writing", "SEO"], experience: [{ title: "Writer", organization: "Studio", startYear: 2022, endYear: null, bullets: ["Wrote 200 resumes, 40% more interviews"] }],
  projects: [], education: [{ title: "BA English", organization: "Uni", startYear: 2018, endYear: 2022, bullets: [] }],
  certifications: [], languages: ["English"], trust: { score: 69, level: "established" } };
describe("cv", () => {
  it("privacy: email/phone/trust excluded unless opted in", () => {
    const text = cvLines(cv).map(l => l.text).join("\n");
    expect(text).not.toContain("ada@example.com"); expect(text).not.toContain("Trust Score");
    expect(cvLines({ ...cv, includeEmail: true, includeTrust: true }).map(l => l.text).join("\n")).toContain("ada@example.com");
  });
  it("standard headings in ATS order", () => {
    expect(cvLines(cv).filter(l => l.kind === "heading").map(l => l.text)).toEqual(["Summary", "Skills", "Experience", "Education", "Languages"]);
  });
  it("keyword extraction and coverage", () => {
    const kw = extractKeywords("Resume writing and SEO. Resume writing, SEO, copywriting. Copywriting copywriting copywriting.");
    expect(kw).toContain("resume writing"); expect(kw).toContain("seo");
    const m = keywordMatch(cv, kw); expect(m.matched).toContain("seo"); expect(m.coverage).toBeGreaterThan(0);
  });
  it("completeness and filename", () => {
    expect(completeness(cv).score).toBeGreaterThan(50);
    expect(cvFilename(cv, "pdf")).toBe("Ada-Lovelace-CV.pdf");
  });
  it("pdf is text-based with selectable strings in order", async () => {
    const text = await createCvPdf(cv).text();
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.indexOf("Ada Lovelace")).toBeLessThan(text.indexOf("Summary"));
    expect(text).toContain("(Experience)"); expect(text).not.toContain("ada@example.com");
  });
});
