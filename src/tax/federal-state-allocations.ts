import { type LineMath, makeLineMath } from "./core/line-math.js";
import { allocateProportionally, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateForm6251Line7Tax, type Form6251Result } from "./form-6251.js";

export function allocateNetMiscRentsCents(
  rawPrimaryRentsCents: number,
  rawSpouseRentsCents: number,
  scheduleEOrdinaryIncomeCents: number,
  miscRoyaltiesCents: number,
  math: LineMath,
): { primaryNetMiscRentsCents: number; spouseNetMiscRentsCents: number } {
  const netScheduleERents = Math.max(0, sumSafeCents([scheduleEOrdinaryIncomeCents, -miscRoyaltiesCents]));
  const totalRawRents = sumSafeCents([rawPrimaryRentsCents, rawSpouseRentsCents]);
  const [primaryNetMiscRentsCents = 0, spouseNetMiscRentsCents = 0] = allocateProportionally(
    Math.min(totalRawRents, netScheduleERents),
    [rawPrimaryRentsCents, rawSpouseRentsCents],
    math.roundRational,
  );
  return { primaryNetMiscRentsCents, spouseNetMiscRentsCents };
}

export function allocateSocialSecurityTaxableCents(
  primarySsGrossCents: number,
  spouseSsGrossCents: number,
  socialSecurityTaxableCents: number,
  math: LineMath,
): { primarySocialSecurityTaxableCents: number; spouseSocialSecurityTaxableCents: number } {
  const [primarySocialSecurityTaxableCents = 0, spouseSocialSecurityTaxableCents = 0] = allocateProportionally(
    socialSecurityTaxableCents,
    [primarySsGrossCents, spouseSsGrossCents],
    math.roundRational,
  );
  return { primarySocialSecurityTaxableCents, spouseSocialSecurityTaxableCents };
}

export function spouseOwnerShareCents(owner: "primary" | "spouse" | "joint" | undefined, cents: number, math: LineMath): number {
  return owner === "spouse" ? cents : owner === "joint" ? math.applyRationalRate(cents, 1n, 2n) : 0;
}

export function splitJointCapitalCents(
  primaryOwnedCents: number,
  spouseOwnedCents: number,
  jointRawCents: number,
  math: LineMath,
): { rawPrimaryCapitalCents: number; rawSpouseCapitalCents: number } {
  const jointPrimaryCents = math.applyRationalRate(jointRawCents, 1n, 2n);
  const rawPrimaryCapitalCents = sumSafeCents([primaryOwnedCents, jointPrimaryCents]);
  const rawSpouseCapitalCents = sumSafeCents([spouseOwnedCents, sumSafeCents([jointRawCents, -jointPrimaryCents])]);
  return { rawPrimaryCapitalCents, rawSpouseCapitalCents };
}

export function allocateCapitalGainLossCents(
  rawPrimaryCapitalCents: number,
  rawSpouseCapitalCents: number,
  combinedCapitalCents: number,
  allowableCapitalCents: number,
  math: LineMath,
): { primaryCapitalGainLossCents: number; spouseCapitalGainLossCents: number } {
  if (combinedCapitalCents === 0) {
    return { primaryCapitalGainLossCents: rawPrimaryCapitalCents, spouseCapitalGainLossCents: rawSpouseCapitalCents };
  }
  if (combinedCapitalCents < 0 && allowableCapitalCents > combinedCapitalCents) {
    const disallowedLossCents = sumSafeCents([allowableCapitalCents, -combinedCapitalCents]);
    if (rawPrimaryCapitalCents >= 0 && rawSpouseCapitalCents < 0) {
      return {
        primaryCapitalGainLossCents: rawPrimaryCapitalCents,
        spouseCapitalGainLossCents: sumSafeCents([rawSpouseCapitalCents, disallowedLossCents]),
      };
    }
    if (rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents >= 0) {
      return {
        primaryCapitalGainLossCents: sumSafeCents([rawPrimaryCapitalCents, disallowedLossCents]),
        spouseCapitalGainLossCents: rawSpouseCapitalCents,
      };
    }
    if (rawPrimaryCapitalCents < 0) {
      const bothLossesCents = sumSafeCents([-rawPrimaryCapitalCents, -rawSpouseCapitalCents]);
      const primaryLossShareCents = math.roundRational(
        BigInt(disallowedLossCents) * BigInt(-rawPrimaryCapitalCents),
        BigInt(bothLossesCents),
      );
      const primaryCapitalGainLossCents = sumSafeCents([rawPrimaryCapitalCents, primaryLossShareCents]);
      return {
        primaryCapitalGainLossCents,
        spouseCapitalGainLossCents: sumSafeCents([allowableCapitalCents, -primaryCapitalGainLossCents]),
      };
    }
  }
  const scaledCapitalShareCents = (rawCents: number): number => {
    const numerator = BigInt(allowableCapitalCents) * BigInt(rawCents);
    return math.roundRational(combinedCapitalCents < 0 ? -numerator : numerator, BigInt(Math.abs(combinedCapitalCents)));
  };
  const attributedCapitalCents = sumSafeCents([rawPrimaryCapitalCents, rawSpouseCapitalCents]);
  const primaryCapitalGainLossCents = scaledCapitalShareCents(rawPrimaryCapitalCents);
  const spouseCapitalGainLossCents = sumSafeCents([scaledCapitalShareCents(attributedCapitalCents), -primaryCapitalGainLossCents]);
  return { primaryCapitalGainLossCents, spouseCapitalGainLossCents };
}

export function allocateStudentLoanInterestCents(
  studentLoanDeductionCents: number,
  primaryStudentLoanWeightCents: number,
  spouseStudentLoanWeightCents: number,
  includesSpouseWages: boolean,
  math: LineMath,
): { primaryStudentLoanInterestDeductionCents: number; spouseStudentLoanInterestDeductionCents: number } {
  const totalStudentLoanWeightCents = sumSafeCents([primaryStudentLoanWeightCents, spouseStudentLoanWeightCents]);
  const primaryStudentLoanInterestDeductionCents =
    studentLoanDeductionCents <= 0
      ? 0
      : totalStudentLoanWeightCents > 0
        ? math.roundRational(BigInt(studentLoanDeductionCents) * BigInt(primaryStudentLoanWeightCents), BigInt(totalStudentLoanWeightCents))
        : studentLoanDeductionCents;
  const spouseStudentLoanInterestDeductionCents = includesSpouseWages
    ? sumSafeCents([studentLoanDeductionCents, -primaryStudentLoanInterestDeductionCents])
    : 0;
  return { primaryStudentLoanInterestDeductionCents, spouseStudentLoanInterestDeductionCents };
}

export function calculateAdjustedTmtCents(input: TaxReturnInput, form: Form6251Result, taxableIncomeCents: number, amti: number): number {
  const { taxYear, filingStatus, qualifyingSurvivingSpouse, roundingMode } = input;
  const math = makeLineMath(roundingMode);
  const { federal } = taxParamsFor(taxYear, filingStatus, qualifyingSurvivingSpouse);
  const { exemptionCents, phaseoutThresholdCents } = federal.amt;
  const reduction = math.applyRate(Math.max(0, sumSafeCents([amti, -phaseoutThresholdCents])), federal.amtPhaseoutRate);
  const exemption = Math.max(0, sumSafeCents([exemptionCents, -reduction]));
  const tax = calculateForm6251Line7Tax(
    {
      amtTaxableExcessCents: Math.max(0, sumSafeCents([amti, -exemption])),
      taxableIncomeCents,
      netCapitalGainCents: form.netCapitalGainCents ?? 0,
      unrecapturedSection1250GainCents: form.unrecapturedSection1250GainCents,
      rate28GainCents: form.rate28GainCents,
      form2555StackingCents: form.form2555StackingCents,
    },
    federal,
    roundingMode,
    math,
  ).line7Cents;
  return Math.max(0, sumSafeCents([tax, -(form.amtForeignTaxCreditCents ?? 0)]));
}
