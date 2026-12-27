import { d, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { cappedCharitableDeductionCents, itemizableScheduleA, resolveStateScheduleAComponents } from "../itemized-deductions.js";
import { MN_MFS_LIMIT, minnesotaStandardDeductionReductionCents } from "../mn-tables.js";
import type { StateFederalContext } from "../types.js";

function minnesotaAllowableCharitableCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  agiCents: number,
  math: LineMath,
  extraCashCents = 0,
): number {
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  if (input.taxYear < 2026 && input.scheduleA && extraCashCents <= 0 && components) {
    return Math.max(0, federal.charitableDeductionCents ?? components.charitableDeductibleCents);
  }
  const positiveAgiCents = Math.max(0, agiCents);
  const floorCents = input.taxYear >= 2026 ? math.applyRationalRate(positiveAgiCents, 1n, 100n) : 0;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  return cappedCharitableDeductionCents(input.scheduleA, positiveAgiCents, floorCents, params, math, extraCashCents)
    .charitableDeductibleCents;
}

export function minnesotaNonItemizerCharitableSubtractionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): number {
  const agiCents = Math.max(0, math.line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  const nonItemizerCashCents = Math.max(0, math.line(input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0));
  const extraCashCents = Math.max(0, sumSafeCents([nonItemizerCashCents, -Math.max(0, components?.charitableCashCents ?? 0)]));
  const allowableCents = minnesotaAllowableCharitableCents(input, federal, agiCents, math, extraCashCents);
  const excessCents = Math.max(0, sumSafeCents([allowableCents, -d(500)]));
  return excessCents > 0 ? math.line(math.applyRationalRate(excessCents, 1n, 2n)) : 0;
}

export function minnesotaItemizedDeductionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): { deductionCents: number; hasScheduleA: boolean; amtDeductionCents: number } {
  const sch = itemizableScheduleA(input, federal);
  const hasScheduleA = sch !== undefined;
  if (!sch) return { deductionCents: 0, hasScheduleA, amtDeductionCents: 0 };
  const { line, applyRationalRate } = math;
  const agiCents = Math.max(0, line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  if (!components) return { deductionCents: 0, hasScheduleA, amtDeductionCents: 0 };
  const medicalCents = Math.max(0, sumSafeCents([components.grossMedicalCents, -applyRationalRate(agiCents, 10n, 100n)]));
  const propertyTaxCapCents = d(MN_MFS_LIMIT[input.filingStatus] ? 5_000 : 10_000);
  const propertyTaxesCents = Math.min(
    propertyTaxCapCents,
    sumSafeCents([line(sch.realEstateTaxesCents ?? 0), line(sch.personalPropertyTaxesCents ?? 0)]),
  );
  const taxesCents = sumSafeCents([propertyTaxesCents, components.otherTaxesCents]);
  const mortgageCents = components.mortgageInterestCents;
  const investmentInterestCents = line(federal.investmentInterestCents ?? components.investmentInterestCents);
  const interestCents = sumSafeCents([mortgageCents, investmentInterestCents]);
  const charityCents = minnesotaAllowableCharitableCents(input, federal, agiCents, math);
  const casualtyCents = line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const gamblingCents = components.gamblingLossesUncappedBy90PctCents;
  const otherCents = sumSafeCents([components.otherItemizedCents, gamblingCents]);
  const totalCents = sumSafeCents([medicalCents, taxesCents, interestCents, charityCents, casualtyCents, otherCents]);
  const exemptCents = sumSafeCents([medicalCents, investmentInterestCents, casualtyCents]);
  const subjectCents = Math.max(0, sumSafeCents([totalCents, -exemptCents]));
  const reductionCents = minnesotaStandardDeductionReductionCents(input.taxYear, input.filingStatus, agiCents, subjectCents);
  return {
    deductionCents: Math.max(0, sumSafeCents([totalCents, -reductionCents])),
    hasScheduleA,
    amtDeductionCents: sumSafeCents([medicalCents, investmentInterestCents, charityCents, casualtyCents, components.otherItemizedCents]),
  };
}
