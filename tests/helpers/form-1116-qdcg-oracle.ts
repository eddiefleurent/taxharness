import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";

export const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
export const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

export interface StatusSpec {
  filingStatus: FilingStatus;
  qualifyingSurvivingSpouse?: boolean;
  key: "single" | "mfj" | "mfs" | "hoh" | "qss";
}

export const STATUS_SPECS: readonly StatusSpec[] = [
  { filingStatus: "single", key: "single" },
  { filingStatus: "mfj", key: "mfj" },
  { filingStatus: "mfs", key: "mfs" },
  { filingStatus: "hoh", key: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true, key: "qss" },
];

export const IRS_TOP_24_CEILING_CENTS: Record<TaxYear, Record<StatusSpec["key"], number>> = {
  2022: { single: 17_005_000, mfj: 34_010_000, mfs: 17_005_000, hoh: 17_005_000, qss: 34_010_000 },
  2023: { single: 18_210_000, mfj: 36_420_000, mfs: 18_210_000, hoh: 18_210_000, qss: 36_420_000 },
  2024: { single: 19_195_000, mfj: 38_390_000, mfs: 19_195_000, hoh: 19_195_000, qss: 38_390_000 },
  2025: { single: 19_730_000, mfj: 39_460_000, mfs: 19_730_000, hoh: 19_730_000, qss: 39_460_000 },
  2026: { single: 20_177_500, mfj: 40_355_000, mfs: 20_177_500, hoh: 20_175_000, qss: 40_355_000 },
};

export const IRS_LTCG_THRESHOLDS_CENTS: Record<TaxYear, Record<StatusSpec["key"], readonly [number, number]>> = {
  2022: {
    single: [4_167_500, 45_975_000],
    mfj: [8_335_000, 51_720_000],
    mfs: [4_167_500, 25_860_000],
    hoh: [5_580_000, 48_850_000],
    qss: [8_335_000, 51_720_000],
  },
  2023: {
    single: [4_462_500, 49_230_000],
    mfj: [8_925_000, 55_385_000],
    mfs: [4_462_500, 27_690_000],
    hoh: [5_975_000, 52_305_000],
    qss: [8_925_000, 55_385_000],
  },
  2024: {
    single: [4_702_500, 51_890_000],
    mfj: [9_405_000, 58_375_000],
    mfs: [4_702_500, 29_185_000],
    hoh: [6_300_000, 55_135_000],
    qss: [9_405_000, 58_375_000],
  },
  2025: {
    single: [4_835_000, 53_340_000],
    mfj: [9_670_000, 60_005_000],
    mfs: [4_835_000, 30_000_000],
    hoh: [6_475_000, 56_670_000],
    qss: [9_670_000, 60_005_000],
  },
  2026: {
    single: [4_945_000, 54_550_000],
    mfj: [9_890_000, 61_370_000],
    mfs: [4_945_000, 30_685_000],
    hoh: [6_620_000, 57_960_000],
    qss: [9_890_000, 61_370_000],
  },
};

export const IRS_AMT_28_THRESHOLD_CENTS: Record<TaxYear, Record<StatusSpec["key"], number>> = {
  2022: { single: 20_610_000, mfj: 20_610_000, mfs: 10_305_000, hoh: 20_610_000, qss: 20_610_000 },
  2023: { single: 22_070_000, mfj: 22_070_000, mfs: 11_035_000, hoh: 22_070_000, qss: 22_070_000 },
  2024: { single: 23_260_000, mfj: 23_260_000, mfs: 11_630_000, hoh: 23_260_000, qss: 23_260_000 },
  2025: { single: 23_910_000, mfj: 23_910_000, mfs: 11_955_000, hoh: 23_910_000, qss: 23_910_000 },
  2026: { single: 24_450_000, mfj: 24_450_000, mfs: 12_225_000, hoh: 24_450_000, qss: 24_450_000 },
};

export const EXCEPTION_LIMIT_CENTS = 2_000_000;

export function oracleRoundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

export function oracleRoundQuotient(num: bigint, den: bigint, mode: RoundingMode): number {
  if (den <= 0n || num <= 0n) return 0;
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function allocateStack(limitCents: number, requestedCents: readonly number[]): { slices: number[]; remainingCents: number } {
  const slices: number[] = [];
  let remainingCents = Math.max(0, limitCents);
  for (const amountCents of requestedCents) {
    const sliceCents = Math.min(remainingCents, Math.max(0, amountCents));
    slices.push(sliceCents);
    remainingCents -= sliceCents;
  }
  return { slices, remainingCents };
}

export function oracleForm1116Worksheet(args: {
  taxYear: TaxYear;
  statusKey: StatusSpec["key"];
  mode: RoundingMode;
  foreignGrossCents: number;
  foreignTaxCents: number;
  foreignQdcgCents: number;
  worldwideGrossCents: number;
  deductionCents: number;
  line18TaxableIncomeCents: number;
  worldwideNcgCents: number;
  taxBeforeCreditCents: number;
  topRatePercent?: 37 | 28;
  stackingBaseCents?: number;
  worldwide25Cents?: number;
  worldwide28Cents?: number;
  partThreeApplies?: boolean;
  amt?: { regularOrdinaryCents: number; rate28ThresholdCents: number };
}) {
  const grossFor = oracleRoundLine(args.foreignGrossCents, args.mode);
  const taxPaid = oracleRoundLine(args.foreignTaxCents, args.mode);
  const effGross = Math.max(grossFor, Math.max(0, args.worldwideGrossCents));
  const ded = oracleRoundLine(Math.max(0, args.deductionCents), args.mode);
  const allocDed =
    ded > 0 && grossFor > 0 && effGross > 0
      ? Math.min(ded, oracleRoundQuotient(BigInt(ded) * BigInt(grossFor), BigInt(effGross), args.mode))
      : 0;
  const line18 = Math.max(0, args.line18TaxableIncomeCents);
  const stack = allocateStack(Math.min(line18, Math.max(0, args.stackingBaseCents ?? line18)), [
    args.worldwide25Cents ?? 0,
    args.topRatePercent === 28 ? 0 : (args.worldwide28Cents ?? 0),
    args.worldwideNcgCents,
  ]);
  const slice25 = stack.slices[0] ?? 0;
  const slice28 = stack.slices[1] ?? 0;
  const slicePref = stack.slices[2] ?? 0;
  const stackOrd = stack.remainingCents;
  const rateBase = Math.max(0, args.amt?.regularOrdinaryCents ?? stackOrd);
  const qdcgTop = rateBase + slicePref;
  const wwNonPref = line18 - (slice25 + slice28 + slicePref);
  const [zeroCap, fifteenCap] = IRS_LTCG_THRESHOLDS_CENTS[args.taxYear][args.statusKey];
  const top24Ceiling = IRS_TOP_24_CEILING_CENTS[args.taxYear][args.statusKey];
  const uncappedForeignQdcg = oracleRoundLine(Math.max(0, args.foreignQdcgCents), args.mode);
  const foreignQdcg = Math.min(uncappedForeignQdcg, grossFor);

  const exceptionApplies =
    (args.amt?.regularOrdinaryCents ?? stackOrd) <= top24Ceiling &&
    uncappedForeignQdcg < EXCEPTION_LIMIT_CENTS &&
    (args.amt === undefined || stackOrd <= args.amt.rate28ThresholdCents);
  const applied = (args.partThreeApplies ?? true) && slice25 + slice28 + slicePref > 0 && !exceptionApplies;

  let adjFor = grossFor;
  let adjLine18 = line18;
  if (applied) {
    const ww15 = Math.max(0, Math.min(qdcgTop, fifteenCap) - Math.max(rateBase, zeroCap));
    const ww20 = Math.max(0, qdcgTop - Math.max(rateBase, fifteenCap));
    const denom = BigInt(args.topRatePercent ?? 37);
    const for20 = Math.min(foreignQdcg, ww20);
    const for15 = Math.min(foreignQdcg - for20, ww15);
    const forOrd = grossFor - foreignQdcg;
    adjFor = Math.min(
      grossFor,
      forOrd + oracleRoundQuotient(BigInt(for15) * 15n, denom, args.mode) + oracleRoundQuotient(BigInt(for20) * 20n, denom, args.mode),
    );
    const preferentialSlices: readonly (readonly [number, bigint])[] = [
      [ww15, 15n],
      [ww20, 20n],
      [slice25, 25n],
      [slice28, 28n],
    ];
    const adjustedLine18AtRates = preferentialSlices.reduce(
      (totalCents, [amountCents, rateNum]) => totalCents + oracleRoundQuotient(BigInt(amountCents) * rateNum, denom, args.mode),
      wwNonPref,
    );
    adjLine18 = args.amt && stackOrd === 0 ? line18 : Math.min(line18, adjustedLine18AtRates);
  }
  const netFor = Math.max(0, adjFor - allocDed);
  const cappedFor = Math.min(netFor, adjLine18);
  const tax = Math.max(0, args.taxBeforeCreditCents);
  const limitationCents =
    adjLine18 > 0 && tax > 0 && cappedFor > 0
      ? Math.min(tax, oracleRoundQuotient(BigInt(tax) * BigInt(cappedFor), BigInt(adjLine18), args.mode))
      : 0;
  const allowedCreditCents = Math.min(taxPaid, limitationCents);
  return {
    qdcgAdjustmentApplied: applied,
    adjustedForeignIncomeCents: adjFor,
    adjustedLine18Cents: adjLine18,
    limitationCents,
    allowedCreditCents,
  };
}
