import type { TestShard } from "../../scripts/verify/shard-spec.ts";

export function mutantsForShard<T>(
  mutants: readonly T[],
  shard: TestShard,
  keyOf: (mutant: T) => string,
  isSlow: (mutant: T) => boolean,
  groupOf?: (mutant: T) => string,
  extraGroupWeight?: (group: string) => number,
): T[] {
  const compareKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  if (groupOf === undefined) {
    const ordered = mutants
      .map((mutant) => ({ mutant, key: keyOf(mutant) }))
      .sort(compareKey)
      .map(({ mutant }) => mutant);
    const taken = (_: T, position: number): boolean => position % shard.count === shard.index - 1;
    return [...ordered.filter(isSlow).filter(taken), ...ordered.filter((mutant) => !isSlow(mutant)).filter(taken)];
  }
  const grouped = new Map<string, { mutant: T; key: string; slow: boolean }[]>();
  for (const mutant of mutants) {
    const group = groupOf(mutant);
    const list = grouped.get(group) ?? [];
    list.push({ mutant, key: keyOf(mutant), slow: isSlow(mutant) });
    grouped.set(group, list);
  }
  const orderedGroups = [...grouped.entries()]
    .map(([group, items]) => {
      items.sort(compareKey);
      const slowCount = items.filter((item) => item.slow).length;
      const weight = items.length + 3 * slowCount + (extraGroupWeight?.(group) ?? 0);
      return { group, items, weight };
    })
    .sort((a, b) => b.weight - a.weight || b.items.length - a.items.length || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0));

  const loads = Array.from({ length: shard.count }, () => 0);
  const assigned: T[] = [];
  for (const entry of orderedGroups) {
    let best = 0;
    for (let i = 1; i < shard.count; i += 1) {
      if ((loads[i] ?? 0) < (loads[best] ?? 0)) best = i;
    }
    loads[best] = (loads[best] ?? 0) + entry.weight;
    if (best === shard.index - 1) {
      assigned.push(...entry.items.filter((item) => item.slow).map((item) => item.mutant));
      assigned.push(...entry.items.filter((item) => !item.slow).map((item) => item.mutant));
    }
  }
  return assigned;
}
