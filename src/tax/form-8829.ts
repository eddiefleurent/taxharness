import type { Form8829Method, HomeOfficeInput } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { mulRateHalfUp, roundRationalHalfUpToCents, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";

export const FORM_8829_SIMPLIFIED_RATE_CENTS = 500;
export const FORM_8829_SIMPLIFIED_MAX_SQFT = 300;
export const FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS = FORM_8829_SIMPLIFIED_RATE_CENTS * FORM_8829_SIMPLIFIED_MAX_SQFT;

interface Form8829RegularDetail {
  totalHomeSquareFeet: number;
  businessPercent: number;
  businessPercentDisplay: number;
  line8TentativeProfitCents: number;
  line9DirectCasualtyCents: number;
  line9IndirectCasualtyCents: number;
  line10DirectMortgageCents: number;
  line10IndirectMortgageCents: number;
  line11DirectTaxesCents: number;
  line11IndirectTaxesCents: number;
  line12DirectSubtotalCents: number;
  line12IndirectSubtotalCents: number;
  line13IndirectBusinessCents: number;
  line14SubtotalCents: number;
  line15LimitAfterTier1Cents: number;
  line16DirectExcessMortgageCents: number;
  line16IndirectExcessMortgageCents: number;
  line17DirectExcessTaxesCents: number;
  line17IndirectExcessTaxesCents: number;
  line18DirectInsuranceCents: number;
  line18IndirectInsuranceCents: number;
  line19DirectRentCents: number;
  line19IndirectRentCents: number;
  line20DirectRepairsCents: number;
  line20IndirectRepairsCents: number;
  line21DirectUtilitiesCents: number;
  line21IndirectUtilitiesCents: number;
  line22DirectOtherCents: number;
  line22IndirectOtherCents: number;
  line23DirectOperatingSubtotalCents: number;
  line23IndirectOperatingSubtotalCents: number;
  line24IndirectOperatingBusinessCents: number;
  line25PriorOperatingCarryoverCents: number;
  line26TotalOperatingCents: number;
  line27AllowableOperatingCents: number;
  line28LimitForDepreciationCents: number;
  line29ExcessCasualtyCents: number;
  line30DepreciationCents: number;
  line31PriorDepreciationCarryoverCents: number;
  line32TotalDepreciationTierCents: number;
  line33AllowableDepreciationTierCents: number;
  line34TotalBeforeCasualtyReductionCents: number;
  line35CasualtyLossPortionCents: number;
  line36AllowableDeductionCents: number;
  line37HomeBasisOrFmvCents: number;
  line38LandValueCents: number;
  line39BuildingBasisCents: number;
  line40BusinessBuildingBasisCents: number;
  line41DepreciationPercent: number;
  line42DepreciationAllowableCents: number;
  line43OperatingCarryoverOutCents: number;
  line44DepreciationCarryoverOutCents: number;
}

export interface Form8829Result {
  method: Form8829Method;
  owner: "primary" | "spouse";
  squareFeet: number;
  cappedSquareFeet: number;
  ratePerSquareFootCents: number;
  tentativeDeductionCents: number;
  grossIncomeLimitCents: number;
  deductionCents: number;
  disallowedByIncomeLimitCents: number;
  operatingCarryoverOutCents?: number;
  depreciationCarryoverOutCents?: number;
  totalCarryoverOutCents?: number;
  regular?: Form8829RegularDetail;
}

function hasActualExpenses(input: HomeOfficeInput): boolean {
  return (
    (input.directCasualtyLossesCents ?? 0) > 0 ||
    (input.indirectCasualtyLossesCents ?? 0) > 0 ||
    (input.directMortgageInterestCents ?? 0) > 0 ||
    (input.indirectMortgageInterestCents ?? 0) > 0 ||
    (input.directRealEstateTaxesCents ?? 0) > 0 ||
    (input.indirectRealEstateTaxesCents ?? 0) > 0 ||
    (input.directExcessMortgageInterestCents ?? 0) > 0 ||
    (input.indirectExcessMortgageInterestCents ?? 0) > 0 ||
    (input.directExcessRealEstateTaxesCents ?? 0) > 0 ||
    (input.indirectExcessRealEstateTaxesCents ?? 0) > 0 ||
    (input.directInsuranceCents ?? 0) > 0 ||
    (input.indirectInsuranceCents ?? 0) > 0 ||
    (input.directRentCents ?? 0) > 0 ||
    (input.indirectRentCents ?? 0) > 0 ||
    (input.directRepairsCents ?? 0) > 0 ||
    (input.indirectRepairsCents ?? 0) > 0 ||
    (input.directUtilitiesCents ?? 0) > 0 ||
    (input.indirectUtilitiesCents ?? 0) > 0 ||
    (input.directOtherExpensesCents ?? 0) > 0 ||
    (input.indirectOtherExpensesCents ?? 0) > 0 ||
    (input.priorYearOperatingCarryoverCents ?? 0) > 0 ||
    (input.excessCasualtyLossesCents ?? 0) > 0 ||
    (input.priorYearDepreciationCarryoverCents ?? 0) > 0 ||
    (input.homeBasisOrFmvCents ?? 0) > 0 ||
    (input.depreciationAllowableCents ?? 0) > 0
  );
}

function resolveForm8829Method(input: HomeOfficeInput): Form8829Method {
  if (input.method) return input.method;
  return hasActualExpenses(input) ? "regular" : "simplified";
}

function calculateRegularForm8829(
  input: HomeOfficeInput,
  owner: "primary" | "spouse",
  grossIncomeLimitCents: number,
  { line, applyRate }: LineMath,
): Form8829Result {
  const area = Math.max(0, input.squareFeet);
  const totalHomeSquareFeet = Math.max(0, input.totalHomeSquareFeet ?? 0);
  const businessPercent = totalHomeSquareFeet > 0 ? Math.min(1, area / totalHomeSquareFeet) : 0;
  const businessPercentHundredths =
    totalHomeSquareFeet > 0
      ? roundRationalHalfUpToCents(BigInt(Math.min(area, totalHomeSquareFeet)) * 10_000n, BigInt(totalHomeSquareFeet))
      : 0;
  const businessPercentDisplay = businessPercentHundredths / 100;

  const line37HomeBasisOrFmvCents = line(input.homeBasisOrFmvCents ?? 0);
  const line38LandValueCents = line(input.landValueCents ?? 0);
  const line39BuildingBasisCents = Math.max(0, sumSafeCents([line37HomeBasisOrFmvCents, -line38LandValueCents]));
  const line40BusinessBuildingBasisCents = applyRate(line39BuildingBasisCents, businessPercent);
  const line41DepreciationPercent = input.depreciationPercent ?? 0;
  const line42DepreciationAllowableCents =
    input.depreciationAllowableCents !== undefined
      ? line(input.depreciationAllowableCents)
      : applyRate(line40BusinessBuildingBasisCents, line41DepreciationPercent / 100);

  const line9DirectCasualtyCents = line(input.directCasualtyLossesCents ?? 0);
  const line9IndirectCasualtyCents = line(input.indirectCasualtyLossesCents ?? 0);
  const line10DirectMortgageCents = line(input.directMortgageInterestCents ?? 0);
  const line10IndirectMortgageCents = line(input.indirectMortgageInterestCents ?? 0);
  const line11DirectTaxesCents = line(input.directRealEstateTaxesCents ?? 0);
  const line11IndirectTaxesCents = line(input.indirectRealEstateTaxesCents ?? 0);
  const line12DirectSubtotalCents = sumSafeCents([line9DirectCasualtyCents, line10DirectMortgageCents, line11DirectTaxesCents]);
  const line12IndirectSubtotalCents = sumSafeCents([line9IndirectCasualtyCents, line10IndirectMortgageCents, line11IndirectTaxesCents]);
  const line13IndirectBusinessCents = applyRate(line12IndirectSubtotalCents, businessPercent);
  const line14SubtotalCents = sumSafeCents([line12DirectSubtotalCents, line13IndirectBusinessCents]);
  const line15LimitAfterTier1Cents = Math.max(0, sumSafeCents([grossIncomeLimitCents, -line14SubtotalCents]));

  const line16DirectExcessMortgageCents = line(input.directExcessMortgageInterestCents ?? 0);
  const line16IndirectExcessMortgageCents = line(input.indirectExcessMortgageInterestCents ?? 0);
  const line17DirectExcessTaxesCents = line(input.directExcessRealEstateTaxesCents ?? 0);
  const line17IndirectExcessTaxesCents = line(input.indirectExcessRealEstateTaxesCents ?? 0);
  const line18DirectInsuranceCents = line(input.directInsuranceCents ?? 0);
  const line18IndirectInsuranceCents = line(input.indirectInsuranceCents ?? 0);
  const line19DirectRentCents = line(input.directRentCents ?? 0);
  const line19IndirectRentCents = line(input.indirectRentCents ?? 0);
  const line20DirectRepairsCents = line(input.directRepairsCents ?? 0);
  const line20IndirectRepairsCents = line(input.indirectRepairsCents ?? 0);
  const line21DirectUtilitiesCents = line(input.directUtilitiesCents ?? 0);
  const line21IndirectUtilitiesCents = line(input.indirectUtilitiesCents ?? 0);
  const line22DirectOtherCents = line(input.directOtherExpensesCents ?? 0);
  const line22IndirectOtherCents = line(input.indirectOtherExpensesCents ?? 0);
  const line23DirectOperatingSubtotalCents = sumSafeCents([
    line16DirectExcessMortgageCents,
    line17DirectExcessTaxesCents,
    line18DirectInsuranceCents,
    line19DirectRentCents,
    line20DirectRepairsCents,
    line21DirectUtilitiesCents,
    line22DirectOtherCents,
  ]);
  const line23IndirectOperatingSubtotalCents = sumSafeCents([
    line16IndirectExcessMortgageCents,
    line17IndirectExcessTaxesCents,
    line18IndirectInsuranceCents,
    line19IndirectRentCents,
    line20IndirectRepairsCents,
    line21IndirectUtilitiesCents,
    line22IndirectOtherCents,
  ]);
  const line24IndirectOperatingBusinessCents = applyRate(line23IndirectOperatingSubtotalCents, businessPercent);
  const line25PriorOperatingCarryoverCents = line(input.priorYearOperatingCarryoverCents ?? 0);
  const line26TotalOperatingCents = sumSafeCents([
    line23DirectOperatingSubtotalCents,
    line24IndirectOperatingBusinessCents,
    line25PriorOperatingCarryoverCents,
  ]);
  const line27AllowableOperatingCents = Math.min(line15LimitAfterTier1Cents, line26TotalOperatingCents);
  const line28LimitForDepreciationCents = sumSafeCents([line15LimitAfterTier1Cents, -line27AllowableOperatingCents]);

  const line29ExcessCasualtyCents = line(input.excessCasualtyLossesCents ?? 0);
  const line30DepreciationCents = line42DepreciationAllowableCents;
  const line31PriorDepreciationCarryoverCents = line(input.priorYearDepreciationCarryoverCents ?? 0);
  const line32TotalDepreciationTierCents = sumSafeCents([
    line29ExcessCasualtyCents,
    line30DepreciationCents,
    line31PriorDepreciationCarryoverCents,
  ]);
  const line33AllowableDepreciationTierCents = Math.min(line28LimitForDepreciationCents, line32TotalDepreciationTierCents);
  const line34TotalBeforeCasualtyReductionCents = sumSafeCents([
    line14SubtotalCents,
    line27AllowableOperatingCents,
    line33AllowableDepreciationTierCents,
  ]);
  const line35CasualtyLossPortionCents = Math.min(line34TotalBeforeCasualtyReductionCents, line(input.casualtyLossPortionCents ?? 0));
  const line36AllowableDeductionCents = sumSafeCents([line34TotalBeforeCasualtyReductionCents, -line35CasualtyLossPortionCents]);

  const line43OperatingCarryoverOutCents = Math.max(0, sumSafeCents([line26TotalOperatingCents, -line27AllowableOperatingCents]));
  const line44DepreciationCarryoverOutCents = Math.max(
    0,
    sumSafeCents([line32TotalDepreciationTierCents, -line33AllowableDepreciationTierCents]),
  );
  const totalCarryoverOutCents = sumSafeCents([line43OperatingCarryoverOutCents, line44DepreciationCarryoverOutCents]);
  const tentativeDeductionCents = Math.max(
    0,
    sumSafeCents([line14SubtotalCents, line26TotalOperatingCents, line32TotalDepreciationTierCents, -line35CasualtyLossPortionCents]),
  );

  return {
    method: "regular",
    owner,
    squareFeet: input.squareFeet,
    cappedSquareFeet: area,
    ratePerSquareFootCents: area > 0 ? mulRateHalfUp(line36AllowableDeductionCents, 1, area) : 0,
    tentativeDeductionCents,
    grossIncomeLimitCents,
    deductionCents: line36AllowableDeductionCents,
    disallowedByIncomeLimitCents: totalCarryoverOutCents,
    operatingCarryoverOutCents: line43OperatingCarryoverOutCents,
    depreciationCarryoverOutCents: line44DepreciationCarryoverOutCents,
    totalCarryoverOutCents,
    regular: {
      totalHomeSquareFeet,
      businessPercent,
      businessPercentDisplay,
      line8TentativeProfitCents: grossIncomeLimitCents,
      line9DirectCasualtyCents,
      line9IndirectCasualtyCents,
      line10DirectMortgageCents,
      line10IndirectMortgageCents,
      line11DirectTaxesCents,
      line11IndirectTaxesCents,
      line12DirectSubtotalCents,
      line12IndirectSubtotalCents,
      line13IndirectBusinessCents,
      line14SubtotalCents,
      line15LimitAfterTier1Cents,
      line16DirectExcessMortgageCents,
      line16IndirectExcessMortgageCents,
      line17DirectExcessTaxesCents,
      line17IndirectExcessTaxesCents,
      line18DirectInsuranceCents,
      line18IndirectInsuranceCents,
      line19DirectRentCents,
      line19IndirectRentCents,
      line20DirectRepairsCents,
      line20IndirectRepairsCents,
      line21DirectUtilitiesCents,
      line21IndirectUtilitiesCents,
      line22DirectOtherCents,
      line22IndirectOtherCents,
      line23DirectOperatingSubtotalCents,
      line23IndirectOperatingSubtotalCents,
      line24IndirectOperatingBusinessCents,
      line25PriorOperatingCarryoverCents,
      line26TotalOperatingCents,
      line27AllowableOperatingCents,
      line28LimitForDepreciationCents,
      line29ExcessCasualtyCents,
      line30DepreciationCents,
      line31PriorDepreciationCarryoverCents,
      line32TotalDepreciationTierCents,
      line33AllowableDepreciationTierCents,
      line34TotalBeforeCasualtyReductionCents,
      line35CasualtyLossPortionCents,
      line36AllowableDeductionCents,
      line37HomeBasisOrFmvCents,
      line38LandValueCents,
      line39BuildingBasisCents,
      line40BusinessBuildingBasisCents,
      line41DepreciationPercent,
      line42DepreciationAllowableCents,
      line43OperatingCarryoverOutCents,
      line44DepreciationCarryoverOutCents,
    },
  };
}

export function calculateSimplifiedForm8829(
  input: HomeOfficeInput | undefined,
  defaultOwner: "primary" | "spouse",
  primaryTentativeProfitCents: number,
  spouseTentativeProfitCents: number,
  params: ReturnTaxParams,
  math: LineMath,
): Form8829Result | undefined {
  if (!input) return undefined;
  const owner = input.owner ?? defaultOwner;
  if (owner === "spouse" && !params.includesSpouseWages) return undefined;
  const ownerProfitCents = owner === "primary" ? primaryTentativeProfitCents : spouseTentativeProfitCents;
  const grossIncomeLimitCents = Math.max(0, ownerProfitCents);
  const method = resolveForm8829Method(input);
  if (method === "regular") {
    return calculateRegularForm8829(input, owner, grossIncomeLimitCents, math);
  }
  const cappedSquareFeet = Math.min(Math.max(0, input.squareFeet), FORM_8829_SIMPLIFIED_MAX_SQFT);
  const tentativeDeductionCents = math.line(cappedSquareFeet * FORM_8829_SIMPLIFIED_RATE_CENTS);
  const deductionCents = Math.min(tentativeDeductionCents, grossIncomeLimitCents);
  const disallowedByIncomeLimitCents = sumSafeCents([tentativeDeductionCents, -deductionCents]);
  return {
    method: "simplified",
    owner,
    squareFeet: input.squareFeet,
    cappedSquareFeet,
    ratePerSquareFootCents: FORM_8829_SIMPLIFIED_RATE_CENTS,
    tentativeDeductionCents,
    grossIncomeLimitCents,
    deductionCents,
    disallowedByIncomeLimitCents,
  };
}
