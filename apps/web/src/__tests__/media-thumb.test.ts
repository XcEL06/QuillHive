import { describe, expect, it } from "vitest";
import { mediaThumb } from "@/lib/api";

describe("mediaThumb", () => {
  it("adds a Cloudinary transform to uploaded images", () => {
    expect(mediaThumb("https://res.cloudinary.com/demo/image/upload/v1/pic.jpg", 800))
      .toBe("https://res.cloudinary.com/demo/image/upload/w_800,c_limit,f_auto,q_auto/v1/pic.jpg");
  });

  it("does not double-transform Cloudinary URLs", () => {
    const url = "https://res.cloudinary.com/demo/image/upload/w_400,c_limit/pic.jpg";
    expect(mediaThumb(url, 800)).toBe(url);
  });

  it("requests the server WebP variant for local files", () => {
    expect(mediaThumb("/api/file/42", 400)).toContain("/api/file/42?w=400");
  });

  it("leaves external and empty URLs unchanged", () => {
    expect(mediaThumb("https://example.com/pic.jpg", 800)).toBe("https://example.com/pic.jpg");
    expect(mediaThumb(null, 800)).toBe("");
    expect(mediaThumb(undefined, 800)).toBe("");
  });
});
