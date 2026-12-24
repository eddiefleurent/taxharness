import type { TestShard } from "../../scripts/verify/shard-spec.ts";

export function mutantsForShard<T>(mutants: readonly T[], shard: TestShard, isSlow: (mutant: T) => boolean): T[] {
  const taken = (_: T, position: number): boolean => position % shard.count === shard.index - 1;
  return [...mutants.filter(isSlow).filter(taken), ...mutants.filter((m) => !isSlow(m)).filter(taken)];
}
