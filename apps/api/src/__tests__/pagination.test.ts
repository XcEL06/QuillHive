import { describe, expect, it } from "vitest";
import { parseLimit, parsePagination } from "../lib/pagination";

describe("parsePagination", () => {
  it("defaults when params are missing", () => {
    expect(parsePagination({})).toEqual({ limit: 20, offset: 0, page: 1 });
  });
  it("clamps oversized limits (no full-table dumps)", () => {
    expect(parsePagination({ limit: "100000" }).limit).toBe(100);
    expect(parsePagination({ limit: "100000" }, { maxLimit: 50 }).limit).toBe(50);
  });
  it("clamps negative and zero limits instead of 500ing in drizzle", () => {
    expect(parsePagination({ limit: "-5" }).limit).toBe(1);
    expect(parsePagination({ limit: "0" }).limit).toBe(1);
  });
  it("falls back on non-numeric input instead of NaN", () => {
    expect(parsePagination({ limit: "abc", page: "xyz" })).toEqual({
      limit: 20,
      offset: 0,
      page: 1,
    });
  });
  it("derives offset from page and honors explicit offset bounds", () => {
    expect(parsePagination({ page: "3", limit: "10" }).offset).toBe(20);
    expect(parsePagination({ offset: "-10" }).offset).toBe(0);
    expect(parsePagination({ offset: "999999999" }).offset).toBe(10_000_000);
  });
});

describe("parseLimit", () => {
  it("bounds a bare limit param", () => {
    expect(parseLimit(undefined, { defaultLimit: 15 })).toBe(15);
    expect(parseLimit("-1", { defaultLimit: 15 })).toBe(1);
    expect(parseLimit("5000", { defaultLimit: 15, maxLimit: 50 })).toBe(50);
  });
});
