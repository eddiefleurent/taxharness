import { expectDefined, rateToRational, roundRationalHalfUpToCents } from "../core/money.js";
import type { StateResidency } from "../core/schemas.js";
import type { FilingStateCode } from "./registry.js";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInTaxYear(taxYear: number): number {
  return isLeapYear(taxYear) ? 366 : 365;
}

function monthLength(year: number, month: number): number {
  return month === 2 && isLeapYear(year) ? 29 : expectDefined(DAYS_IN_MONTH[month - 1]);
}

export function parseIsoDate(value: string): { year: number; month: number; day: number } | null {
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  const maxDay = monthLength(year, month);
  if (day < 1 || day > maxDay) return null;
  return { year, month, day };
}

export function dayOfYear(value: string): number | null {
  const parsed = parseIsoDate(value);
  return parsed ? ordinal(parsed) : null;
}

function ordinal(parsed: { year: number; month: number; day: number }): number {
  let total = parsed.day;
  for (let m = 1; m < parsed.month; m++) {
    total += monthLength(parsed.year, m);
  }
  return total;
}

export function isoDateFromDayOfYear(taxYear: number, doy: number): string {
  const totalDays = daysInTaxYear(taxYear);
  const doyRate = rateToRational(doy);
  let remaining = Math.min(totalDays, Math.max(1, roundRationalHalfUpToCents(doyRate.num, doyRate.den)));
  let month = 1;
  for (const _days of DAYS_IN_MONTH) {
    const dim = monthLength(taxYear, month);
    if (remaining <= dim) break;
    remaining -= dim;
    month++;
  }
  const mm = String(month).padStart(2, "0");
  const dd = String(remaining).padStart(2, "0");
  return `${taxYear}-${mm}-${dd}`;
}

interface MoveDateProrationResult {
  ok: true;
  residentDays: number;
  totalDays: number;
  apportionmentRatio: number;
}

interface MoveDateProrationError {
  ok: false;
  error: string;
}

function movePeriod(
  startDate: string | undefined,
  endDate: string | undefined,
  taxYear: number,
): { ok: true; startDoy: number; endDoy: number } | MoveDateProrationError {
  if (!startDate || !endDate) {
    return { ok: false, error: "Enter both start and end dates." };
  }
  const start = parseIsoDate(startDate);
  const end = parseIsoDate(endDate);
  if (!start || !end) {
    return { ok: false, error: "Enter valid YYYY-MM-DD dates." };
  }
  if (start.year !== taxYear || end.year !== taxYear) {
    return { ok: false, error: `Dates must fall within tax year ${taxYear}.` };
  }
  const startDoy = ordinal(start);
  const endDoy = ordinal(end);
  if (endDoy < startDoy) {
    return { ok: false, error: "End date must be on or after start date." };
  }
  return { ok: true, startDoy, endDoy };
}

export function computeMoveDateProration(
  startDate: string | undefined,
  endDate: string | undefined,
  taxYear: number,
): MoveDateProrationResult | MoveDateProrationError {
  const period = movePeriod(startDate, endDate, taxYear);
  if (!period.ok) return period;
  const { startDoy, endDoy } = period;
  const residentDays = endDoy - startDoy + 1;
  const totalDays = daysInTaxYear(taxYear);
  const apportionmentRatio = roundRationalHalfUpToCents(BigInt(residentDays) * 1_000_000n, BigInt(totalDays)) / 1_000_000;
  return { ok: true, residentDays, totalDays, apportionmentRatio };
}

export function resolvePartYearResidentDays(
  entry: Pick<StateResidency, "residentDays" | "startDate" | "endDate"> | undefined,
  taxYear: number,
): number | undefined {
  if (!entry) return undefined;
  if (entry.residentDays !== undefined) return entry.residentDays;
  const proration = computeMoveDateProration(entry.startDate, entry.endDate, taxYear);
  return proration.ok ? proration.residentDays : undefined;
}

function countResidentMonthsWithMinDays(
  startDate: string | undefined,
  endDate: string | undefined,
  taxYear: number,
  minDays: number,
): number | null {
  const period = movePeriod(startDate, endDate, taxYear);
  if (!period.ok) return null;
  const { startDoy, endDoy } = period;
  let months = 0;
  let monthStartDoy = 1;
  for (let month = 1; month <= 12; month++) {
    const dim = monthLength(taxYear, month);
    const monthEndDoy = monthStartDoy + dim - 1;
    const overlap = Math.min(endDoy, monthEndDoy) - Math.max(startDoy, monthStartDoy) + 1;
    if (overlap >= minDays) months += 1;
    monthStartDoy = monthEndDoy + 1;
  }
  return months;
}

export function residentMonthsAtLeast15Days(startDate: string | undefined, endDate: string | undefined, taxYear: number): number | null {
  return countResidentMonthsWithMinDays(startDate, endDate, taxYear, 15);
}

export function residentMonthsMoreThan15Days(startDate: string | undefined, endDate: string | undefined, taxYear: number): number | null {
  return countResidentMonthsWithMinDays(startDate, endDate, taxYear, 16);
}

export function resolveIdahoPartYearMonths(entry: StateResidency | undefined, taxYear: number): number | undefined {
  if (!entry) return undefined;
  if (entry.residentMonths !== undefined) {
    const monthsRate = rateToRational(Math.max(0, entry.residentMonths));
    return Math.min(12, roundRationalHalfUpToCents(monthsRate.num, monthsRate.den));
  }
  const fromDates = residentMonthsMoreThan15Days(entry.startDate, entry.endDate, taxYear);
  if (fromDates !== null) return fromDates;
  if (entry.residentDays !== undefined) {
    const estimatedMonths = roundRationalHalfUpToCents(BigInt(entry.residentDays) * 12n, BigInt(daysInTaxYear(taxYear)));
    return Math.min(12, Math.max(0, estimatedMonths));
  }
  return undefined;
}

export function isIdahoPartYearMonthsEstimated(entry: StateResidency, taxYear: number): boolean {
  if (entry.residentMonths !== undefined || entry.residentDays === undefined) return false;
  if (residentMonthsMoreThan15Days(entry.startDate, entry.endDate, taxYear) !== null) return false;
  return entry.residentDays > 0 && entry.residentDays < daysInTaxYear(taxYear);
}

interface MoveDateValidation {
  byState: Partial<Record<FilingStateCode, string>>;
  overlaps: Array<{ first: FilingStateCode; second: FilingStateCode; message: string }>;
  hasErrors: boolean;
}

export function validatePartYearMoveDates(entries: readonly StateResidency[], taxYear: number): MoveDateValidation {
  const byState: Partial<Record<FilingStateCode, string>> = {};
  const ranges: Array<{ state: FilingStateCode; startDoy: number; endDoy: number }> = [];

  for (const entry of entries) {
    if (entry.residency === "full_year") continue;
    if (entry.startDate === undefined && entry.endDate === undefined) continue;
    const proration = movePeriod(entry.startDate, entry.endDate, taxYear);
    if (!proration.ok) {
      byState[entry.state] = proration.error;
      continue;
    }
    if (entry.residency === "part_year") {
      ranges.push({ state: entry.state, startDoy: proration.startDoy, endDoy: proration.endDoy });
    }
  }

  const overlaps: MoveDateValidation["overlaps"] = [];
  for (const [i, a] of ranges.entries()) {
    for (let j = i + 1; j < ranges.length; j++) {
      const b = expectDefined(ranges[j]);
      if (a.startDoy <= b.endDoy && b.startDoy <= a.endDoy) {
        const message = `Part-year dates for ${a.state} and ${b.state} overlap.`;
        overlaps.push({ first: a.state, second: b.state, message });
        byState[a.state] ??= `Date range overlaps with ${b.state}.`;
        byState[b.state] ??= `Date range overlaps with ${a.state}.`;
      }
    }
  }

  return { byState, overlaps, hasErrors: Object.keys(byState).length > 0 };
}

interface PartYearAllocationSummary {
  partYearCount: number;
  totalPercent: number;
  remainingPercent: number;
  totalResidentDays: number | null;
  daysInYear: number;
  isBalanced: boolean;
}

export function summarizePartYearAllocation(entries: readonly StateResidency[], taxYear: number): PartYearAllocationSummary {
  const partYear = entries.filter((entry) => entry.residency === "part_year");
  const totalRatio = partYear.reduce((sum, entry) => sum + (entry.apportionmentRatio ?? 0), 0);
  const totalRatioRate = rateToRational(totalRatio);
  const totalPercentHundredths = roundRationalHalfUpToCents(totalRatioRate.num * 10_000n, totalRatioRate.den);
  const totalPercent = totalPercentHundredths / 100;
  const remainingPercent = (10_000 - totalPercentHundredths) / 100;
  const allHaveDays = partYear.length > 0 && partYear.every((entry) => entry.residentDays !== undefined);
  const totalResidentDays = allHaveDays ? partYear.reduce((sum, entry) => sum + expectDefined(entry.residentDays), 0) : null;
  const daysInYear = daysInTaxYear(taxYear);
  const isBalanced = totalPercent === 100;
  return { partYearCount: partYear.length, totalPercent, remainingPercent, totalResidentDays, daysInYear, isBalanced };
}
