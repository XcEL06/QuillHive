import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const detail = read("src/pages/post/PostDetail.tsx");

describe("PostDetail header layout (no vertical action rail)", () => {
  it("author row holds only the author, shrink-safe at 360px", () => {
    const start = detail.indexOf('data-testid="post-author-row"');
    const end = detail.indexOf('data-testid="post-action-row"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const header = detail.slice(start, end);
    // Author identity and meta are in the row and can shrink or wrap.
    expect(header).toContain("flex min-w-0 items-center gap-3");
    expect(header).toContain("flex min-w-0 flex-1 items-center gap-3");
    expect(header).toContain("shrink-0");
    expect(header).toContain("break-words");
    expect(header).toContain("readingTimeLabel(post.content)");
    // No actions compete with the name and date inside the author row.
    const authorRow = header.slice(0, header.indexOf("Message about this post"));
    expect(authorRow).not.toContain("ReaderModeToggle");
    expect(authorRow).not.toContain("<Heart");
    expect(authorRow).not.toContain("<Flag");
    expect(authorRow).not.toContain("<Bookmark");
    expect(authorRow).not.toContain("<Share2");
    // The old squeezed three-way flex row is gone.
    expect(header).not.toContain("justify-between");
    expect(header).not.toContain("justify-end");
  });

  it("message is a compact pill at the author-row end, label hidden at 360px", () => {
    const authorRow = detail.indexOf('data-testid="post-author-row"');
    const message = detail.indexOf("Message about this post");
    const actionRow = detail.indexOf('data-testid="post-action-row"');
    expect(message).toBeGreaterThan(authorRow);
    expect(message).toBeLessThan(actionRow);
    expect(detail).toContain("min-h-9 shrink-0 rounded-full border-primary/30");
    expect(detail).toContain('className="hidden min-[420px]:inline"');
    expect(detail).not.toContain("min-h-11 w-full sm:w-auto");
    // Handle is part of the meta hierarchy.
    expect(detail).toContain("@{post.author.username}");
  });

  it("actions form one horizontal wrapping row under the author", () => {
    expect(detail).toContain(
      'data-testid="post-action-row" className="mt-3 flex flex-wrap items-center gap-0.5 border-y border-border/60 py-1"',
    );
    const row = detail.slice(detail.indexOf('data-testid="post-action-row"'));
    const order = [
      "<Heart",
      'data-testid="button-jump-to-comments"',
      "<Share2",
      'data-testid="button-bookmark-post"',
      "<Flag",
      "<ReaderModeToggle",
    ].map((marker) => row.indexOf(marker));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Nothing in the header stacks actions vertically or pins them to a side.
    const header = detail.slice(
      detail.indexOf('data-testid="post-author-row"'),
      detail.indexOf("{isOwner && <OriginalityPanel"),
    );
    expect(header).not.toContain("flex-col");
    expect(header).not.toContain("fixed");
    expect(header).not.toContain("sticky");
  });

  it("library reader keeps horizontal actions and a shrink-safe author card", () => {
    const entry = read("src/pages/library/LibraryEntry.tsx");
    expect(entry).toContain("flex flex-wrap items-center gap-3 mb-10");
    expect(entry).toContain('className="min-h-11 shrink-0"');
    expect(entry).not.toContain("ReaderModeToggle");
  });
});
