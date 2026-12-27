import { isFields } from "../untrusted.js";
import { IGNORED_SCALAR_KEYS, METADATA_SCALAR_KEYS, PARTY_NAME_KEYS } from "./native-pdf-diff-keys.js";
import { countDisputeShapeKeys } from "./native-pdf-dispute-shape.js";
import { accountCompatible, type Rows, retained } from "./native-pdf-empty-rows.js";
import { nativePageHasRecords, pageKindConflict } from "./native-pdf-kind-dispute.js";
import { accountOf, canonical, lockFields, lockOneSided, normalizePayerName, restoreRows, worstLegibility } from "./native-pdf-lock.js";
import { contradictsZero, isMoneyFieldKey, moneySignature, moneySignatureEntries, type NormalizedPage } from "./native-pdf-money.js";
import { fallbackUnsupportedFormTypes, promoteRecordPageKind } from "./native-pdf-page-kind.js";
import { RECORD_ARRAY_KEYS, RECORDLESS_PAGE_KINDS } from "./native-pdf-schema.js";
import { rowHasExplicitSummaryEvidence } from "./native-pdf-summary-evidence.js";

export { IGNORED_SCALAR_KEYS, METADATA_SCALAR_KEYS, PARTY_NAME_KEYS };

const METADATA_SCALAR_KEY_SET: ReadonlySet<string> = new Set<string>(METADATA_SCALAR_KEYS);
const NON_STRICT_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set<string>(["accountLast4", ...PARTY_NAME_KEYS, ...IGNORED_SCALAR_KEYS]);

function priorNonMoneySignature(prior: NonNullable<NormalizedPage["priorYearForm1040"]>): string {
  return JSON.stringify({
    variant: prior.variant ?? null,
    filingStatus: prior.filingStatus ?? null,
    dependentCount: prior.dependentCount ?? null,
    detectedPayers: [
      ...new Set(
        (prior.detectedPayers ?? [])
          .filter((name): name is string => typeof name === "string")
          .map(normalizePayerName)
          .filter(Boolean),
      ),
    ].sort(),
    hadBrokerage: prior.hadBrokerage ?? false,
    hadBankInterest: prior.hadBankInterest ?? false,
    hadSideGig: prior.hadSideGig ?? false,
    hadRetirement: prior.hadRetirement ?? false,
  });
}

function diffPriorYearForm1040(a: NormalizedPage, b: NormalizedPage): string[] {
  const left = a.priorYearForm1040;
  const right = b.priorYearForm1040;
  if (left === undefined && right === undefined) return [];
  if (left === undefined || right === undefined) return ["priorYearForm1040 (record count)"];
  const paths: string[] = [];
  if (moneySignature(left) !== moneySignature(right)) paths.push("priorYearForm1040 (printed amounts)");
  if (priorNonMoneySignature(left) !== priorNonMoneySignature(right)) paths.push("priorYearForm1040 (printed fields)");
  return paths;
}

function moneyMismatch(key: string, left: Rows, right: Rows): string | undefined {
  if (left.length !== right.length) return `${key} (record count)`;
  const counts = new Map<string, number>();
  for (const row of left) counts.set(moneySignature(row), (counts.get(moneySignature(row)) ?? 0) + 1);
  for (const row of right) counts.set(moneySignature(row), (counts.get(moneySignature(row)) ?? 0) - 1);
  return [...counts.values()].some((n) => n !== 0) ? `${key} (printed amounts)` : undefined;
}

function perfectMatching(left: Rows, right: Rows, compatible: (l: Rows[number], r: Rows[number]) => boolean): boolean {
  const owner = new Map<number, number>();
  const tryAssign = (l: number, seen: Set<number>): boolean => {
    for (let r = 0; r < right.length; r++) {
      const leftRow = left[l];
      const rightRow = right[r];
      if (seen.has(r) || !leftRow || !rightRow || !compatible(leftRow, rightRow)) continue;
      seen.add(r);
      const holder = owner.get(r);
      if (holder === undefined || tryAssign(holder, seen)) {
        owner.set(r, l);
        return true;
      }
    }
    return false;
  };
  return left.every((_, l) => tryAssign(l, new Set()));
}

function sameMoney(l: Rows[number], r: Rows[number]): boolean {
  return moneySignature(l) === moneySignature(r);
}

function moneyEntries(row: object): Array<readonly [string, string]> {
  return moneySignatureEntries(row).map(([k, v]) => [k, JSON.stringify(v)] as const);
}

function scalarOf(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string") {
    const text = value.trim().toUpperCase();
    return text === "" || text === "UNKNOWN" ? undefined : text;
  }
  return typeof value === "number" || typeof value === "boolean" ? value : undefined;
}

function partyNameOf(row: Record<string, unknown>, key: (typeof PARTY_NAME_KEYS)[number]): string {
  const value = row[key];
  return typeof value === "string" ? normalizePayerName(value) : "";
}

function nestedObjectCompatible(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (isMoneyFieldKey(key) || NON_STRICT_TOP_LEVEL_KEYS.has(key)) continue;
    if (!isFields(left[key]) && !isFields(right[key])) continue;
    const leftObj = isFields(left[key]) ? left[key] : {};
    const rightObj = isFields(right[key]) ? right[key] : {};
    for (const nestedKey of new Set([...Object.keys(leftObj), ...Object.keys(rightObj)])) {
      if (isMoneyFieldKey(nestedKey)) continue;
      const a = scalarOf(leftObj[nestedKey]);
      const b = scalarOf(rightObj[nestedKey]);
      if (a !== undefined && b !== undefined && a !== b) return false;
    }
  }
  return true;
}

function sameNestedObjects(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (isMoneyFieldKey(key) || NON_STRICT_TOP_LEVEL_KEYS.has(key)) continue;
    if (!isFields(left[key]) && !isFields(right[key])) continue;
    const leftObj = isFields(left[key]) ? left[key] : {};
    const rightObj = isFields(right[key]) ? right[key] : {};
    for (const nestedKey of new Set([...Object.keys(leftObj), ...Object.keys(rightObj)])) {
      if (isMoneyFieldKey(nestedKey)) continue;
      if (scalarOf(leftObj[nestedKey]) !== scalarOf(rightObj[nestedKey])) return false;
    }
  }
  return true;
}

function identityCompatible(rich: Rows[number], partial: Rows[number]): boolean {
  const left: Record<string, unknown> = rich;
  const right: Record<string, unknown> = partial;
  for (const key of PARTY_NAME_KEYS) {
    const a = partyNameOf(left, key);
    const b = partyNameOf(right, key);
    if (a && b && a !== b) return false;
  }
  if ((left.corrected === true) !== (right.corrected === true)) return false;
  if ((left.voided === true) !== (right.voided === true)) return false;
  if (rowHasExplicitSummaryEvidence(left) !== rowHasExplicitSummaryEvidence(right)) return false;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (isMoneyFieldKey(key) || NON_STRICT_TOP_LEVEL_KEYS.has(key)) continue;
    const a = scalarOf(left[key]);
    const b = scalarOf(right[key]);
    if (a !== undefined && b !== undefined && a !== b) return false;
  }
  return nestedObjectCompatible(left, right);
}

function keepsTaxInputs(rich: Rows[number], partial: Rows[number]): boolean {
  const left: Record<string, unknown> = rich;
  const right: Record<string, unknown> = partial;
  for (const key of PARTY_NAME_KEYS) if (partyNameOf(right, key) && !partyNameOf(left, key)) return false;
  if (accountOf(partial) && !accountOf(rich)) return false;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (isMoneyFieldKey(key) || NON_STRICT_TOP_LEVEL_KEYS.has(key)) continue;
    const a = scalarOf(left[key]);
    const b = scalarOf(right[key]);
    if (a === undefined && b === undefined) continue;
    if (METADATA_SCALAR_KEY_SET.has(key)) {
      if (b !== undefined && a === undefined) return false;
    } else if (a !== b) {
      return false;
    }
  }
  return sameNestedObjects(left, right);
}

function rowCovers(rich: Rows[number], partial: Rows[number]): boolean {
  const left = accountOf(rich);
  const right = accountOf(partial);
  if (left && right && left !== right) return false;
  if (!identityCompatible(rich, partial) || !keepsTaxInputs(rich, partial)) return false;
  const richEntries = new Map(moneyEntries(rich));
  if (contradictsZero(partial, rich)) return false;
  const partialEntries = new Map(moneyEntries(partial));
  if (richEntries.size !== partialEntries.size) return false;
  return [...partialEntries].every(([k, v]) => richEntries.get(k) === v);
}

function arrayCovers(rich: Rows, partial: Rows): boolean {
  return rich.length === partial.length && perfectMatching(rich, partial, rowCovers);
}

type ArrayVerdict = { dispute: string } | { richer: "a" | "b" | "equal" };

function compareArray(key: (typeof RECORD_ARRAY_KEYS)[number], a: NormalizedPage, b: NormalizedPage): ArrayVerdict {
  const { rows: left } = retained(key, a, b);
  const { rows: right } = retained(key, b, a);
  const mismatch = moneyMismatch(key, left, right);
  if (mismatch === undefined) {
    const pairs = (l: Rows[number], r: Rows[number]) => sameMoney(l, r);
    if (!perfectMatching(left, right, (l, r) => pairs(l, r) && accountCompatible(l, r))) return { dispute: `${key}.accountLast4` };
    if (!perfectMatching(left, right, (l, r) => pairs(l, r) && accountCompatible(l, r) && identityCompatible(l, r))) {
      return { dispute: `${key} (printed fields)` };
    }
    if (arrayCovers(left, right)) return { richer: "equal" };
    if (arrayCovers(right, left)) return { richer: "b" };
    return { dispute: `${key} (printed fields)` };
  }
  if (arrayCovers(left, right)) return { richer: "a" };
  if (arrayCovers(right, left)) return { richer: "b" };
  return { dispute: mismatch };
}

function taxYearConflict(a: NormalizedPage, b: NormalizedPage): boolean {
  return (nativePageHasRecords(a) || nativePageHasRecords(b)) && a.taxYear !== null && b.taxYear !== null && a.taxYear !== b.taxYear;
}

export function diffNativePages(a: NormalizedPage, b: NormalizedPage): string[] {
  const paths: string[] = [];
  for (const key of RECORD_ARRAY_KEYS) {
    const verdict = compareArray(key, a, b);
    if ("dispute" in verdict) paths.push(verdict.dispute);
  }
  paths.push(...diffPriorYearForm1040(a, b));
  if (taxYearConflict(a, b)) paths.push("taxYear");
  if (pageKindConflict(a, b)) paths.push("pageKind (tax vs recordless)");
  if (a.legibility === "illegible" || b.legibility === "illegible") paths.push("legibility");
  return paths;
}

const DISPUTE_KEY = new RegExp(
  `^(?:(?:${RECORD_ARRAY_KEYS.join("|")})(?: \\((?:record count|printed amounts|printed fields)\\)|\\.accountLast4)|priorYearForm1040 \\((?:record count|printed amounts|printed fields)\\)|taxYear|legibility)$`,
);

export function anonymizeDisputeKeys(paths: readonly string[], a?: NormalizedPage, b?: NormalizedPage): string[] {
  const keys = paths.map((path) => {
    if (path === "candidate parse or schema failure") return "candidate_parse_failure";
    if (!DISPUTE_KEY.test(path)) return "other";
    return path.replace(" (record count)", ".count").replace(" (printed amounts)", ".amounts").replace(" (printed fields)", ".fields");
  });
  return [...new Set([...keys, ...(a && b ? countDisputeShapeKeys(a, b, paths) : [])])];
}

export function patchKeyOfDispute(path: string): string | undefined {
  if (path === "taxYear") return "taxYear";
  if (!DISPUTE_KEY.test(path) || path === "legibility") return undefined;
  return path.split(/[ .]/)[0];
}

export function pickAgreedNativeRead(a: NormalizedPage, b: NormalizedPage): { page: NormalizedPage; source: "a" | "b" } {
  const baseIsB = a.pageKind !== b.pageKind && pickKindBase(a, b) === b;
  const [base, other] = baseIsB ? [b, a] : [a, b];
  const richer = RECORD_ARRAY_KEYS.filter((key) => {
    const verdict = compareArray(key, base, other);
    return "richer" in verdict && verdict.richer === "b" && other[key] !== undefined;
  });
  const uncertainFields = [...new Set([...(base.uncertainFields ?? []), ...(other.uncertainFields ?? [])])].sort();
  const merged: NormalizedPage = {
    ...base,
    ...fallbackUnsupportedFormTypes(base, other),
    legibility: worstLegibility(base.legibility, other.legibility),
    taxYear: base.taxYear ?? other.taxYear,
    ...Object.fromEntries(richer.map((key) => [key, other[key]])),
  };
  if (uncertainFields.length > 0) merged.uncertainFields = uncertainFields;
  else delete merged.uncertainFields;
  for (const key of RECORD_ARRAY_KEYS) {
    const source = richer.includes(key) ? other : base;
    const { rows } = retained(key, source, source === other ? base : other);
    if (rows.length !== source[key]?.length && source[key]) {
      if (rows.length) Object.assign(merged, { [key]: rows });
      else delete merged[key];
    }
  }
  return { page: promoteRecordPageKind(merged), source: baseIsB ? "b" : "a" };
}

function hasRecordsAfterStrip(a: NormalizedPage, b: NormalizedPage): boolean {
  return (
    (a.priorYearForm1040 !== undefined && b.priorYearForm1040 !== undefined) ||
    RECORD_ARRAY_KEYS.some((key) => retained(key, a, b).rows.length > 0 && retained(key, b, a).rows.length > 0)
  );
}

const PAGE_KIND_PRIORITY: Record<NormalizedPage["pageKind"], number> = {
  unsupported: 0,
  tax_form: 1,
  continuation: 2,
  summary: 3,
  prior_year_return: 4,
  instructions: 5,
  blank: 6,
};

function pickKindBase(a: NormalizedPage, b: NormalizedPage): NormalizedPage {
  const preferRecordless = !hasRecordsAfterStrip(a, b);
  const aMatches = RECORDLESS_PAGE_KINDS.has(a.pageKind) === preferRecordless;
  const bMatches = RECORDLESS_PAGE_KINDS.has(b.pageKind) === preferRecordless;
  if (aMatches !== bMatches) return aMatches ? a : b;
  return PAGE_KIND_PRIORITY[a.pageKind] <= PAGE_KIND_PRIORITY[b.pageKind] ? a : b;
}

export type RecordArrayKey = (typeof RECORD_ARRAY_KEYS)[number];

export function isRecordArrayKey(key: string): key is RecordArrayKey {
  return RECORD_ARRAY_KEYS.some((candidate) => candidate === key);
}

export interface RowPartition {
  agreed: Rows;
  disputedA: number[];
  disputedB: number[];
  disputedRows: Rows;
}

export function partitionAgreedRows(key: RecordArrayKey, a: NormalizedPage, b: NormalizedPage): RowPartition {
  const { rows: left, indices: leftIndices } = retained(key, a, b);
  const { rows: right, indices: rightIndices } = retained(key, b, a);
  const taken = new Set<number>();
  const agreed: Rows[number][] = [];
  const disputedA: number[] = [];
  const degrees = right.map(() => 0);
  const edges = left.map((row) =>
    right.flatMap((other, j) => {
      if (!sameMoney(row, other) || !accountCompatible(row, other) || !identityCompatible(row, other)) return [];
      degrees[j] = (degrees[j] ?? 0) + 1;
      return [j];
    }),
  );
  left.forEach((row, index) => {
    const partners = edges[index] ?? [];
    const j = partners[0];
    if (partners.length !== 1 || j === undefined || degrees[j] !== 1) {
      disputedA.push(index);
      return;
    }
    const other = right[j];
    if (!other || (!rowCovers(row, other) && !rowCovers(other, row))) {
      disputedA.push(index);
      return;
    }
    agreed.push(rowCovers(row, other) ? row : other);
    taken.add(j);
  });
  const disputedB = right.map((_, j) => j).filter((j) => !taken.has(j));
  const disputedRows = [...disputedA.flatMap((i) => left[i] ?? []), ...disputedB.flatMap((j) => right[j] ?? [])];
  return {
    agreed,
    disputedA: disputedA.map((i) => leftIndices?.[i] ?? i),
    disputedB: disputedB.map((i) => rightIndices?.[i] ?? i),
    disputedRows,
  };
}

function exceedsSiblingAllowance(partition: RowPartition, rows: object[], signature: (row: object) => string): boolean {
  const locked = new Set(partition.agreed.map(signature));
  const count = (items: object[]) => {
    const counts = new Map<string, number>();
    for (const key of items.map(signature)) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  };
  const split = partition.disputedA.length;
  const left = count(partition.disputedRows.slice(0, split));
  const right = count(partition.disputedRows.slice(split));
  return [...count(rows)].some(([key, n]) => locked.has(key) && n > Math.max(left.get(key) ?? 0, right.get(key) ?? 0));
}

function siblingMoneySignature(row: object): string {
  return JSON.stringify(moneySignatureEntries(row, true));
}

export function mergeAgreedRows(partition: RowPartition, judgeRows: object[]): object[] | undefined {
  const disputedMax = Math.max(partition.disputedA.length, partition.disputedB.length);
  const disputedMin = Math.min(partition.disputedA.length, partition.disputedB.length);
  const remaining = [...judgeRows];
  if (partition.agreed.length > 0 && remaining.length > disputedMax) {
    for (const row of partition.agreed) {
      const index = remaining.findIndex((candidate) => canonical(row) === canonical(candidate));
      if (index >= 0) remaining.splice(index, 1);
    }
  }
  if (remaining.length > disputedMax || remaining.length < disputedMin) return undefined;
  const echoes = (rows: object[]) =>
    exceedsSiblingAllowance(partition, rows, canonical) || exceedsSiblingAllowance(partition, rows, siblingMoneySignature);
  if (echoes(remaining)) return undefined;
  const candidates = [...partition.disputedRows];
  const restored =
    disputedMin === disputedMax
      ? restoreRows(candidates.slice(0, disputedMax), candidates.slice(disputedMax), remaining)
      : remaining.map((row) => (disputedMin ? lockFields(candidates, row) : lockOneSided(candidates, row)));
  if (!restored?.every((row) => row !== undefined) || echoes(restored)) return undefined;
  return [...partition.agreed, ...restored];
}
