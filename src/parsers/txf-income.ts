import { sumSafeCents } from "../tax/core/money.js";
import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema, MAX_TAX_FORM_RECORDS } from "../tax/core/schemas.js";
import { ParserLimitError } from "./row-limit.js";

const INT_BOXES = ["interest", "treasury", "penalty", "intWithheld", "intForeignTax", "taxExempt", "intPab"] as const;
const DIV_BOXES = [
  "ordinary",
  "qualified",
  "distribution",
  "unrecap1250",
  "collectibles28",
  "nondividend",
  "divWithheld",
  "foreignTax",
  "exemptDiv",
] as const;

type IntBox = (typeof INT_BOXES)[number];
type DivBox = (typeof DIV_BOXES)[number];
export type IncomeBox = IntBox | DivBox;

const INT_BOX_SET: ReadonlySet<string> = new Set(INT_BOXES);
const MAGNITUDE_BOXES: ReadonlySet<IncomeBox> = new Set(["penalty", "intWithheld", "intForeignTax", "divWithheld", "foreignTax"]);
const MAX_TXF_TOTALS = 2 * MAX_TAX_FORM_RECORDS;

interface IntBucket {
  kind: "1099-int";
  copy: string;
  line: string;
  firstRow: number;
  account: string;
  payer: string;
  hasExplicitPayer: boolean;
  boxes: Partial<Record<IntBox, number>>;
}

interface DivBucket {
  kind: "1099-div";
  copy: string;
  line: string;
  firstRow: number;
  account: string;
  payer: string;
  hasExplicitPayer: boolean;
  boxes: Partial<Record<DivBox, number>>;
}

type IncomeBucket = IntBucket | DivBucket;

interface RecordIncomeBoxInput {
  box: IncomeBox;
  copy: string;
  line: string;
  row: number;
  account: string;
  payer: string;
  hasExplicitPayer: boolean;
  cents: number;
}

function isIntBox(box: IncomeBox): box is IntBox {
  return INT_BOX_SET.has(box);
}

function normalizePayer(payer: string): string {
  return payer.trim().toLowerCase();
}

function hasExplicitPayerName(bucket: IncomeBucket): boolean {
  return bucket.hasExplicitPayer && normalizePayer(bucket.payer).length > 0;
}

function hasCompatiblePayer(primary: IncomeBucket, secondary: IncomeBucket): boolean {
  if (!hasExplicitPayerName(primary) || !hasExplicitPayerName(secondary)) return true;
  return normalizePayer(primary.payer) === normalizePayer(secondary.payer);
}

function isPrimaryInt(bucket: IntBucket): boolean {
  return bucket.boxes.interest !== undefined || (hasExplicitPayerName(bucket) && bucket.boxes.taxExempt !== undefined);
}

function isPrimaryDiv(bucket: DivBucket): boolean {
  return bucket.boxes.ordinary !== undefined || bucket.boxes.distribution !== undefined;
}

function mergeIntBucket(dst: IntBucket, src: IntBucket): void {
  for (const box of INT_BOXES) {
    const value = src.boxes[box];
    if (value !== undefined) {
      dst.boxes[box] = sumSafeCents([dst.boxes[box] ?? 0, value]);
    }
  }
  dst.firstRow = Math.min(dst.firstRow, src.firstRow);
}

function mergeDivBucket(dst: DivBucket, src: DivBucket): void {
  for (const box of DIV_BOXES) {
    const value = src.boxes[box];
    if (value !== undefined) {
      dst.boxes[box] = sumSafeCents([dst.boxes[box] ?? 0, value]);
    }
  }
  dst.firstRow = Math.min(dst.firstRow, src.firstRow);
}

function formatUnmergedWarning(bucket: IncomeBucket, matchCount: number): string {
  const formLabel = bucket.kind === "1099-int" ? "1099-INT" : "1099-DIV";
  const boxList = Object.keys(bucket.boxes).join(", ");
  const reason = matchCount === 0 ? "have no matching primary form" : "match multiple primary forms";
  return `TXF record ${bucket.firstRow} (${formLabel} C${bucket.copy}/L${bucket.line}): secondary box(es) (${boxList}) ${reason} and require review`;
}

function groupByCopyLine<T extends IncomeBucket>(buckets: Iterable<T>): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const bucket of buckets) {
    const groupKey = JSON.stringify([bucket.copy, bucket.line]);
    const list = groups.get(groupKey);
    if (list) list.push(bucket);
    else groups.set(groupKey, [bucket]);
  }
  return groups;
}

function reconcileIntBuckets(buckets: Map<string, IntBucket>, pushWarning: (message: string, review?: boolean) => void): IntBucket[] {
  const merged = new Set<IntBucket>();
  for (const group of groupByCopyLine(buckets.values()).values()) {
    const primaries = group.filter(isPrimaryInt);
    for (const bucket of group) {
      if (isPrimaryInt(bucket)) continue;
      const compatiblePrimaries = primaries.filter((primary) => hasCompatiblePayer(primary, bucket));
      if (compatiblePrimaries.length === 1 && compatiblePrimaries[0]) {
        mergeIntBucket(compatiblePrimaries[0], bucket);
        merged.add(bucket);
      } else if (compatiblePrimaries.length > 1 || !hasExplicitPayerName(bucket)) {
        pushWarning(formatUnmergedWarning(bucket, compatiblePrimaries.length), true);
      }
    }
  }
  return [...buckets.values()].filter((bucket) => !merged.has(bucket));
}

function matchingDivPrimaries(bucket: DivBucket, primaries: readonly DivBucket[]): DivBucket[] {
  let candidates = [...primaries];
  if (bucket.boxes.qualified !== undefined) {
    candidates = candidates.filter((primary) => primary.boxes.ordinary !== undefined);
  }
  if (bucket.boxes.unrecap1250 !== undefined || bucket.boxes.collectibles28 !== undefined) {
    candidates = candidates.filter((primary) => primary.boxes.distribution !== undefined);
  }
  return candidates;
}

function reconcileDivBuckets(buckets: Map<string, DivBucket>, pushWarning: (message: string, review?: boolean) => void): DivBucket[] {
  const merged = new Set<DivBucket>();
  for (const group of groupByCopyLine(buckets.values()).values()) {
    const primaries = group.filter(isPrimaryDiv);
    for (const bucket of group) {
      if (isPrimaryDiv(bucket)) continue;
      const compatiblePrimaries = primaries.filter((primary) => hasCompatiblePayer(primary, bucket));
      const candidates = matchingDivPrimaries(bucket, compatiblePrimaries);
      if (candidates.length === 1 && candidates[0]) {
        mergeDivBucket(candidates[0], bucket);
        merged.add(bucket);
      } else if (candidates.length > 1 || compatiblePrimaries.length > 0 || !hasExplicitPayerName(bucket)) {
        pushWarning(formatUnmergedWarning(bucket, candidates.length), true);
      }
    }
  }
  return [...buckets.values()].filter((bucket) => !merged.has(bucket));
}

export function createTxfIncomeAccumulator() {
  const intBuckets = new Map<string, IntBucket>();
  const divBuckets = new Map<string, DivBucket>();

  function addBox(input: RecordIncomeBoxInput): void {
    const { box, copy, line, row, account, payer, hasExplicitPayer, cents } = input;
    const normalizedPayer = normalizePayer(payer);
    const explicit = hasExplicitPayer && normalizedPayer.length > 0;
    const key = JSON.stringify([copy, line, normalizedPayer]);
    const amount = MAGNITUDE_BOXES.has(box) ? Math.abs(cents) : cents;
    if (isIntBox(box)) {
      let bucket = intBuckets.get(key);
      if (!bucket) {
        if (intBuckets.size + divBuckets.size >= MAX_TXF_TOTALS) {
          throw new ParserLimitError("TXF exceeds the income form limit");
        }
        bucket = { kind: "1099-int", copy, line, firstRow: row, account, payer, hasExplicitPayer: explicit, boxes: {} };
        intBuckets.set(key, bucket);
      } else if (explicit) {
        bucket.hasExplicitPayer = true;
      }
      bucket.boxes[box] = sumSafeCents([bucket.boxes[box] ?? 0, amount]);
      return;
    }
    let bucket = divBuckets.get(key);
    if (!bucket) {
      if (intBuckets.size + divBuckets.size >= MAX_TXF_TOTALS) {
        throw new ParserLimitError("TXF exceeds the income form limit");
      }
      bucket = { kind: "1099-div", copy, line, firstRow: row, account, payer, hasExplicitPayer: explicit, boxes: {} };
      divBuckets.set(key, bucket);
    } else if (explicit) {
      bucket.hasExplicitPayer = true;
    }
    bucket.boxes[box] = sumSafeCents([bucket.boxes[box] ?? 0, amount]);
  }

  function finalize(
    pushWarning: (message: string, review?: boolean) => void,
    accountKeys?: Map<string, string>,
  ): { form1099Ints: Form1099Int[]; form1099Divs: Form1099Div[] } {
    const finalInts = reconcileIntBuckets(intBuckets, pushWarning);
    const finalDivs = reconcileDivBuckets(divBuckets, pushWarning);
    const form1099Ints: Form1099Int[] = finalInts.map(({ firstRow, account, payer, boxes }) => {
      const id = `txf-int-${firstRow}`;
      accountKeys?.set(id, account);
      return Form1099IntSchema.parse({
        id,
        payer,
        box1InterestCents: boxes.interest ?? 0,
        box2EarlyWithdrawalPenaltyCents: boxes.penalty,
        box3UsTreasuryInterestCents: boxes.treasury,
        box4FedWithheldCents: boxes.intWithheld,
        box6ForeignTaxPaidCents: boxes.intForeignTax,
        box8TaxExemptInterestCents: boxes.taxExempt,
        box9PrivateActivityBondInterestCents: boxes.intPab,
      });
    });
    const form1099Divs: Form1099Div[] = finalDivs.map(({ firstRow, account, payer, boxes }) => {
      const id = `txf-div-${firstRow}`;
      accountKeys?.set(id, account);
      return Form1099DivSchema.parse({
        id,
        payer,
        box1aOrdinaryDividendsCents: boxes.ordinary ?? 0,
        box1bQualifiedDividendsCents: boxes.qualified,
        box2aCapitalGainDistCents: boxes.distribution,
        box2bUnrecap1250GainCents: boxes.unrecap1250,
        box2dCollectiblesGainCents: boxes.collectibles28,
        box3NondividendDistributionsCents: boxes.nondividend,
        box4FedWithheldCents: boxes.divWithheld,
        box7ForeignTaxPaidCents: boxes.foreignTax,
        exemptInterestDividendsCents: boxes.exemptDiv,
      });
    });
    return { form1099Ints, form1099Divs };
  }

  return { addBox, finalize };
}
