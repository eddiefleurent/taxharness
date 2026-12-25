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

const BOX_LABEL_MEMOS: ReadonlySet<string> = new Set(
  [
    "Dividends",
    "Dividend Income",
    "Ordinary Dividends",
    "Total Ordinary Dividends",
    "Qualified Dividends",
    "Capital Gain Distributions",
    "Total Capital Gain Distributions",
    "Unrecaptured Section 1250 Gain",
    "Section 1250 Gain",
    "Section 1202 Gain",
    "Collectibles (28%) Gain",
    "28% Rate Gain",
    "Section 199A Dividends",
    "Nondividend Distributions",
    "Non-Taxable Distributions",
    "Exempt-Interest Dividends",
    "Tax-Exempt Dividends",
    "Interest",
    "Interest Income",
    "Tax-Exempt Interest",
    "Specified Private Activity Bond Interest",
    "Private Activity Bond Interest",
    "U.S. Savings Bonds and Treasury Obligations",
    "U.S. Savings Bonds and Treasury Obligations Interest",
    "U.S. Treasury Interest",
    "Early Withdrawal Penalty",
    "Federal Income Tax Withheld",
    "Federal Tax Withheld",
    "Foreign Tax Paid",
  ].map(normalizeMemo),
);

function normalizeMemo(memo: string): string {
  return memo.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function txfPayerName(memo = ""): string {
  return BOX_LABEL_MEMOS.has(normalizeMemo(memo)) ? "" : memo;
}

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

function canAdoptSecondaryPayer(group: readonly IncomeBucket[], primaries: readonly IncomeBucket[]): boolean {
  const [primary] = primaries;
  if (primaries.length !== 1 || !primary || hasExplicitPayerName(primary)) return false;
  const secondaryNames = group.filter((bucket) => bucket !== primary && hasExplicitPayerName(bucket));
  return new Set(secondaryNames.map((bucket) => normalizePayer(bucket.payer))).size === 1;
}

function hasCompatiblePayer(primary: IncomeBucket, secondary: IncomeBucket, adoptsPayer: boolean): boolean {
  if (!hasExplicitPayerName(secondary)) return true;
  if (!hasExplicitPayerName(primary)) return adoptsPayer;
  return normalizePayer(primary.payer) === normalizePayer(secondary.payer);
}

function adoptPayer(dst: IncomeBucket, src: IncomeBucket): void {
  if (hasExplicitPayerName(dst) || !hasExplicitPayerName(src)) return;
  dst.payer = src.payer;
  dst.hasExplicitPayer = true;
}

function isUnresolvedPayer(secondary: IncomeBucket, primaries: readonly IncomeBucket[]): boolean {
  return primaries.length > 1 || primaries.some((primary) => !hasExplicitPayerName(primary)) || !hasExplicitPayerName(secondary);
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
  adoptPayer(dst, src);
}

function mergeDivBucket(dst: DivBucket, src: DivBucket): void {
  for (const box of DIV_BOXES) {
    const value = src.boxes[box];
    if (value !== undefined) {
      dst.boxes[box] = sumSafeCents([dst.boxes[box] ?? 0, value]);
    }
  }
  dst.firstRow = Math.min(dst.firstRow, src.firstRow);
  adoptPayer(dst, src);
}

function formatUnmergedWarning(bucket: IncomeBucket, matchCount: number, primaryCount: number): string {
  const formLabel = bucket.kind === "1099-int" ? "1099-INT" : "1099-DIV";
  const boxList = Object.keys(bucket.boxes).join(", ");
  const ambiguous = matchCount > 1 || (hasExplicitPayerName(bucket) && primaryCount > 1);
  const reason = ambiguous ? "cannot be matched unambiguously among multiple primary forms" : "have no matching primary form";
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
    const adoptsPayer = canAdoptSecondaryPayer(group, primaries);
    for (const bucket of group) {
      if (isPrimaryInt(bucket)) continue;
      const compatiblePrimaries = primaries.filter((primary) => hasCompatiblePayer(primary, bucket, adoptsPayer));
      if (compatiblePrimaries.length === 1 && compatiblePrimaries[0]) {
        mergeIntBucket(compatiblePrimaries[0], bucket);
        merged.add(bucket);
      } else if (compatiblePrimaries.length > 1 || isUnresolvedPayer(bucket, primaries)) {
        pushWarning(formatUnmergedWarning(bucket, compatiblePrimaries.length, primaries.length), true);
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
    const adoptsPayer = canAdoptSecondaryPayer(group, primaries);
    for (const bucket of group) {
      if (isPrimaryDiv(bucket)) continue;
      const compatiblePrimaries = primaries.filter((primary) => hasCompatiblePayer(primary, bucket, adoptsPayer));
      const candidates = matchingDivPrimaries(bucket, compatiblePrimaries);
      if (candidates.length === 1 && candidates[0]) {
        mergeDivBucket(candidates[0], bucket);
        merged.add(bucket);
      } else if (compatiblePrimaries.length > 0 || isUnresolvedPayer(bucket, primaries)) {
        pushWarning(formatUnmergedWarning(bucket, candidates.length, primaries.length), true);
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
