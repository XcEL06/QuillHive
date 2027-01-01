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
import { optimisticReaction, topReactionEmojis } from "@/components/post/reactions";

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    title: "A post",
    content: "Short and sweet.",
    excerpt: null,
    type: "post",
    createdAt: new Date().toISOString(),
    author: {
      id: 7,
      username: "ada",
      displayName: "Ada Writer",
      avatarUrl: null,
    },
    likesCount: 3,
    commentsCount: 2,
    sharesCount: 0,
    repostsCount: 1,
    tags: [],
    ...overrides,
  } as never;
}

function renderCard(post: never, feedStyle = false) {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <PostCard post={post} feedStyle={feedStyle} />
    </QueryClientProvider>,
  );
}

describe("PostCard icon-only action bar", () => {
  it("shows icons + counts with no Like/Comment/Repost/Bookmark label text, even in feed style", () => {
    const html = renderCard(makePost(), true);
    // Counts still render.
    expect(html).toContain(">3<");
    expect(html).toContain(">2<");
    expect(html).toContain(">1<");
    // No visible label text next to the icons (aria-labels/title may carry them).
    const visible = html.replace(/aria-label="[^"]*"/g, "").replace(/title="[^"]*"/g, "");
    expect(visible).not.toContain(">Like<");
    expect(visible).not.toContain(">Comment<");
    expect(visible).not.toContain(">Repost<");
    expect(visible).not.toContain(">Bookmark<");
    // Accessible names remain for screen readers.
    expect(html).toContain('aria-label="Like (3)"');
    expect(html).toContain('aria-label="Comment (2)"');
    expect(html).toContain('aria-label="Repost (1)"');
    expect(html).not.toContain('aria-label="Bookmark"');
  });

  it("reflects the viewer's chosen reaction on the button", () => {
    const html = renderCard(makePost({
      isLiked: true,
      viewerReaction: "love",
      reactionCounts: { like: 1, love: 2 },
    }), true);
    expect(html).toContain("❤️");
    expect(html).toContain('aria-pressed="true"');
  });
});

describe("PostCard author name", () => {
  it("renders a long display name in full without truncation classes", () => {
    const longName = "Alexandra Featherstonehaugh-Willoughby the Third";
    const html = renderCard(makePost({
      author: { id: 7, username: "ada", displayName: longName, avatarUrl: null },
    }));
    expect(html).toContain(longName);
    const nameLink = html.match(new RegExp(`<a[^>]*>${longName}</a>`));
    expect(nameLink).not.toBeNull();
    expect(nameLink?.[0]).not.toContain("truncate");
    expect(nameLink?.[0]).toContain("break-words");
  });
});

describe("optimisticReaction", () => {
  it("quick tap toggles plain like; picking switches without double-counting", () => {
    expect(optimisticReaction(null, 5, undefined)).toEqual({ reaction: "like", count: 6 });
    expect(optimisticReaction("love", 5, undefined)).toEqual({ reaction: null, count: 4 });
    expect(optimisticReaction(null, 5, "funny")).toEqual({ reaction: "funny", count: 6 });
    expect(optimisticReaction("like", 5, "celebrate")).toEqual({ reaction: "celebrate", count: 5 });
    expect(optimisticReaction("funny", 5, "funny")).toEqual({ reaction: null, count: 4 });
  });

  it("orders top reaction emojis by count", () => {
    expect(topReactionEmojis({ like: 1, love: 4, funny: 2 })).toEqual(["❤️", "😂", "👍"]);
    expect(topReactionEmojis(null)).toEqual([]);
  });
});
