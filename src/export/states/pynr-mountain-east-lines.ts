import { countTaxpayersAtLeastAge } from "../../tax/core/index.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { stateLineCents } from "./state-field-map-kit.js";

const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;

function resolveYear(taxYear?: number): TaxYear {
  if (taxYear === 2022 || taxYear === 2023 || taxYear === 2024 || taxYear === 2025 || taxYear === 2026) return taxYear;
  return 2025;
}

function resolveStatus(status?: FilingStatus): FilingStatus {
  return status ?? "single";
}

function seniorAndBlindCount(input: TaxReturnInputDraft): number {
  const joint = isJoint(input);
  const seniors = countTaxpayersAtLeastAge(input, 65, joint);
  const blinds = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  return seniors + blinds;
}

const MT_LOWER_THRESHOLD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 0, mfs: 0, hoh: 0, mfj: 0 },
  2023: { single: 0, mfs: 0, hoh: 0, mfj: 0 },
  2024: { single: 2_050_000, mfs: 2_050_000, hoh: 3_075_000, mfj: 4_100_000 },
  2025: { single: 2_110_000, mfs: 2_110_000, hoh: 3_170_000, mfj: 4_220_000 },
  2026: { single: 4_750_000, mfs: 4_750_000, hoh: 7_125_000, mfj: 9_500_000 },
};

const MT_SENIOR_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 0, 2023: 0, 2024: 550_000, 2025: 566_000, 2026: 581_000 };

interface MtPyNrLines {
  fullTaxable: number;
  startingBase: number;
  deductionPlusQbi: number;
  additions: number;
  subtractions: number;
  seniorExemption: number;
  netLtcg: number;
  p2Lesser: number;
  p2Ordinary: number;
  threshold: number;
  room: number;
  lowerLtcg: number;
  lowerTax: number;
  upperLtcg: number;
  upperTax: number;
  fullLtcgTax: number;
}

export function mtPyNrLines(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): MtPyNrLines {
  const year = resolveYear(input.taxYear);
  const status = resolveStatus(input.filingStatus);
  const fedAgi = r.federal.agiCents;
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const usesFedTaxableBase = year >= 2024;
  const startingBase = usesFedTaxableBase ? Math.max(0, sumSafeCents([r.federal.taxableIncomeCents, r.federal.qbiDeductionCents])) : fedAgi;
  const deductionPlusQbi = Math.max(0, sumSafeCents([fedAgi, -startingBase]));
  const seniorExemption = countTaxpayersAtLeastAge(input, 65, isJoint(input)) * MT_SENIOR_EXEMPTION_CENTS[year];
  const additions = fullTaxable > 0 ? Math.max(0, sumSafeCents([fullTaxable, seniorExemption, -startingBase])) : 0;
  const subtractions = Math.max(0, sumSafeCents([startingBase, additions, -seniorExemption, -fullTaxable]));
  const netLtcg = Math.max(
    0,
    Math.min(r.federal.scheduleD?.netLongTermGainLossCents ?? 0, r.federal.scheduleD?.combinedCapitalGainLossCents ?? 0),
  );
  const p2Lesser = Math.min(fullTaxable, netLtcg);
  const p2Ordinary = Math.max(0, sumSafeCents([fullTaxable, -p2Lesser]));
  const threshold = MT_LOWER_THRESHOLD_CENTS[year][status];
  const room = usesFedTaxableBase ? Math.max(0, sumSafeCents([threshold, -p2Ordinary])) : 0;
  const lowerLtcg = usesFedTaxableBase ? Math.min(p2Lesser, room) : 0;
  const upperLtcg = usesFedTaxableBase ? Math.max(0, sumSafeCents([p2Lesser, -lowerLtcg])) : 0;
  const lowerTax = usesFedTaxableBase ? mulRateHalfUp(lowerLtcg, 30_000, 1_000_000) : 0;
  const upperTax = usesFedTaxableBase ? mulRateHalfUp(upperLtcg, 41_000, 1_000_000) : 0;
  const fullLtcgTax = sumSafeCents([lowerTax, upperTax]);
  return {
    fullTaxable,
    startingBase,
    deductionPlusQbi,
    additions,
    subtractions,
    seniorExemption,
    netLtcg,
    p2Lesser,
    p2Ordinary,
    threshold,
    room,
    lowerLtcg,
    lowerTax,
    upperLtcg,
    upperTax,
    fullLtcgTax,
  };
}

const NE_STANDARD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 735_000, mfs: 735_000, hoh: 1_075_000, mfj: 1_470_000 },
  2023: { single: 790_000, mfs: 790_000, hoh: 1_160_000, mfj: 1_580_000 },
  2024: { single: 835_000, mfs: 835_000, hoh: 1_225_000, mfj: 1_670_000 },
  2025: { single: 860_000, mfs: 860_000, hoh: 1_260_000, mfj: 1_720_000 },
  2026: { single: 885_000, mfs: 885_000, hoh: 1_295_000, mfj: 1_770_000 },
};

const NE_SENIOR_ADDL_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 175_000, mfs: 140_000, hoh: 175_000, mfj: 140_000 },
  2023: { single: 185_000, mfs: 150_000, hoh: 185_000, mfj: 150_000 },
  2024: { single: 195_000, mfs: 160_000, hoh: 195_000, mfj: 160_000 },
  2025: { single: 200_000, mfs: 165_000, hoh: 200_000, mfj: 165_000 },
  2026: { single: 205_000, mfs: 170_000, hoh: 205_000, mfj: 170_000 },
};

interface NePyNrLines {
  fullTaxable: number;
  deduction: number;
  incomeBeforeAdjustments: number;
  increasing: number;
  decreasing: number;
}

export function nePyNrLines(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): NePyNrLines {
  const year = resolveYear(input.taxYear);
  const status = resolveStatus(input.filingStatus);
  const fedAgi = r.federal.agiCents;
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const stdDed = sumSafeCents([NE_STANDARD_CENTS[year][status], NE_SENIOR_ADDL_CENTS[year][status] * seniorAndBlindCount(input)]);
  const deduction = Math.min(Math.max(0, fedAgi), stdDed);
  const incomeBeforeAdjustments = Math.max(0, sumSafeCents([fedAgi, -deduction]));
  const increasing = fullTaxable > 0 ? Math.max(0, sumSafeCents([fullTaxable, -incomeBeforeAdjustments])) : 0;
  const decreasing = Math.max(0, sumSafeCents([incomeBeforeAdjustments, increasing, -fullTaxable]));
  return { fullTaxable, deduction, incomeBeforeAdjustments, increasing, decreasing };
}

const ME_STANDARD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfs: 1_295_000, hoh: 1_940_000, mfj: 2_590_000 },
  2023: { single: 1_385_000, mfs: 1_385_000, hoh: 2_080_000, mfj: 2_770_000 },
  2024: { single: 1_460_000, mfs: 1_460_000, hoh: 2_190_000, mfj: 2_920_000 },
  2025: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
  2026: { single: 1_570_000, mfs: 1_570_000, hoh: 2_355_000, mfj: 3_140_000 },
};

const ME_SENIOR_ADDL_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 175_000, hoh: 175_000, mfj: 140_000, mfs: 140_000 },
  2023: { single: 185_000, hoh: 185_000, mfj: 150_000, mfs: 150_000 },
  2024: { single: 195_000, hoh: 195_000, mfj: 155_000, mfs: 155_000 },
  2025: { single: 200_000, hoh: 200_000, mfj: 160_000, mfs: 160_000 },
  2026: { single: 205_000, hoh: 205_000, mfj: 165_000, mfs: 165_000 },
};

const ME_PHASE_START_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 8_585_000, mfs: 8_585_000, hoh: 12_875_000, mfj: 17_170_000 },
  2023: { single: 9_150_000, mfs: 9_150_000, hoh: 13_730_000, mfj: 18_305_000 },
  2024: { single: 9_715_000, mfs: 9_715_000, hoh: 14_575_000, mfj: 19_430_000 },
  2025: { single: 10_000_000, mfs: 10_000_000, hoh: 15_000_000, mfj: 20_005_000 },
  2026: { single: 10_225_000, mfs: 10_225_000, hoh: 15_340_000, mfj: 20_455_000 },
};

const ME_PHASE_WIDTH_CENTS: Record<FilingStatus, number> = { single: 7_500_000, mfs: 7_500_000, hoh: 11_250_000, mfj: 15_000_000 };

const ME_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 445_000, 2023: 470_000, 2024: 500_000, 2025: 515_000, 2026: 530_000 };

const ME_EXEMPTION_PHASE_START_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 28_620_000, hoh: 31_480_000, mfj: 34_340_000, mfs: 17_170_000 },
  2023: { single: 30_515_000, hoh: 33_565_000, mfj: 36_610_000, mfs: 18_305_000 },
  2024: { single: 32_390_000, hoh: 35_630_000, mfj: 38_865_000, mfs: 19_432_500 },
  2025: { single: 33_345_000, hoh: 36_675_000, mfj: 40_010_000, mfs: 20_005_000 },
  2026: { single: 34_100_000, hoh: 37_505_000, mfj: 40_915_000, mfs: 20_457_500 },
};

const ME_EXEMPTION_PHASE_WIDTH_CENTS: Record<FilingStatus, number> = {
  single: 12_500_000,
  hoh: 12_500_000,
  mfj: 12_500_000,
  mfs: 6_250_000,
};

interface MePyNrLines {
  fullTaxable: number;
  additions: number;
  subtractions: number;
  maineAgi: number;
  deduction: number;
  exemption: number;
}

export function mePyNrLines(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): MePyNrLines {
  const year = resolveYear(input.taxYear);
  const status = resolveStatus(input.filingStatus);
  const math = makeLineMath(r.federal.roundingMode);
  const fedAgi = r.federal.agiCents;
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const baseStandard = sumSafeCents([ME_STANDARD_CENTS[year][status], ME_SENIOR_ADDL_CENTS[year][status] * seniorAndBlindCount(input)]);
  const phaseWidth = ME_PHASE_WIDTH_CENTS[status];
  const phaseCents = Math.min(phaseWidth, Math.max(0, sumSafeCents([fedAgi, -ME_PHASE_START_CENTS[year][status]])));
  const deduction = sumSafeCents([baseStandard, -math.applyRationalRate(baseStandard, BigInt(phaseCents), BigInt(phaseWidth))]);
  const baseExemption = ME_EXEMPTION_CENTS[year] * (isJoint(input) ? 2 : 1);
  const exPhaseWidth = ME_EXEMPTION_PHASE_WIDTH_CENTS[status];
  const exPhaseCents = Math.min(exPhaseWidth, Math.max(0, sumSafeCents([fedAgi, -ME_EXEMPTION_PHASE_START_CENTS[year][status]])));
  const exemption = sumSafeCents([baseExemption, -math.applyRationalRate(baseExemption, BigInt(exPhaseCents), BigInt(exPhaseWidth))]);
  if (fullTaxable <= 0) {
    return { fullTaxable, additions: 0, subtractions: 0, maineAgi: fedAgi, deduction, exemption };
  }
  const impliedMeAgi = sumSafeCents([fullTaxable, deduction, exemption]);
  const additions = Math.max(0, sumSafeCents([impliedMeAgi, -fedAgi]));
  const subtractions = Math.max(0, sumSafeCents([fedAgi, -impliedMeAgi]));
  const maineAgi = sumSafeCents([fedAgi, additions, -subtractions]);
  return { fullTaxable, additions, subtractions, maineAgi, deduction, exemption };
}

const VT_STANDARD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 650_000, mfs: 650_000, hoh: 980_000, mfj: 1_305_000 },
  2023: { single: 700_000, mfs: 700_000, hoh: 1_055_000, mfj: 1_405_000 },
  2024: { single: 740_000, mfs: 740_000, hoh: 1_110_000, mfj: 1_485_000 },
  2025: { single: 765_000, mfs: 765_000, hoh: 1_145_000, mfj: 1_530_000 },
  2026: { single: 785_000, mfs: 785_000, hoh: 1_180_000, mfj: 1_570_000 },
};

const VT_SENIOR_ADDL_CENTS: Record<TaxYear, number> = { 2022: 105_000, 2023: 115_000, 2024: 120_000, 2025: 125_000, 2026: 130_000 };

const VT_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 450_000, 2023: 485_000, 2024: 510_000, 2025: 530_000, 2026: 540_000 };

interface VtPyNrLines {
  fullTaxable: number;
  netModifications: number;
  vtAgiWithModifications: number;
  standardDeduction: number;
  personalExemptionAmount: number;
  totalExemptionsDeduction: number;
}

export function vtPyNrLines(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): VtPyNrLines {
  const year = resolveYear(input.taxYear);
  const status = resolveStatus(input.filingStatus);
  const fedAgi = r.federal.agiCents;
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const standardDeduction = sumSafeCents([VT_STANDARD_CENTS[year][status], VT_SENIOR_ADDL_CENTS[year] * seniorAndBlindCount(input)]);
  const exemptions = (isJoint(input) ? 2 : 1) + (input.federalDependentCredits?.dependents?.length ?? 0);
  const personalExemptionAmount = VT_EXEMPTION_CENTS[year] * exemptions;
  const totalExemptionsDeduction = sumSafeCents([standardDeduction, personalExemptionAmount]);
  if (fullTaxable <= 0) {
    return {
      fullTaxable,
      netModifications: 0,
      vtAgiWithModifications: fedAgi,
      standardDeduction,
      personalExemptionAmount,
      totalExemptionsDeduction,
    };
  }
  const vtAgiWithModifications = sumSafeCents([fullTaxable, totalExemptionsDeduction]);
  const netModifications = sumSafeCents([vtAgiWithModifications, -fedAgi]);
  return { fullTaxable, netModifications, vtAgiWithModifications, standardDeduction, personalExemptionAmount, totalExemptionsDeduction };
}
