import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { postBodySchema } from "../features/posts/post.routes";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const base = { content: "hello hive", type: "post" as const };

describe("scheduled post validation", () => {
  it("rejects past and non-ISO scheduled times", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(postBodySchema.safeParse({ ...base, scheduledAt: past }).success).toBe(false);
    expect(postBodySchema.safeParse({ ...base, scheduledAt: "tomorrow" }).success).toBe(false);
  });

  it("accepts a future UTC instant and visibility values", () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(postBodySchema.safeParse({ ...base, scheduledAt: future }).success).toBe(true);
    for (const visibility of ["public", "followers", "private"] as const) {
      expect(postBodySchema.safeParse({ ...base, visibility }).success).toBe(true);
    }
    expect(postBodySchema.safeParse({ ...base, visibility: "everyone" }).success).toBe(false);
  });
});

describe("slice C pagination contracts", () => {
  it("trending pages with hasMore and per-page cache keys", () => {
    const controller = read("src/features/posts/post.controller.ts");
    expect(controller).toContain("trending:posts:${limit}:${page}");
    expect(controller).toContain("hasMore: ranked.length > page * limit");
    expect(controller).toContain('res.setHeader("X-Has-More"');
  });

  it("search supports bounded offset with hasMore per type", () => {
    const routes = read("src/features/discovery/discovery.routes.ts");
    const service = read("src/features/discovery/discovery.service.ts");
    expect(routes).toContain("offset: z.coerce.number().int().min(0).max(500)");
    expect(service).toContain("hasMore:");
    expect(service).toContain(".limit(limit + 1).offset(offset)");
  });

  it("topics and people search are bounded", () => {
    expect(read("src/features/topics/topics.routes.ts")).toContain(".limit(limit).offset(offset)");
    expect(read("src/features/profiles/profile.controller.ts")).toContain('res.setHeader("X-Has-More"');
  });
});
