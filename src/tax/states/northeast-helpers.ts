import { steppedPhaseoutCents } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { isJointSpouseReturn } from "./brackets.js";
import { stateTreasuryDividendSummary } from "./treasury-dividends.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

export { dependentCount, exemptionCount, filerCount } from "./brackets.js";

export function jointSpouseAgiPortionsCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  totalCents: number,
  spouseSubtractionCents: number,
): { primaryCents: number; spouseCents: number } | null {
  if (!isJointSpouseReturn(input)) return null;
  const spouseCents = sumSafeCents([
    ...input.w2s.filter((w2) => w2.owner === "spouse").map((w2) => w2.box1WagesCents),
    federal.spouseSeProfitCents ?? 0,
    -(federal.spouseDeductibleHalfSeTaxCents ?? 0),
    -(federal.spouseSeRetirementDeductionCents ?? 0),
    -(federal.spouseSeHealthInsuranceDeductionCents ?? 0),
    federal.spouseTaxableNonIraPensionCents ?? 0,
    federal.spouseTaxableIraDistributionCents ?? 0,
    federal.spouseCapitalGainLossCents ?? 0,
    federal.spouseSocialSecurityTaxableCents ?? 0,
    -(federal.spouseEducatorDeductionCents ?? 0),
    -(federal.spouseStudentLoanInterestDeductionCents ?? 0),
    -(federal.spouseHsaDeductionCents ?? 0),
    -(federal.spouseIraDeductionCents ?? 0),
    -spouseSubtractionCents,
  ]);
  const clampedSpouseCents = Math.max(0, Math.min(Math.max(0, totalCents), spouseCents));
  return { primaryCents: sumSafeCents([totalCents, -clampedSpouseCents]), spouseCents: clampedSpouseCents };
}

export function treasuryInterestCents(
  federal: StateFederalContext,
  math: LineMath,
  input?: Pick<TaxReturnInput, "form1099Divs">,
  state?: FilingStateCode,
): number {
  const dividendCents =
    input && state
      ? stateTreasuryDividendSummary(input, state, federal.usTreasuryDividendCents).deductibleDividendCents
      : federal.usTreasuryDividendCents;
  return math.line(sumSafeCents([federal.usTreasuryInterestCents, dividendCents]));
}

function ceilDiv(numerator: number, denominator: number): number {
  if (numerator <= 0) return 0;
  return Number((BigInt(numerator) + BigInt(denominator) - 1n) / BigInt(denominator));
}

export function stateAgiCents(
  federal: StateFederalContext,
  math: LineMath,
  input?: Pick<TaxReturnInput, "form1099Divs">,
  state?: FilingStateCode,
): number {
  return Math.max(0, sumSafeCents([federal.agiCents, -treasuryInterestCents(federal, math, input, state)]));
}

export function steppedCents(amountCents: number, startCents: number, widthCents: number, stepCents: number, maxCents: number): number {
  if (amountCents <= startCents || widthCents <= 0) return 0;
  return Math.min(maxCents, ceilDiv(amountCents - startCents, widthCents) * stepCents);
}

export function decliningExemptionCents(agiCents: number, maxCents: number, startCents: number, stepCents: number): number {
  return steppedPhaseoutCents({ maxCents, floorCents: 0, incomeCents: agiCents, startCents, stepCents, dropPerStepCents: stepCents });
}

export function percentCreditCents(
  taxCents: number,
  agiCents: number,
  ceilings: readonly (readonly [number, number])[],
  math: LineMath,
): number {
  if (taxCents <= 0) return 0;
  let percent = 0;
  for (const [upToDollars, rate] of ceilings) {
    if (agiCents <= upToDollars * 100) {
      percent = rate;
      break;
    }
  }
  if (percent <= 0) return 0;
  return Math.min(taxCents, math.applyRationalRate(taxCents, BigInt(percent), 100n));
}

export function phaseOutAmountCents(
  amountCents: number,
  agiCents: number,
  startCents: number,
  incrementCents: number,
  math: LineMath,
): number {
  if (amountCents <= 0 || agiCents <= startCents) return Math.max(0, amountCents);
  const remainingFifths = steppedPhaseoutCents({
    maxCents: 5,
    floorCents: 0,
    incomeCents: agiCents,
    startCents,
    stepCents: incrementCents,
    dropPerStepCents: 1,
  });
  if (remainingFifths === 0) return 0;
  return math.applyRationalRate(amountCents, BigInt(remainingFifths), 5n);
}
