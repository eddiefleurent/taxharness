import { calculateSpecializedCharitableGifts, specializedCharitableWarnings } from "./core/charitable-gifts.js";
import { saltLimitForMagiCents, saltMagiCents } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionallyExact, expectDefined, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { businessInvestorParamsFor } from "./core/params.js";
import type { ScheduleAInput } from "./core/schemas.js";
import type { SecondHomeBoatOrRvInput } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";
import { calculateScheduleAMedicalAdditions, type ScheduleALtcContext } from "./health-exclusions.js";

function isQualifiedSecondHomeBoatOrRv(boatOrRv: SecondHomeBoatOrRvInput | undefined): boolean {
  if (!boatOrRv) return false;
  if (!boatOrRv.hasSleepingSpace || !boatOrRv.hasCookingFacilities || !boatOrRv.hasToiletFacilities) return false;
  const rented = boatOrRv.rentedDuringYear || boatOrRv.rentalDays > 0;
  if (!rented) return true;
  return boatOrRv.personalUseDays > 14 && boatOrRv.personalUseDays * 10 > boatOrRv.rentalDays;
}

export function limitItemizedDeductions(
  itemizedCents: number,
  incomeBeforeItemizingCents: number,
  params: ReturnTaxParams,
  { applyRationalRate }: LineMath,
): number {
  if (params.taxYear < 2026) return 0;
  const brackets = params.federal.ordinaryBrackets;
  const topBracketStartCents = expectDefined(brackets.at(-2)).upToCents;
  const topBracketIncomeCents = Math.max(0, sumSafeCents([incomeBeforeItemizingCents, -topBracketStartCents]));
  return applyRationalRate(Math.min(itemizedCents, topBracketIncomeCents), 2n, 37n);
}

interface NiitAllocableDeductionLimit {
  investmentInterestCents: number;
  niitAllocableStateTaxCents: number;
}

export function limitNiitAllocableDeductions(
  investmentInterestCents: number,
  niitAllocableStateTaxCents: number,
  itemizedAfterSection68Cents: number,
  params: ReturnTaxParams,
  { roundRational }: Pick<LineMath, "roundRational">,
): NiitAllocableDeductionLimit {
  const investment = Math.max(0, investmentInterestCents);
  const stateTax = Math.max(0, niitAllocableStateTaxCents);
  if (params.taxYear < 2026) return { investmentInterestCents: investment, niitAllocableStateTaxCents: stateTax };
  const allocableCents = sumSafeCents([investment, stateTax]);
  const allowedCents = Math.min(allocableCents, Math.max(0, itemizedAfterSection68Cents));
  if (allocableCents <= 0 || allowedCents >= allocableCents) {
    return { investmentInterestCents: investment, niitAllocableStateTaxCents: stateTax };
  }
  const [allowedInvestment, allowedStateTax] = allocateProportionallyExact(allowedCents, [investment, stateTax], roundRational);
  return { investmentInterestCents: allowedInvestment, niitAllocableStateTaxCents: allowedStateTax };
}

export function hasEnteredScheduleAEntries(scheduleA: ScheduleAInput | undefined): boolean {
  if (!scheduleA) return false;
  return [
    scheduleA.stateAndLocalTaxesCents,
    scheduleA.niitAllocableStateTaxCents ?? 0,
    scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0,
    scheduleA.realEstateTaxesCents ?? 0,
    scheduleA.personalPropertyTaxesCents ?? 0,
    scheduleA.investmentInterest?.expensesCents ?? 0,
    scheduleA.investmentInterest?.carryforwardCents ?? 0,
    scheduleA.investmentInterest?.electionCents ?? 0,
    scheduleA.investmentInterest?.investmentExpensesCents ?? 0,
    scheduleA.mortgageInterestCents,
    scheduleA.mortgageInsurancePremiumsCents ?? 0,
    scheduleA.mortgageAverageBalanceCents ?? 0,
    scheduleA.mortgagePreDec2017AverageBalanceCents ?? 0,
    scheduleA.mortgagePostDec2017AverageBalanceCents ?? 0,
    scheduleA.secondHomeBoatOrRv?.interestCents ?? 0,
    scheduleA.secondHomeBoatOrRv?.averageBalanceCents ?? 0,
    scheduleA.charitableCashCents,
    scheduleA.charitableNonCashCents,
    scheduleA.medicalExpensesCents,
    scheduleA.gamblingLossesCents ?? 0,
    scheduleA.otherItemizedCents,
    scheduleA.otherTaxesCents ?? 0,
    scheduleA.charitableVolunteerMiles ?? 0,
    ...(scheduleA.longTermCarePremiums?.map((item) => item.premiumsPaidCents) ?? []),
    ...(scheduleA.medicalHomeImprovements?.map((item) => item.costCents) ?? []),
    scheduleA.conservationEasement?.fairMarketValueCents ?? 0,
    scheduleA.conservationEasement?.priorYearCarryforwardCents ?? 0,
    scheduleA.charitableGiftAnnuity?.transferFmvCents ?? 0,
    scheduleA.residenceRemainder?.certifiedRemainderValueCents ?? 0,
    scheduleA.museumArtGift?.fairMarketValueCents ?? 0,
    scheduleA.lifeInsuranceGift?.fairMarketValueCents ?? 0,
  ].some((cents) => cents > 0);
}

export interface ScheduleALine16Extras {
  impairmentRelatedWorkExpensesCents?: number;
  irc1341DeductionCents?: number;
  excessEducatorExpensesCents?: number;
}

export function calculateScheduleA(
  input: ScheduleAInput,
  agiCents: number,
  params: ReturnTaxParams,
  math: LineMath,
  incomeBeforeItemizingCents = agiCents,
  mccInterestReductionCents = 0,
  investmentInterestCents = 0,
  gamblingWinningsCents = 0,
  line16Extras?: ScheduleALine16Extras,
  ltcContext?: ScheduleALtcContext,
  section911AddBackCents?: number,
  territoryAddBackCents?: number,
) {
  const { line, applyRate, applyRationalRate, roundRational } = math;
  const saltMagi = saltMagiCents(input, agiCents, math, section911AddBackCents, territoryAddBackCents);
  const saltLimitCents = saltLimitForMagiCents(saltMagi, params, math);
  const stateAndLocalGeneralSalesTaxCents = line(input.stateAndLocalGeneralSalesTaxCents ?? 0);
  const saltLine5aCents = Math.max(line(input.stateAndLocalTaxesCents), stateAndLocalGeneralSalesTaxCents);
  const stateAndLocalIncomeTaxCents = line(input.stateAndLocalTaxesCents);
  const saltElection: "income" | "sales" = stateAndLocalGeneralSalesTaxCents > stateAndLocalIncomeTaxCents ? "sales" : "income";
  const saltPaidCents = sumSafeCents([saltLine5aCents, line(input.realEstateTaxesCents ?? 0), line(input.personalPropertyTaxesCents ?? 0)]);
  const saltCappedCents = Math.min(saltPaidCents, saltLimitCents);
  const niitAllocableStateTaxCents = Math.min(
    line(input.niitAllocableStateTaxCents ?? 0),
    saltElection === "income" ? Math.min(stateAndLocalIncomeTaxCents, saltCappedCents) : 0,
  );
  const positiveAgiCents = Math.max(0, agiCents);
  const medicalAdditions = calculateScheduleAMedicalAdditions(input, params, math, ltcContext);
  const totalMedicalCents = sumSafeCents([line(input.medicalExpensesCents), medicalAdditions.totalAdditionalMedicalCents]);
  const medicalDeductibleCents = Math.max(0, totalMedicalCents - applyRationalRate(positiveAgiCents, 3n, 40n));
  const specializedCharity = calculateSpecializedCharitableGifts(input, params, math);
  const cashCents = sumSafeCents([line(input.charitableCashCents), specializedCharity.additionalCash60Cents]);
  const nonCash30Cents = sumSafeCents([line(input.charitableNonCashCents), specializedCharity.additionalNonCash30Cents]);
  const nonCash50Cents = specializedCharity.additionalNonCash50Cents;
  const charitableFloorCents = applyRate(positiveAgiCents, params.federal.charitableAgiFloorRate ?? 0);
  const nonCash30AfterFloorCents = Math.max(0, sumSafeCents([nonCash30Cents, -charitableFloorCents]));
  const floorAfterNonCash30Cents = Math.max(0, sumSafeCents([charitableFloorCents, -nonCash30Cents]));
  const conservationPoolCents = specializedCharity.conservationPoolCents;
  const conservationAfterFloorCents = Math.max(0, sumSafeCents([conservationPoolCents, -floorAfterNonCash30Cents]));
  const floorAfterConservationCents = Math.max(0, sumSafeCents([floorAfterNonCash30Cents, -conservationPoolCents]));
  const nonCash50AfterFloorCents = Math.max(0, sumSafeCents([nonCash50Cents, -floorAfterConservationCents]));
  const floorBeforeCashCents = Math.max(0, sumSafeCents([floorAfterConservationCents, -nonCash50Cents]));
  const cashAfterFloorCents = Math.max(0, sumSafeCents([cashCents, -floorBeforeCashCents]));
  const charitableCashDeductibleCents = Math.min(cashAfterFloorCents, applyRationalRate(positiveAgiCents, 3n, 5n));
  const nonCash30CapCents = applyRationalRate(positiveAgiCents, 3n, 10n);
  const remaining50RoomCents = Math.max(0, sumSafeCents([applyRationalRate(positiveAgiCents, 1n, 2n), -charitableCashDeductibleCents]));
  const nonCash50DeductibleCents = Math.min(nonCash50AfterFloorCents, remaining50RoomCents);
  const nonCash30DeductibleCents = Math.min(
    nonCash30AfterFloorCents,
    nonCash30CapCents,
    Math.max(0, sumSafeCents([remaining50RoomCents, -nonCash50DeductibleCents])),
  );
  const charitableNonCashDeductibleCents = sumSafeCents([nonCash50DeductibleCents, nonCash30DeductibleCents]);
  const conservationCeilingCents = specializedCharity.conservationIs100Pct ? positiveAgiCents : applyRationalRate(positiveAgiCents, 1n, 2n);
  const charitableConservationDeductibleCents = Math.min(
    conservationAfterFloorCents,
    Math.max(0, sumSafeCents([conservationCeilingCents, -charitableCashDeductibleCents, -charitableNonCashDeductibleCents])),
  );
  const charitableCashCarryoverOutCents =
    cashAfterFloorCents > charitableCashDeductibleCents ? sumSafeCents([cashCents, -charitableCashDeductibleCents]) : 0;
  const nonCash50CarryoverOutCents =
    nonCash50AfterFloorCents > nonCash50DeductibleCents ? sumSafeCents([nonCash50Cents, -nonCash50DeductibleCents]) : 0;
  const nonCash30CarryoverOutCents =
    nonCash30AfterFloorCents > nonCash30DeductibleCents ? sumSafeCents([nonCash30Cents, -nonCash30DeductibleCents]) : 0;
  const charitableNonCashCarryoverOutCents = sumSafeCents([nonCash50CarryoverOutCents, nonCash30CarryoverOutCents]);
  const secondHome = input.secondHomeBoatOrRv;
  const secondHomeBoatOrRvQualified = isQualifiedSecondHomeBoatOrRv(secondHome);
  const secondHomeEnteredInterestCents = line(secondHome?.interestCents ?? 0);
  const secondHomeEnteredBalanceCents = line(secondHome?.averageBalanceCents ?? 0);
  const secondHomeQualifiedInterestCents = secondHomeBoatOrRvQualified ? secondHomeEnteredInterestCents : 0;
  const secondHomeBoatOrRvDisallowedInterestCents = sumSafeCents([secondHomeEnteredInterestCents, -secondHomeQualifiedInterestCents]);
  const rawMortgageInterestCents = sumSafeCents([line(input.mortgageInterestCents), secondHomeQualifiedInterestCents]);
  const charitableConservationCarryoverOutCents =
    conservationAfterFloorCents > charitableConservationDeductibleCents
      ? sumSafeCents([conservationPoolCents, -charitableConservationDeductibleCents])
      : 0;
  const { mortgageDebtLimitCents: post2017Limit, mortgageGrandfatheredDebtLimitCents } = params.federal;
  const secondHomePre2017BalanceCents =
    secondHomeBoatOrRvQualified && secondHome?.preDec2017Grandfathered ? secondHomeEnteredBalanceCents : 0;
  const secondHomePost2017BalanceCents =
    secondHomeBoatOrRvQualified && !secondHome?.preDec2017Grandfathered ? secondHomeEnteredBalanceCents : 0;
  const primaryIsPre2017 = input.mortgagePreDec2017AverageBalanceCents !== undefined || Boolean(input.mortgagePreDec2017Grandfathered);
  const primaryPre2017BalanceCents = primaryIsPre2017
    ? line(input.mortgagePreDec2017AverageBalanceCents ?? input.mortgageAverageBalanceCents ?? 0)
    : 0;
  const primaryPost2017BalanceCents = primaryIsPre2017
    ? line(input.mortgagePostDec2017AverageBalanceCents ?? 0)
    : sumSafeCents([line(input.mortgageAverageBalanceCents ?? 0), line(input.mortgagePostDec2017AverageBalanceCents ?? 0)]);
  const isGrandfathered = primaryIsPre2017 || secondHomePre2017BalanceCents > 0;
  let mortgageDebtLimitCents = isGrandfathered ? mortgageGrandfatheredDebtLimitCents : post2017Limit;
  let mortgageAverageBalanceCents = sumSafeCents([primaryPre2017BalanceCents, secondHomePre2017BalanceCents]);
  const post2017Balance = sumSafeCents([primaryPost2017BalanceCents, secondHomePost2017BalanceCents]);
  if (post2017Balance > 0) {
    const post2017BalanceCents = line(post2017Balance);
    if (isGrandfathered) {
      const qualifiedPre2017DebtCents = Math.min(mortgageAverageBalanceCents, mortgageGrandfatheredDebtLimitCents);
      const remainingPost2017LimitCents = Math.max(0, post2017Limit - qualifiedPre2017DebtCents);
      const qualifiedPost2017DebtCents = Math.min(post2017BalanceCents, remainingPost2017LimitCents);
      mortgageDebtLimitCents = sumSafeCents([qualifiedPre2017DebtCents, qualifiedPost2017DebtCents]);
    }
    mortgageAverageBalanceCents = sumSafeCents([mortgageAverageBalanceCents, post2017BalanceCents]);
  }
  const mortgageInterestAfterDebtLimitCents =
    mortgageAverageBalanceCents > mortgageDebtLimitCents && rawMortgageInterestCents > 0
      ? Math.min(
          rawMortgageInterestCents,
          applyRationalRate(
            rawMortgageInterestCents,
            (2n * BigInt(mortgageDebtLimitCents) * 1000n + BigInt(mortgageAverageBalanceCents)) /
              (2n * BigInt(mortgageAverageBalanceCents)),
            1000n,
          ),
        )
      : rawMortgageInterestCents;
  const mortgageInterestCreditReductionCents = Math.min(mortgageInterestAfterDebtLimitCents, Math.max(0, line(mccInterestReductionCents)));
  const mortgageInterestCents = sumSafeCents([mortgageInterestAfterDebtLimitCents, -mortgageInterestCreditReductionCents]);
  const mortgageInterestDisallowedCents = sumSafeCents([rawMortgageInterestCents, -mortgageInterestCents]);
  const mortgageInsurancePremiumsEnteredCents = line(input.mortgageInsurancePremiumsCents ?? 0);
  const biParams = businessInvestorParamsFor(params.taxYear);
  let mortgageInsurancePremiumsCents = 0;
  if (mortgageInsurancePremiumsEnteredCents > 0 && biParams.pmiEligible) {
    const pmiBounds = biParams.pmiPhaseout[params.filingStatus];
    if (agiCents <= pmiBounds.startCents) {
      mortgageInsurancePremiumsCents = mortgageInsurancePremiumsEnteredCents;
    } else if (agiCents <= pmiBounds.endCents) {
      const excessCents = BigInt(agiCents - pmiBounds.startCents);
      const stepCents = BigInt(pmiBounds.stepCents);
      const steps = Math.min(pmiBounds.maxSteps, Number((excessCents + stepCents - 1n) / stepCents));
      const allowedNum = BigInt(pmiBounds.maxSteps - steps);
      mortgageInsurancePremiumsCents = applyRationalRate(
        mortgageInsurancePremiumsEnteredCents,
        allowedNum,
        pmiBounds.stepReductionDenominator,
      );
    }
  }
  const mortgageInsurancePremiumsDisallowedCents = sumSafeCents([mortgageInsurancePremiumsEnteredCents, -mortgageInsurancePremiumsCents]);
  const otherTaxesCents = line(input.otherTaxesCents ?? 0);
  const otherItemizedCents = line(input.otherItemizedCents);
  const impairmentRelatedWorkExpensesCents = line(line16Extras?.impairmentRelatedWorkExpensesCents ?? 0);
  const irc1341DeductionCents = line(line16Extras?.irc1341DeductionCents ?? 0);
  const excessEducatorExpensesCents = line(line16Extras?.excessEducatorExpensesCents ?? 0);
  const gamblingLossesEnteredCents = line(input.gamblingLossesCents ?? 0);
  const gamblingLossesCents = Math.min(
    gamblingLossesEnteredCents,
    line(gamblingWinningsCents),
    params.taxYear >= 2026 ? applyRationalRate(gamblingLossesEnteredCents, 9n, 10n) : gamblingLossesEnteredCents,
  );
  const gamblingLossesDisallowedCents = sumSafeCents([gamblingLossesEnteredCents, -gamblingLossesCents]);
  const itemizedBeforeSection68Cents = sumSafeCents([
    saltCappedCents,
    medicalDeductibleCents,
    charitableCashDeductibleCents,
    charitableNonCashDeductibleCents,
    charitableConservationDeductibleCents,
    mortgageInterestCents,
    mortgageInsurancePremiumsCents,
    investmentInterestCents,
    gamblingLossesCents,
    otherTaxesCents,
    otherItemizedCents,
    impairmentRelatedWorkExpensesCents,
    irc1341DeductionCents,
    excessEducatorExpensesCents,
  ]);
  const section68ReductionCents = limitItemizedDeductions(itemizedBeforeSection68Cents, incomeBeforeItemizingCents, params, math);
  const itemizedDeductionsCents = sumSafeCents([itemizedBeforeSection68Cents, -section68ReductionCents]);
  const nonIncomeSaltPaidCents =
    saltElection === "sales"
      ? saltPaidCents
      : sumSafeCents([line(input.realEstateTaxesCents ?? 0), line(input.personalPropertyTaxesCents ?? 0)]);
  const form1116Line3aSaltCents = saltPaidCents
    ? roundRational(BigInt(saltCappedCents) * BigInt(nonIncomeSaltPaidCents), BigInt(saltPaidCents))
    : saltPaidCents;
  const form1116Line3aBeforeSection68Cents = sumSafeCents([
    form1116Line3aSaltCents,
    medicalDeductibleCents,
    gamblingLossesCents,
    otherTaxesCents,
    otherItemizedCents,
    impairmentRelatedWorkExpensesCents,
    irc1341DeductionCents,
    excessEducatorExpensesCents,
  ]);
  const form1116Line3aSection68ReductionCents = itemizedBeforeSection68Cents
    ? Math.min(
        form1116Line3aBeforeSection68Cents,
        roundRational(BigInt(section68ReductionCents) * BigInt(form1116Line3aBeforeSection68Cents), BigInt(itemizedBeforeSection68Cents)),
      )
    : itemizedBeforeSection68Cents;
  const form1116Line3aDeductionCents = sumSafeCents([form1116Line3aBeforeSection68Cents, -form1116Line3aSection68ReductionCents]);
  const niitAllowed = limitNiitAllocableDeductions(
    investmentInterestCents,
    niitAllocableStateTaxCents,
    itemizedDeductionsCents,
    params,
    math,
  );
  return {
    section68ReductionCents,
    itemizedBeforeSection68Cents,
    form1116Line3aSaltCents,
    form1116Line3aBeforeSection68Cents,
    form1116Line3aDeductionCents,
    saltElection,
    stateAndLocalIncomeTaxCents,
    stateAndLocalGeneralSalesTaxCents,
    saltLine5aCents,
    saltMagiCents: saltMagi,
    saltLimitCents,
    saltCappedCents,
    otherTaxesCents,
    niitAllocableStateTaxCents,
    medicalDeductibleCents,
    medicalAdditions,
    charitableCashDeductibleCents,
    charitableNonCashDeductibleCents,
    charitableConservationDeductibleCents,
    charitableCashCarryoverOutCents,
    charitableNonCashCarryoverOutCents,
    charitableConservationCarryoverOutCents,
    specializedCharity,
    mortgageDebtLimitCents,
    mortgageInterestCreditReductionCents,
    mortgageInterestCents,
    mortgageInterestDisallowedCents,
    secondHomeBoatOrRvQualified,
    secondHomeBoatOrRvDisallowedInterestCents,
    mortgageInsurancePremiumsEnteredCents,
    mortgageInsurancePremiumsCents,
    mortgageInsurancePremiumsDisallowedCents,
    investmentInterestCents,
    niitAllowedInvestmentInterestCents: niitAllowed.investmentInterestCents,
    niitAllowedStateLocalForeignTaxCents: niitAllowed.niitAllocableStateTaxCents,
    gamblingLossesCents,
    gamblingLossesEnteredCents,
    gamblingLossesDisallowedCents,
    otherItemizedCents,
    impairmentRelatedWorkExpensesCents,
    irc1341DeductionCents,
    excessEducatorExpensesCents,
    itemizedDeductionsCents,
  };
}

export type ScheduleAResult = ReturnType<typeof calculateScheduleA>;

export function scheduleAWarnings(input: ScheduleAInput, params: ReturnTaxParams, math: LineMath): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const hasExplicitPre2017 = input.mortgagePreDec2017AverageBalanceCents !== undefined;
  const isGrandfathered = hasExplicitPre2017 || Boolean(input.mortgagePreDec2017Grandfathered);
  const primaryBalanceCents =
    input.mortgagePreDec2017AverageBalanceCents !== undefined
      ? math.line(input.mortgagePreDec2017AverageBalanceCents)
      : input.mortgageAverageBalanceCents !== undefined
        ? math.line(input.mortgageAverageBalanceCents)
        : 0;
  if (
    isGrandfathered &&
    input.mortgagePostDec2017AverageBalanceCents === undefined &&
    primaryBalanceCents > params.federal.mortgageDebtLimitCents
  ) {
    warnings.push({
      code: "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW",
      message:
        "Grandfathered pre-December 16, 2017 mortgage debt exceeds the $750,000 ($375,000 MFS) post-2017 limit. If you also hold post-December 15, 2017 acquisition debt, reduce the $750,000 limit by grandfathered debt.",
    });
  }
  if (
    !hasExplicitPre2017 &&
    input.mortgageAverageBalanceCents !== undefined &&
    input.mortgagePostDec2017AverageBalanceCents !== undefined &&
    input.mortgageAverageBalanceCents > 0 &&
    input.mortgagePostDec2017AverageBalanceCents > 0
  ) {
    warnings.push({
      code: "MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW",
      message:
        "Both mortgageAverageBalanceCents and mortgagePostDec2017AverageBalanceCents were provided without mortgagePreDec2017AverageBalanceCents. Confirm that mortgageAverageBalanceCents excludes post-December 15, 2017 debt (or pass mortgagePreDec2017AverageBalanceCents explicitly) to avoid double-counting.",
    });
  }
  if ((input.mortgageInsurancePremiumsCents ?? 0) > 0 && !businessInvestorParamsFor(params.taxYear).pmiEligible) {
    warnings.push({
      code: "PMI_PRE_2026_DISALLOWED",
      message: `Qualified mortgage insurance premiums are not deductible for tax year ${params.taxYear}; IRC 163(h)(3)(E) applies beginning in tax year 2026.`,
    });
  }
  if ((input.secondHomeBoatOrRv?.interestCents ?? 0) > 0 && !isQualifiedSecondHomeBoatOrRv(input.secondHomeBoatOrRv)) {
    warnings.push({
      code: "SECOND_HOME_BOAT_RV_INELIGIBLE",
      message:
        "Second-home boat or RV mortgage interest was disallowed under IRC section 163(h)(4)(A): the residence must include sleeping, cooking, and toilet facilities, and if rented during the year must have personal use exceeding the greater of 14 days or 10% of rental days.",
    });
  }
  warnings.push(...specializedCharitableWarnings(input, math));
  return warnings;
}
