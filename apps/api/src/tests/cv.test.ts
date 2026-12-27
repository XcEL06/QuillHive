import { describe, expect, it } from "vitest";
import { assembleCv, exportableCv } from "../features/profiles/cv.logic";
const auto = { user: { displayName: "Ada", headline: "Writer", bio: "Bio", email: "a@x.com", location: "Lagos", country: "NG", showLocation: true, lang: "en" },
  skills: ["SEO", "seo".toUpperCase()], workHistory: [{ title: "Writer", organization: "Studio", startYear: 2022, endYear: null, description: "- Did x\n- Did y" }],
  educationHistory: [], portfolio: [{ title: "Proj", category: "writing", description: "Built it", evidenceUrl: "https://x" }],
  trust: { score: 69, level: "established" } };
describe("cv assembly", () => {
  it("auto-fills and defaults contact/trust opt-in off", () => {
    const cv = assembleCv(auto, null);
    expect(cv.fullName).toBe("Ada"); expect(cv.experience[0].bullets).toEqual(["Did x", "Did y"]);
    expect(cv.projects[0].title).toBe("Proj");
    const out = exportableCv(cv);
    expect(out.email).toBe(""); expect(out.trust).toBeNull(); expect(out.location).toContain("Lagos");
  });
  it("saved overrides win but cannot forge email/trust", () => {
    const cv = assembleCv(auto, { summary: "New", email: "fake@x.com", trust: { score: 100, level: "luminary" }, includeEmail: true, includeTrust: true });
    expect(cv.summary).toBe("New"); expect(cv.email).toBe("a@x.com"); expect(cv.trust?.score).toBe(69);
    expect(exportableCv(cv).email).toBe("a@x.com");
  });
});
