/**
 * Client-side search/filter/sort for the Saved page. The saved endpoint
 * paginates server-side (`page`/`limit`, `total`, `hasMore`) but has no
 * search/sort params yet, so these operate on the loaded page only; the
 * UI says so instead of pretending to search the whole library.
 * (Contract note for Part A: `q`, `type`, `sort` on /api/users/me/saved.)
 */
export interface SavedPostLike {
  id: number;
  type?: string | null;
  title?: string | null;
  excerpt?: string | null;
  content?: string | null;
  createdAt?: string | Date | null;
  savedAt?: string | Date | null;
  likesCount?: number | null;
  commentsCount?: number | null;
  author?: { displayName?: string | null; username?: string | null } | null;
}

export type SavedSort = "recently_saved" | "newest" | "oldest" | "most_liked" | "most_commented";

export const SAVED_SORTS: SavedSort[] = [
  "recently_saved",
  "newest",
  "oldest",
  "most_liked",
  "most_commented",
];

function timeOf(value: string | Date | null | undefined): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, " ");
}

export function filterSavedPosts<T extends SavedPostLike>(
  posts: readonly T[],
  options: { query?: string; type?: string; sort?: SavedSort },
): T[] {
  const query = (options.query ?? "").trim().toLowerCase();
  const type = options.type && options.type !== "all" ? options.type : null;
  const filtered = posts.filter((post) => {
    if (type && post.type !== type) return false;
    if (!query) return true;
    const haystack = [
      post.title ?? "",
      post.excerpt ?? "",
      stripHtml(post.content ?? ""),
      post.author?.displayName ?? "",
      post.author?.username ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return query.split(/\s+/).every((word) => haystack.includes(word));
  });

  const sort = options.sort ?? "recently_saved";
  const sorted = [...filtered];
  switch (sort) {
    case "newest":
      sorted.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
      break;
    case "oldest":
      sorted.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
      break;
    case "most_liked":
      sorted.sort((a, b) => (b.likesCount ?? 0) - (a.likesCount ?? 0));
      break;
    case "most_commented":
      sorted.sort((a, b) => (b.commentsCount ?? 0) - (a.commentsCount ?? 0));
      break;
    case "recently_saved":
    default:
      // Server order is already saved-at descending; only re-sort when
      // the payload actually carries savedAt.
      if (sorted.some((post) => post.savedAt)) {
        sorted.sort((a, b) => timeOf(b.savedAt ?? b.createdAt) - timeOf(a.savedAt ?? a.createdAt));
      }
      break;
  }
  return sorted;
}

export function savedPostTypes<T extends SavedPostLike>(posts: readonly T[]): string[] {
  return [...new Set(posts.map((post) => post.type).filter((type): type is string => !!type))].sort();
}
