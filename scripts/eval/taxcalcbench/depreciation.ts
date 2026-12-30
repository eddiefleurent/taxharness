import { sumSafeCents } from "../../../src/tax/engine.js";
import type { Fields } from "./fields.js";

export interface DepreciationTotals {
  federalCents: number;
  caCents: number;
}

export interface California179Allowance {
  remainingByYearCents: Map<number, number>;
}

const TAX_YEAR = 2025;
export const CA_SECTION_179_LIMIT_CENTS = 2_500_000;

function numberValue(row: Fields, key: string): number | undefined {
  const value = row.value(key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function dateParts(row: Fields, key: string): { year: number; month: number; day: number } | undefined {
  const value = row.value(key);
  const match = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return undefined;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function recoveryYears(row: Fields): number {
  const classification = row.value("classification");
  const match = typeof classification === "string" ? /(\d+(?:\.\d+)?)\s*YR/i.exec(classification) : null;
  return match ? Number(match[1]) : 5;
}

function methodFactor(row: Fields): number {
  const method = row.value("depreciation_method");
  const text = typeof method === "string" ? method.toUpperCase() : "";
  if (text.includes("150")) return 1.5;
  if (text.includes("200") || text.includes("DB")) return 2;
  if (text.includes("SL") || text.includes("STRAIGHT")) return 1;
  return [3, 5, 7, 10].includes(recoveryYears(row)) ? 2 : [15, 20].includes(recoveryYears(row)) ? 1.5 : 1;
}

function firstYearFraction(row: Fields, month: number): number {
  const convention = row.value("convention");
  const text = typeof convention === "string" ? convention.toUpperCase() : "";
  const m = Math.max(1, Math.min(12, month));
  if (text === "MM") return (12.5 - m) / 12;
  if (text === "MQ") {
    const quarter = Math.min(4, Math.floor((m - 1) / 3) + 1);
    return [0.875, 0.625, 0.375, 0.125][quarter - 1] ?? 0.5;
  }
  return 0.5;
}

function defaultBonusRate(placed: { year: number; month: number; day: number }): number {
  if (placed.year >= 2018 && placed.year <= 2022) return 1;
  if (placed.year === 2023) return 0.8;
  if (placed.year === 2024) return 0.6;
  if (placed.year === 2025) return placed.month === 1 && placed.day <= 19 ? 0.4 : 1;
  if (placed.year >= 2026) return 1;
  return 0;
}

function bonusCents(row: Fields, basisAfter179Cents: number, placed: { year: number; month: number; day: number }): number {
  if (row.raw("special_depreciation_deduction") !== undefined) {
    return Math.min(Math.max(0, row.dollars("special_depreciation_deduction")), basisAfter179Cents);
  }
  if (row.value("not_qualified_special_depreciation") === true) return 0;
  return Math.round(basisAfter179Cents * defaultBonusRate(placed));
}

function macrsCurrentYear(basisCents: number, placedYear: number, recovery: number, factor: number, firstFraction: number): number {
  let bookCents = basisCents;
  let convertedYears = 0;
  let straightLine = factor === 1;
  let currentCents = 0;
  for (let year = placedYear; year <= TAX_YEAR; year++) {
    if (bookCents <= 0 || convertedYears >= recovery) {
      currentCents = 0;
      break;
    }
    const fraction = year === placedYear ? firstFraction : Math.min(1, recovery - convertedYears);
    const remainingYears = Math.max(recovery - convertedYears, fraction);
    const decliningBalanceCents = (bookCents * factor) / recovery;
    const straightLineCents = bookCents / remainingYears;
    if (!straightLine && straightLineCents > decliningBalanceCents) straightLine = true;
    const fullYearCents = straightLine ? straightLineCents : decliningBalanceCents;
    currentCents = Math.round(fullYearCents * fraction);
    bookCents -= currentCents;
    convertedYears += fraction;
  }
  return placedYear <= TAX_YEAR ? currentCents : 0;
}

function assetCurrentYear(row: Fields, california: boolean, ca179Allowance?: California179Allowance): number {
  const costCents = row.dollars("actual_cost");
  const usePct = numberValue(row, "business_use_pct");
  const rawUseFraction = usePct === undefined ? 1 : usePct > 1 ? usePct / 100 : usePct;
  const useFraction = Math.max(0, Math.min(1, rawUseFraction));
  const basisCents = Math.max(0, Math.round(costCents * useFraction));
  const placed = dateParts(row, "date_in_service") ?? { year: TAX_YEAR, month: 1, day: 1 };
  const proposed179 = row.raw("proposed_179_deduction") !== undefined ? row.dollars("proposed_179_deduction") : undefined;
  const override179 =
    row.raw("section_179_depreciation_override") !== undefined ? row.dollars("section_179_depreciation_override") : undefined;
  const not179 = row.value("not_179_property") === true;
  let section179Cents = not179 ? 0 : Math.min(basisCents, Math.max(0, override179 ?? proposed179 ?? 0));
  if (california) {
    const capCents = ca179Allowance
      ? (ca179Allowance.remainingByYearCents.get(placed.year) ?? CA_SECTION_179_LIMIT_CENTS)
      : CA_SECTION_179_LIMIT_CENTS;
    section179Cents = Math.min(section179Cents, Math.max(0, capCents));
    if (ca179Allowance) {
      ca179Allowance.remainingByYearCents.set(placed.year, Math.max(0, capCents - section179Cents));
    }
  }
  const after179Cents = Math.max(0, basisCents - section179Cents);
  const bonus = california ? 0 : bonusCents(row, after179Cents, placed);
  const macrs = macrsCurrentYear(
    Math.max(0, after179Cents - bonus),
    placed.year,
    recoveryYears(row),
    methodFactor(row),
    firstYearFraction(row, placed.month),
  );
  const upfrontCents = sumSafeCents([section179Cents, bonus]);
  const inPlacedYear = placed.year === TAX_YEAR;
  return sumSafeCents([inPlacedYear ? upfrontCents : 0, macrs]);
}

const ASSET_KEYS = [
  "asset_description",
  "date_in_service",
  "classification",
  "convention",
  "depreciation_method",
  "actual_cost",
  "business_use_pct",
  "proposed_179_deduction",
  "section_179_depreciation_override",
  "special_depreciation_deduction",
  "not_179_property",
  "not_qualified_special_depreciation",
  "asset_sold_this_year",
];

export function assetDepreciation(row: Fields, finishRow = true, ca179Allowance?: California179Allowance): DepreciationTotals {
  const federalCents = assetCurrentYear(row, false);
  const caCents = assetCurrentYear(row, true, ca179Allowance);
  for (const key of ASSET_KEYS) row.value(key);
  if (finishRow) row.finish();
  return { federalCents, caCents };
}

export function groupDepreciation(rows: Fields[], finishRows = true, ca179Allowance?: California179Allowance): DepreciationTotals {
  let federalCents = 0;
  let caCents = 0;
  for (const row of rows) {
    const totals = assetDepreciation(row, finishRows, ca179Allowance);
    federalCents = sumSafeCents([federalCents, totals.federalCents]);
    caCents = sumSafeCents([caCents, totals.caCents]);
  }
  return { federalCents, caCents };
}

export function amortizableDepreciation(row: Fields, finishRow = true): number {
  const slots = Object.keys(row.data)
    .map((key) => /^amortizable_amount_(\d+)$/.exec(key)?.[1])
    .filter((slot): slot is string => slot !== undefined)
    .sort();
  let totalCents = 0;
  for (const slot of slots) {
    row.value(`asset_description_${slot}`);
    const placed = dateParts(row, `date_in_service_${slot}`);
    row.value(`code_section_${slot}`);
    const amountCents = row.dollars(`amortizable_amount_${slot}`);
    const period = numberValue(row, `period_pct_${slot}`);
    if (!placed || placed.month < 1 || placed.month > 12 || !period || period <= 0) {
      row.warnings.push("Form 4562 amortization requires a service date and positive period.");
      continue;
    }
    const start = (placed.year - TAX_YEAR) * 12 + placed.month - 1;
    const months = Math.max(0, Math.min(12, start + period * 12) - Math.max(0, start));
    totalCents = sumSafeCents([totalCents, Math.round((amountCents * months) / (period * 12))]);
  }
  totalCents = sumSafeCents([totalCents, row.dollars("previous_costs")]);
  if (finishRow) row.finish();
  return totalCents;
}
