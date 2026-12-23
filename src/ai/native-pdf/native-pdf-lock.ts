import { isFields } from "../untrusted.js";
import type { NormalizedPage } from "./native-pdf-money.js";

export function canonical(value: unknown): string {
  const sorted = (node: unknown): unknown =>
    Array.isArray(node)
      ? node.map(sorted)
      : node !== null && typeof node === "object"
        ? Object.fromEntries(
            Object.entries(node)
              .sort(([x], [y]) => x.localeCompare(y))
              .map(([k, v]) => [k, sorted(v)]),
          )
        : node;
  return JSON.stringify(sorted(value)) ?? "undefined";
}

type Fields = Record<string, unknown>;
function field(row: object, key: string): unknown {
  return Reflect.get(row, key);
}
function isFieldList(value: unknown): value is Fields[] {
  return Array.isArray(value) && value.every(isFields);
}

function lockCodes(groups: Fields[][], judged: Fields[]): Fields[] {
  const out = [...judged];
  for (const { code } of groups[0] ?? []) {
    if (!code) continue;
    const matches = groups.map((group) => group.filter((entry) => entry.code === code));
    if (!matches.every((entries) => entries.length === 1)) continue;
    const candidates = matches.flat();
    const hits = out.filter((entry) => entry.code === code);
    const first = candidates[0];
    const hit = hits[0];
    if (hits.length === 1 && hit) {
      out[out.indexOf(hit)] = lockNestedFields(candidates, hit);
    } else if (first && candidates.every((entry) => canonical(entry) === canonical(first))) {
      out.splice(0, out.length, ...out.filter((entry) => entry.code !== code), first);
    }
  }
  return out;
}

function lockNestedFields(candidates: object[], judged: object): Fields {
  const out: Fields = { ...judged };
  if (!candidates.length) return out;
  for (const key of new Set([...candidates.flatMap(Object.keys), ...Object.keys(out)])) {
    const values = candidates.map((row) => field(row, key));
    const first = values[0];
    const target = out[key];
    if (
      values.every((value) => canonical(value) === canonical(first)) ||
      ((key === "voided" || key === "corrected") && values.every((value) => !value))
    ) {
      if (first === undefined) delete out[key];
      else out[key] = first;
    } else if (values.every(isFields)) {
      out[key] = lockNestedFields(values, isFields(target) ? target : {});
    } else if (values.every(isFieldList)) {
      const groups = values;
      const rows = isFieldList(target) ? target : [];
      if (key === "states" && groups.every((group) => group.length === rows.length)) {
        out[key] = rows.map((row, i) =>
          lockNestedFields(
            groups.map((group) => group[i] ?? {}),
            row,
          ),
        );
      }
      if (key === "box12") out[key] = lockCodes(groups, rows);
    }
  }
  return out;
}

export function lockFields(candidates: object[], judged: object): Fields | undefined {
  const out = lockNestedFields(candidates, judged);
  const codes = (row: object) => {
    const entries = field(row, "box12");
    return isFieldList(entries) ? entries.map((entry) => entry.code) : [];
  };
  const groups = candidates.map(codes);
  const result = codes(out);
  for (const code of new Set([...groups.flat(), ...result])) {
    const count = (entries: unknown[]) => entries.filter((entry) => entry === code).length;
    const bounds = groups.map(count);
    if (count(result) < Math.min(...bounds) || count(result) > Math.max(...bounds)) return undefined;
  }
  return out;
}

export function alignRows<T extends object>(reference: T[], rows: T[], compatible: (a: T, b: T, i: number) => boolean): T[] | undefined {
  if (reference.length !== rows.length) return undefined;
  return matchUniqueRows(reference, rows, compatible);
}

export function matchUniqueRows<T extends object>(
  reference: T[],
  rows: T[],
  compatible: (a: T, b: T, i: number) => boolean,
): T[] | undefined {
  const edges = reference.map((a, i) => new Set(rows.flatMap((b, j) => (compatible(a, b, i) ? [j] : []))));
  const result: T[] = [];
  const pending = new Set(reference.keys());
  while (pending.size) {
    const i = [...pending].find((index) => edges[index]?.size === 1);
    if (i === undefined) return undefined;
    const [j] = edges[i] ?? [];
    const row = j === undefined ? undefined : rows[j];
    if (j === undefined || !row) return undefined;
    result[i] = row;
    pending.delete(i);
    for (const index of pending) edges[index]?.delete(j);
  }
  return result;
}

export function normalizePayerName(name: string): string {
  return name
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function accountOf(row: { accountLast4?: string | undefined }): string {
  return row.accountLast4?.trim().toUpperCase() ?? "";
}

const identityKeys = ["accountLast4", "employeeName", "payerOrEmployerName", "description", "dateSold", "dateAcquired"];
export function compatibleIdentity(a: object, b: object): boolean {
  return identityKeys.every((key) => {
    const x = field(a, key),
      y = field(b, key);
    if (x == null || y == null || x === y) return true;
    if (typeof x !== "string" || typeof y !== "string") return false;
    if (key === "accountLast4") return accountOf({ accountLast4: x }) === accountOf({ accountLast4: y });
    return key.endsWith("Name") && normalizePayerName(x) === normalizePayerName(y);
  });
}

export function restoreRows<T extends object>(left: T[], right: T[], judged: T[]): Fields[] | undefined {
  if (!left.length) return [];
  if (left.length === 1) {
    const row = lockFields([left[0] ?? {}, right[0] ?? {}], judged[0] ?? {});
    return row && [row];
  }
  const column = (rows: T[], key: string) => canonical(rows.map((row) => canonical(field(row, key))).sort());
  const anchors = [...new Set(left.flatMap(Object.keys))].filter((key) => column(left, key) === column(right, key));
  const paired = alignRows(
    left,
    right,
    (a, b) => compatibleIdentity(a, b) && anchors.every((key) => canonical(field(a, key)) === canonical(field(b, key))),
  );
  if (!paired) return undefined;
  const aligned = alignRows(left, judged, (a, row, i) => {
    const b = paired[i];
    return (
      b !== undefined &&
      compatibleIdentity(a, row) &&
      compatibleIdentity(b, row) &&
      Object.entries(row).every(([key, value]) => {
        const x = field(a, key);
        return (
          (identityKeys.includes(key) && x != null && value != null) ||
          x === undefined ||
          canonical(x) !== canonical(field(b, key)) ||
          canonical(value) === canonical(x)
        );
      })
    );
  });
  const restored = aligned?.map((row, i) => lockFields([left[i] ?? {}, paired[i] ?? {}], row));
  return restored?.every((row) => row !== undefined) ? restored : undefined;
}

export function lockOneSided(candidates: object[], row: object): Fields {
  const out: Fields = { ...row };
  for (const key of ["voided", "corrected"]) if (!candidates.some((candidate) => field(candidate, key) === true)) delete out[key];
  return out;
}

export function lockPriorYear(a: NormalizedPage, b: NormalizedPage, judged: unknown): object | undefined {
  const left = a.priorYearForm1040;
  const right = b.priorYearForm1040;
  if (!left || !right) return judged !== null && typeof judged === "object" ? judged : undefined;
  if (judged === null || typeof judged !== "object" || Array.isArray(judged)) return undefined;
  return lockFields([left, right], judged);
}

const LEGIBILITY_RANK = { clear: 0, degraded: 1, illegible: 2 } as const;

export function worstLegibility(x: NormalizedPage["legibility"], y: NormalizedPage["legibility"]): NormalizedPage["legibility"] {
  return LEGIBILITY_RANK[x] >= LEGIBILITY_RANK[y] ? x : y;
}
