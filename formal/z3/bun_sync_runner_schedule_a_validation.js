import { calculateScheduleA } from "../../src/tax/schedule-a.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";

export function runScheduleAValidation() {
  const math = makeLineMath("cents");
  const p2025 = taxParamsFor(2025, "single");
  const p2026 = taxParamsFor(2026, "single");
  const baseA = { stateAndLocalTaxesCents: 0, mortgageInterestCents: 0, charitableCashCents: 0, charitableNonCashCents: 0, medicalExpensesCents: 0, otherItemizedCents: 0 };
  const tieSalt = calculateScheduleA({ ...baseA, stateAndLocalTaxesCents: 100_000, stateAndLocalGeneralSalesTaxCents: 100_000, niitAllocableStateTaxCents: 50_000 }, 5_000_000, p2025, math);
  if (tieSalt.saltElection !== "income" || tieSalt.niitAllocableStateTaxCents !== 50_000) {
    throw new RangeError(`Schedule A SALT tie expected income/50000, got ${tieSalt.saltElection}/${tieSalt.niitAllocableStateTaxCents}`);
  }
  const postOne = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePostDec2017AverageBalanceCents: 1 }, 5_000_000, p2025, math);
  if (postOne.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A post2017=1 expected 1000000, got ${postOne.mortgageInterestCents}`);
  }
  const postAtLimit = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePostDec2017AverageBalanceCents: p2025.federal.mortgageDebtLimitCents }, 5_000_000, p2025, math);
  if (postAtLimit.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A post2017=limit expected 1000000, got ${postAtLimit.mortgageInterestCents}`);
  }
  const preGrandNoPost = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017AverageBalanceCents: 120_000_000 }, 5_000_000, p2025, math);
  if (preGrandNoPost.mortgageInterestCents !== 833_000) {
    throw new RangeError(`Schedule A pre2017=1.2M expected 833000, got ${preGrandNoPost.mortgageInterestCents}`);
  }
  const preGrandPostOne = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017AverageBalanceCents: 120_000_000, mortgagePostDec2017AverageBalanceCents: 1 }, 5_000_000, p2025, math);
  if (preGrandPostOne.mortgageInterestCents !== 833_000) {
    throw new RangeError(`Schedule A pre2017+post=1 expected 833000, got ${preGrandPostOne.mortgageInterestCents}`);
  }
  const preGrandSmallPostOne = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017AverageBalanceCents: 50_000_000, mortgagePostDec2017AverageBalanceCents: 1 }, 5_000_000, p2025, math);
  if (preGrandSmallPostOne.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A pre2017=500k+post=1 expected 1000000, got ${preGrandSmallPostOne.mortgageInterestCents}`);
  }
  const preSmallPlusPost = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017AverageBalanceCents: 50_000_000, mortgagePostDec2017AverageBalanceCents: 50_000_000 }, 5_000_000, p2025, math);
  if (preSmallPlusPost.mortgageInterestCents !== 750_000) {
    throw new RangeError(`Schedule A mixed debt expected 750000, got ${preSmallPlusPost.mortgageInterestCents}`);
  }
  const postEdge = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePostDec2017AverageBalanceCents: 75_037_518 }, 5_000_000, p2025, math);
  if (postEdge.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A post2017 edge expected 1000000, got ${postEdge.mortgageInterestCents}`);
  }
  const preEdgeNoPost = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017AverageBalanceCents: 100_050_025 }, 5_000_000, p2025, math);
  if (preEdgeNoPost.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A pre2017 edge no post expected 1000000, got ${preEdgeNoPost.mortgageInterestCents}`);
  }
  const preEdgePostOne = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017AverageBalanceCents: 100_050_025, mortgagePostDec2017AverageBalanceCents: 1 }, 5_000_000, p2025, math);
  if (preEdgePostOne.mortgageInterestCents !== 999_000) {
    throw new RangeError(`Schedule A pre2017 edge + post=1 expected 999000, got ${preEdgePostOne.mortgageInterestCents}`);
  }
  const oneCentInterest = calculateScheduleA({ ...baseA, mortgageInterestCents: 1, mortgageAverageBalanceCents: p2025.federal.mortgageDebtLimitCents * 10 }, 5_000_000, p2025, math);
  if (oneCentInterest.mortgageInterestCents !== 0) {
    throw new RangeError(`Schedule A 1-cent mortgage interest over 10x limit expected 0, got ${oneCentInterest.mortgageInterestCents}`);
  }
  const mccRed = calculateScheduleA({ ...baseA, mortgageInterestCents: 100_000 }, 5_000_000, p2025, math, 5_000_000, 10_000);
  if (mccRed.mortgageInterestCents !== 90_000) {
    throw new RangeError(`Schedule A MCC reduction expected 90000, got ${mccRed.mortgageInterestCents}`);
  }
  const pmi2025 = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 100_000 }, 5_000_000, p2025, math);
  if (pmi2025.mortgageInsurancePremiumsCents !== 0) {
    throw new RangeError(`Schedule A 2025 PMI expected 0, got ${pmi2025.mortgageInsurancePremiumsCents}`);
  }
  const pmiStart = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 100_000 }, 10_000_000, p2026, math);
  if (pmiStart.mortgageInsurancePremiumsCents !== 100_000) {
    throw new RangeError(`Schedule A 2026 PMI at start expected 100000, got ${pmiStart.mortgageInsurancePremiumsCents}`);
  }
  const pmiStep1 = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 100_000 }, 10_000_001, p2026, math);
  if (pmiStep1.mortgageInsurancePremiumsCents !== 90_000) {
    throw new RangeError(`Schedule A 2026 PMI at start+1 expected 90000, got ${pmiStep1.mortgageInsurancePremiumsCents}`);
  }
  const pmiEnd = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 100_000 }, 10_900_000, p2026, math);
  if (pmiEnd.mortgageInsurancePremiumsCents !== 10_000) {
    throw new RangeError(`Schedule A 2026 PMI at end expected 10000, got ${pmiEnd.mortgageInsurancePremiumsCents}`);
  }
  const pmiOver = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 100_000 }, 10_900_001, p2026, math);
  if (pmiOver.mortgageInsurancePremiumsCents !== 0) {
    throw new RangeError(`Schedule A 2026 PMI over end expected 0, got ${pmiOver.mortgageInsurancePremiumsCents}`);
  }
  const pmiOne = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 1 }, 10_000_000, p2026, math);
  if (pmiOne.mortgageInsurancePremiumsCents !== 1) {
    throw new RangeError(`Schedule A 2026 PMI=1 expected 1, got ${pmiOne.mortgageInsurancePremiumsCents}`);
  }
  const pmiZero = calculateScheduleA({ ...baseA, mortgageInsurancePremiumsCents: 0 }, 10_000_000, p2026, math);
  if (pmiZero.mortgageInsurancePremiumsCents !== 0) {
    throw new RangeError(`Schedule A 2026 PMI=0 expected 0, got ${pmiZero.mortgageInsurancePremiumsCents}`);
  }
  const avgBalEdge = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgageAverageBalanceCents: 75_037_518 }, 5_000_000, p2025, math);
  if (avgBalEdge.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A avgBalance edge expected 1000000, got ${avgBalEdge.mortgageInterestCents}`);
  }
  const grandNoBalPostEdge = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgagePreDec2017Grandfathered: true, mortgagePostDec2017AverageBalanceCents: 75_037_518 }, 5_000_000, p2025, math);
  if (grandNoBalPostEdge.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A grandfathered no-pre-bal + post edge expected 1000000, got ${grandNoBalPostEdge.mortgageInterestCents}`);
  }
  const boatBase = { interestCents: 0, hasSleepingSpace: true, hasCookingFacilities: true, hasToiletFacilities: true, rentedDuringYear: false, personalUseDays: 0, rentalDays: 0 };
  const boatUndefBal = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, mortgageAverageBalanceCents: 75_037_518, secondHomeBoatOrRv: { ...boatBase, preDec2017Grandfathered: false } }, 5_000_000, p2025, math);
  if (boatUndefBal.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A boat undef balance edge expected 1000000, got ${boatUndefBal.mortgageInterestCents}`);
  }
  const boatPost = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, secondHomeBoatOrRv: { ...boatBase, preDec2017Grandfathered: false, averageBalanceCents: 100_000_000 } }, 5_000_000, p2025, math);
  if (boatPost.mortgageDebtLimitCents !== 75_000_000 || boatPost.mortgageInterestCents !== 750_000) {
    throw new RangeError(`Schedule A post-2017 boat expected 75M/750k, got ${boatPost.mortgageDebtLimitCents}/${boatPost.mortgageInterestCents}`);
  }
  const boatIneligible = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, secondHomeBoatOrRv: { ...boatBase, hasToiletFacilities: false, preDec2017Grandfathered: false, averageBalanceCents: 100_000_000 } }, 5_000_000, p2025, math);
  if (boatIneligible.mortgageInterestCents !== 1_000_000) {
    throw new RangeError(`Schedule A ineligible boat expected 1000000, got ${boatIneligible.mortgageInterestCents}`);
  }
  const boatPreOneCent = calculateScheduleA({ ...baseA, mortgageInterestCents: 1_000_000, secondHomeBoatOrRv: { ...boatBase, preDec2017Grandfathered: true, averageBalanceCents: 1 } }, 5_000_000, p2025, math);
  if (boatPreOneCent.mortgageDebtLimitCents !== 100_000_000) {
    throw new RangeError(`Schedule A pre-2017 boat 1-cent expected 100M limit, got ${boatPreOneCent.mortgageDebtLimitCents}`);
  }
  const ce50 = calculateScheduleA(
    { ...baseA, conservationEasement: { fairMarketValueCents: 6_000_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2025,
    math,
  );
  if (ce50.charitableConservationDeductibleCents !== 5_000_000 || ce50.charitableConservationCarryoverOutCents !== 1_000_000) {
    throw new RangeError(`Schedule A 50% conservation easement expected 5M/1M, got ${ce50.charitableConservationDeductibleCents}/${ce50.charitableConservationCarryoverOutCents}`);
  }
  const ceRoomZero = calculateScheduleA(
    { ...baseA, charitableCashCents: 6_000_000, conservationEasement: { fairMarketValueCents: 1_000_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2025,
    math,
  );
  if (ceRoomZero.charitableConservationDeductibleCents !== 0 || ceRoomZero.charitableConservationCarryoverOutCents !== 1_000_000) {
    throw new RangeError(`Schedule A exhausted conservation room expected 0/1M, got ${ceRoomZero.charitableConservationDeductibleCents}/${ceRoomZero.charitableConservationCarryoverOutCents}`);
  }
  const ce2026Floor = calculateScheduleA(
    { ...baseA, charitableCashCents: 100_000, conservationEasement: { fairMarketValueCents: 20_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2026,
    math,
  );
  if (
    ce2026Floor.charitableConservationDeductibleCents !== 0 ||
    ce2026Floor.charitableCashDeductibleCents !== 70_000 ||
    ce2026Floor.charitableConservationCarryoverOutCents !== 0
  ) {
    throw new RangeError(`Schedule A 2026 conservation floor expected 0/70000/0, got ${ce2026Floor.charitableConservationDeductibleCents}/${ce2026Floor.charitableCashDeductibleCents}/${ce2026Floor.charitableConservationCarryoverOutCents}`);
  }
  const ce2026ZeroCash = calculateScheduleA(
    { ...baseA, charitableCashCents: 10_000, conservationEasement: { fairMarketValueCents: 20_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2026,
    math,
  );
  if (ce2026ZeroCash.charitableCashDeductibleCents !== 0) {
    throw new RangeError(`Schedule A 2026 conservation floor clamping cash expected 0, got ${ce2026ZeroCash.charitableCashDeductibleCents}`);
  }
  const ce2026Absorbed = calculateScheduleA(
    { ...baseA, charitableCashCents: 100_000, conservationEasement: { fairMarketValueCents: 100_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2026,
    math,
  );
  if (ce2026Absorbed.charitableConservationDeductibleCents !== 50_000 || ce2026Absorbed.charitableCashDeductibleCents !== 100_000) {
    throw new RangeError(`Schedule A 2026 conservation absorbed floor expected 50000/100000, got ${ce2026Absorbed.charitableConservationDeductibleCents}/${ce2026Absorbed.charitableCashDeductibleCents}`);
  }
  const ce2026FarmerPartial = calculateScheduleA(
    { ...baseA, charitableCashCents: 20_000, conservationEasement: { fairMarketValueCents: 100_000, qualifiedFarmerOrRancher: true, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2026,
    math,
  );
  if (ce2026FarmerPartial.charitableConservationDeductibleCents !== 50_000 || ce2026FarmerPartial.charitableCashDeductibleCents !== 20_000) {
    throw new RangeError(`Schedule A 2026 100% farmer conservation partial floor expected 50000/20000, got ${ce2026FarmerPartial.charitableConservationDeductibleCents}/${ce2026FarmerPartial.charitableCashDeductibleCents}`);
  }
  const ce2026FarmerAbsorbed = calculateScheduleA(
    { ...baseA, charitableCashCents: 100_000, conservationEasement: { fairMarketValueCents: 100_000, qualifiedFarmerOrRancher: true, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2026,
    math,
  );
  if (ce2026FarmerAbsorbed.charitableConservationDeductibleCents !== 50_000 || ce2026FarmerAbsorbed.charitableCashDeductibleCents !== 100_000) {
    throw new RangeError(`Schedule A 2026 100% farmer conservation before cash expected 50000/100000, got ${ce2026FarmerAbsorbed.charitableConservationDeductibleCents}/${ce2026FarmerAbsorbed.charitableCashDeductibleCents}`);
  }
  const ce2026FarmerWiped = calculateScheduleA(
    { ...baseA, charitableCashCents: 10_000, conservationEasement: { fairMarketValueCents: 20_000, qualifiedFarmerOrRancher: true, priorYearCarryforwardCents: 0 } },
    10_000_000,
    p2026,
    math,
  );
  if (ce2026FarmerWiped.charitableConservationDeductibleCents !== 0) {
    throw new RangeError(`Schedule A 2026 100% farmer conservation wiped by floor expected 0, got ${ce2026FarmerWiped.charitableConservationDeductibleCents}`);
  }
  const nc50FloorNoCarry = calculateScheduleA(
    { ...baseA, lifeInsuranceGift: { fairMarketValueCents: 100_000, costBasisCents: 100_000, charityIsOwnerAndBeneficiary: true } },
    10_000_000,
    p2026,
    math,
  );
  if (nc50FloorNoCarry.charitableNonCashDeductibleCents !== 50_000 || nc50FloorNoCarry.charitableNonCashCarryoverOutCents !== 0) {
    throw new RangeError(`Schedule A 2026 50% non-cash floor no carryover expected 50000/0, got ${nc50FloorNoCarry.charitableNonCashDeductibleCents}/${nc50FloorNoCarry.charitableNonCashCarryoverOutCents}`);
  }
}
