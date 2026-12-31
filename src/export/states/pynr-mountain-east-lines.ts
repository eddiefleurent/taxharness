import { countTaxpayersAtLeastAge } from "../../tax/core/index.js";
import { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus, StateResidency, TaxReturnInputDraft, TaxYear } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { apportionedCentsByRatio, apportionmentRatioOf, stateLineCents } from "./state-field-map-kit.js";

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
  const startingBase = usesFedTaxableBase ? Math.max(0, r.federal.taxableIncomeCents) : fedAgi;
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

interface MePyNrLines {
  federalAgi: number;
  additions: number;
  subtractions: number;
  maineAgi: number;
  deduction: number;
  exemption: number;
  taxableIncome: number;
}

export function mePyNrLines(s: StateReturnResult, r: TaxCalculationResult): MePyNrLines {
  const federalAgi = roundToWholeDollarsCents(r.federal.agiCents);
  const maineAgi = roundToWholeDollarsCents(stateLineCents(s, "Worldwide") ?? stateLineCents(s, "1") ?? r.federal.agiCents);
  const deduction = roundToWholeDollarsCents(stateLineCents(s, "2") ?? 0);
  const exemption = roundToWholeDollarsCents(stateLineCents(s, "3") ?? 0);
  return {
    federalAgi,
    additions: Math.max(0, sumSafeCents([maineAgi, -federalAgi])),
    subtractions: Math.max(0, sumSafeCents([federalAgi, -maineAgi])),
    maineAgi,
    deduction,
    exemption,
    taxableIncome: Math.max(0, sumSafeCents([maineAgi, -deduction, -exemption])),
  };
}

interface MeScheduleNrLines {
  federalIncome: number;
  maineIncome: number;
  nonMaineIncome: number;
  nonMaineModifications: number;
  nonMaineAgi: number;
}

export function meScheduleNrLines(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency): MeScheduleNrLines {
  const { federalAgi, maineAgi } = mePyNrLines(s, r);
  const maineIncome = roundToWholeDollarsCents(
    stateLineCents(s, "Ratio") ??
      residency?.stateSourceIncomeCents ??
      apportionedCentsByRatio(maineAgi, apportionmentRatioOf(s, residency)),
  );
  const nonMaineIncome = Math.max(0, sumSafeCents([federalAgi, -maineIncome]));
  const nonMaineAgi = Math.max(0, sumSafeCents([maineAgi, -maineIncome]));
  return {
    federalIncome: federalAgi,
    maineIncome,
    nonMaineIncome,
    nonMaineModifications: sumSafeCents([nonMaineAgi, -nonMaineIncome]),
    nonMaineAgi,
  };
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
