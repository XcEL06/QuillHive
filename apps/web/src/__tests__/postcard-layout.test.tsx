import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: Record<string, unknown>) => (
    <a href={href as string} {...props}>{children as never}</a>
  ),
  useLocation: () => ["/", vi.fn()],
}));

vi.mock("@/lib/sanitize", () => ({ safeHtml: (html: string) => html }));

import { PostCard } from "@/components/post/PostCard";

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    title: "Notes from the hive",
    content: "word ".repeat(80),
    excerpt: null,
    type: "post",
    visibility: "public",
    imageUrl: "https://example.com/cover.jpg",
    createdAt: new Date().toISOString(),
    author: {
      id: 7,
      username: "ada",
      displayName: "Alexandra Featherstonehaugh-Willoughby the Third",
      avatarUrl: null,
    },
    likesCount: 3,
    commentsCount: 2,
    sharesCount: 0,
    repostsCount: 1,
    tags: ["writing"],
    ...overrides,
  } as never;
}

function renderCard(post: never, feedStyle = true) {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <PostCard post={post} feedStyle={feedStyle} />
    </QueryClientProvider>,
  );
}

describe("PostCard redesigned layout", () => {
  it("renders header, body, media, then action footer in order", () => {
    const html = renderCard(makePost());
    const header = html.indexOf("<header");
    const title = html.indexOf("Notes from the hive");
    const seeMore = html.indexOf('data-testid="button-post-body-expand-42"');
    const media = html.indexOf('data-testid="post-media-42"');
    const footer = html.indexOf("<footer");
    expect(header).toBeGreaterThan(-1);
    expect(title).toBeGreaterThan(header);
    // See more belongs to the body, so it comes before the media block.
    expect(seeMore).toBeGreaterThan(title);
    expect(media).toBeGreaterThan(seeMore);
    expect(footer).toBeGreaterThan(media);
    expect(html).toContain("cover.jpg");
  });

  it("is a card surface in both feed and non-feed variants", () => {
    for (const feedStyle of [true, false]) {
      const html = renderCard(makePost(), feedStyle);
      expect(html).toContain('data-variant="' + (feedStyle ? "feed" : "card") + '"');
      expect(html).toContain("rounded-[1.25rem]");
      expect(html).toContain("bg-card");
      expect(html).toContain("border-border/70");
    }
  });

  it("shows the full author name plus username and timestamp meta", () => {
    const html = renderCard(makePost());
    expect(html).toContain("Alexandra Featherstonehaugh-Willoughby the Third");
    expect(html).toContain("@ada");
    expect(html).toContain("<time");
    // The display-name link itself never truncates.
    const nameLink = html.match(/<a[^>]*>Alexandra Featherstonehaugh-Willoughby the Third<\/a>/);
    expect(nameLink?.[0]).toContain("break-words");
    expect(nameLink?.[0]).not.toContain("truncate");
  });

  it("keeps icon-only actions with counts and aria-labels in the footer", () => {
    const html = renderCard(makePost());
    const footer = html.slice(html.indexOf("<footer"));
    expect(footer).toContain('aria-label="Like (3)"');
    expect(footer).toContain('aria-label="Comment (2)"');
    expect(footer).toContain('aria-label="Repost (1)"');
    expect(footer).toContain('aria-label="Bookmark"');
    // Evenly distributed, comfortable touch targets.
    expect(footer).toContain("flex-1");
    expect(footer).toContain("min-h-11");
    expect(footer).toContain("focus-visible:ring-2");
  });

  it("puts the sponsored disclosure under the header, before the body", () => {
    const html = renderCard(makePost({
      isSponsored: true,
      sponsorName: "Acme Pens",
      sponsorUrl: "https://example.com",
    }));
    const sponsor = html.indexOf('data-testid="strip-sponsor"');
    expect(sponsor).toBeGreaterThan(html.indexOf("</header>"));
    expect(sponsor).toBeLessThan(html.indexOf("Notes from the hive"));
    expect(html).toContain("Presented by");
    expect(html).toContain('rel="noopener noreferrer sponsored"');
  });

  it("renders attachments and quoted posts inside the media block", () => {
    const html = renderCard(makePost({
      imageUrl: null,
      attachments: [{ url: "https://example.com/voice.mp3", mimeType: "audio/mpeg", filename: "voice.mp3" }],
      quotedPost: {
        id: 9,
        content: "The original thought.",
        title: "Original title",
        author: { displayName: "Grace Hopper", username: "grace", avatarUrl: null },
      },
    }));
    const media = html.indexOf('data-testid="post-media-42"');
    const footer = html.indexOf("<footer");
    expect(html.indexOf("<audio")).toBeGreaterThan(media);
    expect(html.indexOf("The original thought.")).toBeGreaterThan(media);
    expect(html.indexOf("The original thought.")).toBeLessThan(footer);
    expect(html).toContain("Grace Hopper");
  });

  it("does not render a media block when the post has no media", () => {
    const html = renderCard(makePost({ imageUrl: null, content: "Short and sweet." }));
    expect(html).not.toContain('data-testid="post-media-42"');
    expect(html).toContain("<footer");
  });
});
