import { describe, expect, it } from "vitest";
import { collectCommentThreadIds } from "../features/posts/commentModeration.service";

describe("collectCommentThreadIds", () => {
  it("includes the selected comment and all nested replies, but not unrelated threads", () => {
    expect(collectCommentThreadIds([
      { id: 1, parentCommentId: null },
      { id: 2, parentCommentId: 1 },
      { id: 3, parentCommentId: 2 },
      { id: 4, parentCommentId: null },
      { id: 5, parentCommentId: 4 },
    ], 2)).toEqual([2, 3]);
  });

  it("returns no ids when the selected comment is missing", () => {
    expect(collectCommentThreadIds([{ id: 1, parentCommentId: null }], 9)).toEqual([]);
  });

  it("handles cyclic parent data without looping", () => {
    expect(collectCommentThreadIds([
      { id: 1, parentCommentId: 2 },
      { id: 2, parentCommentId: 1 },
    ], 1)).toEqual([1, 2]);
  });
});
