import { computePrintedTariffTaxCents, d } from "../../core/index.js";
import { roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import { bracketTable, computeBracketTaxCents, MILLIONTHS } from "../brackets.js";

const BRACKET_EDGES = {
  2022: { single: [12_760, 25_520, 280_950], mfj: [17_010, 34_030, 374_600], mfs: [8_510, 17_010, 187_300] },
  2023: { single: [13_810, 27_630, 304_170], mfj: [18_420, 36_840, 405_550], mfs: [9_210, 18_420, 202_780] },
  2024: { single: [14_320, 28_640, 315_310], mfj: [19_090, 38_190, 420_420], mfs: [9_550, 19_090, 210_210] },
  2025: { single: [14_680, 50_480, 323_290], mfj: [19_580, 67_300, 431_060], mfs: [9_790, 33_650, 215_530] },
  2026: { single: [15_110, 51_950, 332_720], mfj: [20_150, 69_260, 443_630], mfs: [10_080, 34_630, 221_820] },
} satisfies Record<TaxYear, Record<Exclude<FilingStatus, "hoh">, readonly number[]>>;

const RATES_2022 = [35_400, 46_500, 53_000, 76_500];
const RATES_AFTER_2022 = [35_000, 44_000, 53_000, 76_500];

type DeductionSchedule = readonly [maximumDollars: number, phaseoutStartDollars: number];

const DEDUCTIONS: Record<TaxYear, Record<FilingStatus, DeductionSchedule>> = {
  2022: { single: [11_790, 16_990], mfj: [21_820, 24_520], hoh: [15_230, 16_990], mfs: [10_370, 11_640] },
  2023: { single: [12_760, 18_400], mfj: [23_620, 26_550], hoh: [16_480, 18_400], mfs: [11_220, 12_600] },
  2024: { single: [13_230, 19_070], mfj: [24_490, 27_520], hoh: [17_090, 19_070], mfs: [11_630, 13_060] },
  2025: { single: [13_560, 19_550], mfj: [25_110, 28_210], hoh: [17_520, 19_550], mfs: [11_930, 13_390] },
  2026: { single: [13_960, 20_120], mfj: [25_840, 29_040], hoh: [18_030, 20_120], mfs: [12_280, 13_780] },
};

const PHASEOUT_RATES = { single: 120_000, mfj: 197_780, hoh: 225_150, mfs: 197_780 };
const DEDUCTION_ROW_CENTS = d(500);
const FIRST_SEPARATE_PHASEOUT_ROW: Partial<Record<TaxYear, number>> = { 2023: d(12_599), 2025: d(13_390), 2026: d(13_779) };

const TAX_ROW_CENTS = d(100);
const TAX_TABLE_CEILING_CENTS = d(100_000);
const OPENING_TAX_ROWS = [
  { belowCents: d(20), taxCents: 0 },
  { belowCents: d(40), taxCents: d(1) },
  { belowCents: d(100), taxCents: d(2) },
] as const;

function zeroDeductionIncomeCents(filingStatus: FilingStatus, taxYear: TaxYear): number {
  const [maximumDollars, startDollars] = DEDUCTIONS[taxYear][filingStatus];
  const spanCents = roundRationalToWholeDollarsCents(BigInt(d(maximumDollars)) * BigInt(MILLIONTHS), BigInt(PHASEOUT_RATES[filingStatus]));
  return sumSafeCents([d(startDollars), spanCents]);
}

function deductionTableColumnCents(incomeCents: number, filingStatus: FilingStatus, taxYear: TaxYear): number {
  const [maximumDollars, startDollars] = DEDUCTIONS[taxYear][filingStatus];
  const maximumCents = d(maximumDollars);
  let rowStartCents = Math.floor(Math.max(0, incomeCents) / DEDUCTION_ROW_CENTS) * DEDUCTION_ROW_CENTS;
  let rowEndCents = sumSafeCents([rowStartCents, DEDUCTION_ROW_CENTS]);
  if (filingStatus === "mfs") {
    const firstCents = FIRST_SEPARATE_PHASEOUT_ROW[taxYear] ?? 0;
    if (incomeCents < firstCents) return maximumCents;
    rowStartCents = Math.max(rowStartCents, firstCents);
  }
  if (filingStatus === "mfj") {
    const zeroCents = zeroDeductionIncomeCents(filingStatus, taxYear);
    if (incomeCents >= zeroCents) return 0;
    rowEndCents = Math.min(rowEndCents, zeroCents);
  }
  const doubledExcessCents = sumSafeCents([rowStartCents, rowEndCents, -2 * d(startDollars)]);
  if (doubledExcessCents <= 0) return maximumCents;
  const denominator = 2n * BigInt(MILLIONTHS);
  const numerator = BigInt(maximumCents) * denominator - BigInt(doubledExcessCents) * BigInt(PHASEOUT_RATES[filingStatus]);
  return numerator <= 0n ? 0 : roundRationalToWholeDollarsCents(numerator, denominator);
}

export function wiStandardDeductionTableCents(incomeCents: number, filingStatus: FilingStatus, taxYear: TaxYear): number {
  const ownColumnCents = deductionTableColumnCents(incomeCents, filingStatus, taxYear);
  return filingStatus === "hoh" ? Math.max(ownColumnCents, deductionTableColumnCents(incomeCents, "single", taxYear)) : ownColumnCents;
}

export const WI_SCHOOL_CREDIT_CAP_CENTS: Record<FilingStatus, number> = { single: d(300), mfj: d(300), hoh: d(300), mfs: d(150) };

export const WI_MARRIED_HOH_SCHOOL_CREDIT_CAP_CENTS = d(150);

const RENTER_BAND_WIDTH_CENTS = d(100);
const RENTER_HALF_BAND_CENTS = d(50);
const RENTER_TABLE_MAX_CENTS = d(300);
const RENTER_HEAT_INCLUDED_CEILING_CENTS = d(12_500);
const RENTER_HEAT_NOT_INCLUDED_CEILING_CENTS = d(10_000);

export function wiRenterSchoolPropertyTaxCreditCents(rentPaidCents: number, heatIncluded: boolean, capCents: number): number {
  if (rentPaidCents < d(1) || capCents <= 0) return 0;
  const ceilingCents = heatIncluded ? RENTER_HEAT_INCLUDED_CEILING_CENTS : RENTER_HEAT_NOT_INCLUDED_CEILING_CENTS;
  if (rentPaidCents >= ceilingCents) return Math.min(RENTER_TABLE_MAX_CENTS, capCents);
  const bandStartCents = Math.floor(rentPaidCents / RENTER_BAND_WIDTH_CENTS) * RENTER_BAND_WIDTH_CENTS;
  const midpointCents = sumSafeCents([bandStartCents, RENTER_HALF_BAND_CENTS]);
  const rateNum = heatIncluded ? 24n : 30n;
  const tableCreditCents = Math.min(RENTER_TABLE_MAX_CENTS, roundRationalToWholeDollarsCents(BigInt(midpointCents) * rateNum, 1000n));
  return Math.min(tableCreditCents, capCents);
}

export function wiFormTaxCents(taxableIncomeCents: number, filingStatus: FilingStatus, taxYear: TaxYear): number {
  const openingRow = OPENING_TAX_ROWS.find((row) => taxableIncomeCents < row.belowCents);
  if (openingRow) return openingRow.taxCents;
  const edges = BRACKET_EDGES[taxYear][filingStatus === "hoh" ? "single" : filingStatus];
  return computePrintedTariffTaxCents({
    taxableIncomeCents,
    brackets: bracketTable(edges, taxYear === 2022 ? RATES_2022 : RATES_AFTER_2022),
    bandWidthCents: TAX_ROW_CENTS,
    tableCeilingCents: TAX_TABLE_CEILING_CENTS,
    aboveCeilingRounding: "perBracket",
    evaluateBracketTax: computeBracketTaxCents,
  });
}
