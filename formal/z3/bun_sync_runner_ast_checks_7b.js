import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import {
  calculateEducatorExcessItemizedCents,
  calculateForm2106,
  calculateForm3903,
  calculateLegalFeeAdjustments,
  evaluateSpecialAdjustmentsForIncome,
} from "../../src/tax/special-adjustments.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function specialAdjustmentsChecks() {
  const math = makeLineMath("cents");
  const p22s = taxParamsFor(2022, "single");
  const p25s = taxParamsFor(2025, "single");
  const p25mfs = taxParamsFor(2025, "mfs");
  const p26s = taxParamsFor(2026, "single");
  const p26mfj = taxParamsFor(2026, "mfj");

  assertEq(calculateForm2106(undefined, 5_000_000, p25s, math), undefined, "f2106 undef");
  const base2106 = {
    category: "reservist",
    owner: "primary",
    vehicleExpensesCents: 0,
    parkingAndTollsCents: 0,
    travelExpensesCents: 0,
    otherBusinessExpensesCents: 0,
    mealsExpensesCents: 0,
    employerReimbursementsCents: 0,
    mealsReimbursementsCents: 0,
  };
  assertEq(calculateForm2106(base2106, 5_000_000, p25s, math), undefined, "f2106 zero expenses");

  const resAt100 = calculateForm2106({ ...base2106, travelExpensesCents: 50_000, reservistMilesFromHome: 100 }, 5_000_000, p25s, math);
  assertEq(resAt100?.result.eligible, false, "f2106 reservist 100mi ineligible");
  assertEq(resAt100?.result.schedule1Line12Cents, 0, "f2106 reservist 100mi line12=0");
  assertEq(resAt100?.result.occupation, "Armed Forces Reservist", "f2106 reservist default occ");
  assertEq(resAt100?.warnings[0]?.code, "FORM_2106_INELIGIBLE", "f2106 reservist warning");

  const resNoMiles = calculateForm2106({ ...base2106, mealsExpensesCents: 20_000, mealsReimbursementsCents: 30_000 }, 5_000_000, p25s, math);
  assertEq(resNoMiles?.result.line8ColBCents, 0, "f2106 colB clamped 0");
  assertEq(resNoMiles?.result.line10TotalCents, 0, "f2106 line10=0");
  assertEq(resNoMiles?.warnings.length, 0, "f2106 line10=0 no warning");

  const res101 = calculateForm2106(
    {
      ...base2106,
      occupation: "  Army Reserve  ",
      reservistMilesFromHome: 101,
      parkingAndTollsCents: 10_000,
      travelExpensesCents: 20_000,
      otherBusinessExpensesCents: 30_000,
      mealsExpensesCents: 40_000,
      employerReimbursementsCents: 5_000,
      mealsReimbursementsCents: 10_000,
      vehicleExpenses: {
        availableForPersonalUseOffDuty: true,
        anotherVehicleAvailableForPersonalUse: false,
        hasEvidenceToSupportDeduction: true,
        evidenceIsWritten: true,
        vehicles: [
          {
            datePlacedInService: "2022-03-15",
            method: "standard_mileage",
            totalMiles: 1000,
            businessMiles: 1200,
            commutingMiles: 200,
            averageDailyCommutingMiles: 5,
            businessMilesSecondHalf2022: 400,
          },
          {
            datePlacedInService: "2022-05-01",
            method: "actual",
            totalMiles: 1000,
            businessMiles: 500,
            commutingMiles: 100,
            averageDailyCommutingMiles: 2,
            gasOilRepairsInsuranceCents: 100_000,
            vehicleRentalsCents: 20_000,
            inclusionAmountCents: 30_000,
            employerProvidedVehicleValueCents: 10_000,
            depreciationCents: 50_000,
          },
        ],
      },
    },
    5_000_000,
    p22s,
    math,
  );
  assertEq(res101?.result.eligible, true, "f2106 reservist 101mi eligible");
  assertEq(res101?.result.occupation, "Army Reserve", "f2106 trimmed occupation");
  assertEq(res101?.result.partII?.evidenceIsWritten, true, "f2106 partII written");
  assertEq(res101?.result.partII?.hasSectionDDepreciation, true, "f2106 partII hasSectionD");
  assertEq(res101?.result.partII?.vehicles[0]?.sectionA.businessMiles, 1000, "f2106 businessMiles capped at total");
  assertEq(res101?.result.partII?.vehicles[0]?.sectionA.businessUsePercent, 100, "f2106 businessUsePercent 100");
  assertEq(res101?.result.partII?.vehicles[0]?.sectionA.otherMiles, 0, "f2106 otherMiles clamped 0");
  assertEq(res101?.result.partII?.vehicles[0]?.sectionA.yearPlacedInService, "2022", "f2106 year");
  assertEq(res101?.result.partII?.vehicles[0]?.sectionA.monthPlacedInService, "03", "f2106 month");
  assertEq(res101?.result.partII?.vehicles[0]?.sectionA.dayPlacedInService, "15", "f2106 day");
  assertEq(res101?.result.partII?.line22StandardMileageCents, 60_100, "f2106 2022 split mileage 600*58.5 + 400*62.5");
  assertEq(res101?.result.partII?.vehicles[1]?.sectionC?.line24cNetRentalsCents, 0, "f2106 line24c clamped 0");
  assertEq(res101?.result.partII?.vehicles[1]?.sectionC?.line27BusinessPortionCents, 55_000, "f2106 line27 50% of 110k");
  assertEq(res101?.result.partII?.totalSectionCLine29Cents, 105_000, "f2106 line29 55k+50k");
  assertEq(res101?.result.line1VehicleCents, 165_100, "f2106 line1 vehicle");
  assertEq(res101?.result.line9ColBCents, 15_000, "f2106 50% meals");
  assertEq(res101?.result.schedule1Line12Cents, 235_100, "f2106 line12 total");

  const res25ZeroMiles = calculateForm2106(
    {
      ...base2106,
      reservistMilesFromHome: 150,
      travelExpensesCents: 10_000,
      vehicleExpenses: {
        availableForPersonalUseOffDuty: false,
        anotherVehicleAvailableForPersonalUse: false,
        hasEvidenceToSupportDeduction: false,
        vehicles: [
          { datePlacedInService: "2025-01-01", method: "standard_mileage", totalMiles: 100, businessMiles: 0, commutingMiles: 10, averageDailyCommutingMiles: 1 },
          { datePlacedInService: "2025-01-01", method: "actual", totalMiles: 100, businessMiles: 0, commutingMiles: 10, averageDailyCommutingMiles: 1, gasOilRepairsInsuranceCents: 10_000, vehicleRentalsCents: 0, inclusionAmountCents: 0, employerProvidedVehicleValueCents: 0, depreciationCents: 0 },
        ],
      },
    },
    5_000_000,
    p25s,
    math,
  );
  assertEq(res25ZeroMiles?.result.partII?.totalVehicleExpensesCents, 0, "f2106 0 business miles = 0");
  assertEq(res25ZeroMiles?.result.partII?.hasSectionDDepreciation, false, "f2106 0 dep hasSectionD=false");
  assertEq(res25ZeroMiles?.result.partII?.vehicles[0]?.sectionA.otherMiles, 90, "f2106 otherMiles 90");

  const res25Std = calculateForm2106(
    {
      ...base2106,
      reservistMilesFromHome: 150,
      vehicleExpenses: {
        availableForPersonalUseOffDuty: false,
        anotherVehicleAvailableForPersonalUse: false,
        hasEvidenceToSupportDeduction: true,
        vehicles: [
          { datePlacedInService: "2025-01-01", method: "standard_mileage", totalMiles: 100, businessMiles: 100, commutingMiles: 0, averageDailyCommutingMiles: 0, businessMilesSecondHalf2022: 50 },
        ],
      },
    },
    5_000_000,
    p25s,
    math,
  );
  assertEq(res25Std?.result.partII?.line22StandardMileageCents, 7_000, "f2106 2025 100mi * 70c ignores 2022 split");

  const paOk = calculateForm2106(
    {
      ...base2106,
      category: "performing_artist",
      travelExpensesCents: 100_001,
      performingArtistEmployerCount: 2,
      performingArtistMinEmployerWagesCents: 20_000,
      performingArtistGrossIncomeCents: 1_000_000,
      livedApartAllYear: true,
    },
    1_600_000,
    p25mfs,
    math,
  );
  assertEq(paOk?.result.eligible, true, "f2106 performing artist eligible at boundaries");
  assertEq(paOk?.result.occupation, "Qualified Performing Artist", "f2106 PA default occ");

  const paFail10Pct = calculateForm2106(
    {
      ...base2106,
      category: "performing_artist",
      travelExpensesCents: 100_000,
      performingArtistEmployerCount: 2,
      performingArtistMinEmployerWagesCents: 20_000,
      performingArtistGrossIncomeCents: 1_000_000,
    },
    1_600_000,
    p25s,
    math,
  );
  assertEq(paFail10Pct?.result.eligible, false, "f2106 PA fails at exact 10%");
  assertEq(paFail10Pct?.warnings[0]?.code, "FORM_2106_INELIGIBLE", "f2106 PA warning");

  assertEq(
    calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 200_000, performingArtistEmployerCount: 1, performingArtistMinEmployerWagesCents: 20_000, performingArtistGrossIncomeCents: 1_000_000 }, 1_000_000, p25s, math)?.result.eligible,
    false,
    "f2106 PA fails employerCount=1",
  );
  assertEq(
    calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 200_000, performingArtistEmployerCount: 2, performingArtistMinEmployerWagesCents: 19_999, performingArtistGrossIncomeCents: 1_000_000 }, 1_000_000, p25s, math)?.result.eligible,
    false,
    "f2106 PA fails minWages",
  );
  assertEq(
    calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 200_000, performingArtistEmployerCount: 2, performingArtistMinEmployerWagesCents: 20_000, performingArtistGrossIncomeCents: 0 }, 1_000_000, p25s, math)?.result.eligible,
    false,
    "f2106 PA fails grossIncome=0",
  );
  assertEq(
    calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 200_000, performingArtistEmployerCount: 2, performingArtistMinEmployerWagesCents: 20_000, performingArtistGrossIncomeCents: 1_000_000 }, 1_600_001, p25s, math)?.result.eligible,
    false,
    "f2106 PA fails AGI > 16k",
  );
  assertEq(
    calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 200_000, performingArtistEmployerCount: 2, performingArtistMinEmployerWagesCents: 20_000, performingArtistGrossIncomeCents: 1_000_000, livedApartAllYear: false }, 1_000_000, p25mfs, math)?.result.eligible,
    false,
    "f2106 PA fails MFS not lived apart",
  );

  const imp = calculateForm2106({ ...base2106, category: "impairment_related", otherBusinessExpensesCents: 50_000 }, 5_000_000, p25s, math);
  assertEq(imp?.result.eligible, true, "f2106 impairment eligible");
  assertEq(imp?.result.occupation, "Impairment-Related Work Expenses", "f2106 impairment occ");
  assertEq(imp?.result.schedule1Line12Cents, 0, "f2106 impairment line12=0");
  assertEq(imp?.result.scheduleALine16Cents, 50_000, "f2106 impairment schedA=50k");

  assertEq(calculateForm3903(undefined, math), undefined, "f3903 undef");
  assertEq(calculateForm3903({ activeDutyMilitaryOrder: true, householdGoodsCents: 0, travelAndLodgingCents: 0, employerReimbursementsCents: 0 }, math), undefined, "f3903 zero");
  const f3903NonMil = calculateForm3903({ activeDutyMilitaryOrder: false, householdGoodsCents: 100_000, travelAndLodgingCents: 50_000, employerReimbursementsCents: 20_000 }, math);
  assertEq(f3903NonMil?.result.eligible, false, "f3903 non-mil ineligible");
  assertEq(f3903NonMil?.result.line5DeductionCents, 0, "f3903 non-mil ded=0");
  assertEq(f3903NonMil?.warnings[0]?.code, "FORM_3903_NON_MILITARY_INELIGIBLE", "f3903 non-mil warning");
  const f3903ReimbOnly = calculateForm3903({ activeDutyMilitaryOrder: false, householdGoodsCents: 0, travelAndLodgingCents: 0, employerReimbursementsCents: 10_000 }, math);
  assertEq(f3903ReimbOnly?.warnings.length, 0, "f3903 reimb only no warning");
  const f3903Mil = calculateForm3903({ activeDutyMilitaryOrder: true, householdGoodsCents: 100_000, travelAndLodgingCents: 50_000, employerReimbursementsCents: 200_000 }, math);
  assertEq(f3903Mil?.result.line5DeductionCents, 0, "f3903 mil clamped 0");
  const f3903MilPos = calculateForm3903({ activeDutyMilitaryOrder: true, householdGoodsCents: 100_000, travelAndLodgingCents: 50_000, employerReimbursementsCents: 20_000 }, math);
  assertEq(f3903MilPos?.result.schedule1Line14Cents, 130_000, "f3903 mil line14");

  assertEq(calculateLegalFeeAdjustments(undefined, math), undefined, "legal undef");
  assertEq(calculateLegalFeeAdjustments({ discriminationLegalFeesCents: 0, discriminationTaxableAwardCents: 100, whistleblowerLegalFeesCents: 0, whistleblowerTaxableAwardCents: 100 }, math), undefined, "legal zero");
  const legalCap = calculateLegalFeeAdjustments({ discriminationLegalFeesCents: 100_000, discriminationTaxableAwardCents: 60_000, whistleblowerLegalFeesCents: 80_000, whistleblowerTaxableAwardCents: 50_000 }, math);
  assertEq(legalCap?.result.schedule1Line24hCents, 60_000, "legal 24h capped");
  assertEq(legalCap?.result.schedule1Line24iCents, 50_000, "legal 24i capped");
  assertEq(legalCap?.result.totalDeductionCents, 110_000, "legal total");
  assertEq(legalCap?.warnings.length, 2, "legal 2 cap warnings");
  const legalUncap = calculateLegalFeeAdjustments({ discriminationLegalFeesCents: 50_000, discriminationTaxableAwardCents: 50_000, whistleblowerLegalFeesCents: 40_000, whistleblowerTaxableAwardCents: 40_000 }, math);
  assertEq(legalUncap?.warnings.length, 0, "legal equal award 0 warnings");

  assertEq(calculateEducatorExcessItemizedCents(undefined, p26s, math).excessCents, 0, "educator undef");
  assertEq(calculateEducatorExcessItemizedCents({ primaryEligibleEducator: true, primaryExpensesCents: 100_000, spouseEligibleEducator: false, spouseExpensesCents: 0 }, p25s, math).excessCents, 0, "educator 2025=0");
  const ed26 = calculateEducatorExcessItemizedCents({ primaryEligibleEducator: true, primaryExpensesCents: 50_000, spouseEligibleEducator: true, spouseExpensesCents: 60_000 }, p26mfj, math);
  assertEq(ed26.excessCents, 40_000, "educator 2026 mfj excess");
  assertEq(ed26.warnings[0]?.code, "EDUCATOR_EXCESS_ITEMIZED_2026", "educator 2026 warning");
  const ed26Single = calculateEducatorExcessItemizedCents({ primaryEligibleEducator: false, primaryExpensesCents: 50_000, spouseEligibleEducator: true, spouseExpensesCents: 60_000 }, p26s, math);
  assertEq(ed26Single.excessCents, 0, "educator 2026 single ignores spouse and ineligible primary");
  assertEq(ed26Single.warnings.length, 0, "educator 0 excess 0 warnings");

  const evalAll = evaluateSpecialAdjustmentsForIncome(
    {
      form2106: { ...base2106, category: "impairment_related", otherBusinessExpensesCents: 25_000 },
      form3903: { activeDutyMilitaryOrder: true, householdGoodsCents: 100_000, travelAndLodgingCents: 0, employerReimbursementsCents: 0 },
      legalFeeAdjustments: { discriminationLegalFeesCents: 10_000, discriminationTaxableAwardCents: 20_000, whistleblowerLegalFeesCents: 5_000, whistleblowerTaxableAwardCents: 20_000 },
      educatorExpenses: { primaryEligibleEducator: true, primaryExpensesCents: 50_000, spouseEligibleEducator: false, spouseExpensesCents: 0 },
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box12: [{ code: "H", amountCents: 800_000 }] }],
    },
    5_000_000,
    p26s,
    math,
  );
  assertEq(evalAll.schedule1Line24fCents, 700_000, "specialEval 24f capped at 7k");
  assertEq(evalAll.totalAboveLineCents, 815_000, "specialEval totalAboveLine");
  assertEq(evalAll.specialLine16Extras.impairmentRelatedWorkExpensesCents, 25_000, "specialEval line16 imp");
  assertEq(evalAll.specialLine16Extras.excessEducatorExpensesCents, 15_000, "specialEval line16 ed");
  assertEq(evalAll.warnings.some((w) => w.code === "SECTION_501C18D_DEDUCTION_CAPPED"), true, "specialEval 501c18d cap warning");

  const evalEmpty = evaluateSpecialAdjustmentsForIncome({ w2s: [] }, 5_000_000, p25s, math);
  assertEq(evalEmpty.totalAboveLineCents, 0, "specialEval empty=0");
  assertEq(evalEmpty.section501c18d, undefined, "specialEval empty 501c18d undef");
  assertEq("section501c18d" in evalEmpty, false, "specialEval empty omits section501c18d key");
  assertEq(evalEmpty.specialLine16Extras.impairmentRelatedWorkExpensesCents, 0, "specialEval empty imp=0");
  assertEq(evalEmpty.warnings.length, 0, "specialEval empty 0 warnings");

  const evalUncapped501c18d = evaluateSpecialAdjustmentsForIncome(
    { w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box12: [{ code: "H", amountCents: 100_000 }] }] },
    5_000_000,
    p25s,
    math,
  );
  assertEq(evalUncapped501c18d.schedule1Line24fCents, 100_000, "specialEval uncapped 24f");
  assertEq(evalUncapped501c18d.warnings.length, 0, "specialEval uncapped 501c18d 0 warnings");

  const f2106Edge22 = calculateForm2106(
    {
      ...base2106,
      reservistMilesFromHome: 150,
      vehicleExpenses: {
        availableForPersonalUseOffDuty: false,
        anotherVehicleAvailableForPersonalUse: false,
        hasEvidenceToSupportDeduction: true,
        vehicles: [
          { datePlacedInService: "2022-01-01", method: "standard_mileage", totalMiles: 100, businessMiles: 100, commutingMiles: 0, averageDailyCommutingMiles: 0 },
          { datePlacedInService: "2022-07-01", method: "standard_mileage", totalMiles: 100, businessMiles: 100, commutingMiles: 0, averageDailyCommutingMiles: 0, businessMilesSecondHalf2022: 100 },
          { datePlacedInService: "2022-07-01", method: "standard_mileage", totalMiles: 100, businessMiles: 100, commutingMiles: 0, averageDailyCommutingMiles: 0, businessMilesSecondHalf2022: 1 },
          { datePlacedInService: "2022-01-01", method: "actual", totalMiles: 1, businessMiles: 1, commutingMiles: 0, averageDailyCommutingMiles: 0, gasOilRepairsInsuranceCents: 100, vehicleRentalsCents: 0, inclusionAmountCents: 0, employerProvidedVehicleValueCents: 0, depreciationCents: 1 },
          { datePlacedInService: "2022-01-01", method: "standard_mileage", totalMiles: 1, businessMiles: 1, commutingMiles: 0, averageDailyCommutingMiles: 0, businessMilesSecondHalf2022: 0 },
        ],
      },
    },
    5_000_000,
    p22s,
    math,
  );
  assertEq(f2106Edge22?.result.partII?.vehicles[0]?.standardMileageCents, 5_850, "f2106 2022 undef secondHalf");
  assertEq(f2106Edge22?.result.partII?.vehicles[1]?.standardMileageCents, 6_250, "f2106 2022 all secondHalf firstMiles=0");
  assertEq(f2106Edge22?.result.partII?.vehicles[2]?.standardMileageCents, 5_855, "f2106 2022 secondHalf=1");
  assertEq(f2106Edge22?.result.partII?.vehicles[3]?.sectionC?.line27BusinessPortionCents, 100, "f2106 actual 1mi=100");
  assertEq(f2106Edge22?.result.partII?.vehicles[4]?.standardMileageCents, 59, "f2106 2022 firstMiles=1");
  assertEq(f2106Edge22?.result.partII?.hasSectionDDepreciation, true, "f2106 dep=1 hasSectionD");
  assertEq(f2106Edge22?.result.scheduleALine16Cents, 0, "f2106 reservist schedA=0");

  assertEq(calculateForm2106({ ...base2106, travelExpensesCents: 1, reservistMilesFromHome: 50 }, 5_000_000, p25s, math)?.warnings.length, 1, "f2106 reservist line10=1 warns");
  assertEq(calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 1, performingArtistEmployerCount: 2, performingArtistMinEmployerWagesCents: 20_000, performingArtistGrossIncomeCents: 1 }, 1_000_000, p25s, math)?.result.eligible, true, "f2106 PA gross=1 line10=1 eligible");
  assertEq(calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 100, employerReimbursementsCents: 100 }, 1_000_000, p25s, math)?.warnings.length, 0, "f2106 PA line10=0 no warning");
  assertEq(calculateForm2106({ ...base2106, category: "performing_artist", travelExpensesCents: 1 }, 1_000_000, p25s, math)?.warnings.length, 1, "f2106 PA line10=1 warns");
  assertEq(calculateForm2106({ ...base2106, category: "impairment_related", otherBusinessExpensesCents: 100, employerReimbursementsCents: 100 }, 5_000_000, p25s, math)?.result.eligible, false, "f2106 imp line10=0 ineligible");
  assertEq(calculateForm2106({ ...base2106, category: "impairment_related", otherBusinessExpensesCents: 1 }, 5_000_000, p25s, math)?.result.eligible, true, "f2106 imp line10=1 eligible");
  assertEq(calculateForm3903({ activeDutyMilitaryOrder: false, householdGoodsCents: 1, travelAndLodgingCents: 0, employerReimbursementsCents: 0 }, math)?.warnings.length, 1, "f3903 non-mil 1c warns");
  assertEq(calculateLegalFeeAdjustments({ discriminationLegalFeesCents: 100, discriminationTaxableAwardCents: 100, whistleblowerLegalFeesCents: 0, whistleblowerTaxableAwardCents: 0 }, math)?.result.schedule1Line24hCents, 100, "legal disc only defined");
  const ed1p = calculateEducatorExcessItemizedCents({ primaryEligibleEducator: true, primaryExpensesCents: 35_001, spouseEligibleEducator: true, spouseExpensesCents: 0 }, p26mfj, math);
  assertEq(ed1p.excessCents, 1, "educator 1c primary excess");
  assertEq(ed1p.warnings.length, 1, "educator 1c warning");
  const ed1s = calculateEducatorExcessItemizedCents({ primaryEligibleEducator: true, primaryExpensesCents: 0, spouseEligibleEducator: true, spouseExpensesCents: 35_001 }, p26mfj, math);
  assertEq(ed1s.excessCents, 1, "educator 1c spouse excess");

  const paValid = {
    ...base2106,
    category: "performing_artist",
    travelExpensesCents: 20_000,
    performingArtistEmployerCount: 2,
    performingArtistMinEmployerWagesCents: 20_000,
    performingArtistGrossIncomeCents: 100_000,
    livedApartAllYear: false,
  };
  assertEq(calculateForm2106(paValid, 1_000_000, taxParamsFor(2025, "mfj"), math)?.result.eligible, true, "f2106 PA mfj livedApart false");
  assertEq(calculateForm2106(paValid, 1_000_000, taxParamsFor(2025, "hoh"), math)?.result.eligible, true, "f2106 PA hoh livedApart false");
}
