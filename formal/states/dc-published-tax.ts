import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";

const DC_SCHEDULE: readonly { floor: number; base: number; rate: bigint }[] = [
  { floor: 0, base: 0, rate: 400n },
  { floor: 1_000_000, base: 40_000, rate: 600n },
  { floor: 4_000_000, base: 220_000, rate: 650n },
  { floor: 6_000_000, base: 350_000, rate: 850n },
  { floor: 25_000_000, base: 1_965_000, rate: 925n },
  { floor: 50_000_000, base: 4_277_500, rate: 975n },
  { floor: 100_000_000, base: 9_152_500, rate: 1_075n },
];

function scheduleHundredMillionths(taxableCents: number): bigint {
  const row = DC_SCHEDULE.reduce((found, next) => (taxableCents > next.floor ? next : found));
  return BigInt(row.base) * 10_000n + BigInt(taxableCents - row.floor) * row.rate;
}

export function dcBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents > 10_000_000) return taxableCents;
  return taxableCents - (taxableCents % 5_000);
}

export function dcPublishedTaxCents(_taxYear: TaxYear, _filingStatus: FilingStatus, taxableCents: number, wholeDollar = false): number {
  if (taxableCents < 5_000) return 0;
  const table = taxableCents <= 10_000_000;
  const start = dcBandStartCents(taxableCents);
  const taxed = table ? start + (start < 6_000_000 ? 2_500 : 1_250) : taxableCents;
  const unit = table || wholeDollar ? 1_000_000n : 10_000n;
  return Number((scheduleHundredMillionths(taxed) + unit / 2n) / unit) * (table || wholeDollar ? 100 : 1);
}

const DC_TABLE_CEILING_CENTS = 10_000_000;
const LAST_PRINTED_TAX_CENTS = dcPublishedTaxCents(2025, "single", DC_TABLE_CEILING_CENTS);

export function dcTableCeilingDropCents(state: string, taxableCents: number): number {
  if (state !== "DC" || taxableCents <= DC_TABLE_CEILING_CENTS) return 0;
  const computed = [false, true].map((wholeDollar) => dcPublishedTaxCents(2025, "single", taxableCents, wholeDollar));
  return Math.max(0, LAST_PRINTED_TAX_CENTS - Math.min(...computed));
}
