import { isInheritedDate } from "../tax/core/guards.js";
import { roundToWholeDollarsCents } from "../tax/core/money.js";
import type { RoundingMode } from "../tax/core/schemas.js";

export type ContinuationColumnAlign = "left" | "right";

export interface ContinuationStatementColumn {
  header: string;
  width: number;
  align?: ContinuationColumnAlign;
}

export interface ContinuationStatementTotalCheck {
  parentField: string;
  columnIndex: number;
}

export interface ContinuationStatement {
  formTitle: string;
  taxYear: number;
  partLabel: string;
  subtitle?: string;
  roundingMode: RoundingMode;
  columns: readonly ContinuationStatementColumn[];
  rows: readonly (readonly string[])[];
  totalsRow?: readonly string[];
  totalChecks: readonly ContinuationStatementTotalCheck[];
}

export type RadioFieldValue = string | number;

export interface FormFieldValues {
  text: Record<string, string>;
  checkboxes: Record<string, boolean | string>;
  radios?: Record<string, RadioFieldValue>;
  warnings: string[];
  continuations?: ContinuationStatement[];
}

export { allocateWholeDollarsCents } from "../tax/core/money.js";

export function formatIrsDollarString(cents: number, roundingMode: RoundingMode, options?: { unsignedMagnitude?: boolean }): string {
  const effectiveCents = roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents;
  const sign = !options?.unsignedMagnitude && effectiveCents < 0 ? "-" : "";
  const absCents = Math.abs(effectiveCents);

  if (roundingMode === "wholeDollar") {
    const dollars = Math.round(absCents / 100);
    return `${sign}${dollars.toLocaleString("en-US")}`;
  }

  return `${sign}${(absCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatAdjustment(cents: number, mode: RoundingMode): string {
  const magnitude = formatIrsDollarString(Math.abs(cents), mode);
  return cents < 0 ? `(${magnitude})` : magnitude;
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatIrsPrintedDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (isInheritedDate(value)) return "INHERITED";
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!iso) return value;
  const [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  const real = new Date(Date.UTC(year, month - 1, day));
  const valid = real.getUTCFullYear() === year && real.getUTCMonth() === month - 1 && real.getUTCDate() === day;
  return valid ? `${iso[2]}/${iso[3]}/${iso[1]}` : value;
}

export function lineRound(cents: number, roundingMode: RoundingMode): number {
  return roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents;
}

export function normalizePdfText(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\u2014/g, "--")
    .replace(/[\u2012\u2013\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
    .replace(/\u2022/g, "*")
    .replace(/[\u200B-\u200D\uFEFF\b\v]/g, "")
    .replace(/[\t\u0085\u2028\u2029]/g, "    ");
}

export function buildTwoColumnContinuation(params: {
  formTitle: string;
  taxYear: number;
  partLabel: string;
  subtitle?: string;
  roundingMode: RoundingMode;
  labelHeader: string;
  amountHeader?: string;
  items: readonly { label: string; amountCents: number }[];
  totalLabel: string;
  totalCents: number;
  parentField: string;
}): ContinuationStatement {
  const fmt = (cents: number) => formatIrsDollarString(cents, params.roundingMode);
  return {
    formTitle: params.formTitle,
    taxYear: params.taxYear,
    partLabel: params.partLabel,
    ...(params.subtitle && { subtitle: params.subtitle }),
    roundingMode: params.roundingMode,
    columns: [
      { header: params.labelHeader, width: 404 },
      { header: params.amountHeader ?? "Amount", width: 120, align: "right" },
    ],
    rows: params.items.map((item) => [item.label, fmt(item.amountCents)]),
    totalsRow: [params.totalLabel, fmt(params.totalCents)],
    totalChecks: [{ parentField: params.parentField, columnIndex: 1 }],
  };
}
