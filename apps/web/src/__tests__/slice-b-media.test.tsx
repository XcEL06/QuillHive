import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
}));

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("slice B flag-off surfaces (web)", () => {
  it("Portfolio hides gallery projects and series/chains per flag", () => {
    const page = read("src/pages/portfolio/Portfolio.tsx");
    expect(page).toContain('useFeature("gallery_enabled")');
    expect(page).toContain('useFeature("series_enabled")');
    expect(page).toContain('useFeature("chains_enabled")');
    expect(page).toContain("{galleryEnabled && <section");
    expect(page).toContain("seriesEnabled && publishedSeries.map");
    expect(page).toContain("chainsEnabled && publicChains.map");
  });

  it("Write does not fetch or submit series while the flag is off", () => {
    const page = read("src/pages/write/Write.tsx");
    expect(page).toContain("useFeature('series_enabled')");
    expect(page).toContain("if (!token || !seriesEnabled)");
    expect(page).toContain("seriesEnabled && seriesId ? Number(seriesId) : undefined");
  });

  it("PostDetail series navigation does not fetch while the flag is off", () => {
    const nav = read("src/components/post/SeriesNavigation.tsx");
    expect(nav).toContain('useFeature("series_enabled")');
    expect(nav).toContain("if (!seriesEnabled) { setData(null); return; }");
    expect(nav).toContain("if (!seriesEnabled || !data || !data.series) return null;");
  });
});

describe("slice B report/delete + AI badges (web)", () => {
  it("Spark viewer: owner delete, non-owner report, attachments rendered", () => {
    const viewer = read("src/components/sparks/StoryViewer.tsx");
    expect(viewer).toContain("spark-delete-");
    expect(viewer).toContain('<ReportDialog');
    expect(viewer).toContain("extraAttachments.map");
    expect(viewer).toContain("primaryAttachment?.mimeType.startsWith(\"video/\")");
    expect(viewer).toContain("<AiBadge isAi={resolveIsAi(group)} />");
  });

  it("Motion: AI badge, owner delete, non-owner report", () => {
    const page = read("src/pages/motion/Motion.tsx");
    expect(page).toContain("<AiBadge isAi={resolveIsAi(post, post.author)} />");
    expect(page).toContain("motion-delete-");
    expect(page).toContain('<ReportDialog targetType="post"');
  });

  it("Gallery: AI badge, owner delete, non-owner report", () => {
    const page = read("src/pages/gallery/Gallery.tsx");
    expect(page).toContain("resolveIsAi(post as never, post.author as never)");
    expect(page).toContain("gallery-delete-");
    expect(page).toContain('<ReportDialog targetType="post"');
  });

  it("Sparks rail keeps the AI badge and hides deleted Sparks immediately", () => {
    const row = read("src/components/sparks/StoriesRow.tsx");
    expect(row).toContain("<AiBadge isAi={resolveIsAi(group)} />");
    expect(row).toContain("deletedSparkIds");
  });
});

describe("Spark upload category (web)", () => {
  it("SparksNew uploads as category spark with at most 4 attachments", () => {
    const page = read("src/pages/sparks/SparksNew.tsx");
    expect(page).toContain('category="spark"');
    expect(page).toContain("max={4}");
    const motion = read("src/pages/motion/MotionUpload.tsx");
    expect(motion).toContain("uploadWithProgress(f, 'motion', setUploadProgress)");
  });

  it("client rejects Spark video over 25MB before sending", async () => {
    const { assertUploadableFile } = await import("@/lib/uploadFile");
    const big = new File(["x"], "v.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: 26 * 1024 * 1024 });
    expect(() => assertUploadableFile(big, "spark")).toThrow(/25 MB/);
    expect(() => assertUploadableFile(big, "motion")).not.toThrow();
    const ok = new File(["x"], "v.mp4", { type: "video/mp4" });
    Object.defineProperty(ok, "size", { value: 25 * 1024 * 1024 });
    expect(() => assertUploadableFile(ok, "spark")).not.toThrow();
  });
});
