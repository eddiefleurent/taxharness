import { d } from "../../core/index.js";
import { makeLineMath } from "../../core/line-math.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import { taxParamsFor } from "../../core/params.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { summarizeNecAndMisc } from "../../core/self-employment.js";
import type { CaliforniaYear } from "./ca-parameters.js";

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
  const phaseoutStartCents = d(year.yctcPhaseoutStart ?? 25_000);
  const incomeForPhaseoutCents = Math.max(0, rawEarnedIncomeCents);
  if (incomeForPhaseoutCents <= phaseoutStartCents) return maxCreditCents;
  if (year.calEitcOfficialTable) {
    const excess = BigInt(incomeForPhaseoutCents - phaseoutStartCents) / 100n;
    const credit = sumSafeCents([maxCreditCents, -Number((excess * 2171n) / 100n)]);
    return credit <= 0 ? 0 : Math.max(100, roundToWholeDollarsCents(credit));
  }
  if (incomeForPhaseoutCents >= maxIncomeCents) return 0;
  return applyRationalRate(maxCreditCents, BigInt(maxIncomeCents - incomeForPhaseoutCents), BigInt(maxIncomeCents - phaseoutStartCents));
}
