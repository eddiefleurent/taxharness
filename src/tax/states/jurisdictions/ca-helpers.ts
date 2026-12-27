import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import { makeLineMath } from "../../core/line-math.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import { taxParamsFor } from "../../core/params.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { summarizeNecAndMisc } from "../../core/self-employment.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { calEitcFromBookletTableCents } from "./ca-caleitc-table.js";
import { CA_EITC_RATES, type CaliforniaYear } from "./ca-parameters.js";

export function calculateCalEitcCents(
  earnedIncomeCents: number,
  agiCents: number,
  dependents: number,
  year: CaliforniaYear,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): number {
  const maxIncomeCents = d(year.calEitcMaxIncome);
  if (earnedIncomeCents <= 0 || earnedIncomeCents > maxIncomeCents || agiCents > maxIncomeCents) return 0;
  const idx: 0 | 1 | 2 | 3 = dependents <= 0 ? 0 : dependents === 1 ? 1 : dependents === 2 ? 2 : 3;
  const { calEitc } = year;
  if ("earnedIncomeAmounts" in calEitc) return calEitcFromBookletTableCents(earnedIncomeCents, agiCents, idx, calEitc, maxIncomeCents);
  const maxCreditCents = d(calEitc.maxCredits[idx]);
  const phaseoutStartCents = d(calEitc.phaseoutStarts[idx]);
  const incomeForPhaseoutCents = Math.max(earnedIncomeCents, agiCents);
  const rate = CA_EITC_RATES[idx];
  const phaseInCreditCents = Math.min(maxCreditCents, applyRationalRate(earnedIncomeCents, rate, 1_000_000n));
  if (incomeForPhaseoutCents <= phaseoutStartCents) {
    return phaseInCreditCents;
  }
  const plateauCents = d(idx === 0 ? calEitc.kinkCredits[0] : calEitc.kinkCredits[1]);
  const kinkOffsetCents = Number((BigInt(maxCreditCents - plateauCents) * 1_000_000n) / rate);
  const kinkCents = phaseoutStartCents + kinkOffsetCents;
  if (incomeForPhaseoutCents <= kinkCents) {
    const reductionCents = applyRationalRate(incomeForPhaseoutCents - phaseoutStartCents, rate, 1_000_000n);
    const stage1ReducedCents = Math.max(plateauCents, sumSafeCents([maxCreditCents, -reductionCents]));
    return Math.min(phaseInCreditCents, stage1ReducedCents);
  }
  const remainingCents = maxIncomeCents - incomeForPhaseoutCents;
  const spanCents = maxIncomeCents - kinkCents;
  const stage2ReducedCents = spanCents <= 0 ? 0 : Math.max(0, applyRationalRate(plateauCents, BigInt(remainingCents), BigInt(spanCents)));
  return Math.min(phaseInCreditCents, stage2ReducedCents);
}

export function caScheduleCNetProfitCents(input: TaxReturnInput): number {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  return summarizeNecAndMisc(input, params, makeLineMath(input.roundingMode)).scheduleCNetProfitCents;
}

export function caCdccMultiplierPercent(federalAgiCents: number): bigint {
  if (federalAgiCents <= d(40_000)) return 50n;
  if (federalAgiCents <= d(70_000)) return 43n;
  if (federalAgiCents <= d(100_000)) return 34n;
  return 0n;
}

export function calculateCaYctcCents(
  calEitcCents: number,
  rawEarnedIncomeCents: number,
  wagesCents: number,
  netLossCents: number,
  agiCents: number,
  childrenUnder6Count: number,
  year: CaliforniaYear,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): number {
  const maxIncomeCents = d(year.calEitcMaxIncome);
  const totalNetLossCents = Math.max(0, netLossCents);
  const zeroEarnedEligible =
    rawEarnedIncomeCents <= 0 &&
    agiCents <= maxIncomeCents &&
    wagesCents <= d(year.yctcMaxNetLoss) &&
    totalNetLossCents <= d(year.yctcMaxNetLoss);
  if ((calEitcCents <= 0 && !zeroEarnedEligible) || childrenUnder6Count <= 0) return 0;
  const maxCreditCents = d(year.yctcMaxCredit);
  const phaseoutStartCents = d(year.yctcPhaseoutStart);
  const incomeForPhaseoutCents = Math.max(0, rawEarnedIncomeCents);
  if (incomeForPhaseoutCents <= phaseoutStartCents) return maxCreditCents;
  if (year.yctcReductionCentsPer100Dollars !== undefined) {
    const excessDollars = BigInt(incomeForPhaseoutCents - phaseoutStartCents) / 100n;
    const credit = sumSafeCents([maxCreditCents, -Number((excessDollars * year.yctcReductionCentsPer100Dollars) / 100n)]);
    return credit <= 0 ? 0 : Math.max(100, roundToWholeDollarsCents(credit));
  }
  if (incomeForPhaseoutCents >= maxIncomeCents) return 0;
  return applyRationalRate(maxCreditCents, BigInt(maxIncomeCents - incomeForPhaseoutCents), BigInt(maxIncomeCents - phaseoutStartCents));
}

export function caCalEitcYctc2026Warnings(taxYear: TaxYear, calEitcCents: number, yctcCents: number): EngineWarning[] {
  return provisional2026WarningsIf(taxYear, calEitcCents > 0 || yctcCents > 0, "CA_CALEITC_YCTC_2026_ESTIMATE");
}

export function ca540NrWarnings(
  taxYear: TaxYear,
  residency: string,
  earlyWithdrawalTaxCents: number,
  apportionedCalEitcCents: number,
  apportionedYctcCents: number,
): EngineWarning[] {
  return [
    ...(residency === "part_year" && earlyWithdrawalTaxCents > 0
      ? [
          {
            code: "CA_540NR_EARLY_DISTRIBUTION_SOURCING" as const,
            message:
              "Form 540NR early-distribution tax is prorated; confirm the distribution was California-source during your part-year residency before filing.",
          },
        ]
      : []),
    ...caCalEitcYctc2026Warnings(taxYear, apportionedCalEitcCents, apportionedYctcCents),
  ];
}
