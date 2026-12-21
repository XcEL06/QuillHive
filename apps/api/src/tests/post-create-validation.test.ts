import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));

import { postBodySchema } from "../features/posts/post.routes";
import { isSparkBackgroundKey, SPARK_BACKGROUND_KEYS } from "../features/posts/sparkBackgrounds";

describe("post create validation", () => {
  it("accepts nullable generated-client fields and supported poem posts", () => {
    const result = postBodySchema.safeParse({
      title: null,
      content: "A poem submitted from the editor.",
      excerpt: null,
      type: "poem",
      imageUrl: null,
      isPublished: true,
    });

    expect(result.success).toBe(true);
  });

  it("continues to accept Spark creation with its audience setting", () => {
    const result = postBodySchema.safeParse({
      content: "A quick spark.",
      type: "spark",
      visibility: "followers",
      isPublished: true,
    });

    expect(result.success).toBe(true);
  });

  it("accepts a valid external project URL and rejects malformed URLs", () => {
    const base = {
      title: "Gallery artwork",
      content: "<p>Artwork description</p>",
      type: "artwork",
      isPublished: true,
    };

    expect(postBodySchema.safeParse({ ...base, externalUrl: "https://portfolio.example/project" }).success).toBe(true);
    expect(postBodySchema.safeParse({ ...base, externalUrl: "not a URL" }).success).toBe(false);
  });

  it("accepts known Spark background keys and null (default)", () => {
    for (const key of SPARK_BACKGROUND_KEYS) {
      expect(postBodySchema.safeParse({ content: "Hi", type: "spark", sparkBackground: key }).success).toBe(true);
      expect(isSparkBackgroundKey(key)).toBe(true);
    }
    expect(postBodySchema.safeParse({ content: "Hi", type: "spark", sparkBackground: null }).success).toBe(true);
    expect(postBodySchema.safeParse({ content: "Hi", type: "spark" }).success).toBe(true);
  });

  it("rejects arbitrary CSS, URLs and unknown Spark background values", () => {
    for (const bad of ["#ff0000", "linear-gradient(red,blue)", "url(https://evil.example/x)", "javascript:alert(1)", "neon", 42, {}]) {
      expect(postBodySchema.safeParse({ content: "Hi", type: "spark", sparkBackground: bad }).success).toBe(false);
      expect(isSparkBackgroundKey(bad)).toBe(false);
    }
  });
});
