import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { roundRationalHalfUpToCents, sumSafeCents } from "../../core/money.js";
import { taxParamsFor } from "../../core/params.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import type { StateFederalScheduleAContext } from "../../core/state-types.js";
import { filerCount, isQss, primaryOnlyFederalMortgageInterestCents, resolveStateScheduleAComponents } from "../brackets.js";
import { cappedCharitableDeductionCents, pre2018MortgageInterestDetail } from "../itemized-deductions.js";
import type { StateFederalContext } from "../types.js";
import { wiDisasterLossCents } from "./wi-conformity.js";

const OVERALL_LIMIT_START_2026: Record<FilingStatus, number> = { single: d(340_600), hoh: d(374_650), mfj: d(408_750), mfs: d(204_375) };

function interestAndGiftsUnder2022CodeCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  components: StateFederalScheduleAContext,
  agiCents: number,
  math: LineMath,
  includeBoatOrRv: boolean,
): { mortgageCents: number; charityCents: number } {
  const { line, applyRationalRate } = math;
  const params = taxParamsFor(input.taxYear, input.filingStatus, isQss(input));
  const gifts = cappedCharitableDeductionCents(input.scheduleA, agiCents, 0, params, math);
  const cashAt60PercentCents = Math.min(gifts.charitableCashCents, applyRationalRate(agiCents, 3n, 5n));
  const cashAbove50PercentCents = Math.max(0, sumSafeCents([cashAt60PercentCents, -applyRationalRate(agiCents, 1n, 2n)]));
  const allGiftsCents = sumSafeCents([gifts.charitableDeductibleCents, -cashAbove50PercentCents]);
  const homeOnly = { ...components, secondHomeBoatOrRvQualifiedInterestCents: 0, secondHomeBoatOrRvAverageBalanceCents: 0 };
  const interestOf = (parts: StateFederalScheduleAContext) =>
    Math.max(0, pre2018MortgageInterestDetail(input, parts, math, true).allowedCents);
  const mortgageCents = interestOf(includeBoatOrRv ? components : homeOnly);
  const sch = input.scheduleA;
  const subjectCents = sumSafeCents([
    Math.max(line(sch?.stateAndLocalTaxesCents ?? 0), line(sch?.stateAndLocalGeneralSalesTaxCents ?? 0)),
    line(sch?.realEstateTaxesCents ?? 0),
    line(sch?.personalPropertyTaxesCents ?? 0),
    components.otherTaxesCents,
    interestOf(components),
    allGiftsCents,
  ]);
  const excessCents = sumSafeCents([agiCents, -OVERALL_LIMIT_START_2026[input.filingStatus]]);
  if (excessCents <= 0 || subjectCents <= 0 || (federal.form6251?.amtCents ?? 0) > 0) return { mortgageCents, charityCents: allGiftsCents };
  const reductionCents = Math.min(applyRationalRate(subjectCents, 4n, 5n), applyRationalRate(excessCents, 3n, 100n));
  const keptTenThousandths = roundRationalHalfUpToCents(BigInt(subjectCents - reductionCents) * 10_000n, BigInt(subjectCents));
  const kept = (cents: number) => applyRationalRate(cents, BigInt(keptTenThousandths), 10_000n);
  return { mortgageCents: kept(mortgageCents), charityCents: kept(allGiftsCents) };
}

function wiItemizedCreditWithMortgageCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  wiStandardDeductionCents: number,
  includeBoatOrRv: boolean,
): number {
  const agiCents = Math.max(0, math.line(federal.agiCents));
  const disasterCents = wiDisasterLossCents(input, federal, agiCents, math);
  if (!input.scheduleA && disasterCents <= 0) return 0;
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  const medicalCents = components
    ? Math.max(0, sumSafeCents([components.grossMedicalCents, -math.applyRationalRate(agiCents, 3n, 40n)]))
    : 0;
  const { mortgageCents, charityCents } = components
    ? input.taxYear >= 2026
      ? interestAndGiftsUnder2022CodeCents(input, federal, components, agiCents, math, includeBoatOrRv)
      : {
          mortgageCents: includeBoatOrRv
            ? components.mortgageInterestCents
            : primaryOnlyFederalMortgageInterestCents(input, components, math),
          charityCents: Math.max(0, federal.charitableDeductionCents ?? components.charitableDeductibleCents),
        }
    : { mortgageCents: 0, charityCents: 0 };
  const eligibleCents = sumSafeCents([medicalCents, mortgageCents, charityCents, disasterCents]);
  const excessCents = Math.max(0, sumSafeCents([eligibleCents, -wiStandardDeductionCents]));
  return excessCents > 0 ? math.applyRationalRate(excessCents, 5n, 100n) : 0;
}

export function wiItemizedDeductionCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  wiStandardDeductionCents: number,
): number {
  return wiItemizedCreditWithMortgageCents(input, federal, math, wiStandardDeductionCents, false);
}

export function wiBoatOrRvChangesItemizedCredit(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  wiStandardDeductionCents: number,
): boolean {
  const components = resolveStateScheduleAComponents(input, Math.max(0, math.line(federal.agiCents)), math, federal);
  if (!components?.secondHomeBoatOrRvQualified || components.secondHomeBoatOrRvQualifiedInterestCents <= 0) return false;
  return (
    wiItemizedCreditWithMortgageCents(input, federal, math, wiStandardDeductionCents, true) !==
    wiItemizedCreditWithMortgageCents(input, federal, math, wiStandardDeductionCents, false)
  );
}

export interface WiRetirementOption {
  amountCents: number;
  creditsRestricted: boolean;
  maxCents: number;
  qualifiedCents: number;
}

export function wiRetirementSubtractionOptions(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): WiRetirementOption[] {
  const joint = filerCount(input) === 2;
  const primaryQualifiedCents = sumSafeCents([
    math.line(federal.primaryTaxableIraDistributionCents ?? 0),
    math.line(federal.primaryTaxableNonIraPensionCents ?? 0),
  ]);
  const spouseQualifiedCents = joint
    ? sumSafeCents([math.line(federal.spouseTaxableIraDistributionCents ?? 0), math.line(federal.spouseTaxableNonIraPensionCents ?? 0)])
    : 0;
  const options: WiRetirementOption[] = [{ amountCents: 0, creditsRestricted: false, maxCents: 0, qualifiedCents: 0 }];
  const fiveLimitCents = joint || input.filingStatus === "mfs" ? d(30_000) : d(15_000);
  if (federal.agiCents < fiveLimitCents) {
    const fiveQualifiedCents = sumSafeCents([
      isPrimaryAtLeastAge(input, 65) ? primaryQualifiedCents : 0,
      joint && isSpouseAtLeastAge(input, 65) ? spouseQualifiedCents : 0,
    ]);
    const fiveMaxCents = sumSafeCents([
      isPrimaryAtLeastAge(input, 65) ? d(5_000) : 0,
      joint && isSpouseAtLeastAge(input, 65) ? d(5_000) : 0,
    ]);
    const fiveCents = sumSafeCents([
      isPrimaryAtLeastAge(input, 65) ? Math.min(primaryQualifiedCents, d(5_000)) : 0,
      joint && isSpouseAtLeastAge(input, 65) ? Math.min(spouseQualifiedCents, d(5_000)) : 0,
    ]);
    if (fiveCents > 0)
      options.push({ amountCents: fiveCents, creditsRestricted: false, maxCents: fiveMaxCents, qualifiedCents: fiveQualifiedCents });
  }
  if (input.taxYear >= 2025) {
    const primary67 = isPrimaryAtLeastAge(input, 67);
    const spouse67 = joint && isSpouseAtLeastAge(input, 67);
    const act15QualifiedCents = sumSafeCents([primary67 ? primaryQualifiedCents : 0, spouse67 ? spouseQualifiedCents : 0]);
    const act15MaxCents = sumSafeCents([primary67 ? d(24_000) : 0, spouse67 ? d(24_000) : 0]);
    const twentyFourCents = sumSafeCents([
      primary67 ? Math.min(primaryQualifiedCents, d(24_000)) : 0,
      spouse67 ? Math.min(spouseQualifiedCents, d(24_000)) : 0,
    ]);
    if (twentyFourCents > 0)
      options.push({ amountCents: twentyFourCents, creditsRestricted: true, maxCents: act15MaxCents, qualifiedCents: act15QualifiedCents });
  }
  return options;
}
