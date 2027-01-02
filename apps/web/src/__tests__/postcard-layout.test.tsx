import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

function renderCard(post: never, feedStyle: boolean | 'row' | 'card' = true, showGroupPinnedBadge = false) {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <PostCard post={post} feedStyle={feedStyle} showGroupPinnedBadge={showGroupPinnedBadge} />
    </QueryClientProvider>,
  );
}

describe("PostCard redesigned layout", () => {
  it("hides low view counts from the public, shows meaningful counts", () => {
    expect(renderCard(makePost({ viewsCount: 12 }), "row")).not.toContain("Seen by");
    expect(renderCard(makePost({ viewsCount: 250 }), "row")).toContain("Seen by 250 people");
  });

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

  it("row variant is a borderless py-4 row; card variant stays boxed", () => {
    const row = renderCard(makePost(), "row");
    expect(row).toContain('data-variant="row"');
    expect(row).toContain("border-b-2 border-border py-3.5");
    expect(row).toContain('data-testid="post-card-42"');
    expect(row).toContain("cursor-pointer");
    expect(row).not.toContain("rounded-2xl border bg-card");
    // Legacy boolean true still means row.
    expect(renderCard(makePost(), true)).toContain('data-variant="row"');
    const card = renderCard(makePost(), "card");
    expect(card).toContain('data-variant="card"');
    expect(card).toContain("rounded-2xl");
    expect(card).toContain("bg-card");
    expect(card).toContain("border-border/70");
    expect(renderCard(makePost(), false)).toContain('data-variant="card"');
  });

  it("row action bar has no hairline above and promotes Share as 5th button", () => {
    const row = renderCard(makePost(), "row");
    const footer = row.slice(row.indexOf("<footer"), row.indexOf("</footer>"));
    expect(footer).not.toContain("border-t");
    expect(footer).toContain('data-testid="button-share-42"');
    expect(footer).toContain('aria-label="Share"');
    expect(footer).not.toContain('aria-label="Bookmark"'); // Save moved to three-dot
    expect(footer).toContain('data-testid="button-share-42"');
    const card = renderCard(makePost(), "card");
    expect(card.slice(card.indexOf("<footer"))).toContain("border-t");
    expect(card).not.toContain('data-testid="button-share-42"');
  });

  it("sponsored and official posts stay boxed inside a row feed", () => {
    for (const extra of [{ isSponsored: true, sponsorName: "Acme" }, { isOfficialPost: true, postCategory: "announcement" }]) {
      const html = renderCard(makePost(extra), "row");
      expect(html).toContain("my-4 overflow-hidden rounded-2xl border bg-card px-4 py-4");
    }
  });

  it("renders group context from payload with slug link, lock and chips", () => {
    const html = renderCard(makePost({
      groupId: 5,
      group: { id: 5, name: "Night Writers", slug: "night-writers", avatarUrl: null, privacy: "private" },
      groupPost: { type: "question", pinned: true, isAnnouncement: false, authorRole: "admin" },
    }), "row");
    expect(html).toContain('data-testid="group-context-42"');
    expect(html).toContain('href="/g/night-writers"');
    expect(html).toContain("Night Writers");
    // Group pin must not be labelled Pinned outside the group (feed/profile/search).
    expect(html).not.toContain("Pinned");
    expect(html).toContain("Question");
    expect(html).toContain("Group Admin");
    expect(html).toContain("h-[18px] w-[18px]");
    expect(html).toContain("mb-2 flex");
  });

  it("shows Pinned only when explicitly rendered inside its group", () => {
    const post = makePost({
      groupId: 5,
      group: { id: 5, name: "Night Writers", slug: "night-writers", avatarUrl: null, privacy: "public" },
      groupPost: { type: "post", pinned: true, isAnnouncement: false, authorRole: "member" },
    });
    expect(renderCard(post, "row")).not.toContain("Pinned");
    // The group page passes showGroupPinnedBadge; route mock is outside group,
    // so the badge remains suppressed unless inOwnGroupFeed also matches.
    const src = readFileSync(join(process.cwd(), "src/components/post/PostCard.tsx"), "utf8");
    expect(src).toContain("showPinnedBadge={showGroupPinnedBadge && inOwnGroupFeed}");
    expect(readFileSync(join(process.cwd(), "src/pages/groups/Groups.tsx"), "utf8")).toContain("showGroupPinnedBadge");
    for (const file of ["src/pages/home/Home.tsx", "src/pages/profile/Profile.tsx", "src/pages/search/Search.tsx", "src/pages/explore/Explore.tsx"]) {
      expect(readFileSync(join(process.cwd(), file), "utf8"), file).not.toContain("showGroupPinnedBadge");
    }
  });

  it("maps group roles correctly: owner/member/unknown get no badge, never Moderator", () => {
    const base = { groupId: 5, group: { id: 5, name: "G", slug: "g", avatarUrl: null, privacy: "public" } };
    const member = renderCard(makePost({ ...base, groupPost: { type: "post", authorRole: "member" } }), "row");
    expect(member).not.toContain("Moderator");
    const unknown = renderCard(makePost({ ...base, groupPost: { type: "post", authorRole: "editor" } }), "row");
    expect(unknown).not.toContain("Moderator");
    const mod = renderCard(makePost({ ...base, groupPost: { type: "post", authorRole: "moderator" } }), "row");
    expect(mod).toContain("Moderator");
    // Emmanuel: no Owner label when the group owner posts in their group.
    const owner = renderCard(makePost({ ...base, groupPost: { type: "post", authorRole: "owner" } }), "row");
    expect(owner).not.toContain("Owner");
    expect(owner).not.toContain("Group Admin");
    expect(owner).not.toContain("Moderator");
    const admin = renderCard(makePost({ ...base, groupPost: { type: "post", authorRole: "admin" } }), "row");
    expect(admin).toContain("Group Admin");
  });

  it("no Owner author badge anywhere in group post UI (card, detail, group feed, members)", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    for (const file of [
      "src/components/post/PostCard.tsx",
      "src/pages/post/PostDetail.tsx",
      "src/pages/groups/Groups.tsx",
      "src/components/groups/GroupMembersList.tsx",
      "src/components/groups/PinnedPosts.tsx",
    ]) {
      const src = read(file);
      expect(src, file).not.toContain("post.groupOwner");
      expect(src, file).not.toContain("owner: 'Owner'");
      expect(src, file).not.toContain("return 'Owner'");
      expect(src, file).not.toContain('>Owner<');
    }
    // Admin/Moderator badges and member-management controls stay.
    expect(read("src/components/post/PostCard.tsx")).toContain("post.groupAdmin");
    expect(read("src/pages/post/PostDetail.tsx")).toContain("moderator: 'Moderator'");
    expect(read("src/components/groups/GroupMembersList.tsx")).toContain("transferOwnership");
  });

  it("falls back gracefully with only a groupId and no payload", () => {
    const html = renderCard(makePost({ groupId: 5 }), "row");
    expect(html).toContain('href="/g/5"');
    expect(html).toContain("Group post");
  });

  it("long-form gets serif title + type eyebrow; short posts drop reading time", () => {
    const poem = renderCard(makePost({ type: "poem", title: "Rain", content: "soft ".repeat(30) }), "row");
    expect(poem).toContain('data-testid="post-type-eyebrow-42"');
    expect(poem).toContain("poem");
    expect(poem).toContain("min read");
    expect(poem).toContain("font-serif text-[19px]");
    const short = renderCard(makePost({ type: "post", title: null, content: "Short and sweet.", imageUrl: null }), "row");
    expect(short).not.toContain("min read");
    const spark = renderCard(makePost({ type: "spark", title: null, content: "word ".repeat(200), imageUrl: null }), "row");
    expect(spark).not.toContain("min read");
  });

  it("renders inline poll voting from feed payload", () => {
    const html = renderCard(makePost({
      imageUrl: null,
      hasPoll: true,
      poll: {
        id: 9, postId: 42, question: "Tea or coffee?", allowMultiple: false,
        closesAt: null, isClosed: false, totalVotes: 4, myVotes: [],
        options: [
          { id: 1, label: "Tea", position: 0, voteCount: 3 },
          { id: 2, label: "Coffee", position: 1, voteCount: 1 },
        ],
      },
    }), "row");
    expect(html).toContain("Tea or coffee?");
    expect(html).toContain(">Tea<");
    expect(html).toContain("mt-3 border border-border rounded-2xl p-4");
  });

  it("renders a stored link preview from payload only", () => {
    const html = renderCard(makePost({
      imageUrl: null,
      linkPreview: { url: "https://example.com/story", title: "A story", description: "Desc", image: null },
    }), "row");
    expect(html).toContain('data-testid="post-link-preview-42"');
    expect(html).toContain("example.com");
    // Domain leads, violet-to-amber spine, no tall grey box.
    expect(html.indexOf("example.com")).toBeLessThan(html.indexOf("A story"));
    expect(html).toContain("from-primary to-accent");
    expect(html).not.toContain("min-h-24");
    // Thumbnail (or icon tile) is visible at 360px, never hidden on mobile.
    const withImage = renderCard(makePost({
      imageUrl: null,
      linkPreview: { url: "https://example.com/story", title: "A story", description: "Desc", image: "https://example.com/thumb.jpg" },
    }), "row");
    expect(withImage).toContain("thumb.jpg");
    expect(withImage).toContain("h-[72px] w-[72px]");
    expect(withImage).not.toContain("hidden w-28");
    const bad = renderCard(makePost({
      imageUrl: null,
      linkPreview: { url: "javascript:alert(1)", title: "x" },
    }), "row");
    expect(bad).not.toContain("post-link-preview-42");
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
    expect(footer).not.toContain('aria-label="Bookmark"');
    // Compact clustered pills, comfortable touch targets, Share at the end.
    expect(footer).not.toContain("flex-1");
    expect(footer).toContain("rounded-full");
    expect(footer).toContain("ms-auto");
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
