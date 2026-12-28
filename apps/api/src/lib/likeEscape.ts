/**
 * Escape LIKE/ILIKE wildcards so user-supplied search text matches
 * literally. Without this, "%" matches everything and "_" matches any
 * single character — e.g. an exact-username ILIKE lookup for "a_b"
 * would also match "acb", and a search for "%" dumps the table page.
 * Postgres uses backslash as the default LIKE escape character.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/** Contains-pattern with wildcards in `value` escaped. */
export function likeContainsPattern(value: string): string {
  return `%${escapeLike(value)}%`;
}

/** Prefix-pattern with wildcards in `value` escaped. */
export function likePrefixPattern(value: string): string {
  return `${escapeLike(value)}%`;
}
