/** Duplicate option ids in one vote are a client error, never double-counted. */
export function hasDuplicateOptionIds(optionIds: number[]): boolean {
  return new Set(optionIds).size !== optionIds.length;
}

export function hasDuplicateOptionLabels(options: string[]): boolean {
  const normalized = options.map((label) => label.trim().toLocaleLowerCase());
  return new Set(normalized).size !== normalized.length;
}

/**
 * Results are visible when the poll shows them before voting, the
 * viewer has voted, the viewer is the author, or the poll has closed.
 */
export function pollResultsVisible(input: {
  showResultsBeforeVoting: boolean;
  myVotes: number[];
  isAuthor: boolean;
  isClosed: boolean;
}): boolean {
  return input.showResultsBeforeVoting || input.myVotes.length > 0 || input.isAuthor || input.isClosed;
}
