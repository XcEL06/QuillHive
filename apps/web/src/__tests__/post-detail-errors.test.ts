import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyPostLoadError,
  errorStatus,
  humanizeErrorMessage,
} from "@/lib/apiErrors";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("human error messages (no raw codes on screen)", () => {
  it("strips HTTP status prefixes and keeps the human detail", () => {
    expect(humanizeErrorMessage(new Error("HTTP 404 Not Found: Post not found"))).toBe("Post not found");
    expect(humanizeErrorMessage(new Error("404: Post not found"))).toBe("Post not found");
    expect(humanizeErrorMessage(new Error("Request failed (HTTP 500)"))).toContain(
      "problem on our side",
    );
    expect(humanizeErrorMessage(new Error("HTTP 503 Service Unavailable"))).not.toContain("503");
  });

  it("never shows a snake_case code, and a human message beats the code", () => {
    expect(humanizeErrorMessage({ data: { error: "feature_disabled" } })).toBe(
      "This feature is not available right now.",
    );
    expect(
      humanizeErrorMessage({
        data: { error: "polls_disabled", message: "Polls are temporarily disabled." },
      }),
    ).toBe("Polls are temporarily disabled.");
    expect(humanizeErrorMessage(new Error("quick_posts_disabled"))).not.toContain("_");
  });

  it("translates network, auth and server failures into plain words", () => {
    expect(humanizeErrorMessage(new TypeError("Failed to fetch"))).toContain("Check your connection");
    expect(humanizeErrorMessage(new Error("Unauthorized"))).toContain("sign in");
    expect(humanizeErrorMessage(new Error("Forbidden"))).toContain("do not have access");
    const server = Object.assign(new Error("HTTP 503 Service Unavailable"), { status: 503 });
    expect(humanizeErrorMessage(server)).not.toContain("503");
  });

  it("falls back instead of showing raw bodies", () => {
    expect(humanizeErrorMessage(new Error("<html>Bad Gateway</html>"), "Try again.")).toBe("Try again.");
    expect(humanizeErrorMessage(null, "Try again.")).toBe("Try again.");
  });

  it("reads status from the error object before the message", () => {
    expect(errorStatus(Object.assign(new Error("nope"), { status: 403 }))).toBe(403);
    expect(errorStatus(new Error("HTTP 429 Too Many Requests"))).toBe(429);
    expect(errorStatus(new TypeError("Failed to fetch"))).toBeNull();
  });
});

describe("post load error classification", () => {
  const withStatus = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

  it("distinguishes not found, private, sign in, network and server", () => {
    expect(classifyPostLoadError(withStatus(404), 12).kind).toBe("not-found");
    expect(classifyPostLoadError(withStatus(403), 12).kind).toBe("private");
    expect(classifyPostLoadError(withStatus(401), 12).kind).toBe("sign-in");
    expect(classifyPostLoadError(new TypeError("Failed to fetch"), 12)).toEqual({
      kind: "network",
      canRetry: true,
    });
    expect(classifyPostLoadError(withStatus(500), 12)).toEqual({ kind: "server", canRetry: true });
    expect(classifyPostLoadError(withStatus(429), 12).kind).toBe("rate-limited");
  });

  it("treats a broken post id as an incomplete link, not a server error", () => {
    expect(classifyPostLoadError(null, Number.NaN).kind).toBe("invalid-link");
    expect(classifyPostLoadError(null, 0).kind).toBe("invalid-link");
  });
});

describe("PostDetail error surfaces", () => {
  const detail = read("src/pages/post/PostDetail.tsx");

  it("shows classified human copy with back and retry, never the raw error", () => {
    expect(detail).toContain("classifyPostLoadError(postLoadError, postId)");
    expect(detail).toContain("This post is not available");
    expect(detail).toContain("It may have been deleted, or it may be private");
    expect(detail).toContain("This post is private");
    expect(detail).toContain("Could not reach QuillHive");
    expect(detail).toContain("<BackButton />");
    expect(detail).toContain("onClick={() => void refetchPost()}");
    expect(detail).not.toContain("error.message");
    expect(detail).not.toContain("HTTP ${res.status}");
    expect(detail).not.toContain("Request failed (HTTP");
  });

  it("apiRequest keeps the status on the error, not in the message", () => {
    const api = read("src/lib/api.ts");
    expect(api).not.toContain("`${res.status}: ${detail}`");
    expect(api).toContain("(err as any).status = res.status");
    expect(detail).toContain("err?.status === 409");
  });

  it("error boundary keeps raw errors behind technical details", () => {
    const boundary = read("src/components/ErrorBoundary.tsx");
    const detailsAt = boundary.indexOf("<details");
    const rawAt = boundary.indexOf("{this.state.error.name}");
    expect(detailsAt).toBeGreaterThan(-1);
    expect(rawAt).toBeGreaterThan(detailsAt);
  });
});
