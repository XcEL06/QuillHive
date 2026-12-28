import { describe, expect, it } from "vitest";
import {
  escapeHtml, plainText, renderNoindexShell, renderSeoPage, type PagesContext,
} from "../../functions/_lib/seo";

const shellHtml = `<!DOCTYPE html><html><head><title>QuillHive</title>
<meta name="description" content="generic" />
<meta property="og:title" content="generic" />
<link rel="canonical" href="https://quillhive.pages.dev" />
</head><body><div id="root"></div></body></html>`;

function ctx(): PagesContext {
  return {
    request: new Request("https://quillhive.pages.dev/library/test"),
    env: {},
    params: {},
    next: async () => new Response(shellHtml, { headers: { "content-type": "text/html" } }),
  };
}

describe("Pages Function SEO prerender", () => {
  it("escapes HTML and strips tags to plain text", () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
    expect(plainText("<p>Hello<br />world</p>")).toBe("Hello\nworld");
  });

  it("injects title/meta/canonical/JSON-LD and visible body, replacing generic tags", async () => {
    const res = await renderSeoPage(ctx(), {
      title: "How Photosynthesis Works - QuillHive Library",
      description: "A public guide.",
      canonical: "https://quillhive.pages.dev/library/photosynthesis",
      image: "https://quillhive.pages.dev/opengraph.jpg",
      ogType: "article",
      jsonLd: { "@type": "Article", headline: "How Photosynthesis Works" },
      bodyHtml: "<main><h1>How Photosynthesis Works</h1></main>",
    });
    const html = await res.text();
    expect(html).toContain("<title>How Photosynthesis Works - QuillHive Library</title>");
    expect(html).toContain('rel="canonical" href="https://quillhive.pages.dev/library/photosynthesis"');
    expect(html).toContain('property="og:type" content="article"');
    expect(html).toContain("application/ld+json");
    expect(html).toContain("<main><h1>How Photosynthesis Works</h1></main>");
    expect(html).not.toContain('content="generic"');
    expect(res.headers.get("cache-control")).toContain("s-maxage=300");
  });

  it("marks private/missing shells noindex and uncacheable", async () => {
    const res = await renderNoindexShell(ctx());
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
