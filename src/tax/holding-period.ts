import { isInheritedDate } from "./core/guards.js";
import { expectDefined } from "./core/money.js";

export type HoldingPeriod = "short" | "long";

const ISO_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const US_DATE = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function maxDayInMonth(year: number, month: number): number {
  return month === 2 && isLeapYear(year) ? 29 : expectDefined(DAYS_IN_MONTH[month]);
}

function civilDayNumber(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function parseIso10Parts(trimmed: string): { year: number; month: number; day: number } | undefined {
  const y0 = trimmed.charCodeAt(0) - 48;
  const y1 = trimmed.charCodeAt(1) - 48;
  const y2 = trimmed.charCodeAt(2) - 48;
  const y3 = trimmed.charCodeAt(3) - 48;
  const m0 = trimmed.charCodeAt(5) - 48;
  const m1 = trimmed.charCodeAt(6) - 48;
  const d0 = trimmed.charCodeAt(8) - 48;
  const d1 = trimmed.charCodeAt(9) - 48;
  if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {
    return undefined;
  }
  const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
  const month = m0 * 10 + m1;
  const day = d0 * 10 + d1;
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {
    return undefined;
  }
  return { year, month, day };
}

function parseDateSlow(trimmed: string): { year: number; month: number; day: number } | undefined {
  const iso = ISO_DATE.exec(trimmed);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else {
    const us = US_DATE.exec(trimmed);
    if (!us) return undefined;
    const usYear = us[3] ?? "";
    year = Number(usYear);
    if (usYear.length === 2) year += year < 70 ? 2000 : 1900;
    month = Number(us[1]);
    day = Number(us[2]);
  }
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {
    return undefined;
  }
  return { year, month, day };
}

export function parseDate(value: string): { year: number; month: number; day: number } | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {
    return parseIso10Parts(trimmed);
  }
  return parseDateSlow(trimmed);
}

export function dayNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {
    const y0 = trimmed.charCodeAt(0) - 48;
    const y1 = trimmed.charCodeAt(1) - 48;
    const y2 = trimmed.charCodeAt(2) - 48;
    const y3 = trimmed.charCodeAt(3) - 48;
    const m0 = trimmed.charCodeAt(5) - 48;
    const m1 = trimmed.charCodeAt(6) - 48;
    const d0 = trimmed.charCodeAt(8) - 48;
    const d1 = trimmed.charCodeAt(9) - 48;
    if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {
      return undefined;
    }
    const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
    const month = m0 * 10 + m1;
    const day = d0 * 10 + d1;
    if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {
      return undefined;
    }
    return civilDayNumber(year, month, day);
  }
  const date = parseDateSlow(trimmed);
  return date ? civilDayNumber(date.year, date.month, date.day) : undefined;
}

export function inferHoldingPeriod(acquired: string, sold: string): HoldingPeriod | undefined {
  if (isInheritedDate(acquired)) return "long";
  const start = parseDate(acquired);
  const end = parseDate(sold);
  if (!start || !end) return undefined;

  const dateKey = (year: number, month: number, day: number) => year * 10_000 + month * 100 + day;
  const sale = dateKey(end.year, end.month, end.day);
  if (sale < dateKey(start.year, start.month, start.day)) return undefined;
  return sale > dateKey(start.year + 1, start.month, start.day) ? "long" : "short";
}

export function parseHoldingPeriod(value: string): HoldingPeriod | undefined {
  if (isInheritedDate(value)) return "long";
  const normalized = value.toLowerCase().replace(/[^a-z0-9<>]/g, "");
  if (/^(?:short(?:$|term)|st$|s$|holdingperiodshort)/.test(normalized)) return "short";
  if (/^(?:long(?:$|term)|lt$|l$|holdingperiodlong)/.test(normalized)) return "long";
  if (normalized === "<1year" || normalized === "lessthan1year") return "short";
  if (normalized === ">1year" || normalized === "morethan1year") return "long";
  return undefined;
}
