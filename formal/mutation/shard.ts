import type { TestShard } from "../../scripts/verify/shard-spec.ts";

export function mutantsForShard<T>(mutants: readonly T[], shard: TestShard, keyOf: (mutant: T) => string, isSlow: (mutant: T) => boolean): T[] {
  const ordered = mutants
    .map((mutant) => ({ mutant, key: keyOf(mutant) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ mutant }) => mutant);
  const taken = (_: T, position: number): boolean => position % shard.count === shard.index - 1;
  return [...ordered.filter(isSlow).filter(taken), ...ordered.filter((mutant) => !isSlow(mutant)).filter(taken)];
}
