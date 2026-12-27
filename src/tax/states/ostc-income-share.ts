import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput, TaxYear } from "../core/schemas.js";
import { cmpR, divR, maxR, ONE, roundStateRatio, truncateStateRatio } from "./apportionment-ratio.js";
import { EXCISE_ONLY_OSTC_EXCLUDED_SOURCES, type OstcRule } from "./ostc-rules.js";
import { ptetOwnerCreditReceivedCents, resolveOutOfStatePtetForOstc } from "./ptet-settlement.js";
import type { FilingStateCode, OtherStateTaxCreditItem, StateFederalContext, StateReturnResult } from "./types.js";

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
  otherStatesIncomeTaxCents?: (entries: readonly { otherState: string; incomeCents: number }[]) => number;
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
  const hasFormMethod =
    claiming.hasFormIncomeBase === true || claiming.otherStateIncomeTaxCents !== undefined || rule?.denominator === "taxable_income";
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

function allocateCentsProportionally(totalCents: number, weights: readonly number[], caps: readonly number[], unitCents: number): number[] {
  const result = weights.map(() => 0);
  if (totalCents <= 0 || weights.length === 0) return result;
  const step = Math.max(1, unitCents);
  const totalUnits = Math.floor(totalCents / step);
  const weightSum = weights.reduce((acc, value) => acc + BigInt(Math.max(0, value)), 0n);
  if (totalUnits <= 0 || weightSum <= 0n) return result;
  const capUnits = caps.map((cap) => Math.floor(Math.max(0, cap) / step));
  const units = weights.map((weight, index) => {
    const raw = Number((BigInt(totalUnits) * BigInt(Math.max(0, weight))) / weightSum);
    return Math.min(capUnits[index] ?? 0, raw);
  });
  let remaining = totalUnits - units.reduce((acc, value) => acc + value, 0);
  const order = weights
    .map((weight, index) => ({ index, rem: (BigInt(totalUnits) * BigInt(Math.max(0, weight))) % weightSum }))
    .sort((left, right) => (right.rem > left.rem ? 1 : right.rem < left.rem ? -1 : left.index - right.index));
  while (remaining > 0) {
    let progressed = false;
    for (const entry of order) {
      if (remaining <= 0) break;
      const current = units[entry.index] ?? 0;
      if (current < (capUnits[entry.index] ?? 0)) {
        units[entry.index] = current + 1;
        remaining -= 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return units.map((value) => value * step);
}

interface AggregateExplicitInputs {
  doubleTaxedIncomeCents?: number;
  actualOtherStateTaxPaidCents?: number;
  entityLevelPtetPaidCents?: number;
}

export interface AggregateOstcCandidate {
  otherRow: OstcDraftRow;
  explicit: AggregateExplicitInputs;
  explicitTaxPaid: number | undefined;
  eligiblePtetCents: number;
  ptetNetAdjustmentCents: number;
  incomeCents: number;
  overlapRatio: number;
  otherTaxOnOverlap: number;
  maxOtherCredit: number;
}

export function resolveOstcPtetAdjustment(
  claimingState: FilingStateCode,
  otherRow: OstcDraftRow,
  input: TaxReturnInput,
  entityLevelPtetPaidCents: number | undefined,
  math: LineMath,
  ptetWarningsByState?: Map<FilingStateCode, EngineWarning[]>,
): { eligiblePtetCents: number; ptetNetAdjustmentCents: number } {
  const eligiblePtetCents = resolveOutOfStatePtetForOstc(
    claimingState,
    otherRow.entry.state,
    input,
    entityLevelPtetPaidCents,
    math,
    ptetWarningsByState,
  ).eligiblePtetPaidCents;
  const otherOwnerCreditCents =
    otherRow.state.status === "calculated"
      ? ptetOwnerCreditReceivedCents(input, otherRow.entry.state, otherRow.apportionedTaxBeforeCreditsCents, math)
      : 0;
  return { eligiblePtetCents, ptetNetAdjustmentCents: sumSafeCents([eligiblePtetCents, -otherOwnerCreditCents]) };
}

export function hasOtherStateTaxLiability(
  otherRow: OstcDraftRow,
  actualOtherStateTaxPaidCents: number | undefined,
  eligiblePtetCents: number,
): boolean {
  return (
    actualOtherStateTaxPaidCents !== undefined ||
    eligiblePtetCents > 0 ||
    (otherRow.state.status === "calculated" && otherRow.ratio.num > 0n && otherRow.apportionedTaxBeforeCreditsCents > 0)
  );
}

export function buildAggregateOstcCandidate(params: {
  res: OstcDraftRow;
  nr: OstcDraftRow;
  rule: OstcRule;
  explicit: AggregateExplicitInputs;
  overlap: Rational;
  remOther: ReadonlyMap<FilingStateCode, number>;
  input: TaxReturnInput;
  federal: StateFederalContext;
  math: LineMath;
  ptetWarningsByState?: Map<FilingStateCode, EngineWarning[]>;
}): AggregateOstcCandidate | undefined {
  const { res, nr, rule, explicit, overlap, remOther, input, federal, math, ptetWarningsByState } = params;
  const otherRow = { ...nr, apportionedTaxBeforeCreditsCents: nr.taxPaidCents ?? nr.apportionedTaxBeforeCreditsCents };
  if (EXCISE_ONLY_OSTC_EXCLUDED_SOURCES.has(otherRow.entry.state) || rule.excludedSources?.has(otherRow.entry.state)) return undefined;
  const { eligiblePtetCents, ptetNetAdjustmentCents } = resolveOstcPtetAdjustment(
    res.entry.state,
    otherRow,
    input,
    explicit.entityLevelPtetPaidCents,
    math,
    ptetWarningsByState,
  );
  if (!hasOtherStateTaxLiability(otherRow, explicit.actualOtherStateTaxPaidCents, eligiblePtetCents)) return undefined;
  const explicitTaxPaid =
    explicit.actualOtherStateTaxPaidCents !== undefined
      ? sumSafeCents([math.line(explicit.actualOtherStateTaxPaidCents), eligiblePtetCents])
      : undefined;
  const incomeCents =
    explicit.doubleTaxedIncomeCents !== undefined
      ? explicit.doubleTaxedIncomeCents
      : overlap.num > 0n
        ? formIncomeCents(res, otherRow, rule, math)
        : undefined;
  if (incomeCents === undefined || incomeCents <= 0) return undefined;
  const otherTaxOnOverlap =
    explicit.doubleTaxedIncomeCents !== undefined
      ? (explicitTaxPaid ??
        Math.max(
          0,
          sumSafeCents([
            taxOnDoubleTaxedIncomeCents(otherRow, incomeCents, stateAdjustedIncomeCents(otherRow, federal, math), math),
            ptetNetAdjustmentCents,
          ]),
        ))
      : (explicitTaxPaid ?? Math.max(0, sumSafeCents([taxOnOverlapCents(otherRow, overlap, math), ptetNetAdjustmentCents])));
  const remOtherAvailable = remOther.get(otherRow.entry.state) ?? 0;
  const otherCap = explicitTaxPaid ?? Math.max(0, sumSafeCents([remOtherAvailable, ptetNetAdjustmentCents]));
  const maxOtherCredit = Math.max(0, Math.min(otherTaxOnOverlap, otherCap));
  if (maxOtherCredit <= 0) return undefined;
  const denom = ostcDenominatorCents(res, rule, federal, math);
  const overlapRatio =
    explicit.doubleTaxedIncomeCents !== undefined
      ? denom > 0
        ? Math.min(1, incomeCents / denom)
        : 0
      : Number(overlap.num) / Number(overlap.den);
  return {
    otherRow,
    explicit,
    explicitTaxPaid,
    eligiblePtetCents,
    ptetNetAdjustmentCents,
    incomeCents,
    overlapRatio,
    otherTaxOnOverlap,
    maxOtherCredit,
  };
}

export function applyAggregateOstcGroup(params: {
  res: OstcDraftRow;
  candidates: readonly AggregateOstcCandidate[];
  remClaim: Map<FilingStateCode, number>;
  remOther: Map<FilingStateCode, number>;
  creditsByState: Map<FilingStateCode, OtherStateTaxCreditItem[]>;
  input: TaxReturnInput;
  math: LineMath;
}): void {
  const { res, candidates, remClaim, remOther, creditsByState, input, math } = params;
  const claimCap = remClaim.get(res.entry.state) ?? 0;
  if (claimCap <= 0 || res.state.status !== "calculated" || res.ratio.num <= 0n || !res.otherStatesIncomeTaxCents) return;
  const rawAggregateCap = math.line(
    Math.max(0, res.otherStatesIncomeTaxCents(candidates.map((c) => ({ otherState: c.otherRow.entry.state, incomeCents: c.incomeCents })))),
  );
  const aggregateCap = Math.min(res.apportionedTaxBeforeCreditsCents, rawAggregateCap);
  const otherCaps = candidates.map((c) => c.maxOtherCredit);
  const totalOtherCaps = sumSafeCents(otherCaps);
  const totalCredit = Math.max(0, Math.min(aggregateCap, totalOtherCaps, claimCap));
  if (totalCredit <= 0) return;
  const unitCents = input.roundingMode === "wholeDollar" ? 100 : 1;
  const credits = allocateCentsProportionally(totalCredit, otherCaps, otherCaps, unitCents);
  const residentCaps =
    aggregateCap <= totalOtherCaps
      ? allocateCentsProportionally(aggregateCap, otherCaps, otherCaps, unitCents)
      : allocateCentsProportionally(
          sumSafeCents([aggregateCap, -totalOtherCaps]),
          otherCaps,
          otherCaps.map(() => aggregateCap),
          unitCents,
        ).map((extra, index) => sumSafeCents([otherCaps[index] ?? 0, extra]));
  remClaim.set(res.entry.state, sumSafeCents([claimCap, -totalCredit]));
  const items = creditsByState.get(res.entry.state) ?? [];
  for (const [index, candidate] of candidates.entries()) {
    const creditCents = credits[index] ?? 0;
    if (creditCents <= 0) continue;
    if (candidate.explicitTaxPaid === undefined) {
      const remOtherAvailable = remOther.get(candidate.otherRow.entry.state) ?? 0;
      const usedFromIndividualTax = Math.min(
        remOtherAvailable,
        Math.max(0, sumSafeCents([creditCents, -Math.max(0, candidate.ptetNetAdjustmentCents)])),
      );
      remOther.set(candidate.otherRow.entry.state, sumSafeCents([remOtherAvailable, -usedFromIndividualTax]));
    }
    items.push({
      otherState: candidate.otherRow.entry.state,
      overlapRatio: candidate.overlapRatio,
      residentTaxOnOverlapCents: residentCaps[index] ?? creditCents,
      nonresidentTaxPaidOnOverlapCents: candidate.otherTaxOnOverlap,
      creditCents,
      ...(candidate.explicit.doubleTaxedIncomeCents !== undefined
        ? { doubleTaxedIncomeCents: candidate.explicit.doubleTaxedIncomeCents }
        : {}),
      ...(candidate.explicitTaxPaid !== undefined ? { actualOtherStateTaxPaidCents: candidate.explicitTaxPaid } : {}),
      ...(candidate.eligiblePtetCents > 0 ? { entityLevelPtetPaidCents: candidate.eligiblePtetCents } : {}),
    });
  }
  creditsByState.set(res.entry.state, items);
}
