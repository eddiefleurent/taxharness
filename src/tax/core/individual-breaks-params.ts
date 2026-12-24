import type { FilingStatus, TaxYear } from "./schemas.js";
import { type SeRetirementYearParams, seRet } from "./se-retirement-params.js";

const d = (dollars: number): number => Math.round(dollars * 100);

interface StudentLoanPhaseout {
  startCents: number;
  endCents: number;
}

interface SaversCreditAgiLimits {
  fiftyPercentCents: number;
  twentyPercentCents: number;
  tenPercentCents: number;
}

interface AdoptionCreditYearParams {
  maxCreditCents: number;
  phaseoutStartCents: number;
  phaseoutEndCents: number;
  refundableCapCents: number;
  carryforwardYears: number;
}

export interface IraPhaseoutRange {
  startCents: number;
  endCents: number;
}

export interface IraStatusRules {
  coveredPhaseout: IraPhaseoutRange;
  nonCoveredSpouseCoveredPhaseout: IraPhaseoutRange | null;
  rothPhaseout: IraPhaseoutRange;
  mfsLivedApartUsesSingleRules: boolean;
  allowsSpousalIra: boolean;
}

interface IraYearParams {
  contributionLimitCents: number;
  catchUpLimitCents: number;
  byStatus: Record<FilingStatus, IraStatusRules>;
}

interface Section179StatusLimit {
  dollarLimitCents: number;
  phaseoutThresholdCents: number;
  allocationSharePercent: number;
}

interface BonusDepreciationYearParams {
  defaultRatePercent: number;
  preJan20RatePercent?: number;
}

interface Irc280fVehicleYearParams {
  heavySuvSection179CapCents: number;
  passengerAutoYear1WithBonusCents: number;
  passengerAutoYear1WithoutBonusCents: number;
  passengerAutoYear2Cents: number;
  passengerAutoYear3Cents: number;
  passengerAutoYear4PlusCents: number;
}

interface Form4562YearParams {
  section179: Record<FilingStatus, Section179StatusLimit>;
  bonusDepreciation: BonusDepreciationYearParams;
  irc280f: Irc280fVehicleYearParams;
}

type Form8815Phaseout = StudentLoanPhaseout;

type Form5695PartIIRegime = "pre_ira_2022" | "ira_2023_2025" | "repealed_2026";

export interface Form5695YearParams {
  partIPropertyActive: boolean;
  partICarryforwardAllowed: boolean;
  partIRatePercent: number;
  batteryStorageEligible: boolean;
  batteryStorageMinKwh: number;
  fuelCellCapPerHalfKwCents: number;
  partIIActive: boolean;
  partIIRegime: Form5695PartIIRegime;
  partIIRatePercent: number;
  generalAnnualCapCents: number;
  exteriorDoorPerDoorCapCents: number;
  exteriorDoorsMaxCapCents: number;
  windowsAndSkylightsCapCents: number;
  homeEnergyAuditCapCents: number;
  residentialEnergyPropertyItemCapCents: number;
  furnaceOrBoilerCapCents: number;
  heatPumpAndBiomassAnnualCapCents: number;
}

interface IndividualBreaksYearParams {
  sources: { revenueProcedure: string; retirementNotice: string };
  educatorExpenseCapCents: number;
  studentLoanInterestMaxCents: number;
  studentLoanPhaseout: Record<FilingStatus, StudentLoanPhaseout | null>;
  saversContributionBaseCents: number;
  saversCredit: Record<FilingStatus, SaversCreditAgiLimits>;
  adoption: AdoptionCreditYearParams;
  adoptionAllowedByStatus: Record<FilingStatus, boolean>;
  adoptionCarryforwardNeedsJointOriginByStatus: Record<FilingStatus, boolean>;
  seRetirement: SeRetirementYearParams;
  ira: IraYearParams;
  qcdAnnualCapCents: number;
  form4562: Form4562YearParams;
  form5695: Form5695YearParams;
  form8815Phaseout: Record<FilingStatus, Form8815Phaseout | null>;
}

const sl = (start: number, end: number): StudentLoanPhaseout => ({ startCents: d(start), endCents: d(end) });
const s179 = (dollarLimit: number, phaseoutThreshold: number, allocationSharePercent: number): Section179StatusLimit => ({
  dollarLimitCents: d(dollarLimit),
  phaseoutThresholdCents: d(phaseoutThreshold),
  allocationSharePercent,
});
const v280f = (suv: number, y1Bonus: number, y1NoBonus: number, y2: number, y3: number, y4: number): Irc280fVehicleYearParams => ({
  heavySuvSection179CapCents: d(suv),
  passengerAutoYear1WithBonusCents: d(y1Bonus),
  passengerAutoYear1WithoutBonusCents: d(y1NoBonus),
  passengerAutoYear2Cents: d(y2),
  passengerAutoYear3Cents: d(y3),
  passengerAutoYear4PlusCents: d(y4),
});
const f8815 = (start: number, end: number): Form8815Phaseout => ({ startCents: d(start), endCents: d(end) });
const sv = (fifty: number, twenty: number, ten: number): SaversCreditAgiLimits => ({
  fiftyPercentCents: d(fifty),
  twentyPercentCents: d(twenty),
  tenPercentCents: d(ten),
});
const adoption = (max: number, start: number, end: number, refundable: number): AdoptionCreditYearParams => ({
  maxCreditCents: d(max),
  phaseoutStartCents: d(start),
  phaseoutEndCents: d(end),
  refundableCapCents: d(refundable),
  carryforwardYears: 5,
});

const iraRange = (start: number, end: number): IraPhaseoutRange => ({ startCents: d(start), endCents: d(end) });
const MFS_IRA_PHASEOUT: IraPhaseoutRange = iraRange(0, 10_000);
const iraYear = (
  limit: number,
  catchUp: number,
  single: [number, number],
  mfjCovered: [number, number],
  mfjNonCovered: [number, number],
  rothSingle: [number, number],
  rothMfj: [number, number],
): IraYearParams => ({
  contributionLimitCents: d(limit),
  catchUpLimitCents: d(catchUp),
  byStatus: {
    single: {
      coveredPhaseout: iraRange(single[0], single[1]),
      nonCoveredSpouseCoveredPhaseout: null,
      rothPhaseout: iraRange(rothSingle[0], rothSingle[1]),
      mfsLivedApartUsesSingleRules: false,
      allowsSpousalIra: false,
    },
    hoh: {
      coveredPhaseout: iraRange(single[0], single[1]),
      nonCoveredSpouseCoveredPhaseout: null,
      rothPhaseout: iraRange(rothSingle[0], rothSingle[1]),
      mfsLivedApartUsesSingleRules: false,
      allowsSpousalIra: false,
    },
    mfj: {
      coveredPhaseout: iraRange(mfjCovered[0], mfjCovered[1]),
      nonCoveredSpouseCoveredPhaseout: iraRange(mfjNonCovered[0], mfjNonCovered[1]),
      rothPhaseout: iraRange(rothMfj[0], rothMfj[1]),
      mfsLivedApartUsesSingleRules: false,
      allowsSpousalIra: true,
    },
    mfs: {
      coveredPhaseout: MFS_IRA_PHASEOUT,
      nonCoveredSpouseCoveredPhaseout: MFS_IRA_PHASEOUT,
      rothPhaseout: MFS_IRA_PHASEOUT,
      mfsLivedApartUsesSingleRules: true,
      allowsSpousalIra: false,
    },
  },
});

const ADOPTION_ALLOWED_BY_STATUS: Record<FilingStatus, boolean> = { single: true, hoh: true, mfj: true, mfs: false };
const ADOPTION_CARRYFORWARD_NEEDS_JOINT_ORIGIN_BY_STATUS: Record<FilingStatus, boolean> = {
  single: false,
  hoh: false,
  mfj: false,
  mfs: true,
};
const STUDENT_LOAN_INTEREST_MAX_CENTS = d(2_500);
const SAVERS_CONTRIBUTION_BASE_CENTS = d(2_000);
const FORM_5695_IRA_2023_TO_2025: Form5695YearParams = {
  partIPropertyActive: true,
  partICarryforwardAllowed: true,
  partIRatePercent: 30,
  batteryStorageEligible: true,
  batteryStorageMinKwh: 3,
  fuelCellCapPerHalfKwCents: d(500),
  partIIActive: true,
  partIIRegime: "ira_2023_2025",
  partIIRatePercent: 30,
  generalAnnualCapCents: d(1_200),
  exteriorDoorPerDoorCapCents: d(250),
  exteriorDoorsMaxCapCents: d(500),
  windowsAndSkylightsCapCents: d(600),
  homeEnergyAuditCapCents: d(150),
  residentialEnergyPropertyItemCapCents: d(600),
  furnaceOrBoilerCapCents: d(600),
  heatPumpAndBiomassAnnualCapCents: d(2_000),
};
const FORM_5695_2022: Form5695YearParams = {
  ...FORM_5695_IRA_2023_TO_2025,
  batteryStorageEligible: false,
  partIIActive: true,
  partIIRegime: "pre_ira_2022",
  partIIRatePercent: 10,
  generalAnnualCapCents: d(500),
  exteriorDoorPerDoorCapCents: d(500),
  exteriorDoorsMaxCapCents: d(500),
  windowsAndSkylightsCapCents: d(200),
  homeEnergyAuditCapCents: 0,
  residentialEnergyPropertyItemCapCents: d(300),
  furnaceOrBoilerCapCents: d(150),
  heatPumpAndBiomassAnnualCapCents: d(300),
};
const FORM_5695_2026_OBBB_SUNSET: Form5695YearParams = {
  ...FORM_5695_IRA_2023_TO_2025,
  partIPropertyActive: false,
  batteryStorageEligible: false,
  partIIActive: false,
  partIIRegime: "repealed_2026",
};

export const INDIVIDUAL_BREAKS_PARAMS: Record<TaxYear, IndividualBreaksYearParams> = {
  2022: {
    sources: { revenueProcedure: "Rev. Proc. 2021-45", retirementNotice: "Notice 2021-61" },
    educatorExpenseCapCents: d(300),
    studentLoanInterestMaxCents: STUDENT_LOAN_INTEREST_MAX_CENTS,
    studentLoanPhaseout: { single: sl(70_000, 85_000), hoh: sl(70_000, 85_000), mfj: sl(145_000, 175_000), mfs: null },
    saversContributionBaseCents: SAVERS_CONTRIBUTION_BASE_CENTS,
    saversCredit: {
      single: sv(20_500, 22_000, 34_000),
      hoh: sv(30_750, 33_000, 51_000),
      mfj: sv(41_000, 44_000, 68_000),
      mfs: sv(20_500, 22_000, 34_000),
    },
    adoption: adoption(14_890, 223_410, 263_410, 0),
    adoptionAllowedByStatus: ADOPTION_ALLOWED_BY_STATUS,
    adoptionCarryforwardNeedsJointOriginByStatus: ADOPTION_CARRYFORWARD_NEEDS_JOINT_ORIGIN_BY_STATUS,
    seRetirement: seRet(61_000, 20_500, 6_500, 0, 14_000, 3_000, 0, 0, 0, 0, 0),
    ira: iraYear(6_000, 1_000, [68_000, 78_000], [109_000, 129_000], [204_000, 214_000], [129_000, 144_000], [204_000, 214_000]),
    qcdAnnualCapCents: d(100_000),
    form4562: {
      section179: {
        single: s179(1_080_000, 2_700_000, 100),
        hoh: s179(1_080_000, 2_700_000, 100),
        mfj: s179(1_080_000, 2_700_000, 100),
        mfs: s179(1_080_000, 2_700_000, 50),
      },
      bonusDepreciation: { defaultRatePercent: 100 },
      irc280f: v280f(27_000, 19_200, 11_200, 18_000, 10_800, 6_460),
    },
    form5695: FORM_5695_2022,
    form8815Phaseout: { single: f8815(85_800, 100_800), hoh: f8815(85_800, 100_800), mfj: f8815(128_650, 158_650), mfs: null },
  },
  2023: {
    sources: { revenueProcedure: "Rev. Proc. 2022-38", retirementNotice: "Notice 2022-55" },
    educatorExpenseCapCents: d(300),
    studentLoanInterestMaxCents: STUDENT_LOAN_INTEREST_MAX_CENTS,
    studentLoanPhaseout: { single: sl(75_000, 90_000), hoh: sl(75_000, 90_000), mfj: sl(155_000, 185_000), mfs: null },
    saversContributionBaseCents: SAVERS_CONTRIBUTION_BASE_CENTS,
    saversCredit: {
      single: sv(21_750, 23_750, 36_500),
      hoh: sv(32_625, 35_625, 54_750),
      mfj: sv(43_500, 47_500, 73_000),
      mfs: sv(21_750, 23_750, 36_500),
    },
    adoption: adoption(15_950, 239_230, 279_230, 0),
    adoptionAllowedByStatus: ADOPTION_ALLOWED_BY_STATUS,
    adoptionCarryforwardNeedsJointOriginByStatus: ADOPTION_CARRYFORWARD_NEEDS_JOINT_ORIGIN_BY_STATUS,
    seRetirement: seRet(66_000, 22_500, 7_500, 0, 15_500, 3_500, 0, 0, 0, 0, 0),
    ira: iraYear(6_500, 1_000, [73_000, 83_000], [116_000, 136_000], [218_000, 228_000], [138_000, 153_000], [218_000, 228_000]),
    qcdAnnualCapCents: d(100_000),
    form4562: {
      section179: {
        single: s179(1_160_000, 2_890_000, 100),
        hoh: s179(1_160_000, 2_890_000, 100),
        mfj: s179(1_160_000, 2_890_000, 100),
        mfs: s179(1_160_000, 2_890_000, 50),
      },
      bonusDepreciation: { defaultRatePercent: 80 },
      irc280f: v280f(28_900, 20_200, 12_200, 19_500, 11_700, 6_960),
    },
    form5695: FORM_5695_IRA_2023_TO_2025,
    form8815Phaseout: { single: f8815(91_850, 106_850), hoh: f8815(91_850, 106_850), mfj: f8815(137_800, 167_800), mfs: null },
  },
  2024: {
    sources: { revenueProcedure: "Rev. Proc. 2023-34", retirementNotice: "Notice 2023-75" },
    educatorExpenseCapCents: d(300),
    studentLoanInterestMaxCents: STUDENT_LOAN_INTEREST_MAX_CENTS,
    studentLoanPhaseout: { single: sl(80_000, 95_000), hoh: sl(80_000, 95_000), mfj: sl(165_000, 195_000), mfs: null },
    saversContributionBaseCents: SAVERS_CONTRIBUTION_BASE_CENTS,
    saversCredit: {
      single: sv(23_000, 25_000, 38_250),
      hoh: sv(34_500, 37_500, 57_375),
      mfj: sv(46_000, 50_000, 76_500),
      mfs: sv(23_000, 25_000, 38_250),
    },
    adoption: adoption(16_810, 252_150, 292_150, 0),
    adoptionAllowedByStatus: ADOPTION_ALLOWED_BY_STATUS,
    adoptionCarryforwardNeedsJointOriginByStatus: ADOPTION_CARRYFORWARD_NEEDS_JOINT_ORIGIN_BY_STATUS,
    seRetirement: seRet(69_000, 23_000, 7_500, 0, 16_000, 3_500, 0, 0, 17_600, 3_850, 0),
    ira: iraYear(7_000, 1_000, [77_000, 87_000], [123_000, 143_000], [230_000, 240_000], [146_000, 161_000], [230_000, 240_000]),
    qcdAnnualCapCents: d(105_000),
    form4562: {
      section179: {
        single: s179(1_220_000, 3_050_000, 100),
        hoh: s179(1_220_000, 3_050_000, 100),
        mfj: s179(1_220_000, 3_050_000, 100),
        mfs: s179(1_220_000, 3_050_000, 50),
      },
      bonusDepreciation: { defaultRatePercent: 60 },
      irc280f: v280f(30_500, 20_400, 12_400, 19_800, 11_900, 7_160),
    },
    form5695: FORM_5695_IRA_2023_TO_2025,
    form8815Phaseout: { single: f8815(96_800, 111_800), hoh: f8815(96_800, 111_800), mfj: f8815(145_200, 175_200), mfs: null },
  },
  2025: {
    sources: { revenueProcedure: "Rev. Proc. 2024-40", retirementNotice: "Notice 2024-80" },
    educatorExpenseCapCents: d(300),
    studentLoanInterestMaxCents: STUDENT_LOAN_INTEREST_MAX_CENTS,
    studentLoanPhaseout: { single: sl(85_000, 100_000), hoh: sl(85_000, 100_000), mfj: sl(170_000, 200_000), mfs: null },
    saversContributionBaseCents: SAVERS_CONTRIBUTION_BASE_CENTS,
    saversCredit: {
      single: sv(23_750, 25_500, 39_500),
      hoh: sv(35_625, 38_250, 59_250),
      mfj: sv(47_500, 51_000, 79_000),
      mfs: sv(23_750, 25_500, 39_500),
    },
    adoption: adoption(17_280, 259_190, 299_190, 5_000),
    adoptionAllowedByStatus: ADOPTION_ALLOWED_BY_STATUS,
    adoptionCarryforwardNeedsJointOriginByStatus: ADOPTION_CARRYFORWARD_NEEDS_JOINT_ORIGIN_BY_STATUS,
    seRetirement: seRet(70_000, 23_500, 7_500, 11_250, 16_500, 3_500, 5_250, 0, 17_600, 3_850, 5_250),
    ira: iraYear(7_000, 1_000, [79_000, 89_000], [126_000, 146_000], [236_000, 246_000], [150_000, 165_000], [236_000, 246_000]),
    qcdAnnualCapCents: d(108_000),
    form4562: {
      section179: {
        single: s179(2_500_000, 4_000_000, 100),
        hoh: s179(2_500_000, 4_000_000, 100),
        mfj: s179(2_500_000, 4_000_000, 100),
        mfs: s179(2_500_000, 4_000_000, 50),
      },
      bonusDepreciation: { defaultRatePercent: 100, preJan20RatePercent: 40 },
      irc280f: v280f(31_300, 20_200, 12_200, 19_600, 11_800, 7_060),
    },
    form5695: FORM_5695_IRA_2023_TO_2025,
    form8815Phaseout: { single: f8815(99_500, 114_500), hoh: f8815(99_500, 114_500), mfj: f8815(149_250, 179_250), mfs: null },
  },
  2026: {
    sources: { revenueProcedure: "Rev. Proc. 2025-32", retirementNotice: "Notice 2025-67" },
    educatorExpenseCapCents: d(350),
    studentLoanInterestMaxCents: STUDENT_LOAN_INTEREST_MAX_CENTS,
    studentLoanPhaseout: { single: sl(85_000, 100_000), hoh: sl(85_000, 100_000), mfj: sl(175_000, 205_000), mfs: null },
    saversContributionBaseCents: SAVERS_CONTRIBUTION_BASE_CENTS,
    saversCredit: {
      single: sv(24_250, 26_250, 40_250),
      hoh: sv(36_375, 39_375, 60_375),
      mfj: sv(48_500, 52_500, 80_500),
      mfs: sv(24_250, 26_250, 40_250),
    },
    adoption: adoption(17_670, 265_080, 305_080, 5_120),
    adoptionAllowedByStatus: ADOPTION_ALLOWED_BY_STATUS,
    adoptionCarryforwardNeedsJointOriginByStatus: ADOPTION_CARRYFORWARD_NEEDS_JOINT_ORIGIN_BY_STATUS,
    seRetirement: seRet(72_000, 24_500, 8_000, 11_250, 17_000, 4_000, 5_250, 150_000, 18_100, 3_850, 5_250),
    ira: iraYear(7_500, 1_100, [81_000, 91_000], [129_000, 149_000], [242_000, 252_000], [153_000, 168_000], [242_000, 252_000]),
    qcdAnnualCapCents: d(111_000),
    form4562: {
      section179: {
        single: s179(2_560_000, 4_090_000, 100),
        hoh: s179(2_560_000, 4_090_000, 100),
        mfj: s179(2_560_000, 4_090_000, 100),
        mfs: s179(2_560_000, 4_090_000, 50),
      },
      bonusDepreciation: { defaultRatePercent: 100, preJan20RatePercent: 20 },
      irc280f: v280f(32_000, 20_300, 12_300, 19_800, 11_900, 7_160),
    },
    form5695: FORM_5695_2026_OBBB_SUNSET,
    form8815Phaseout: { single: f8815(101_800, 116_800), hoh: f8815(101_800, 116_800), mfj: f8815(152_650, 182_650), mfs: null },
  },
};

export function individualBreaksParamsFor(taxYear: TaxYear): IndividualBreaksYearParams {
  return INDIVIDUAL_BREAKS_PARAMS[taxYear];
}

export * from "./health-giving-params.js";
