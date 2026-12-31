interface PoolEntry {
  readonly acquisition: { readonly id: string };
  readonly submittedId: string;
  readonly acquiredDay: number;
  readonly units: number;
  readonly takenUnits: number;
}

class BinaryHeap<T> {
  private readonly items: T[] = [];
  private readonly compare: (a: T, b: T) => number;

  constructor(compare: (a: T, b: T) => number) {
    this.compare = compare;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    this.items.push(item);
    let index = this.items.length - 1;
    for (; index > 0; ) {
      const parent = (index - 1) >> 1;
      const current = this.items[index];
      const parentItem = this.items[parent];
      if (current === undefined || parentItem === undefined || this.compare(parentItem, current) <= 0) break;
      this.items[index] = parentItem;
      this.items[parent] = current;
      index = parent;
    }
  }

  pop(): T | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length === 0 || last === undefined) return top;
    this.items[0] = last;
    let index = 0;
    const length = this.items.length;
    for (;;) {
      const left = (index << 1) + 1;
      const right = left + 1;
      let smallest = index;
      const smallestItem = this.items[smallest];
      const leftItem = left < length ? this.items[left] : undefined;
      if (leftItem !== undefined && smallestItem !== undefined && this.compare(leftItem, smallestItem) < 0) {
        smallest = left;
      }
      const bestItem = this.items[smallest];
      const rightItem = right < length ? this.items[right] : undefined;
      if (rightItem !== undefined && bestItem !== undefined && this.compare(rightItem, bestItem) < 0) {
        smallest = right;
      }
      if (smallest === index) break;
      const current = this.items[index];
      const next = this.items[smallest];
      if (current === undefined || next === undefined) break;
      this.items[index] = next;
      this.items[smallest] = current;
      index = smallest;
    }
    return top;
  }
}

function appendToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

export class WalletBucketPool<T extends PoolEntry> {
  private readonly fifoSorted: readonly T[];
  private readonly fifoCompare: (a: T, b: T) => number;
  private readonly byAcquiredDay = new Map<number, T[]>();
  private readonly byAcqId = new Map<string, T[]>();
  private readonly byDayAndAcqId = new Map<string, T[]>();
  private readonly byDayAndSubmittedId = new Map<string, T[]>();
  private readonly bySpecificId = new Map<string, T[]>();
  private readonly heap: BinaryHeap<T>;
  private cursor = 0;

  constructor(pool: readonly T[], fifoCompare: (a: T, b: T) => number, heapCompare: (a: T, b: T) => number) {
    this.fifoCompare = fifoCompare;
    this.fifoSorted = [...pool].sort(fifoCompare);
    this.heap = new BinaryHeap<T>(heapCompare);
    for (const entry of this.fifoSorted) {
      appendToMap(this.byAcquiredDay, entry.acquiredDay, entry);
      appendToMap(this.byAcqId, entry.acquisition.id, entry);
      appendToMap(this.byDayAndAcqId, `${entry.acquiredDay}\0${entry.acquisition.id}`, entry);
      appendToMap(this.byDayAndSubmittedId, `${entry.acquiredDay}\0${entry.submittedId}`, entry);
    }
    for (const entry of pool) {
      appendToMap(this.bySpecificId, entry.acquisition.id, entry);
      if (entry.submittedId !== entry.acquisition.id) {
        appendToMap(this.bySpecificId, entry.submittedId, entry);
      }
    }
  }

  identifiedCandidates(acquiredDay: number, named: string | undefined): readonly T[] {
    if (!named) return this.byAcquiredDay.get(acquiredDay) ?? [];
    const exactSameDay = this.byDayAndAcqId.get(`${acquiredDay}\0${named}`);
    if (exactSameDay && exactSameDay.length > 0) return exactSameDay;
    const stripped = named.replace(/#\d+$/, "");
    const sharedExact = this.byDayAndSubmittedId.get(`${acquiredDay}\0${named}`);
    const sharedStripped = stripped !== named ? this.byDayAndSubmittedId.get(`${acquiredDay}\0${stripped}`) : undefined;
    if (sharedExact && sharedExact.length > 0 && sharedStripped && sharedStripped.length > 0) {
      return [...sharedExact, ...sharedStripped].sort(this.fifoCompare);
    }
    if (sharedExact && sharedExact.length > 0) return sharedExact;
    if (sharedStripped && sharedStripped.length > 0) return sharedStripped;
    return this.byAcqId.get(named) ?? [];
  }

  *specificCandidates(ids: readonly string[], soldDay: number): IterableIterator<T> {
    for (const id of ids) {
      const entries = this.bySpecificId.get(id);
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.acquiredDay <= soldDay && entry.takenUnits < entry.units) yield entry;
      }
    }
  }

  *eligibleByHeap(soldDay: number): IterableIterator<T> {
    for (; this.cursor < this.fifoSorted.length; this.cursor += 1) {
      const entry = this.fifoSorted[this.cursor];
      if (entry === undefined || entry.acquiredDay > soldDay) break;
      if (entry.takenUnits < entry.units) this.heap.push(entry);
    }
    for (;;) {
      const top = this.heap.peek();
      if (top === undefined) return;
      if (top.takenUnits >= top.units) {
        this.heap.pop();
        continue;
      }
      yield top;
      if (top.takenUnits >= top.units) this.heap.pop();
    }
  }
}

export function createWalletBucketPools<T extends PoolEntry>(
  groups: ReadonlyMap<string, readonly T[]>,
  fifoCompare: (a: T, b: T) => number,
  heapCompare: (a: T, b: T) => number,
): Map<string, WalletBucketPool<T>> {
  const pools = new Map<string, WalletBucketPool<T>>();
  for (const [key, group] of groups) {
    pools.set(key, new WalletBucketPool<T>(group, fifoCompare, heapCompare));
  }
  return pools;
}
