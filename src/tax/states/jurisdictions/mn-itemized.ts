import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { resolveStateScheduleAComponents } from "../itemized-deductions.js";
import { MN_MFS_LIMIT, minnesotaStandardDeductionReductionCents } from "../mn-tables.js";
import type { StateFederalContext } from "../types.js";

function minnesotaAllowableCharitableCents(
  input: TaxReturnInput,
  agiCents: number,
  rawCashCents: number,
  rawNonCashCents: number,
  math: LineMath,
): number {
  const { applyRationalRate } = math;
  const positiveAgiCents = Math.max(0, agiCents);
  const cashCents = Math.max(0, rawCashCents);
  const nonCashCents = Math.max(0, rawNonCashCents);
  if (cashCents <= 0 && nonCashCents <= 0) return 0;
  const floorCents = input.taxYear >= 2026 ? applyRationalRate(positiveAgiCents, 1n, 100n) : 0;
  const nonCashAfterFloorCents = Math.max(0, sumSafeCents([nonCashCents, -floorCents]));
  const floorAfterNonCashCents = Math.max(0, sumSafeCents([floorCents, -nonCashCents]));
  const cashAfterFloorCents = Math.max(0, sumSafeCents([cashCents, -floorAfterNonCashCents]));
  const cashDeductibleCents = Math.min(cashAfterFloorCents, applyRationalRate(positiveAgiCents, 3n, 5n));
  const nonCashDeductibleCents = Math.min(
    nonCashAfterFloorCents,
    applyRationalRate(positiveAgiCents, 3n, 10n),
    Math.max(0, sumSafeCents([applyRationalRate(positiveAgiCents, 1n, 2n), -cashDeductibleCents])),
  );
  return sumSafeCents([cashDeductibleCents, nonCashDeductibleCents]);
}

export function minnesotaNonItemizerCharitableSubtractionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): number {
  const agiCents = Math.max(0, math.line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  const rawCashCents = Math.max(
    Math.max(0, components?.charitableCashCents ?? 0),
    Math.max(0, math.line(input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0)),
  );
  const rawNonCashCents = Math.max(0, components?.charitableNonCashCents ?? 0);
  const allowableCents = minnesotaAllowableCharitableCents(input, agiCents, rawCashCents, rawNonCashCents, math);
  const excessCents = Math.max(0, sumSafeCents([allowableCents, -d(500)]));
  return excessCents > 0 ? math.line(math.applyRationalRate(excessCents, 1n, 2n)) : 0;
}

export function minnesotaItemizedDeductionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): { deductionCents: number; hasScheduleA: boolean; taxesCents: number } {
  const sch = input.scheduleA;
  const hasScheduleA = sch !== undefined;
  if (!sch) return { deductionCents: 0, hasScheduleA, taxesCents: 0 };
  const { line, applyRationalRate } = math;
  const agiCents = Math.max(0, line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  if (!components) return { deductionCents: 0, hasScheduleA, taxesCents: 0 };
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
  const charityCents = minnesotaAllowableCharitableCents(
    input,
    agiCents,
    components.charitableCashCents,
    components.charitableNonCashCents,
    math,
  );
  const casualtyCents = line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const gamblingCents = components.gamblingLossesUncappedBy90PctCents;
  const otherCents = sumSafeCents([components.otherItemizedCents, gamblingCents]);
  const totalCents = sumSafeCents([medicalCents, taxesCents, interestCents, charityCents, casualtyCents, otherCents]);
  const exemptCents = sumSafeCents([medicalCents, investmentInterestCents, casualtyCents]);
  const subjectCents = Math.max(0, sumSafeCents([totalCents, -exemptCents]));
  const reductionCents = minnesotaStandardDeductionReductionCents(input.taxYear, input.filingStatus, agiCents, subjectCents);
  return { deductionCents: Math.max(0, sumSafeCents([totalCents, -reductionCents])), hasScheduleA, taxesCents };
}
