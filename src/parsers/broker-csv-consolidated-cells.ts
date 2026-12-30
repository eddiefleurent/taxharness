import { parseMoneyCents } from "./amount.js";
import { OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";

export function moneyOrZero(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return 0;
  const parsed = parseMoneyCents(trimmed, false);
  if (parsed === null) throw new Error(`Invalid dollar amount: ${trimmed}`);
  return parsed;
}

export function outflowOrZero(raw: string): number {
  return Math.abs(moneyOrZero(raw));
}

export function normalizeState(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return undefined;
  return trimmed.toUpperCase();
}

export function colIndex(headers: readonly string[], ...names: string[]): number {
  for (const name of names) {
    const idx = headers.indexOf(name);
    if (idx >= 0) return idx;
  }
  return -1;
}

export function readMappedCell(row: readonly string[], headers: readonly string[], mappedIndices: Set<number>, ...names: string[]): string {
  const idx = colIndex(headers, ...names);
  if (idx < 0) return "";
  mappedIndices.add(idx);
  return row[idx] ?? "";
}

export function resolvePayer(row: readonly string[], headers: readonly string[], fallback: string): string {
  const p1 = colIndex(headers, "payername1", "payername", "payer");
  const p2 = colIndex(headers, "payername2");
  const parts = [p1 >= 0 ? (row[p1] ?? "").trim() : "", p2 >= 0 ? (row[p2] ?? "").trim() : ""].filter(Boolean);
  return parts.join(" ") || fallback;
}

export function sameNormalizedHeaders(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((header, index) => header === b[index]);
}
