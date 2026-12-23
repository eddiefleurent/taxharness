import { sumSafeCents } from "../../tax/core/money.js";

interface Sale {
  proceedsCents?: number;
  basisCents?: number;
  washSaleCents?: number;
}

export interface IntervalTerm {
  value: number | undefined;
  sign: 1 | -1;
  nonnegative?: boolean;
}

export function printedInterval(value: number | undefined, rounded: boolean, nonnegative: boolean): [number, number] {
  if (value === undefined) return [0, 0];
  if (!rounded || value % 100 !== 0) return [value, value];
  const lower = value - (value > 0 ? 50 : 49);
  return [nonnegative ? Math.max(0, lower) : lower, value + (value < 0 ? 50 : 49)];
}

export function signedIntervalSumContainsZero(terms: readonly IntervalTerm[], rounded = true): boolean {
  let low = 0;
  let high = 0;
  for (const term of terms) {
    const [termLow, termHigh] = printedInterval(term.value, rounded, term.nonnegative === true);
    low = sumSafeCents([low, term.sign === 1 ? termLow : -termHigh]);
    high = sumSafeCents([high, term.sign === 1 ? termHigh : -termLow]);
  }
  return low <= 0 && high >= 0;
}

export function crossfootSales(
  summary: Sale & { rowCount?: number; wholeDollar?: boolean },
  lots: readonly Sale[],
  independentlyRoundedDetails = true,
) {
  const issues: string[] = [];
  const rounding: string[] = [];
  if (summary.rowCount !== undefined && summary.rowCount !== lots.length) issues.push("row count");
  for (const key of ["proceedsCents", "basisCents", "washSaleCents"] as const) {
    const total = summary[key];
    if (total === undefined && key !== "washSaleCents") continue;
    const values = lots.map((lot) => lot[key]);
    const diff = Math.abs(sumSafeCents([total ?? 0, ...values.map((v) => -(v ?? 0))]));
    const label = key.replace("Cents", "");
    if (key !== "washSaleCents" && values.some((v) => v === undefined)) issues.push(label);
    else if (diff !== 0) {
      const rounded = summary.wholeDollar === true && total !== undefined && total % 100 === 0;
      const nonnegative = key === "washSaleCents";
      const detailRounded = independentlyRoundedDetails && values.every((v) => v === undefined || v % 100 === 0);
      const [low, high] = printedInterval(total, rounded, nonnegative);
      const intervals = values.map((v) => printedInterval(v, detailRounded, nonnegative));
      const feasible = low <= sumSafeCents(intervals.map((value) => value[1])) && high >= sumSafeCents(intervals.map((value) => value[0]));
      (rounded && lots.length && feasible ? rounding : issues).push(label);
    }
  }
  return { issues, rounding };
}

export function partitionsConserve(
  left: readonly (Sale & { wholeDollar?: boolean })[],
  right: readonly (Sale & { wholeDollar?: boolean })[],
) {
  return (["proceedsCents", "basisCents", "washSaleCents"] as const).every((key) => {
    if (key !== "washSaleCents" && [...left, ...right].some((row) => row[key] === undefined)) return false;
    const bounds = (rows: readonly (Sale & { wholeDollar?: boolean })[]) => {
      const intervals = rows.map((row) => printedInterval(row[key], row.wholeDollar === true, key === "washSaleCents"));
      return [sumSafeCents(intervals.map((range) => range[0])), sumSafeCents(intervals.map((range) => range[1]))] as const;
    };
    const [leftLow, leftHigh] = bounds(left),
      [rightLow, rightHigh] = bounds(right);
    return leftLow <= rightHigh && rightLow <= leftHigh;
  });
}

export function partialAmountsOverlap(a: Sale & { wholeDollar?: boolean }, b: Sale & { wholeDollar?: boolean }): boolean {
  const shared = (["proceedsCents", "basisCents", "washSaleCents"] as const).filter((key) => a[key] !== undefined && b[key] !== undefined);
  return (
    shared.some((key) => key !== "washSaleCents") &&
    shared.every((key) => {
      const [leftLow, leftHigh] = printedInterval(a[key], a.wholeDollar === true, key === "washSaleCents");
      const [rightLow, rightHigh] = printedInterval(b[key], b.wholeDollar === true, key === "washSaleCents");
      return leftLow <= rightHigh && rightLow <= leftHigh;
    })
  );
}

export function conservedBuckets<Row>(rows: readonly Row[], scopeKey: (row: Row) => string, conserves: (bucket: Row[]) => boolean) {
  const buckets = new Map<string, Row[]>();
  for (const row of rows) {
    const key = scopeKey(row);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  return [...buckets.values()].filter(conserves).flat();
}
