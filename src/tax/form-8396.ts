import type { LineMath } from "./core/line-math.js";
import { formatUsd, rateToRational, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Form8396Input } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";

const FORM_8396_FULL_CAP_CENTS = 200_000;

interface Form8396CurrentYearResult {
  mortgageInterestPaidCents: number;
  certificateCreditRatePercent: number;
  rawCurrentYearCreditCents: number;
  highRateCapApplied: boolean;
  highRateCapCents: number;
  currentYearCreditCents: number;
  scheduleAMortgageInterestReductionCents: number;
}

export interface Form8396Result extends Form8396CurrentYearResult {
  carryforwardFromThreeYearsAgoCents: number;
  carryforwardFromTwoYearsAgoCents: number;
  carryforwardFromOneYearAgoCents: number;
  carryforwardInCents: number;
  tentativeCreditCents: number;
  taxLimitCents: number;
  creditCents: number;
  expiredCarryforwardCents: number;
  carryforwardOutFromTwoYearsAgoCents: number;
  carryforwardOutFromOneYearAgoCents: number;
  carryforwardOutFromCurrentYearCents: number;
  carryforwardOutCents: number;
}

interface Form8396Evaluation {
  result: Form8396Result;
  warnings: EngineWarning[];
}

export function calculateForm8396CurrentYear(
  input: Form8396Input | undefined,
  params: ReturnTaxParams,
  math: LineMath,
): Form8396CurrentYearResult | undefined {
  if (!input) return undefined;
  const { line, applyRationalRate } = math;
  const mortgageInterestPaidCents = line(input.mortgageInterestPaidCents);
  const certificateCreditRatePercent = input.certificateCreditRatePercent;
  const { num, den } = rateToRational(certificateCreditRatePercent);
  const rawCurrentYearCreditCents =
    mortgageInterestPaidCents > 0 && certificateCreditRatePercent > 0 ? applyRationalRate(mortgageInterestPaidCents, num, den * 100n) : 0;
  const highRateCapApplied = certificateCreditRatePercent > 20;
  let highRateCapCents = params.federal.form8396HighRateCapCents;
  if (input.ownershipSharePercent !== undefined) {
    const share = rateToRational(input.ownershipSharePercent);
    highRateCapCents = applyRationalRate(FORM_8396_FULL_CAP_CENTS, share.num, share.den * 100n);
  }
  const currentYearCreditCents = highRateCapApplied ? Math.min(rawCurrentYearCreditCents, highRateCapCents) : rawCurrentYearCreditCents;
  return {
    mortgageInterestPaidCents,
    certificateCreditRatePercent,
    rawCurrentYearCreditCents,
    highRateCapApplied,
    highRateCapCents,
    currentYearCreditCents,
    scheduleAMortgageInterestReductionCents: currentYearCreditCents,
  };
}

export function finalizeForm8396Credit(
  input: Form8396Input | undefined,
  currentYear: Form8396CurrentYearResult | undefined,
  taxLimitCents: number,
  math: LineMath,
): Form8396Evaluation | undefined {
  if (!input || !currentYear) return undefined;
  const { line } = math;
  const carryforwardFromThreeYearsAgoCents = line(input.carryforwardFromThreeYearsAgoCents);
  const carryforwardFromTwoYearsAgoCents = line(input.carryforwardFromTwoYearsAgoCents);
  const carryforwardFromOneYearAgoCents = line(input.carryforwardFromOneYearAgoCents);
  const carryforwardInCents = sumSafeCents([
    carryforwardFromThreeYearsAgoCents,
    carryforwardFromTwoYearsAgoCents,
    carryforwardFromOneYearAgoCents,
  ]);
  const tentativeCreditCents = sumSafeCents([currentYear.currentYearCreditCents, carryforwardInCents]);
  const limitCents = Math.max(0, taxLimitCents);
  const creditCents = Math.min(tentativeCreditCents, limitCents);

  const usedFromCurrentYearCents = Math.min(creditCents, currentYear.currentYearCreditCents);
  const remainingAfterCurrentYearCents = sumSafeCents([creditCents, -usedFromCurrentYearCents]);
  const carryforwardOutFromCurrentYearCents = sumSafeCents([currentYear.currentYearCreditCents, -usedFromCurrentYearCents]);

  const usedFromThreeYearsAgoCents = Math.min(remainingAfterCurrentYearCents, carryforwardFromThreeYearsAgoCents);
  const remainingAfterThreeYearsAgoCents = sumSafeCents([remainingAfterCurrentYearCents, -usedFromThreeYearsAgoCents]);
  const expiredCarryforwardCents = sumSafeCents([carryforwardFromThreeYearsAgoCents, -usedFromThreeYearsAgoCents]);

  const usedFromTwoYearsAgoCents = Math.min(remainingAfterThreeYearsAgoCents, carryforwardFromTwoYearsAgoCents);
  const remainingAfterTwoYearsAgoCents = sumSafeCents([remainingAfterThreeYearsAgoCents, -usedFromTwoYearsAgoCents]);
  const carryforwardOutFromTwoYearsAgoCents = sumSafeCents([carryforwardFromTwoYearsAgoCents, -usedFromTwoYearsAgoCents]);

  const usedFromOneYearAgoCents = Math.min(remainingAfterTwoYearsAgoCents, carryforwardFromOneYearAgoCents);
  const carryforwardOutFromOneYearAgoCents = sumSafeCents([carryforwardFromOneYearAgoCents, -usedFromOneYearAgoCents]);

  const carryforwardOutCents = sumSafeCents([
    carryforwardOutFromTwoYearsAgoCents,
    carryforwardOutFromOneYearAgoCents,
    carryforwardOutFromCurrentYearCents,
  ]);

  const warnings: EngineWarning[] = [];
  if (carryforwardOutCents > 0) {
    warnings.push({
      code: "FORM_8396_CREDIT_CARRYFORWARD",
      message: `Carry forward ${formatUsd(carryforwardOutCents)} of unused Form 8396 mortgage interest credit (up to 3 years under IRC section 25(e)(1)(B)).`,
    });
  }
  if (expiredCarryforwardCents > 0) {
    warnings.push({
      code: "FORM_8396_CARRYFORWARD_EXPIRED",
      message: `${formatUsd(expiredCarryforwardCents)} of 3-year-old Form 8396 mortgage interest credit carryforward was not absorbed by tax liability and expires after this tax year.`,
    });
  }

  return {
    result: {
      ...currentYear,
      carryforwardFromThreeYearsAgoCents,
      carryforwardFromTwoYearsAgoCents,
      carryforwardFromOneYearAgoCents,
      carryforwardInCents,
      tentativeCreditCents,
      taxLimitCents: limitCents,
      creditCents,
      expiredCarryforwardCents,
      carryforwardOutFromTwoYearsAgoCents,
      carryforwardOutFromOneYearAgoCents,
      carryforwardOutFromCurrentYearCents,
      carryforwardOutCents,
    },
    warnings,
  };
}
