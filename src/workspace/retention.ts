export const DEFAULT_MAX_REVISIONS = 200;

export function selectRetainedRevisions(
  head: { head: number; redo: readonly number[] },
  readParent: (revision: number) => number | null,
  maxRevisions = DEFAULT_MAX_REVISIONS,
): Set<number> {
  const cap = Math.max(1, maxRevisions);
  const keep = new Set<number>();
  let current: number | null = head.head;
  while (current !== null && keep.size < cap && !keep.has(current)) {
    keep.add(current);
    current = readParent(current);
  }
  for (const rev of head.redo) keep.add(rev);
  return keep;
}
