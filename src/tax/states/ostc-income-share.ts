import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxYear } from "../core/schemas.js";
import { cmpR, divR, maxR, ONE, roundStateRatio, truncateStateRatio } from "./apportionment-ratio.js";
import type { OstcRule } from "./ostc-rules.js";
import type { StateFederalContext, StateReturnResult } from "./types.js";

export interface OstcDraftRow {
  entry: StateResidency;
  ratio: Rational;
  state: StateReturnResult;
  taxableIncomeCents: number;
  stateIncomeCents: number;
  ostcIncomeBaseCents?: number;
  hasFormIncomeBase?: boolean;
  enteredShareIncomeCents?: number;
  otherStateIncomeTaxCents?: (incomeCents: number, otherState: string) => number;
  apportionedTaxBeforeCreditsCents: number;
  taxPaidCents?: number;
  nc?: { usTreasuryDeductionCents: number } | null;
  reciprocity?: { readonly exempt: boolean };
}

export function taxOnOverlapCents(row: OstcDraftRow, overlap: Rational, math: LineMath): number {
  const taxCents = row.apportionedTaxBeforeCreditsCents;
  if (row.ratio.num <= 0n || cmpR(overlap, row.ratio) >= 0) return taxCents;
  const share = divR(overlap, row.ratio);
  return Math.min(taxCents, math.applyRationalRate(taxCents, share.num, share.den));
}

function ncAdjustedIncomeCents(row: OstcDraftRow, federal: StateFederalContext, math: LineMath): number {
  const treasury = row.nc?.usTreasuryDeductionCents ?? 0;
  const ss = math.line(federal.socialSecurityTaxableCents ?? 0);
  return Math.max(0, sumSafeCents([federal.agiCents, -treasury, -ss]));
}

export function stateAdjustedIncomeCents(row: OstcDraftRow, federal: StateFederalContext, math: LineMath): number {
  if (row.entry.residency === "full_year") {
    return row.ostcIncomeBaseCents ?? (row.entry.state === "NC" ? ncAdjustedIncomeCents(row, federal, math) : row.stateIncomeCents);
  }
  if (row.ostcIncomeBaseCents !== undefined) return row.ostcIncomeBaseCents;
  if (row.entry.stateSourceIncomeCents !== undefined) return row.entry.stateSourceIncomeCents;
  const base = row.entry.state === "NC" ? ncAdjustedIncomeCents(row, federal, math) : federal.agiCents;
  return math.applyRationalRate(base, row.ratio.num, row.ratio.den);
}

export function ostcDenominatorCents(row: OstcDraftRow, rule: OstcRule | undefined, federal: StateFederalContext, math: LineMath): number {
  if (rule?.denominator === "taxable_income") return row.taxableIncomeCents;
  if (rule?.denominator === "federal_agi") {
    if (row.entry.residency === "full_year") return federal.agiCents;
    if (row.entry.stateSourceIncomeCents !== undefined) return row.entry.stateSourceIncomeCents;
    return math.applyRationalRate(federal.agiCents, row.ratio.num, row.ratio.den);
  }
  return stateAdjustedIncomeCents(row, federal, math);
}

interface IncomeShareOptions {
  scale?: bigint;
  minimum?: Rational;
  truncates?: boolean;
  exactBelow?: Rational;
}

export function taxOnDoubleTaxedIncomeCents(
  row: OstcDraftRow,
  doubleTaxedIncomeCents: number,
  totalIncomeCents: number,
  math: LineMath,
  options?: IncomeShareOptions,
): number {
  const taxCents = row.apportionedTaxBeforeCreditsCents;
  if (taxCents <= 0 || doubleTaxedIncomeCents <= 0 || totalIncomeCents <= 0) return 0;
  const raw: Rational =
    doubleTaxedIncomeCents >= totalIncomeCents ? ONE : { num: BigInt(doubleTaxedIncomeCents), den: BigInt(totalIncomeCents) };
  const toScale = options?.truncates === true ? truncateStateRatio : roundStateRatio;
  const scale = options?.exactBelow !== undefined && cmpR(raw, options.exactBelow) < 0 ? undefined : options?.scale;
  const rounded = scale === undefined ? raw : toScale(raw, scale);
  const share = options?.minimum === undefined ? rounded : maxR(options.minimum, rounded);
  return Math.min(taxCents, math.applyRationalRate(taxCents, share.num, share.den));
}

export function claimingTaxOnIncomeCents(
  row: OstcDraftRow,
  otherState: string,
  incomeCents: number,
  rule: OstcRule | undefined,
  taxYear: TaxYear,
  federal: StateFederalContext,
  math: LineMath,
): number {
  if (row.otherStateIncomeTaxCents !== undefined) {
    return Math.min(row.apportionedTaxBeforeCreditsCents, math.line(Math.max(0, row.otherStateIncomeTaxCents(incomeCents, otherState))));
  }
  return taxOnDoubleTaxedIncomeCents(row, incomeCents, ostcDenominatorCents(row, rule, federal, math), math, {
    scale: rule?.ratioScaleByYear?.[taxYear] ?? rule?.ratioScale,
    minimum: rule?.minimumShare,
    truncates: rule?.ratioRounding === "truncate",
    exactBelow: rule?.exactShareBelow,
  });
}

export function formIncomeCents(
  claiming: OstcDraftRow,
  other: OstcDraftRow,
  rule: OstcRule | undefined,
  math: LineMath,
): number | undefined {
  const entersPercentage = other.entry.apportionmentRatio !== undefined;
  const source = entersPercentage ? other.enteredShareIncomeCents : other.entry.stateSourceIncomeCents;
  const hasFormMethod = claiming.hasFormIncomeBase === true || claiming.otherStateIncomeTaxCents !== undefined;
  if (source === undefined || claiming.entry.residency !== "full_year" || !hasFormMethod || other.reciprocity?.exempt === true)
    return undefined;
  if (rule?.capMethod !== "proportional" || (entersPercentage && rule.ratioRounding === "truncate")) return undefined;
  if (rule.comparesTaxableIncome !== true || other.state.status !== "calculated") return source;
  const taxable = other.taxableIncomeCents;
  return taxable <= source ? taxable : Math.min(source, math.applyRationalRate(taxable, other.ratio.num, other.ratio.den));
}

export function prorateCentsByIncome(cents: number, shareCents: number, totalCents: number, math: LineMath, scale: bigint): number {
  if (cents <= 0 || shareCents <= 0 || totalCents <= 0) return 0;
  const share = shareCents >= totalCents ? ONE : roundStateRatio({ num: BigInt(shareCents), den: BigInt(totalCents) }, scale);
  return Math.min(cents, math.applyRationalRate(cents, share.num, share.den));
}
