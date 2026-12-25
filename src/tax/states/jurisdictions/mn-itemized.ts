import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { resolveStateScheduleAComponents } from "../itemized-deductions.js";
import { MN_MFS_LIMIT, minnesotaStandardDeductionReductionCents } from "../mn-tables.js";
import type { StateFederalContext } from "../types.js";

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
  const charityCents = sumSafeCents([components.charitableCashCents, components.charitableNonCashCents]);
  const casualtyCents = line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const gamblingCents = components.gamblingLossesUncappedBy90PctCents;
  const otherCents = sumSafeCents([components.otherItemizedCents, gamblingCents]);
  const totalCents = sumSafeCents([medicalCents, taxesCents, interestCents, charityCents, casualtyCents, otherCents]);
  const exemptCents = sumSafeCents([medicalCents, investmentInterestCents, casualtyCents]);
  const subjectCents = Math.max(0, sumSafeCents([totalCents, -exemptCents]));
  const reductionCents = minnesotaStandardDeductionReductionCents(input.taxYear, input.filingStatus, agiCents, subjectCents);
  return { deductionCents: Math.max(0, sumSafeCents([totalCents, -reductionCents])), hasScheduleA, taxesCents };
}
