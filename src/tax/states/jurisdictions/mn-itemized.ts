import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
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
  const medicalCents = Math.max(0, sumSafeCents([line(sch.medicalExpensesCents), -applyRationalRate(agiCents, 10n, 100n)]));
  const propertyTaxCapCents = d(MN_MFS_LIMIT[input.filingStatus] ? 5_000 : 10_000);
  const propertyTaxesCents = Math.min(
    propertyTaxCapCents,
    sumSafeCents([line(sch.realEstateTaxesCents ?? 0), line(sch.personalPropertyTaxesCents ?? 0)]),
  );
  const taxesCents = sumSafeCents([propertyTaxesCents, line(sch.otherTaxesCents ?? 0)]);
  const mortgageCents = line(sch.mortgageInterestCents);
  const investmentInterestCents = line(federal.investmentInterestCents ?? sch.investmentInterest?.expensesCents ?? 0);
  const interestCents = sumSafeCents([mortgageCents, investmentInterestCents]);
  const charityCents = sumSafeCents([line(sch.charitableCashCents), line(sch.charitableNonCashCents)]);
  const casualtyCents = line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const gamblingCents = Math.min(
    line(sch.gamblingLossesCents ?? 0),
    line(federal.gamblingWinningsCents ?? input.gamblingWinningsCents ?? 0),
  );
  const otherCents = sumSafeCents([line(sch.otherItemizedCents), gamblingCents]);
  const totalCents = sumSafeCents([medicalCents, taxesCents, interestCents, charityCents, casualtyCents, otherCents]);
  const exemptCents = sumSafeCents([medicalCents, investmentInterestCents, casualtyCents]);
  const subjectCents = Math.max(0, sumSafeCents([totalCents, -exemptCents]));
  const reductionCents = minnesotaStandardDeductionReductionCents(input.taxYear, input.filingStatus, agiCents, subjectCents);
  return { deductionCents: Math.max(0, sumSafeCents([totalCents, -reductionCents])), hasScheduleA, taxesCents };
}
