export const DEFAULT_MAX_REVISIONS = 200;

function collectActiveAncestors(head: number, readParent: (revision: number) => number | null): Set<number> {
  const active = new Set<number>();
  let current: number | null = head;
  while (current !== null && !active.has(current)) {
    active.add(current);
    current = readParent(current);
  }
  return active;
}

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

export type PrunePlan = { activeAncestors: Set<number>; keep: Set<number>; existing: Set<number> };

export function planRevisionPrune(
  all: readonly number[],
  head: { head: number; redo: readonly number[] },
  readParent: (revision: number) => number | null,
  maxRevisions = DEFAULT_MAX_REVISIONS,
): PrunePlan | null {
  const cap = Math.max(1, maxRevisions);
  if (all.length <= cap) return null;
  const cache = new Map<number, number | null>();
  const cachedParent = (rev: number): number | null => {
    if (!cache.has(rev)) cache.set(rev, readParent(rev));
    return cache.get(rev) ?? null;
  };
  const activeAncestors = collectActiveAncestors(head.head, cachedParent);
  const keep = selectRetainedRevisions(head, cachedParent, cap);
  return all.every((rev) => keep.has(rev)) ? null : { activeAncestors, keep, existing: new Set(all) };
}
