import type { TestShard } from "../../scripts/verify/shard-spec.ts";

export interface ModuleCostMetrics {
  liveCount: number;
  equivCount: number;
  astCheckCeiling: number;
  slowSectionCount: number;
  reloadFanOut: number;
}

export interface ShardOptions {
  moduleCost?: (group: string, liveCount: number, slowCount: number) => number;
  splitBudgetRatio?: number;
}

export const DEFAULT_HOT_MODULE_SPLIT_RATIO = 0.25;

export function estimateModuleCost(metrics: ModuleCostMetrics): number {
  const live = Math.max(0, metrics.liveCount);
  const equiv = Math.max(0, metrics.equivCount);
  const astMax = Math.max(0, metrics.astCheckCeiling);
  const slowSections = Math.max(0, metrics.slowSectionCount);
  const reloadFanOut = Math.max(0, metrics.reloadFanOut);
  return live * (1 + reloadFanOut / 50) + equiv * (3 + 8 * slowSections) + astMax * (5 + 8 * slowSections);
}

interface ShardItem<T> {
  mutant: T;
  key: string;
  slow: boolean;
}

interface WorkUnit<T> {
  group: string;
  unitKey: string;
  items: ShardItem<T>[];
  weight: number;
}

function splitModuleItems<T>(group: string, items: readonly ShardItem<T>[], totalWeight: number, chunks: number): WorkUnit<T>[] {
  const buckets: ShardItem<T>[][] = Array.from({ length: chunks }, () => []);
  const slowItems = items.filter((item) => item.slow);
  const normalItems = items.filter((item) => !item.slow);
  for (let i = 0; i < slowItems.length; i += 1) {
    const item = slowItems[i];
    if (item !== undefined) buckets[i % chunks]?.push(item);
  }
  for (let i = 0; i < normalItems.length; i += 1) {
    const item = normalItems[i];
    if (item !== undefined) buckets[i % chunks]?.push(item);
  }
  const units: WorkUnit<T>[] = [];
  for (let i = 0; i < buckets.length; i += 1) {
    const bucket = buckets[i];
    if (bucket === undefined || bucket.length === 0) continue;
    units.push({
      group,
      unitKey: `${group}#${String(i).padStart(4, "0")}`,
      items: bucket,
      weight: totalWeight * (bucket.length / items.length),
    });
  }
  return units;
}

export function mutantsForShard<T>(
  mutants: readonly T[],
  shard: TestShard,
  keyOf: (mutant: T) => string,
  isSlow: (mutant: T) => boolean,
  groupOf?: (mutant: T) => string,
  extraGroupWeight?: (group: string) => number,
  options?: ShardOptions,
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
  const grouped = new Map<string, ShardItem<T>[]>();
  for (const mutant of mutants) {
    const group = groupOf(mutant);
    const list = grouped.get(group) ?? [];
    list.push({ mutant, key: keyOf(mutant), slow: isSlow(mutant) });
    grouped.set(group, list);
  }
  const groupEntries = [...grouped.entries()].map(([group, items]) => {
    items.sort(compareKey);
    const slowCount = items.filter((item) => item.slow).length;
    const weight =
      options?.moduleCost !== undefined
        ? options.moduleCost(group, items.length, slowCount)
        : items.length + 3 * slowCount + (extraGroupWeight?.(group) ?? 0);
    return { group, items, weight };
  });

  const totalWeight = groupEntries.reduce((sum, entry) => sum + entry.weight, 0);
  const splitRatio = options?.splitBudgetRatio;
  const budgetThreshold =
    splitRatio !== undefined && splitRatio > 0 && shard.count > 1 && totalWeight > 0
      ? (totalWeight / shard.count) * splitRatio
      : undefined;

  const workUnits: WorkUnit<T>[] = [];
  for (const entry of groupEntries) {
    if (budgetThreshold !== undefined && entry.weight > budgetThreshold && entry.items.length > 1) {
      const chunks = Math.min(entry.items.length, Math.max(2, Math.ceil(entry.weight / budgetThreshold)));
      workUnits.push(...splitModuleItems(entry.group, entry.items, entry.weight, chunks));
    } else {
      workUnits.push({ group: entry.group, unitKey: entry.group, items: entry.items, weight: entry.weight });
    }
  }

  workUnits.sort(
    (a, b) => b.weight - a.weight || b.items.length - a.items.length || (a.unitKey < b.unitKey ? -1 : a.unitKey > b.unitKey ? 1 : 0),
  );

  const loads = Array.from({ length: shard.count }, () => 0);
  const assignedItems: ShardItem<T>[] = [];
  const hostsByGroup = new Map<string, Set<number>>();
  for (const unit of workUnits) {
    const hosts = hostsByGroup.get(unit.group) ?? new Set<number>();
    hostsByGroup.set(unit.group, hosts);
    const everyShardHosts = hosts.size >= shard.count;
    let best = -1;
    for (let i = 0; i < shard.count; i += 1) {
      if (hosts.has(i) && !everyShardHosts) continue;
      if (best < 0 || (loads[i] ?? 0) < (loads[best] ?? 0)) best = i;
    }
    hosts.add(best);
    loads[best] = (loads[best] ?? 0) + unit.weight;
    if (best === shard.index - 1) {
      assignedItems.push(...unit.items);
    }
  }
  return [
    ...assignedItems.filter((item) => item.slow).map((item) => item.mutant),
    ...assignedItems.filter((item) => !item.slow).map((item) => item.mutant),
  ];
}
