// When a React Query result may show its error state.
//
// A query that failed before keeps status "error" while a refetch is
// already running (revisiting a page, window focus, invalidation after
// sign-in or token refresh). Rendering the error then flashes "could
// not load" and immediately replaces it with the loaded page. The
// error is only real once no fetch is in flight; while fetching, the
// page shows its loading state instead. Existing data always wins
// over an error banner.
export function shouldShowQueryError(query: {
  isError: boolean;
  isFetching?: boolean;
  isLoading?: boolean;
  hasData?: boolean;
}): boolean {
  if (!query.isError) return false;
  if (query.hasData) return false;
  if (query.isFetching || query.isLoading) return false;
  return true;
}

/** Loading for display: first load, or a refetch with nothing to show. */
export function shouldShowQueryLoading(query: {
  isLoading?: boolean;
  isFetching?: boolean;
  hasData?: boolean;
}): boolean {
  if (query.isLoading) return true;
  return Boolean(query.isFetching && !query.hasData);
}
