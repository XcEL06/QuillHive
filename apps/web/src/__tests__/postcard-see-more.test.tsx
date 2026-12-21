import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// wouter's location hook needs a browser; stub it for static rendering.
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: Record<string, unknown>) => (
    <a href={href as string} {...props}>{children as never}</a>
  ),
  useLocation: () => ["/", vi.fn()],
}));

// DOMPurify needs a browser window; identity is fine for this render test.
vi.mock("@/lib/sanitize", () => ({ safeHtml: (html: string) => html }));

import { PostCard } from "@/components/post/PostCard";

function makePost(content: string) {
  return {
    id: 42,
    title: "A long post",
    content,
    excerpt: null,
    type: "post",
    createdAt: new Date().toISOString(),
    author: {
      id: 7,
      username: "ada",
      displayName: "Ada Writer",
      avatarUrl: null,
    },
    likesCount: 0,
    commentsCount: 0,
    sharesCount: 0,
    tags: [],
  } as never;
}

function renderCard(content: string) {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <PostCard post={makePost(content)} />
    </QueryClientProvider>,
  );
}

describe("PostCard See more (inline expand)", () => {
  it("renders an inline expand button (not a navigation link) for long posts", () => {
    const html = renderCard("word ".repeat(80));
    expect(html).toContain('data-testid="button-post-body-expand-42"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("See more");
    expect(html).toContain("line-clamp-3");
    // The expand control is a <button>, never an anchor to the post page.
    const button = html.match(/<button[^>]*button-post-body-expand-42[^>]*>/);
    expect(button).not.toBeNull();
    expect(button?.[0]).not.toContain("href");
  });

  it("does not render See more for short posts", () => {
    const html = renderCard("Short and sweet.");
    expect(html).not.toContain("button-post-body-expand-42");
    expect(html).not.toContain("See more");
  });
});
