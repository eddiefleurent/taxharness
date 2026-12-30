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

export class MutableAmbiguityIndex<T extends object> {
  private readonly counts = new Map<string, Map<string, number>>();
  private readonly emptyByDoc = new Map<string, Set<IndexedEntry<T>>>();

  add(entry: IndexedEntry<T>): void {
    if (entry.account === "") {
      for (const docId of entry.docs) getOrSet(this.emptyByDoc, docId, () => new Set()).add(entry);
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
      for (const docId of entry.docs) {
        const set = this.emptyByDoc.get(docId);
        if (!set) continue;
        set.delete(entry);
        if (set.size === 0) this.emptyByDoc.delete(docId);
      }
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

  affectedEmptyEntries(docs: ReadonlySet<string>): Set<IndexedEntry<T>> {
    const affected = new Set<IndexedEntry<T>>();
    for (const docId of docs) {
      const set = this.emptyByDoc.get(docId);
      if (set) for (const entry of set) affected.add(entry);
    }
    return affected;
  }
}
