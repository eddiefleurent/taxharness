import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { filerCount, primaryOnlyFederalMortgageInterestCents, resolveStateScheduleAComponents } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

function wiItemizedCreditWithMortgageCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  wiStandardDeductionCents: number,
  includeBoatOrRv: boolean,
): number {
  const disasterCents = math.line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const sch = input.scheduleA;
  if (!sch && disasterCents <= 0) return 0;
  const agiCents = Math.max(0, math.line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  const medicalCents = components
    ? Math.max(0, sumSafeCents([components.grossMedicalCents, -math.applyRationalRate(agiCents, 3n, 40n)]))
    : 0;
  const mortgageCents = components
    ? includeBoatOrRv
      ? components.mortgageInterestCents
      : primaryOnlyFederalMortgageInterestCents(input, components, math)
    : 0;
  const floorRate = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).federal
    .charitableAgiFloorRate;
  const charitableFloorCents = floorRate ? math.applyRate(agiCents, floorRate) : 0;
  const rawCashCents = components ? components.charitableCashCents : 0;
  const rawNonCashCents = components ? components.charitableNonCashCents : 0;
  const nonCashAfterFloorCents = Math.max(0, sumSafeCents([rawNonCashCents, -charitableFloorCents]));
  const floorAfterNonCashCents = Math.max(0, sumSafeCents([charitableFloorCents, -rawNonCashCents]));
  const cashAfterFloorCents = Math.max(0, sumSafeCents([rawCashCents, -floorAfterNonCashCents]));
  const cashDeductibleCents = Math.min(cashAfterFloorCents, math.applyRationalRate(agiCents, 3n, 5n));
  const nonCashDeductibleCents = Math.min(
    nonCashAfterFloorCents,
    math.applyRationalRate(agiCents, 3n, 10n),
    Math.max(0, sumSafeCents([math.applyRationalRate(agiCents, 1n, 2n), -cashDeductibleCents])),
  );
  const eligibleCents = sumSafeCents([medicalCents, mortgageCents, cashDeductibleCents, nonCashDeductibleCents, disasterCents]);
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
