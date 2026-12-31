import { getOrSet, type IndexedEntry } from "./copy-supersession-index.js";

function forEachAmbKey<T extends object>(entry: IndexedEntry<T>, forInsert: boolean, visit: (key: string) => boolean): boolean {
  const life = entry.lifecycle?.lifecycle || "";
  const lSlots = life === "corrected" ? ["E:corrected"] : forInsert ? ["W", `E:${life}`] : life === "" ? ["W"] : [`E:${life}`, "E:"];
  const rSlots = forInsert ? ["W", `E:${entry.recipient}`] : entry.recipient === "" ? ["W"] : [`E:${entry.recipient}`, "E:"];
  for (const docId of entry.docs) {
    for (const ls of lSlots) {
      for (const rs of rSlots) {
        if (visit(`${docId}\0${ls}\0${rs}`)) return true;
      }
    }
  }
  return false;
}

export function computePartitionAmbiguity<T extends object>(partition: readonly IndexedEntry<T>[]): void {
  const buckets = new Map<string, string[]>();
  for (const entry of partition) {
    if (entry.account === "") continue;
    forEachAmbKey(entry, true, (key) => {
      const accounts = buckets.get(key);
      if (!accounts) buckets.set(key, [entry.account]);
      else if (accounts.length < 2 && accounts[0] !== entry.account) accounts.push(entry.account);
      return false;
    });
  }
  for (const entry of partition) {
    if (entry.account !== "") {
      entry.isAmbiguous = false;
      continue;
    }
    let first: string | undefined;
    entry.isAmbiguous = forEachAmbKey(entry, false, (key) => {
      for (const acc of buckets.get(key) ?? []) {
        if (first === undefined) first = acc;
        else if (acc !== first) return true;
      }
      return false;
    });
  }
}

function accountSummary(map: ReadonlyMap<string, number> | undefined): string {
  if (!map || map.size === 0) return "";
  if (map.size >= 2) return "\0MULTI";
  for (const acc of map.keys()) return `S:${acc}`;
  return "";
}

export class MutableAmbiguityIndex<T extends object> {
  private readonly counts = new Map<string, Map<string, number>>();
  private readonly emptyByAmbKey = new Map<string, Set<IndexedEntry<T>>>();

  add(entry: IndexedEntry<T>): void {
    if (entry.account === "") {
      forEachAmbKey(entry, false, (key) => {
        getOrSet(this.emptyByAmbKey, key, () => new Set()).add(entry);
        return false;
      });
      return;
    }
    forEachAmbKey(entry, true, (key) => {
      const map = getOrSet(this.counts, key, () => new Map());
      map.set(entry.account, (map.get(entry.account) ?? 0) + 1);
      return false;
    });
  }

  remove(entry: IndexedEntry<T>): void {
    if (entry.account === "") {
      forEachAmbKey(entry, false, (key) => {
        const set = this.emptyByAmbKey.get(key);
        if (!set) return false;
        set.delete(entry);
        if (set.size === 0) this.emptyByAmbKey.delete(key);
        return false;
      });
      return;
    }
    forEachAmbKey(entry, true, (key) => {
      const map = this.counts.get(key);
      if (!map) return false;
      const next = (map.get(entry.account) ?? 0) - 1;
      if (next <= 0) map.delete(entry.account);
      else map.set(entry.account, next);
      if (map.size === 0) this.counts.delete(key);
      return false;
    });
  }

  replaceMerged(left: IndexedEntry<T>, right: IndexedEntry<T>, merged: IndexedEntry<T> | undefined): Set<IndexedEntry<T>> {
    const before = new Map<string, string>();
    const snapshot = (entry: IndexedEntry<T> | undefined): void => {
      if (!entry || entry.account === "") return;
      forEachAmbKey(entry, true, (key) => {
        if (!before.has(key)) before.set(key, accountSummary(this.counts.get(key)));
        return false;
      });
    };
    snapshot(left);
    snapshot(right);
    snapshot(merged);

    this.remove(left);
    this.remove(right);
    if (merged) this.add(merged);

    const affected = new Set<IndexedEntry<T>>();
    for (const [key, prevSummary] of before) {
      if (accountSummary(this.counts.get(key)) === prevSummary) continue;
      const set = this.emptyByAmbKey.get(key);
      if (set) {
        for (const entry of set) {
          if (entry !== merged) affected.add(entry);
        }
      }
    }
    return affected;
  }

  isAmbiguous(entry: IndexedEntry<T>): boolean {
    if (entry.account !== "") return false;
    let first: string | undefined;
    return forEachAmbKey(entry, false, (key) => {
      const map = this.counts.get(key);
      if (!map) return false;
      for (const acc of map.keys()) {
        if (first === undefined) first = acc;
        else if (acc !== first) return true;
      }
      return false;
    });
  }
}
