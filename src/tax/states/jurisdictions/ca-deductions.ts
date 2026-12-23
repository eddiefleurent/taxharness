import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isMfsMandatoryItemized, resolveStateDeduction } from "../mfs-deduction.js";
import type { StateFederalContext } from "../types.js";

export function californiaDeduction(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  standard: number,
  threshold: number,
) {
  const a = input.scheduleA;
  const forced = isMfsMandatoryItemized(input);
  if (!forced && !a)
    return { deductionCents: standard, itemized: false, medicalCents: 0, propertyTaxesCents: 0, otherTaxesCents: 0, reductionCents: 0 };
  const { line, applyRationalRate: rate } = math;
  const agi = Math.max(0, line(federal.agiCents));
  const medical = Math.max(0, sumSafeCents([line(a?.medicalExpensesCents ?? 0), -rate(agi, 3n, 40n)]));
  const charity = Math.min(rate(agi, 1n, 2n), sumSafeCents([line(a?.charitableCashCents ?? 0), line(a?.charitableNonCashCents ?? 0)]));
  const debt = sumSafeCents([
    line(a?.mortgagePreDec2017AverageBalanceCents ?? a?.mortgageAverageBalanceCents ?? 0),
    line(a?.mortgagePostDec2017AverageBalanceCents ?? 0),
  ]);
  const limit = d(input.filingStatus === "mfs" ? 500_000 : 1_000_000);
  const interest = line(a?.mortgageInterestCents ?? 0);
  const mortgage = debt > limit ? rate(interest, BigInt(limit), BigInt(debt)) : interest;
  const subject = sumSafeCents([
    line(a?.realEstateTaxesCents ?? 0),
    line(a?.personalPropertyTaxesCents ?? 0),
    mortgage,
    charity,
    line(a?.otherTaxesCents ?? 0),
    line(a?.otherItemizedCents ?? 0),
  ]);
  const reduction = Math.min(rate(subject, 4n, 5n), rate(Math.max(0, sumSafeCents([agi, -threshold])), 6n, 100n));
  const gambling = Math.min(line(a?.gamblingLossesCents ?? 0), line(federal.gamblingWinningsCents ?? input.gamblingWinningsCents ?? 0));
  const total = sumSafeCents([subject, -reduction, medical, federal.investmentInterestCents ?? 0, gambling]);
  const { deductionCents, usedItemized: itemized } = resolveStateDeduction(input, standard, total);
  const propertyTaxesCents = sumSafeCents([line(a?.realEstateTaxesCents ?? 0), line(a?.personalPropertyTaxesCents ?? 0)]);
  const otherTaxesCents = line(a?.otherTaxesCents ?? 0);
  return { deductionCents, itemized, medicalCents: medical, propertyTaxesCents, otherTaxesCents, reductionCents: reduction };
}

export function caTableMidpointCents(taxableIncomeCents: number): number {
  if (taxableIncomeCents <= 0) return 0;
  if (taxableIncomeCents > d(100_000)) return taxableIncomeCents;
  if (taxableIncomeCents < d(51)) return 2_500;
  if (taxableIncomeCents >= d(99_951)) return d(99_975);
  const offsetCents = taxableIncomeCents - d(51);
  return sumSafeCents([d(51), offsetCents - (offsetCents % d(100)), 4_900]);
}
