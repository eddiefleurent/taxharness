import { d } from "../core/index.js";
import { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxReturnInputDraft, TaxYear } from "../core/schemas.js";
import { scheduleCProfitForOwner } from "../core/self-employment.js";
import { bracketTable, computeBracketTaxCents, filerCount } from "./brackets.js";
import type { StateFederalContext } from "./types.js";

export {
  isMnRentersTaxYear,
  type MnRentersFederalContext,
  mnRentersAdditionsCents,
  mnRentersCreditBracket,
  mnRentersHouseholdIncomeCents,
} from "./mn-renters-tables.js";

interface StandardDeductionLimit {
  startCents: number;
  mfsStartCents: number;
  tenPercentCents?: number;
  mfsTenPercentCents?: number;
  fullReductionAgiCents?: number;
  mfsFullReductionAgiCents?: number;
}

export const MN_BRACKET_EDGES: Record<TaxYear, Record<FilingStatus, readonly number[]>> = {
  2022: {
    single: [28_080, 92_230, 171_220],
    mfj: [41_050, 163_060, 284_810],
    hoh: [34_570, 138_890, 227_600],
    mfs: [20_525, 81_530, 142_405],
  },
  2023: {
    single: [30_070, 98_760, 183_340],
    mfj: [43_950, 174_610, 304_970],
    hoh: [37_010, 148_730, 243_720],
    mfs: [21_975, 87_305, 152_485],
  },
  2024: {
    single: [31_690, 104_090, 193_240],
    mfj: [46_330, 184_040, 321_450],
    hoh: [39_010, 156_760, 256_880],
    mfs: [23_165, 92_020, 160_725],
  },
  2025: {
    single: [32_570, 106_990, 198_630],
    mfj: [47_620, 189_180, 330_410],
    hoh: [40_100, 161_130, 264_050],
    mfs: [23_810, 94_590, 165_205],
  },
  2026: {
    single: [33_310, 109_430, 203_150],
    mfj: [48_700, 193_480, 337_930],
    hoh: [41_010, 164_800, 270_060],
    mfs: [24_350, 96_740, 168_965],
  },
};

export const MN_RATES = [53_500, 68_000, 78_500, 98_500];

export const MN_TAX_TABLE_CEILING_CENTS: Record<TaxYear, number> = {
  2022: d(90_000),
  2023: d(90_000),
  2024: d(90_000),
  2025: d(86_800),
  2026: d(90_000),
};

export const MN_STANDARD_DEDUCTION_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(12_900), mfj: d(25_800), hoh: d(19_400), mfs: d(12_900) },
  2023: { single: d(13_825), mfj: d(27_650), hoh: d(20_800), mfs: d(13_825) },
  2024: { single: d(14_575), mfj: d(29_150), hoh: d(21_900), mfs: d(14_575) },
  2025: { single: d(14_950), mfj: d(29_900), hoh: d(22_500), mfs: d(14_950) },
  2026: { single: d(15_300), mfj: d(30_600), hoh: d(23_000), mfs: d(15_300) },
};

export const MN_AGE65_ADDITIONAL_DEDUCTION_CENTS: Record<TaxYear, { single: number; married: number }> = {
  2022: { single: d(1_700), married: d(1_350) },
  2023: { single: d(1_850), married: d(1_450) },
  2024: { single: d(1_950), married: d(1_550) },
  2025: { single: d(2_000), married: d(1_550) },
  2026: { single: d(2_000), married: d(1_600) },
};

const MN_DEPENDENT_FILER_DEDUCTION_CENTS: Record<TaxYear, { minimumCents: number; earnedAddonCents: number }> = {
  2022: { minimumCents: d(1_150), earnedAddonCents: d(350) },
  2023: { minimumCents: d(1_200), earnedAddonCents: d(350) },
  2024: { minimumCents: d(1_300), earnedAddonCents: d(400) },
  2025: { minimumCents: d(1_250), earnedAddonCents: d(350) },
  2026: { minimumCents: d(1_300), earnedAddonCents: d(350) },
};

export function isMnDependentFiler(
  input: Pick<TaxReturnInputDraft, "filingStatus" | "qualifyingSurvivingSpouse" | "primaryClaimable" | "spouseClaimable">,
): boolean {
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  return input.primaryClaimable === true || (joint && input.spouseClaimable === true);
}

export function mnBaseStandardDeductionCents(input: TaxReturnInput, earnedIncomeCents: number, additionalCents: number): number {
  const fullCents = sumSafeCents([MN_STANDARD_DEDUCTION_CENTS[input.taxYear][input.filingStatus], additionalCents]);
  if (!isMnDependentFiler(input)) return fullCents;
  const { minimumCents, earnedAddonCents } = MN_DEPENDENT_FILER_DEDUCTION_CENTS[input.taxYear];
  return Math.min(fullCents, Math.max(minimumCents, sumSafeCents([Math.max(0, earnedIncomeCents), earnedAddonCents])));
}

export const MN_STANDARD_DEDUCTION_LIMIT: Record<TaxYear, StandardDeductionLimit> = {
  2022: { startCents: d(206_050), mfsStartCents: d(103_025) },
  2023: {
    startCents: d(220_650),
    mfsStartCents: d(110_325),
    tenPercentCents: d(304_970),
    mfsTenPercentCents: d(152_485),
    fullReductionAgiCents: d(1_000_000),
    mfsFullReductionAgiCents: d(500_000),
  },
  2024: {
    startCents: d(232_500),
    mfsStartCents: d(116_250),
    tenPercentCents: d(321_350),
    mfsTenPercentCents: d(160_675),
    fullReductionAgiCents: d(1_053_750),
    mfsFullReductionAgiCents: d(526_875),
  },
  2025: {
    startCents: d(238_950),
    mfsStartCents: d(119_475),
    tenPercentCents: d(330_300),
    mfsTenPercentCents: d(165_150),
    fullReductionAgiCents: d(1_083_150),
    mfsFullReductionAgiCents: d(541_575),
  },
  2026: {
    startCents: d(244_400),
    mfsStartCents: d(122_200),
    tenPercentCents: d(337_800),
    mfsTenPercentCents: d(168_900),
    fullReductionAgiCents: d(1_107_750),
    mfsFullReductionAgiCents: d(553_875),
  },
};

export const MN_MFS_LIMIT: Record<FilingStatus, boolean> = { single: false, mfj: false, hoh: false, mfs: true };
export const MN_MARRIED_STATUS: Record<FilingStatus, boolean> = { single: false, mfj: true, hoh: false, mfs: true };

export const MN_DEPENDENT_EXEMPTION_CENTS: Record<TaxYear, number> = {
  2022: d(4_450),
  2023: d(4_800),
  2024: d(5_050),
  2025: d(5_200),
  2026: d(5_300),
};

export const MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(206_050), mfj: d(309_050), hoh: d(257_550), mfs: d(154_525) },
  2023: { single: d(220_650), mfj: d(330_950), hoh: d(275_800), mfs: d(165_475) },
  2024: { single: d(232_550), mfj: d(348_850), hoh: d(290_700), mfs: d(174_425) },
  2025: { single: d(239_050), mfj: d(358_550), hoh: d(298_800), mfs: d(179_275) },
  2026: { single: d(244_500), mfj: d(366_700), hoh: d(305_600), mfs: d(183_350) },
};

const MN_M1MA_LIMITS: Record<TaxYear, readonly [minJointDollars: number, minSpouseDollars: number]> = {
  2022: [42_000, 26_000],
  2023: [44_000, 28_000],
  2024: [47_000, 30_000],
  2025: [48_000, 31_000],
  2026: [49_000, 31_000],
};

const MN_M1MA_PARAMS: Record<
  TaxYear,
  { thresholdDollars: number; capDollars: number; halfStandardDeductionDollars: number; rowWidthDollars: number; colWidthDollars: number }
> = {
  2022: {
    thresholdDollars: 106_000,
    capDollars: 1_596,
    halfStandardDeductionDollars: 12_900,
    rowWidthDollars: 2_000,
    colWidthDollars: 20_000,
  },
  2023: {
    thresholdDollars: 114_000,
    capDollars: 1_710,
    halfStandardDeductionDollars: 13_825,
    rowWidthDollars: 2_000,
    colWidthDollars: 20_000,
  },
  2024: {
    thresholdDollars: 120_000,
    capDollars: 1_801,
    halfStandardDeductionDollars: 14_575,
    rowWidthDollars: 2_000,
    colWidthDollars: 20_000,
  },
  2025: {
    thresholdDollars: 123_000,
    capDollars: 1_851,
    halfStandardDeductionDollars: 14_950,
    rowWidthDollars: 2_000,
    colWidthDollars: 20_000,
  },
  2026: {
    thresholdDollars: 125_000,
    capDollars: 1_894,
    halfStandardDeductionDollars: 15_300,
    rowWidthDollars: 1_000,
    colWidthDollars: 10_000,
  },
};

export const MN_CWFC_PARAMS: Record<
  Exclude<TaxYear, 2022>,
  { maxEarned: number; mfjThresh: number; otherThresh: number; older: readonly [number, number, number] }
> = {
  2023: { maxEarned: 8_750, mfjThresh: 35_000, otherThresh: 29_500, older: [925, 2_100, 2_500] },
  2024: { maxEarned: 9_220, mfjThresh: 36_880, otherThresh: 31_090, older: [970, 2_210, 2_630] },
  2025: { maxEarned: 9_480, mfjThresh: 37_910, otherThresh: 31_950, older: [1_000, 2_270, 2_710] },
  2026: { maxEarned: 9_690, mfjThresh: 38_770, otherThresh: 32_680, older: [1_020, 2_330, 2_770] },
};

export const MN_CDCC_PHASEOUT_START_DOLLARS: Record<TaxYear, number> = {
  2022: 55_300,
  2023: 59_210,
  2024: 62_410,
  2025: 64_150,
  2026: 65_610,
};

export const MN_SS_SIMPLIFIED_THRESHOLD_CENTS: Partial<Record<TaxYear, Record<FilingStatus, number>>> = {
  2023: { single: d(78_000), hoh: d(78_000), mfj: d(100_000), mfs: d(50_000) },
  2024: { single: d(82_190), hoh: d(82_190), mfj: d(105_380), mfs: d(52_690) },
  2025: { single: d(84_490), hoh: d(84_490), mfj: d(108_320), mfs: d(54_160) },
  2026: { single: d(86_410), hoh: d(86_410), mfj: d(110_780), mfs: d(55_390) },
};

export const MN_SS_ALT_CAP_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(4_260), hoh: d(4_260), mfj: d(5_450), mfs: d(2_725) },
  2023: { single: d(4_560), hoh: d(4_560), mfj: d(5_840), mfs: d(2_920) },
  2024: { single: d(4_560), hoh: d(4_560), mfj: d(5_840), mfs: d(2_920) },
  2025: { single: d(4_560), hoh: d(4_560), mfj: d(5_840), mfs: d(2_920) },
  2026: { single: d(4_560), hoh: d(4_560), mfj: d(5_840), mfs: d(2_920) },
};

export const MN_SS_ALT_PROVISIONAL_THRESHOLD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(64_670), hoh: d(64_670), mfj: d(82_770), mfs: d(41_385) },
  2023: { single: d(69_250), hoh: d(69_250), mfj: d(88_630), mfs: d(44_315) },
  2024: { single: d(69_250), hoh: d(69_250), mfj: d(88_630), mfs: d(44_315) },
  2025: { single: d(69_250), hoh: d(69_250), mfj: d(88_630), mfs: d(44_315) },
  2026: { single: d(69_250), hoh: d(69_250), mfj: d(88_630), mfs: d(44_315) },
};

interface MnDependentFacts {
  age?: number;
  tin?: string;
  isDisabled?: boolean;
  eicDetails?: { birthYear?: number; disabled?: boolean; studentUnder24?: boolean };
}

export function mnOlderChildCounts(
  deps: readonly MnDependentFacts[],
  taxYear: TaxYear,
  filerAge: number | undefined,
): { olderCount: number; olderChildReview: boolean; hasUnaccountedOlderDependent: boolean } {
  let olderCount = 0;
  let olderChildReview = false;
  let hasUnaccountedOlderDependent = false;
  for (const dep of deps) {
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : taxYear - dep.eicDetails.birthYear);
    if (age === undefined || age < 18) continue;
    if (dep.tin === "none") {
      hasUnaccountedOlderDependent = true;
      continue;
    }
    const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;
    const student = dep.eicDetails?.studentUnder24 === true;
    const youngerThanFiler = filerAge === undefined || age < filerAge;
    if ((disabled || age < 19 || (age < 24 && student)) && (disabled || youngerThanFiler)) {
      olderCount += 1;
    } else if (!disabled && age < 24 && !student) {
      olderChildReview = true;
      hasUnaccountedOlderDependent = true;
    } else {
      hasUnaccountedOlderDependent = true;
    }
  }
  return { olderCount, olderChildReview, hasUnaccountedOlderDependent };
}

export function minnesotaStandardDeductionReductionCents(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  agiCents: number,
  baseDeductionCents: number,
): number {
  const limit = MN_STANDARD_DEDUCTION_LIMIT[taxYear];
  const mfs = MN_MFS_LIMIT[filingStatus];
  const startCents = mfs ? limit.mfsStartCents : limit.startCents;
  const maximumCents = mulRateHalfUp(baseDeductionCents, 80, 100);
  if (agiCents <= startCents) return 0;
  const fullReductionAgiCents = mfs ? limit.mfsFullReductionAgiCents : limit.fullReductionAgiCents;
  if (fullReductionAgiCents !== undefined && agiCents > fullReductionAgiCents) return maximumCents;
  const tenPercentCents = mfs ? limit.mfsTenPercentCents : limit.tenPercentCents;
  const threePercentBaseCents = sumSafeCents([Math.min(agiCents, tenPercentCents ?? agiCents), -startCents]);
  const tenPercentBaseCents = tenPercentCents === undefined ? 0 : Math.max(0, sumSafeCents([agiCents, -tenPercentCents]));
  const reductionCents = sumSafeCents([mulRateHalfUp(threePercentBaseCents, 3, 100), mulRateHalfUp(tenPercentBaseCents, 10, 100)]);
  return Math.min(reductionCents, maximumCents);
}

export function mnSpouseEarnedCents(input: TaxReturnInput, owner: "primary" | "spouse"): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const se = Math.max(0, scheduleCProfitForOwner(input, owner, filerCount(input) === 2));
  return sumSafeCents([...w2, se]);
}

export function mnM1maLine5Cents(input: TaxReturnInput, federal: StateFederalContext, owner: "primary" | "spouse"): number {
  const joint = filerCount(input) === 2;
  const wages = sumSafeCents(input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents));
  const seProfit = scheduleCProfitForOwner(input, owner, joint);
  const halfSeTax =
    owner === "primary"
      ? (federal.primaryDeductibleHalfSeTaxCents ?? federal.deductibleHalfSeTaxCents ?? 0)
      : joint
        ? (federal.spouseDeductibleHalfSeTaxCents ?? 0)
        : 0;
  const pension =
    owner === "primary"
      ? sumSafeCents([federal.primaryTaxableNonIraPensionCents ?? 0, federal.primaryTaxableIraDistributionCents ?? 0])
      : joint
        ? sumSafeCents([federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0])
        : 0;
  const totalSs = federal.socialSecurityTaxableCents ?? 0;
  const spouseSs = joint ? (federal.spouseSocialSecurityTaxableCents ?? 0) : 0;
  const primarySs = federal.primarySocialSecurityTaxableCents ?? Math.max(0, sumSafeCents([totalSs, -spouseSs]));
  const socialSecurity = owner === "primary" ? primarySs : spouseSs;
  return sumSafeCents([wages, seProfit, -halfSeTax, pension, socialSecurity]);
}

function mnScheduleTaxCents(incomeCents: number, brackets: ReturnType<typeof bracketTable>, mode: "cents" | "perBracket"): number {
  return computeBracketTaxCents(incomeCents, brackets, mode);
}

export function mnMarriageCreditCents(
  input: Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse">,
  taxableIncomeCents: number,
  jointIncomeTaxCents: number,
  lowerSpouseLine5Cents: number,
): number {
  if (filerCount(input) !== 2) return 0;
  return mnMarriageCreditFromLine5Cents(input.taxYear, taxableIncomeCents, jointIncomeTaxCents, lowerSpouseLine5Cents);
}

function mnMarriageCreditFromLine5Cents(
  taxYear: TaxYear,
  taxableIncomeCents: number,
  jointIncomeTaxCents: number,
  lowerSpouseLine5Cents: number,
): number {
  const [minJoint, minSpouse] = MN_M1MA_LIMITS[taxYear];
  const params = MN_M1MA_PARAMS[taxYear];
  if (taxableIncomeCents < d(minJoint) || lowerSpouseLine5Cents < d(minSpouse)) return 0;
  const capCents = d(params.capDollars);
  const halfStdCents = d(params.halfStandardDeductionDollars);
  const singleBrackets = bracketTable(MN_BRACKET_EDGES[taxYear].single, MN_RATES);
  const mfjBrackets = bracketTable(MN_BRACKET_EDGES[taxYear].mfj, MN_RATES);
  const thresholdCents = d(params.thresholdDollars);
  if (lowerSpouseLine5Cents < thresholdCents) {
    const rowWidthCents = d(params.rowWidthDollars);
    const colWidthCents = d(params.colWidthDollars);
    const rowIndex = Math.floor((lowerSpouseLine5Cents - d(minSpouse)) / rowWidthCents);
    const colIndex = Math.floor((taxableIncomeCents - d(minJoint)) / colWidthCents);
    const rowMidCents = sumSafeCents([d(minSpouse), rowIndex * rowWidthCents, rowWidthCents / 2]);
    const colMidCents = sumSafeCents([d(minJoint), colIndex * colWidthCents, colWidthCents / 2]);
    const spouseATaxable = sumSafeCents([rowMidCents, -halfStdCents]);
    if (spouseATaxable < 0) return 0;
    const spouseBTaxable = sumSafeCents([colMidCents, -spouseATaxable]);
    if (spouseBTaxable <= 0) return 0;
    const taxA = mnScheduleTaxCents(spouseATaxable, singleBrackets, "cents");
    const taxB = mnScheduleTaxCents(spouseBTaxable, singleBrackets, "cents");
    const taxJoint = mnScheduleTaxCents(colMidCents, mfjBrackets, "cents");
    const rawCreditCents = sumSafeCents([taxJoint, -taxA, -taxB]);
    const wholeDollarsCents = rawCreditCents <= 0 ? 0 : roundToWholeDollarsCents(rawCreditCents);
    return Math.min(capCents, Math.max(0, wholeDollarsCents));
  }
  const spouseATaxable = sumSafeCents([lowerSpouseLine5Cents, -halfStdCents]);
  if (taxableIncomeCents <= spouseATaxable) return 0;
  const spouseBTaxable = sumSafeCents([taxableIncomeCents, -spouseATaxable]);
  const taxA = mnScheduleTaxCents(spouseATaxable, singleBrackets, "perBracket");
  const taxB = mnScheduleTaxCents(spouseBTaxable, singleBrackets, "perBracket");
  return Math.min(capCents, Math.max(0, sumSafeCents([jointIncomeTaxCents, -taxA, -taxB])));
}
