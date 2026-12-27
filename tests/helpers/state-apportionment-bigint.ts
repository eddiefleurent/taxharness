import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";

export function bigRoundRatio(num: bigint, den: bigint, scale: bigint): bigint {
  if (den <= 0n || num <= 0n) return 0n;
  if (num >= den) return scale;
  return (2n * num * scale + den) / (2n * den);
}

export function bigApply(cents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  const a = BigInt(cents);
  if (a === 0n || num === 0n) return 0;
  if (mode === "wholeDollar") return Number(((a * num + 50n * den) / (100n * den)) * 100n);
  return Number((2n * a * num + den) / (2n * den));
}

export function bigBrackets(taxableCents: number, edgesCents: readonly number[], rates: readonly number[], mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  let total = 0n;
  for (let i = 0; i < rates.length; i++) {
    const upper = i < edgesCents.length ? Math.min(taxableCents, edgesCents[i]!) : taxableCents;
    total += BigInt(upper - lower) * BigInt(rates[i]!);
    if (upper === taxableCents) break;
    lower = upper;
  }
  return mode === "wholeDollar" ? Number(((total + 50_000_000n) / 100_000_000n) * 100n) : Number((total + 500_000n) / 1_000_000n);
}

const MD_SINGLE_EDGES = [100_000, 200_000, 300_000, 10_000_000, 12_500_000, 15_000_000, 25_000_000, 50_000_000, 100_000_000];
const MD_JOINT_EDGES = [100_000, 200_000, 300_000, 15_000_000, 17_500_000, 22_500_000, 30_000_000, 60_000_000, 120_000_000];
const MD_RATES = [20_000, 30_000, 40_000, 47_500, 50_000, 52_500, 55_000, 57_500, 62_500, 65_000];

const MD_FORM_502_TABLE_END = 10_000_000;
const MD_FORM_505_TABLE_END = 5_000_000;

export function bigMdTableTax(
  taxableCents: number,
  filingStatus: FilingStatus,
  taxYear: TaxYear,
  mode: RoundingMode,
  tableEnd = MD_FORM_502_TABLE_END,
): number {
  if (taxableCents <= 0) return 0;
  const large = filingStatus === "mfj" || filingStatus === "hoh";
  const recent = taxYear >= 2025;
  const edges = large ? MD_JOINT_EDGES : MD_SINGLE_EDGES;
  const midpoint =
    taxableCents >= tableEnd
      ? taxableCents
      : taxableCents < 5_000
        ? 0
        : taxableCents < 7_500
          ? 6_250
          : taxableCents < 10_000
            ? 8_750
            : taxableCents - (taxableCents % 5_000) + 2_500;
  return bigBrackets(
    midpoint,
    recent ? edges : edges.slice(0, 7),
    recent ? MD_RATES : MD_RATES.slice(0, 8),
    taxableCents < tableEnd ? "wholeDollar" : mode,
  );
}

const MD_PHASED_DEDUCTIONS: Partial<Record<TaxYear, readonly [number, number, number, number]>> = {
  2022: [160_000, 240_000, 320_000, 485_000],
  2023: [170_000, 255_000, 345_000, 515_000],
  2024: [180_000, 270_000, 365_000, 545_000],
};

const POVERTY_GUIDELINES: Record<TaxYear, readonly [number, number]> = {
  2022: [1_359_000, 472_000],
  2023: [1_458_000, 514_000],
  2024: [1_506_000, 538_000],
  2025: [1_565_000, 550_000],
  2026: [1_596_000, 568_000],
};

export function bigMdNonresidentPovertyCredit(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  federalAgiCents: number,
  wagesCents: number,
  mode: RoundingMode,
): number {
  const [first, additional] = POVERTY_GUIDELINES[taxYear];
  const guideline = filingStatus === "mfj" ? first + additional : first;
  return federalAgiCents <= guideline ? bigApply(bigLine(wagesCents, mode), 5n, 100n, mode) : 0;
}

export function bigLine(cents: number, mode: RoundingMode): number {
  return mode === "wholeDollar" ? Math.round(cents / 100) * 100 : cents;
}

interface MdForm505Facts {
  federalAgiCents: number;
  marylandAgiCents: number;
  deductionCents: number;
  exemptionCents: number;
  filingStatus: FilingStatus;
  taxYear: TaxYear;
  mode: RoundingMode;
}

export function bigMdForm505(facts: MdForm505Facts, factor: bigint) {
  const { marylandAgiCents, deductionCents, exemptionCents, filingStatus, taxYear, mode } = facts;
  const scale = 1_000_000n;
  const agiFactor = bigRoundRatio(BigInt(marylandAgiCents), BigInt(facts.federalAgiCents), scale);
  const line1 = Math.max(
    0,
    marylandAgiCents - bigApply(deductionCents, agiFactor, scale, mode) - bigApply(exemptionCents, agiFactor, scale, mode),
  );
  const line8 = bigApply(marylandAgiCents, factor, scale, mode);
  const phased = MD_PHASED_DEDUCTIONS[taxYear];
  const joint = filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 0;
  const line9 =
    phased === undefined
      ? deductionCents
      : Math.max(phased[joint]!, Math.min(phased[joint + 1]!, bigApply(line8, 150_000n, 1_000_000n, mode)));
  const taxable = Math.max(0, line8 - bigApply(line9, factor, scale, mode) - bigApply(exemptionCents, factor, scale, mode));
  const nonresidentFactor = bigRoundRatio(BigInt(taxable), BigInt(line1), scale);
  const line15 = bigMdTableTax(line1, filingStatus, taxYear, mode, MD_FORM_505_TABLE_END);
  const bracket = bigApply(line15, nonresidentFactor, scale, mode);
  const special = bigApply(taxable, 22_500n, 1_000_000n, mode);
  const ceiling = line15 + bigApply(line1, 22_500n, 1_000_000n, mode);
  return { taxable, special, tax: bracket + special, ceiling };
}
