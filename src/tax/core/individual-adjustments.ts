import { individualBreaksParamsFor } from "./individual-breaks-params.js";
import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./params.js";
import type { TaxReturnInput } from "./schemas.js";
import type { EducatorExpensesInput, StudentLoanInterestInput } from "./schemas-individual-breaks.js";
import { ratioPhaseoutCents, taperRoundingFor } from "./tapers.js";

export interface EducatorExpenseResult {
  capPerEducatorCents: number;
  primaryDeductionCents: number;
  spouseDeductionCents: number;
  deductionCents: number;
}

export interface StudentLoanInterestResult {
  interestPaidCents: number;
  interestLimitCents: number;
  magiCents: number;
  phaseoutStartCents: number;
  phaseoutEndCents: number;
  phaseoutReductionCents: number;
  deductionCents: number;
  disallowedReason?: "married_filing_separately" | "disqualified";
}

export function calculateEducatorExpenses(
  input: EducatorExpensesInput | undefined,
  params: ReturnTaxParams,
  math: LineMath,
): EducatorExpenseResult | undefined {
  if (!input) return undefined;
  const capPerEducatorCents = individualBreaksParamsFor(params.taxYear).educatorExpenseCapCents;
  const eligibleDeduction = (eligible: boolean, expensesCents: number): number =>
    eligible ? Math.min(math.line(expensesCents), capPerEducatorCents) : 0;
  const primaryDeductionCents = eligibleDeduction(input.primaryEligibleEducator, input.primaryExpensesCents);
  const spouseDeductionCents = params.includesSpouseWages ? eligibleDeduction(input.spouseEligibleEducator, input.spouseExpensesCents) : 0;
  return {
    capPerEducatorCents,
    primaryDeductionCents,
    spouseDeductionCents,
    deductionCents: sumSafeCents([primaryDeductionCents, spouseDeductionCents]),
  };
}

export function calculateStudentLoanInterest(
  input: StudentLoanInterestInput | undefined,
  params: ReturnTaxParams,
  magiCents: number,
  math: LineMath,
): StudentLoanInterestResult | undefined {
  if (!input) return undefined;
  const yearParams = individualBreaksParamsFor(params.taxYear);
  const phaseout = yearParams.studentLoanPhaseout[params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus];
  const interestLimitCents = yearParams.studentLoanInterestMaxCents;
  const interestPaidCents = math.line(input.interestPaidCents);
  const base = {
    interestPaidCents,
    interestLimitCents,
    magiCents,
    phaseoutStartCents: phaseout?.startCents ?? 0,
    phaseoutEndCents: phaseout?.endCents ?? 0,
  };
  if (!phaseout) {
    return { ...base, phaseoutReductionCents: 0, deductionCents: 0, disallowedReason: "married_filing_separately" };
  }
  if (input.disqualified) {
    return { ...base, phaseoutReductionCents: 0, deductionCents: 0, disallowedReason: "disqualified" };
  }
  const cappedCents = Math.min(interestPaidCents, interestLimitCents);
  const deductionCents = ratioPhaseoutCents({
    maxCents: cappedCents,
    floorCents: 0,
    incomeCents: magiCents,
    startCents: phaseout.startCents,
    rangeCents: sumSafeCents([phaseout.endCents, -phaseout.startCents]),
    rounding: taperRoundingFor(math),
    basis: "reduction",
  });
  const phaseoutReductionCents = sumSafeCents([cappedCents, -deductionCents]);
  return { ...base, phaseoutReductionCents, deductionCents };
}

function hasForm8815SavingsBondActivity(input: Pick<TaxReturnInput, "form8815">, { line }: Pick<LineMath, "line">): boolean {
  return (
    line(input.form8815?.totalProceedsCents ?? 0) > 0 ||
    line(input.form8815?.interestRedeemedCents ?? 0) > 0 ||
    line(input.form8815?.qualifiedHigherEducationExpensesCents ?? 0) > 0
  );
}

export function reconciledAdoptionExclusionCents(
  input: Pick<TaxReturnInput, "iraDeduction" | "form8815" | "form8582MagiAdjustments">,
  { line }: Pick<LineMath, "line">,
): number {
  return Math.max(
    line(input.iraDeduction?.excludedEmployerAdoptionBenefitsCents ?? 0),
    line(input.form8815?.excludedEmployerAdoptionBenefitsCents ?? 0),
    line(input.form8582MagiAdjustments?.excludedEmployerAdoptionBenefitsCents ?? 0),
  );
}

function reconciledManualSavingsBondExclusionCents(
  input: Pick<TaxReturnInput, "iraDeduction" | "form8582MagiAdjustments">,
  { line }: Pick<LineMath, "line">,
): number {
  return Math.max(
    line(input.iraDeduction?.excludedSavingsBondInterestCents ?? 0),
    line(input.form8582MagiAdjustments?.excludedSavingsBondInterestCents ?? 0),
  );
}

export function preForm8815SavingsBondAddBackCents(
  input: Pick<TaxReturnInput, "iraDeduction" | "form8815" | "form8582MagiAdjustments">,
  math: Pick<LineMath, "line">,
): number {
  return hasForm8815SavingsBondActivity(input, math) ? 0 : reconciledManualSavingsBondExclusionCents(input, math);
}

function reconciledPossessionExclusionCents(
  input: Pick<TaxReturnInput, "scheduleA" | "form8582MagiAdjustments">,
  { line }: Pick<LineMath, "line">,
): number {
  return Math.max(
    line(input.scheduleA?.possessionIncomeExclusionCents ?? 0),
    line(input.form8582MagiAdjustments?.possessionIncomeExclusionCents ?? 0),
  );
}

export function socialSecurityExclusionAddBackCents(
  input: Pick<TaxReturnInput, "iraDeduction" | "form8815" | "scheduleA" | "form8582MagiAdjustments">,
  math: Pick<LineMath, "line">,
): number {
  return sumSafeCents([
    preForm8815SavingsBondAddBackCents(input, math),
    reconciledAdoptionExclusionCents(input, math),
    reconciledPossessionExclusionCents(input, math),
  ]);
}

export function studentLoanExclusionAddBackCents(
  input: Pick<TaxReturnInput, "iraDeduction" | "form8815" | "form8582MagiAdjustments">,
  f8815AppliedExclusionCents: number,
  math: Pick<LineMath, "line">,
): number {
  const savingsBondCents = hasForm8815SavingsBondActivity(input, math)
    ? f8815AppliedExclusionCents
    : reconciledManualSavingsBondExclusionCents(input, math);
  return sumSafeCents([savingsBondCents, reconciledAdoptionExclusionCents(input, math)]);
}
