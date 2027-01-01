import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("UI density (Emmanuel feedback)", () => {
  it("Sparks viewer has Like/Comment/Report only — no Save, no Share", () => {
    const viewer = read("src/components/sparks/StoryViewer.tsx");
    expect(viewer).toContain("spark-like-");
    expect(viewer).toContain("spark-comments-");
    expect(viewer).toContain("ReportDialog");
    expect(viewer).not.toContain("spark-bookmark-");
    expect(viewer).not.toContain("spark-share-");
    expect(viewer).not.toContain("useSavePost");
    expect(viewer).not.toContain("Bookmark");
    expect(viewer).not.toContain("Share2");
  });

  it("post action icons are compact with 44px tap targets and readable counts", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).toContain("h-[17px] w-[17px]");
    expect(card).not.toContain("h-[18px] w-[18px] ${optimisticLiked");
    expect(card).toContain("min-h-11");
    expect(card).toContain("text-[13px] font-medium tabular-nums");

    const detail = read("src/pages/post/PostDetail.tsx");
    expect(detail).toContain("[&_svg]:size-[17px]");
    expect(detail).toContain("min-h-11 min-w-11");
    expect(detail).not.toContain('<Heart className={`w-5 h-5');
    expect(detail).not.toContain('<Bookmark className={`w-5 h-5');
    expect(detail).not.toContain('<Share2 className="w-5 h-5" />');

    const gallery = read("src/pages/gallery/Gallery.tsx");
    expect(gallery).toContain("h-[17px] w-[17px]");
    expect(gallery).toContain("min-h-11 min-w-11");
  });

  it("inputs are 16px on mobile (no iOS zoom) and compact on desktop", () => {
    const html = renderToStaticMarkup(<Input aria-label="x" />);
    expect(html).toContain("text-base");
    expect(html).toContain("md:text-sm");
    expect(html).toContain("min-h-11");
    const css = read("src/index.css");
    expect(css).toContain("@media (max-width: 767px)");
    // 16px floor preserved; grows with the Settings text-size scale.
    expect(css).toContain("font-size: max(16px, calc(16px * var(--qh-text-scale, 1))) !important;");
    expect(css).toContain("text-[15px]");
  });

  it("buttons/labels are compact but keep mobile tap height", () => {
    const html = renderToStaticMarkup(<Button>Save changes</Button>);
    expect(html).toContain("text-[13px]");
    expect(html).toContain("sm:text-sm");
    expect(html).toContain("min-h-11");
    expect(html).toContain("sm:min-h-10");
    expect(read("src/components/ui/label.tsx")).toContain("text-[13px]");
  });

  it("badges wrap instead of clipping, and the Growth header can wrap", () => {
    const html = renderToStaticMarkup(<Badge>QuillHive Member</Badge>);
    expect(html).toContain("whitespace-normal");
    expect(html).toContain("break-words");
    expect(html).toContain("max-w-full");
    expect(html).not.toContain("whitespace-nowrap");

    const dash = read("src/pages/dashboard/CreatorDashboard.tsx");
    expect(dash).toContain("flex flex-wrap items-start justify-between");
    expect(dash).toContain("ui.quillHiveMember");
    expect(dash).toContain("shrink-0 whitespace-normal break-words");
    expect(dash).toContain("text-2xl font-bold leading-tight");
  });
});
