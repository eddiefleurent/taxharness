import { isRecord } from "../tax/core/guards.js";
import { canonicalJson } from "./return-snapshot.js";

type MergeOutcome<T = Record<string, unknown>> = { ok: true; input: T } | { ok: false; conflicts: string[] };

const MAX_MERGE_DEPTH = 32;
const MAX_CONFLICTS = 50;
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export { isRecord };

export function same(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

function idOf(value: unknown): string | null {
  return isRecord(value) && typeof value.id === "string" && value.id.length > 0 ? value.id : null;
}

function byId(values: unknown[]): Map<string, unknown> | null {
  const map = new Map<string, unknown>();
  for (const value of values) {
    const id = idOf(value);
    if (id === null || map.has(id)) return null;
    map.set(id, value);
  }
  return map;
}

type Slot = { value: unknown } | { conflict: true };

function mergeRecords(base: unknown[], ours: unknown[], theirs: unknown[], path: string, conflicts: string[], depth: number): Slot {
  const baseMap = byId(base);
  const ourMap = byId(ours);
  const theirMap = byId(theirs);
  if (!baseMap || !ourMap || !theirMap) {
    if (conflicts.length < MAX_CONFLICTS) conflicts.push(path);
    return { conflict: true };
  }
  const order = [...ourMap.keys(), ...[...theirMap.keys()].filter((id) => !ourMap.has(id))];
  const merged: unknown[] = [];
  for (const id of order) {
    const slot = mergeValue(baseMap.get(id), ourMap.get(id), theirMap.get(id), `${path}[id=${id}]`, conflicts, depth + 1);
    if ("conflict" in slot) return slot;
    if (slot.value !== undefined) merged.push(slot.value);
  }
  return { value: merged };
}

function mergeValue(base: unknown, ours: unknown, theirs: unknown, path: string, conflicts: string[], depth: number): Slot {
  if (same(theirs, base) || same(ours, theirs)) return { value: ours };
  if (same(ours, base)) return { value: theirs };
  if (depth < MAX_MERGE_DEPTH && (base === undefined || isRecord(base)) && isRecord(ours) && isRecord(theirs)) {
    const baseRecord = base ?? {};
    const keys = new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(baseRecord)]);
    const merged: Record<string, unknown> = {};
    for (const key of keys) {
      if (PROTOTYPE_KEYS.has(key)) continue;
      const slot = mergeValue(baseRecord[key], ours[key], theirs[key], path ? `${path}.${key}` : key, conflicts, depth + 1);
      if ("conflict" in slot) return slot;
      if (slot.value !== undefined) merged[key] = slot.value;
    }
    return { value: merged };
  }
  if (depth < MAX_MERGE_DEPTH && (base === undefined || Array.isArray(base)) && Array.isArray(ours) && Array.isArray(theirs)) {
    return mergeRecords(base ?? [], ours, theirs, path, conflicts, depth);
  }
  if (conflicts.length < MAX_CONFLICTS) conflicts.push(path || "(root)");
  return { conflict: true };
}

export function mergeInputs<T extends Record<string, unknown>>(base: T, ours: T, theirs: T): MergeOutcome<T>;
export function mergeInputs(base: Record<string, unknown>, ours: Record<string, unknown>, theirs: Record<string, unknown>): MergeOutcome;
export function mergeInputs(base: Record<string, unknown>, ours: Record<string, unknown>, theirs: Record<string, unknown>): MergeOutcome {
  const conflicts: string[] = [];
  const keys = new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(base)]);
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    if (PROTOTYPE_KEYS.has(key)) continue;
    const slot = mergeValue(base[key], ours[key], theirs[key], key, conflicts, 1);
    if ("conflict" in slot) continue;
    if (slot.value !== undefined) merged[key] = slot.value;
  }
  return conflicts.length > 0 ? { ok: false, conflicts } : { ok: true, input: merged };
}
