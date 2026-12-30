import { form8949AdjustmentCents } from "../../core/capital-adjustments.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import type { StateModule } from "../types.js";

export function vaStaEligible(isJoint: boolean, taxableIncomeCents: number, jointTaxCents: number, vagiCents: number): boolean {
  return isJoint && taxableIncomeCents > d(3_000) && jointTaxCents > 0 && vagiCents > 0;
}

export function hasUnownedVaInvestment(input: TaxReturnInput): boolean {
  return (
    input.capitalLots.some(
      (lot) => lot.owner === undefined && sumSafeCents([lot.proceedsCents, -lot.costBasisCents, form8949AdjustmentCents(lot)]) !== 0,
    ) ||
    input.form1099Ints.some((f) => f.owner === undefined && f.box1InterestCents !== 0) ||
    input.form1099Divs.some(
      (f) => f.owner === undefined && (f.box1aOrdinaryDividendsCents !== f.usTreasuryDividendCents || f.box2aCapitalGainDistCents !== 0),
    )
  );
}

const NO_STA = { staCents: 0, spouseVagiCents: 0 };

export function vaSpouseTaxAdjustment(
  input: TaxReturnInput,
  federal: Parameters<StateModule<"VA">["calculate"]>[1],
  isJoint: boolean,
  vagiCents: number,
  taxableIncomeCents: number,
  jointTaxCents: number,
  taxOn: (income: number) => number,
  math: Parameters<StateModule<"VA">["calculate"]>[2],
  ageDeductionCents: number,
  includeAgeBlindExemptions: boolean,
  apportionment?: { incomeRatio: Rational; exemptionRatio: Rational },
): { staCents: number; spouseVagiCents: number } {
  if (!vaStaEligible(isJoint, taxableIncomeCents, jointTaxCents, vagiCents)) return NO_STA;
  const scaleIncome = (amount: number) =>
    apportionment ? math.applyRationalRate(amount, apportionment.incomeRatio.num, apportionment.incomeRatio.den) : amount;
  const scaleExemption = (amount: number) =>
    apportionment ? math.applyRationalRate(amount, apportionment.exemptionRatio.num, apportionment.exemptionRatio.den) : amount;
  const pensionCents = (owner: "primary" | "spouse"): number =>
    sumSafeCents([
      owner === "primary" ? (federal.primaryTaxableIraDistributionCents ?? 0) : (federal.spouseTaxableIraDistributionCents ?? 0),
      owner === "primary" ? (federal.primaryTaxableNonIraPensionCents ?? 0) : (federal.spouseTaxableNonIraPensionCents ?? 0),
    ]);
  const ownedCents = (owner: "primary" | "spouse", pick: (form: TaxReturnInput["form1099Gs"][number]) => number): number =>
    sumSafeCents(input.form1099Gs.filter((f) => f.owner === owner).map((f) => math.line(pick(f))));
  const treasuryOwnedCents = (owner: "primary" | "spouse"): number =>
    sumSafeCents(input.form1099Divs.filter((f) => f.owner === owner).map((f) => math.line(f.usTreasuryDividendCents)));
  const jointNetInvestmentCents = sumSafeCents([
    ...input.form1099Ints.filter((f) => f.owner === "joint").map((f) => math.line(f.box1InterestCents)),
    ...input.form1099Divs.filter((f) => f.owner === "joint").map((f) => math.line(f.box1aOrdinaryDividendsCents)),
    ...input.form1099Divs.filter((f) => f.owner === "joint").map((f) => -math.line(f.usTreasuryDividendCents)),
  ]);
  const primaryJointInvestmentCents = math.applyRationalRate(jointNetInvestmentCents, 1n, 2n);
  const spouseJointInvestmentCents = sumSafeCents([jointNetInvestmentCents, -primaryJointInvestmentCents]);
  const primarySenior = Boolean(isPrimaryAtLeastAge(input, 65));
  const spouseSenior = Boolean(isSpouseAtLeastAge(input, 65));
  const seniorCount = Number(primarySenior) + Number(spouseSenior);
  const primaryAgeShareCents = primarySenior && seniorCount > 0 ? math.applyRationalRate(ageDeductionCents, 1n, BigInt(seniorCount)) : 0;
  const spouseAgeShareCents = spouseSenior ? sumSafeCents([ageDeductionCents, -primaryAgeShareCents]) : 0;
  const separateVagiCents = (owner: "primary" | "spouse"): number => {
    const primary = owner === "primary";
    const at = (primaryCents?: number, spouseCents?: number): number => (primary ? (primaryCents ?? 0) : (spouseCents ?? 0));
    const ssTaxableCents = at(federal.primarySocialSecurityTaxableCents, federal.spouseSocialSecurityTaxableCents);
    const unemploymentCents = ownedCents(owner, (f) => f.box1UnemploymentCents);
    const refundCents = ownedCents(owner, (f) => f.box2StateLocalRefundCents ?? 0);
    const grossCents = sumSafeCents([
      ...input.w2s.filter((w) => w.owner === owner).map((w) => math.line(w.box1WagesCents)),
      ...input.form1099Ints.filter((f) => f.owner === owner).map((f) => math.line(f.box1InterestCents)),
      ...input.form1099Divs.filter((f) => f.owner === owner).map((f) => math.line(f.box1aOrdinaryDividendsCents)),
      primary ? primaryJointInvestmentCents : spouseJointInvestmentCents,
      at(federal.primarySeProfitCents, federal.spouseSeProfitCents),
      pensionCents(owner),
      at(federal.primaryNetMiscRentsCents, federal.spouseNetMiscRentsCents),
      unemploymentCents,
      refundCents,
      at(federal.primaryHsaTaxableIncomeCents, federal.spouseHsaTaxableIncomeCents),
      at(federal.primaryCapitalGainLossCents, federal.spouseCapitalGainLossCents),
      ssTaxableCents,
    ]);
    const adjustmentsCents = sumSafeCents([
      at(federal.primaryDeductibleHalfSeTaxCents, federal.spouseDeductibleHalfSeTaxCents),
      at(federal.primarySeRetirementDeductionCents, federal.spouseSeRetirementDeductionCents),
      at(federal.primarySeHealthInsuranceDeductionCents, federal.spouseSeHealthInsuranceDeductionCents),
      at(federal.primaryEducatorDeductionCents, federal.spouseEducatorDeductionCents),
      at(federal.primaryIraDeductionCents, federal.spouseIraDeductionCents),
      at(federal.primaryHsaDeductionCents, federal.spouseHsaDeductionCents),
      at(federal.primaryStudentLoanInterestDeductionCents, federal.spouseStudentLoanInterestDeductionCents),
    ]);
    const subtractionsCents = sumSafeCents([ssTaxableCents, refundCents, unemploymentCents, treasuryOwnedCents(owner)]);
    const preAgeCents = sumSafeCents([grossCents, -adjustmentsCents, -subtractionsCents]);
    return sumSafeCents([scaleIncome(preAgeCents), -(primary ? primaryAgeShareCents : spouseAgeShareCents)]);
  };
  const primaryPreResidualCents = separateVagiCents("primary");
  const spousePreResidualCents = separateVagiCents("spouse");
  if (primaryPreResidualCents <= 0 || spousePreResidualCents <= 0) return NO_STA;
  const residualCents = sumSafeCents([vagiCents, -primaryPreResidualCents, -spousePreResidualCents]);
  const primaryVagiCents = sumSafeCents([primaryPreResidualCents, math.applyRationalRate(residualCents, 1n, 2n)]);
  const spouseVagiCents = sumSafeCents([vagiCents, -primaryVagiCents]);
  if (primaryVagiCents <= 0 || spouseVagiCents <= 0) return NO_STA;
  const ageBlindFactor = includeAgeBlindExemptions ? 1 : 0;
  const primaryExemptionCents = scaleExemption(
    sumSafeCents([d(930), d(ageBlindFactor * 800 * (Number(isPrimaryAtLeastAge(input, 65)) + Number(Boolean(input.primaryBlind))))]),
  );
  const spouseExemptionCents = scaleExemption(
    sumSafeCents([d(930), d(ageBlindFactor * 800 * (Number(isSpouseAtLeastAge(input, 65)) + Number(Boolean(input.spouseBlind))))]),
  );
  const primaryLine3Cents = sumSafeCents([primaryVagiCents, -primaryExemptionCents]);
  const spouseLine3Cents = sumSafeCents([spouseVagiCents, -spouseExemptionCents]);
  if (primaryLine3Cents <= 0 || spouseLine3Cents <= 0) return NO_STA;
  const smallerCents = Math.min(primaryLine3Cents, spouseLine3Cents);
  if (smallerCents > d(17_000) && taxableIncomeCents > d(34_000)) return { staCents: d(259), spouseVagiCents };
  const halfCents = math.applyRationalRate(taxableIncomeCents, 1n, 2n);
  const line7Cents = Math.min(smallerCents, halfCents);
  const line8Cents = Math.max(0, sumSafeCents([taxableIncomeCents, -line7Cents]));
  const combinedSeparateTaxCents = sumSafeCents([taxOn(line7Cents), taxOn(line8Cents)]);
  const staCents = Math.min(d(259), Math.max(0, sumSafeCents([jointTaxCents, -combinedSeparateTaxCents])));
  return { staCents, spouseVagiCents };
}
