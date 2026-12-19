export function collectCommentThreadIds(
  comments: Array<{ id: number; parentCommentId: number | null }>,
  rootId: number,
): number[] {
  const childrenByParent = new Map<number, number[]>();
  const commentIds = new Set(comments.map(({ id }) => id));
  if (!commentIds.has(rootId)) return [];

  for (const comment of comments) {
    if (comment.parentCommentId === null) continue;
    const children = childrenByParent.get(comment.parentCommentId) ?? [];
    children.push(comment.id);
    childrenByParent.set(comment.parentCommentId, children);
  }

  const threadIds = new Set<number>([rootId]);
  const pending = [rootId];
  while (pending.length > 0) {
    const parentId = pending.pop()!;
    for (const childId of childrenByParent.get(parentId) ?? []) {
      if (threadIds.has(childId)) continue;
      threadIds.add(childId);
      pending.push(childId);
    }
  }
  return [...threadIds];
}
