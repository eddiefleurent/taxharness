import type { EngineWarning } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, roundRationalHalfUpToCents, sumSafeCents } from "./core/money.js";
import { businessInvestorParamsFor, type ReturnTaxParams } from "./core/params.js";
import type {
  FilingStatus,
  Form2106Category,
  Form2106Input,
  Form3903Input,
  LegalFeeAdjustmentInput,
  TaxReturnInput,
} from "./core/schemas.js";
import { evaluateSection501c18d, type Section501c18dResult } from "./core/w2-box12-evidence.js";

const PERFORMING_ARTIST_AGI_CAP_CENTS = 1_600_000;
const PERFORMING_ARTIST_MIN_WAGES_CENTS = 20_000;
const RESERVIST_MIN_MILES = 100;
const MFS_REQUIRES_LIVED_APART: Record<FilingStatus, boolean> = { single: false, mfj: false, hoh: false, mfs: true };

export interface Form2106Result {
  category: Form2106Category;
  owner: "primary" | "spouse";
  occupation: string;
  eligible: boolean;
  line1VehicleCents: number;
  partII?: ReturnType<typeof computeForm2106PartII>;
  line2ParkingTollsCents: number;
  line3TravelCents: number;
  line4OtherBusinessCents: number;
  line5MealsCents: number;
  line6ColACents: number;
  line6ColBCents: number;
  line7ColACents: number;
  line7ColBCents: number;
  line8ColACents: number;
  line8ColBCents: number;
  line9ColACents: number;
  line9ColBCents: number;
  line10TotalCents: number;
  schedule1Line12Cents: number;
  scheduleALine16Cents: number;
}

export interface Form3903Result {
  activeDutyMilitaryOrder: boolean;
  eligible: boolean;
  line1HouseholdGoodsCents: number;
  line2TravelLodgingCents: number;
  line3TotalExpensesCents: number;
  line4ReimbursementsCents: number;
  line5DeductionCents: number;
  schedule1Line14Cents: number;
}

export interface LegalFeeAdjustmentsResult {
  discriminationLegalFeesCents: number;
  discriminationTaxableAwardCents: number;
  schedule1Line24hCents: number;
  whistleblowerLegalFeesCents: number;
  whistleblowerTaxableAwardCents: number;
  schedule1Line24iCents: number;
  totalDeductionCents: number;
}

function computeForm2106PartII(vInput: NonNullable<Form2106Input["vehicleExpenses"]>, params: ReturnTaxParams, math: LineMath) {
  const mileage = businessInvestorParamsFor(params.taxYear).mileage;
  const vehicles = vInput.vehicles.map((v) => {
    const [yearPlacedInService = "", monthPlacedInService = "", dayPlacedInService = ""] = v.datePlacedInService.split("-");
    const businessMiles = Math.min(v.businessMiles, v.totalMiles);
    const sectionA = {
      datePlacedInService: v.datePlacedInService,
      monthPlacedInService,
      dayPlacedInService,
      yearPlacedInService,
      method: v.method,
      totalMiles: v.totalMiles,
      businessMiles,
      businessUsePercent: roundRationalHalfUpToCents(BigInt(businessMiles) * 10_000n, BigInt(v.totalMiles)) / 100,
      averageDailyCommutingMiles: v.averageDailyCommutingMiles,
      commutingMiles: v.commutingMiles,
      otherMiles: Math.max(0, v.totalMiles - businessMiles - v.commutingMiles),
    };
    if (v.method === "standard_mileage") {
      const secondMiles = Math.min(v.businessMilesSecondHalf2022 ?? 0, businessMiles);
      const firstMiles = mileage.secondHalfCentsPerMileTenths !== undefined ? Math.max(0, businessMiles - secondMiles) : businessMiles;
      const firstCents = firstMiles > 0 ? math.roundRational(BigInt(firstMiles) * BigInt(mileage.centsPerMileTenths), 10n) : 0;
      const secondCents =
        secondMiles > 0 && mileage.secondHalfCentsPerMileTenths !== undefined
          ? math.roundRational(BigInt(secondMiles) * BigInt(mileage.secondHalfCentsPerMileTenths), 10n)
          : 0;
      return { sectionA, standardMileageCents: sumSafeCents([firstCents, secondCents]) };
    }
    const l23 = math.line(v.gasOilRepairsInsuranceCents);
    const l24a = math.line(v.vehicleRentalsCents);
    const l24b = math.line(v.inclusionAmountCents);
    const l24c = Math.max(0, sumSafeCents([l24a, -l24b]));
    const l25 = math.line(v.employerProvidedVehicleValueCents);
    const l26 = sumSafeCents([l23, l24c, l25]);
    const l27 = businessMiles > 0 ? math.roundRational(BigInt(l26) * BigInt(businessMiles), BigInt(v.totalMiles)) : 0;
    const l28 = math.line(v.depreciationCents);
    return {
      sectionA,
      standardMileageCents: 0,
      sectionC: {
        line23GasOilRepairsCents: l23,
        line24aRentalsCents: l24a,
        line24bInclusionCents: l24b,
        line24cNetRentalsCents: l24c,
        line25EmployerVehicleValueCents: l25,
        line26SubtotalCents: l26,
        line27BusinessPortionCents: l27,
        line28DepreciationCents: l28,
        line29TotalActualCents: sumSafeCents([l27, l28]),
      },
    };
  });
  const line22StandardMileageCents = sumSafeCents(vehicles.map((v) => v.standardMileageCents));
  const totalSectionCLine29Cents = sumSafeCents(vehicles.map((v) => v.sectionC?.line29TotalActualCents ?? 0));
  return {
    availableForPersonalUseOffDuty: vInput.availableForPersonalUseOffDuty,
    anotherVehicleAvailableForPersonalUse: vInput.anotherVehicleAvailableForPersonalUse,
    hasEvidenceToSupportDeduction: vInput.hasEvidenceToSupportDeduction,
    ...(vInput.evidenceIsWritten !== undefined && { evidenceIsWritten: vInput.evidenceIsWritten }),
    vehicles,
    line22StandardMileageCents,
    totalSectionCLine29Cents,
    totalVehicleExpensesCents: sumSafeCents([line22StandardMileageCents, totalSectionCLine29Cents]),
    hasSectionDDepreciation: vehicles.some((v) => (v.sectionC?.line28DepreciationCents ?? 0) > 0),
  };
}

export function calculateForm2106(
  input: Form2106Input | undefined,
  agiBeforeForm2106Cents: number,
  params: ReturnTaxParams,
  math: LineMath,
): { result: Form2106Result; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const { line, applyRationalRate } = math;
  const partII = input.vehicleExpenses ? computeForm2106PartII(input.vehicleExpenses, params, math) : undefined;
  const line1VehicleCents = partII ? partII.totalVehicleExpensesCents : line(input.vehicleExpensesCents);
  const line2ParkingTollsCents = line(input.parkingAndTollsCents);
  const line3TravelCents = line(input.travelExpensesCents);
  const line4OtherBusinessCents = line(input.otherBusinessExpensesCents);
  const line5MealsCents = line(input.mealsExpensesCents);
  const line6ColACents = sumSafeCents([line1VehicleCents, line2ParkingTollsCents, line3TravelCents, line4OtherBusinessCents]);
  const line6ColBCents = line5MealsCents;
  const line7ColACents = line(input.employerReimbursementsCents);
  const line7ColBCents = line(input.mealsReimbursementsCents);
  const line8ColACents = Math.max(0, sumSafeCents([line6ColACents, -line7ColACents]));
  const line8ColBCents = Math.max(0, sumSafeCents([line6ColBCents, -line7ColBCents]));
  const line9ColACents = line8ColACents;
  const line9ColBCents = applyRationalRate(line8ColBCents, 1n, 2n);
  const line10TotalCents = sumSafeCents([line9ColACents, line9ColBCents]);
  if (line6ColACents === 0 && line6ColBCents === 0) return undefined;

  const warnings: EngineWarning[] = [];
  let eligible = false;
  if (input.category === "reservist") {
    eligible = (input.reservistMilesFromHome ?? 0) > RESERVIST_MIN_MILES;
    if (!eligible && line10TotalCents > 0) {
      warnings.push({
        code: "FORM_2106_INELIGIBLE",
        message:
          "Armed Forces reservist travel expenses on Form 2106 require travel more than 100 miles away from home under IRC 62(a)(2)(E).",
      });
    }
  } else if (input.category === "performing_artist") {
    const employerCountOk = (input.performingArtistEmployerCount ?? 0) >= 2;
    const minWagesOk = line(input.performingArtistMinEmployerWagesCents) >= PERFORMING_ARTIST_MIN_WAGES_CENTS;
    const grossIncomeCents = line(input.performingArtistGrossIncomeCents);
    const exceedsTenPctOk = grossIncomeCents > 0 && line10TotalCents > applyRationalRate(grossIncomeCents, 1n, 10n);
    const agiOk = agiBeforeForm2106Cents <= PERFORMING_ARTIST_AGI_CAP_CENTS;
    const mfsOk = !(MFS_REQUIRES_LIVED_APART[params.filingStatus] && !input.livedApartAllYear);
    eligible = employerCountOk && minWagesOk && exceedsTenPctOk && agiOk && mfsOk;
    if (!eligible && line10TotalCents > 0) {
      warnings.push({
        code: "FORM_2106_INELIGIBLE",
        message:
          "Qualified performing artist deduction under IRC 62(b) requires at least 2 employers paying $200+, expenses over 10% of performing-arts gross income, AGI of $16,000 or less before deduction, and a joint return if married unless living apart all year.",
      });
    }
  } else {
    eligible = line10TotalCents > 0;
  }

  const schedule1Line12Cents = eligible && input.category !== "impairment_related" ? line10TotalCents : 0;
  const scheduleALine16Cents = eligible && input.category === "impairment_related" ? line10TotalCents : 0;
  const defaultOccupation =
    input.category === "reservist"
      ? "Armed Forces Reservist"
      : input.category === "performing_artist"
        ? "Qualified Performing Artist"
        : "Impairment-Related Work Expenses";

  return {
    result: {
      category: input.category,
      owner: input.owner,
      occupation: input.occupation?.trim() || defaultOccupation,
      eligible,
      line1VehicleCents,
      ...(partII && { partII }),
      line2ParkingTollsCents,
      line3TravelCents,
      line4OtherBusinessCents,
      line5MealsCents,
      line6ColACents,
      line6ColBCents,
      line7ColACents,
      line7ColBCents,
      line8ColACents,
      line8ColBCents,
      line9ColACents,
      line9ColBCents,
      line10TotalCents,
      schedule1Line12Cents,
      scheduleALine16Cents,
    },
    warnings,
  };
}

export function calculateForm3903(
  input: Form3903Input | undefined,
  math: LineMath,
): { result: Form3903Result; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const { line } = math;
  const line1HouseholdGoodsCents = line(input.householdGoodsCents);
  const line2TravelLodgingCents = line(input.travelAndLodgingCents);
  const line3TotalExpensesCents = sumSafeCents([line1HouseholdGoodsCents, line2TravelLodgingCents]);
  const line4ReimbursementsCents = line(input.employerReimbursementsCents);
  if (line3TotalExpensesCents === 0 && line4ReimbursementsCents === 0) return undefined;

  const warnings: EngineWarning[] = [];
  const eligible = input.activeDutyMilitaryOrder === true;
  if (!eligible && line3TotalExpensesCents > 0) {
    warnings.push({
      code: "FORM_3903_NON_MILITARY_INELIGIBLE",
      message:
        "Moving expenses on Form 3903 are deductible only for active-duty Armed Forces members moving pursuant to a military order (IRC 217(g)).",
    });
  }
  const line5DeductionCents = eligible ? Math.max(0, sumSafeCents([line3TotalExpensesCents, -line4ReimbursementsCents])) : 0;

  return {
    result: {
      activeDutyMilitaryOrder: input.activeDutyMilitaryOrder,
      eligible,
      line1HouseholdGoodsCents,
      line2TravelLodgingCents,
      line3TotalExpensesCents,
      line4ReimbursementsCents,
      line5DeductionCents,
      schedule1Line14Cents: line5DeductionCents,
    },
    warnings,
  };
}

export function calculateLegalFeeAdjustments(
  input: LegalFeeAdjustmentInput | undefined,
  math: LineMath,
): { result: LegalFeeAdjustmentsResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const { line } = math;
  const discriminationLegalFeesCents = line(input.discriminationLegalFeesCents);
  const discriminationTaxableAwardCents = line(input.discriminationTaxableAwardCents);
  const whistleblowerLegalFeesCents = line(input.whistleblowerLegalFeesCents);
  const whistleblowerTaxableAwardCents = line(input.whistleblowerTaxableAwardCents);
  if (discriminationLegalFeesCents === 0 && whistleblowerLegalFeesCents === 0) return undefined;

  const schedule1Line24hCents = Math.min(discriminationLegalFeesCents, discriminationTaxableAwardCents);
  const schedule1Line24iCents = Math.min(whistleblowerLegalFeesCents, whistleblowerTaxableAwardCents);
  const warnings: EngineWarning[] = [];
  if (discriminationLegalFeesCents > schedule1Line24hCents) {
    warnings.push({
      code: "LEGAL_FEES_CAPPED_AT_AWARD",
      message: `Unlawful discrimination legal fees (${formatUsd(discriminationLegalFeesCents)}) were capped at the taxable judgment or settlement (${formatUsd(discriminationTaxableAwardCents)}) under IRC 62(a)(20).`,
    });
  }
  if (whistleblowerLegalFeesCents > schedule1Line24iCents) {
    warnings.push({
      code: "LEGAL_FEES_CAPPED_AT_AWARD",
      message: `Whistleblower legal fees (${formatUsd(whistleblowerLegalFeesCents)}) were capped at the taxable award (${formatUsd(whistleblowerTaxableAwardCents)}) under IRC 62(a)(21).`,
    });
  }

  return {
    result: {
      discriminationLegalFeesCents,
      discriminationTaxableAwardCents,
      schedule1Line24hCents,
      whistleblowerLegalFeesCents,
      whistleblowerTaxableAwardCents,
      schedule1Line24iCents,
      totalDeductionCents: sumSafeCents([schedule1Line24hCents, schedule1Line24iCents]),
    },
    warnings,
  };
}

export function calculateEducatorExcessItemizedCents(
  input: TaxReturnInput["educatorExpenses"],
  params: ReturnTaxParams,
  math: LineMath,
): { excessCents: number; warnings: EngineWarning[] } {
  if (!input || params.taxYear < 2026) return { excessCents: 0, warnings: [] };
  const capCents = individualBreaksParamsFor(params.taxYear).educatorExpenseCapCents;
  const primaryExcess = input.primaryEligibleEducator ? Math.max(0, sumSafeCents([math.line(input.primaryExpensesCents), -capCents])) : 0;
  const spouseExcess =
    params.includesSpouseWages && input.spouseEligibleEducator
      ? Math.max(0, sumSafeCents([math.line(input.spouseExpensesCents), -capCents]))
      : 0;
  const excessCents = sumSafeCents([primaryExcess, spouseExcess]);
  const warnings: EngineWarning[] = [];
  if (excessCents > 0) {
    warnings.push({
      code: "EDUCATOR_EXCESS_ITEMIZED_2026",
      message: `2026 eligible educator expenses above the ${formatUsd(capCents)} per-educator above-the-line cap (${formatUsd(excessCents)}) are routed to Schedule A, line 16 when itemizing.`,
    });
  }
  return { excessCents, warnings };
}

interface SpecialAdjustmentsEval {
  form2106?: Form2106Result;
  form3903?: Form3903Result;
  legalFeeAdjustments?: LegalFeeAdjustmentsResult;
  section501c18d?: Section501c18dResult;
  schedule1Line12Cents: number;
  schedule1Line14Cents: number;
  schedule1Line24fCents: number;
  schedule1Line24hCents: number;
  schedule1Line24iCents: number;
  totalAboveLineCents: number;
  specialLine16Extras: { impairmentRelatedWorkExpensesCents: number; excessEducatorExpensesCents: number };
  warnings: EngineWarning[];
}

export function evaluateSpecialAdjustmentsForIncome(
  input: Pick<TaxReturnInput, "form2106" | "form3903" | "legalFeeAdjustments" | "educatorExpenses" | "w2s">,
  agiBeforeForm2106Cents: number,
  params: ReturnTaxParams,
  math: LineMath,
  electiveDeferrals?: { primary?: { section501c18dExcessCents?: number }; spouse?: { section501c18dExcessCents?: number } },
): SpecialAdjustmentsEval {
  const f2106 = calculateForm2106(input.form2106, agiBeforeForm2106Cents, params, math);
  const f3903 = calculateForm3903(input.form3903, math);
  const legal = calculateLegalFeeAdjustments(input.legalFeeAdjustments, math);
  const educatorExcess = calculateEducatorExcessItemizedCents(input.educatorExpenses, params, math);
  const section501c18d = evaluateSection501c18d(input.w2s, params.includesSpouseWages, math, electiveDeferrals);
  const schedule1Line12Cents = f2106?.result.schedule1Line12Cents ?? 0;
  const schedule1Line14Cents = f3903?.result.schedule1Line14Cents ?? 0;
  const schedule1Line24fCents = section501c18d?.deductionCents ?? 0;
  const schedule1Line24hCents = legal?.result.schedule1Line24hCents ?? 0;
  const schedule1Line24iCents = legal?.result.schedule1Line24iCents ?? 0;
  const section501c18dWarnings: EngineWarning[] =
    section501c18d && section501c18d.preRoundingDeductionCents < section501c18d.contributionsCents
      ? [
          {
            code: "SECTION_501C18D_DEDUCTION_CAPPED",
            message: `W-2 Box 12 code H contributions (${formatUsd(section501c18d.contributionsCents)}) are limited by the section 501(c)(18)(D) deduction cap of $7,000 or 25% of compensation and the IRC §402(g) elective deferral limit; ${formatUsd(section501c18d.deductionCents)} is deducted on Schedule 1 line 24f.`,
          },
        ]
      : [];
  return {
    ...(f2106 && { form2106: f2106.result }),
    ...(f3903 && { form3903: f3903.result }),
    ...(legal && { legalFeeAdjustments: legal.result }),
    ...(section501c18d && { section501c18d }),
    schedule1Line12Cents,
    schedule1Line14Cents,
    schedule1Line24fCents,
    schedule1Line24hCents,
    schedule1Line24iCents,
    totalAboveLineCents: sumSafeCents([
      schedule1Line12Cents,
      schedule1Line14Cents,
      schedule1Line24fCents,
      schedule1Line24hCents,
      schedule1Line24iCents,
    ]),
    specialLine16Extras: {
      impairmentRelatedWorkExpensesCents: f2106?.result.scheduleALine16Cents ?? 0,
      excessEducatorExpensesCents: educatorExcess.excessCents,
    },
    warnings: [
      ...(f2106?.warnings ?? []),
      ...(f3903?.warnings ?? []),
      ...(legal?.warnings ?? []),
      ...section501c18dWarnings,
      ...educatorExcess.warnings,
    ],
  };
}
