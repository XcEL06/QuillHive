/**
 * Bounded pagination parsing for list endpoints.
 *
 * Raw `parseInt(req.query.limit)` is unbounded (full-table dumps) and
 * negative/NaN values reach drizzle's .limit()/.offset() and 500. Every
 * list endpoint should parse through here: limit is clamped to
 * [1, maxLimit], page/offset to >= their minimums, non-numeric input
 * falls back to the default.
 */
export interface Pagination {
  limit: number;
  offset: number;
  page: number;
}

function parseBounded(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function parsePagination(
  query: Record<string, unknown>,
  opts: { defaultLimit?: number; maxLimit?: number } = {},
): Pagination {
  const defaultLimit = opts.defaultLimit ?? 20;
  const maxLimit = opts.maxLimit ?? 100;
  const limit = parseBounded(query.limit, defaultLimit, 1, maxLimit);
  const page = parseBounded(query.page, 1, 1, 100_000);
  const offset =
    query.offset !== undefined
      ? parseBounded(query.offset, 0, 0, 10_000_000)
      : (page - 1) * limit;
  return { limit, offset, page };
}

export function parseLimit(
  value: unknown,
  opts: { defaultLimit?: number; maxLimit?: number } = {},
): number {
  return parseBounded(value, opts.defaultLimit ?? 20, 1, opts.maxLimit ?? 100);
}
