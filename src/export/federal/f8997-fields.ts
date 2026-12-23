import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { OpportunityZoneRowResult } from "../../tax/index.js";
import { allocateWholeDollarsCents, formatIrsDollarString, formatIrsPrintedDate, lineRound } from "../field-format.js";
import { type SupportingFieldWriter, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const pad2 = (n: number) => String(n).padStart(2, "0");

interface Form8997RowFields {
  ein: string;
  date: string;
  description: string;
  code: string;
  shortTerm: string;
  longTerm: string;
}

function buildRows(page: 1 | 2, table: string, startField: number): readonly Form8997RowFields[] {
  const prefix = `topmostSubform[0].Page${page}[0].${table}[0]`;
  const f = (n: number) => `f${page}_${pad2(n)}[0]`;
  return [1, 2, 3, 4, 5].map((rowIndex, idx) => {
    const base = startField + idx * 6;
    return {
      ein: `${prefix}.Row${rowIndex}[0].${f(base)}`,
      date: `${prefix}.Row${rowIndex}[0].${f(base + 1)}`,
      description: `${prefix}.Row${rowIndex}[0].${f(base + 2)}`,
      code: `${prefix}.Row${rowIndex}[0].${f(base + 3)}`,
      shortTerm: `${prefix}.Row${rowIndex}[0].${f(base + 4)}`,
      longTerm: `${prefix}.Row${rowIndex}[0].${f(base + 5)}`,
    };
  });
}

export const FORM_8997_PART1_ROWS = buildRows(1, "Table_Part1", 3);
export const FORM_8997_PART2_ROWS = buildRows(1, "Table_Part2", 37);
export const FORM_8997_PART3_ROWS = buildRows(2, "Table_Part3", 1);
export const FORM_8997_PART4_ROWS = buildRows(2, "Table_Part4", 35);

export const FORM_8997_FIELDS = {
  part1ContinuationShortTerm: "topmostSubform[0].Page1[0].f1_33[0]",
  part1ContinuationLongTerm: "topmostSubform[0].Page1[0].f1_34[0]",
  part1TotalShortTerm: "topmostSubform[0].Page1[0].f1_35[0]",
  part1TotalLongTerm: "topmostSubform[0].Page1[0].f1_36[0]",
  part2ContinuationShortTerm: "topmostSubform[0].Page1[0].f1_67[0]",
  part2ContinuationLongTerm: "topmostSubform[0].Page1[0].f1_68[0]",
  part2TotalShortTerm: "topmostSubform[0].Page1[0].f1_69[0]",
  part2TotalLongTerm: "topmostSubform[0].Page1[0].f1_70[0]",
  part3ContinuationShortTerm: "topmostSubform[0].Page2[0].f2_31[0]",
  part3ContinuationLongTerm: "topmostSubform[0].Page2[0].f2_32[0]",
  part3TotalShortTerm: "topmostSubform[0].Page2[0].f2_33[0]",
  part3TotalLongTerm: "topmostSubform[0].Page2[0].f2_34[0]",
  part4ContinuationShortTerm: "topmostSubform[0].Page2[0].f2_65[0]",
  part4ContinuationLongTerm: "topmostSubform[0].Page2[0].f2_66[0]",
  part4TotalShortTerm: "topmostSubform[0].Page2[0].f2_67[0]",
  part4TotalLongTerm: "topmostSubform[0].Page2[0].f2_68[0]",
} as const;

export function form8997Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.opportunityZones !== undefined;
}

function fillPartTable(
  out: SupportingFieldWriter,
  rows: readonly OpportunityZoneRowResult[],
  fields: readonly Form8997RowFields[],
  continuationShortField: string,
  continuationLongField: string,
  totalShortField: string,
  totalLongField: string,
  partLabel: string,
  taxYear: number,
  roundingMode: TaxCalculationResult["federal"]["roundingMode"],
): void {
  if (rows.length === 0) return;
  const maxRows = fields.length;
  const directCount = Math.min(rows.length, maxRows);
  const direct = rows.slice(0, directCount);
  for (let i = 0; i < directCount; i++) {
    const target = fields[i];
    const item = direct[i];
    if (!target || !item) continue;
    out.note(target.ein, item.qofEin);
    out.note(target.date, formatIrsPrintedDate(item.dateAcquired) ?? "");
    out.note(target.description, item.description);
    out.note(target.code, item.code);
    out.nonZero(target.shortTerm, item.shortTermDeferredGainCents);
    out.nonZero(target.longTerm, item.longTermDeferredGainCents);
  }
  const directShort = sumSafeCents(direct.map((r) => lineRound(r.shortTermDeferredGainCents, roundingMode)));
  const directLong = sumSafeCents(direct.map((r) => lineRound(r.longTermDeferredGainCents, roundingMode)));
  let overflowShort = 0;
  let overflowLong = 0;
  if (rows.length > maxRows) {
    const rest = rows.slice(maxRows);
    const rawShort = rest.map((r) => r.shortTermDeferredGainCents);
    const rawLong = rest.map((r) => r.longTermDeferredGainCents);
    overflowShort = lineRound(sumSafeCents(rawShort), roundingMode);
    overflowLong = lineRound(sumSafeCents(rawLong), roundingMode);
    const shortAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(rawShort, overflowShort) : rawShort;
    const longAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(rawLong, overflowLong) : rawLong;
    const fmt = (cents: number) => (cents !== 0 ? formatIrsDollarString(cents, roundingMode) : "");
    out.nonZero(continuationShortField, overflowShort);
    out.nonZero(continuationLongField, overflowLong);
    out.addContinuation({
      formTitle: "Form 8997",
      taxYear,
      partLabel,
      subtitle: "Overflow QOF entries carried to Line 1",
      roundingMode,
      columns: [
        { header: "(a) EIN of QOF", width: 76 },
        { header: "(b) Date", width: 66 },
        { header: "(c) Description", width: 156 },
        { header: "(d) Code", width: 46 },
        { header: "(e) Short-term", width: 90, align: "right" },
        { header: "(f) Long-term", width: 90, align: "right" },
      ],
      rows: rest.map((item, idx) => [
        item.qofEin,
        formatIrsPrintedDate(item.dateAcquired) ?? "",
        item.description,
        item.code,
        fmt(shortAlloc[idx] ?? item.shortTermDeferredGainCents),
        fmt(longAlloc[idx] ?? item.longTermDeferredGainCents),
      ]),
      totalsRow: ["Total (carried to Form 8997, line 1)", "", "", "", fmt(overflowShort), fmt(overflowLong)],
      totalChecks: [
        { parentField: continuationShortField, columnIndex: 4 },
        { parentField: continuationLongField, columnIndex: 5 },
      ],
    });
  }
  out.nonZero(totalShortField, sumSafeCents([directShort, overflowShort]));
  out.nonZero(totalLongField, sumSafeCents([directLong, overflowLong]));
}

export function mapForm8997Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const oz = federal.opportunityZones;
  if (!oz) return out.done();

  const F = FORM_8997_FIELDS;
  fillPartTable(
    out,
    oz.beginningHoldings,
    FORM_8997_PART1_ROWS,
    F.part1ContinuationShortTerm,
    F.part1ContinuationLongTerm,
    F.part1TotalShortTerm,
    F.part1TotalLongTerm,
    "Part I - Total QOF Investment Holdings at Beginning of Tax Year",
    federal.taxYear,
    federal.roundingMode,
  );
  fillPartTable(
    out,
    oz.currentYearDeferrals,
    FORM_8997_PART2_ROWS,
    F.part2ContinuationShortTerm,
    F.part2ContinuationLongTerm,
    F.part2TotalShortTerm,
    F.part2TotalLongTerm,
    "Part II - Capital Gains Deferred by Investing in QOF During Current Tax Year",
    federal.taxYear,
    federal.roundingMode,
  );
  fillPartTable(
    out,
    oz.inclusionEvents,
    FORM_8997_PART3_ROWS,
    F.part3ContinuationShortTerm,
    F.part3ContinuationLongTerm,
    F.part3TotalShortTerm,
    F.part3TotalLongTerm,
    "Part III - Inclusion Events and Certain Other Transfers During Current Tax Year",
    federal.taxYear,
    federal.roundingMode,
  );
  fillPartTable(
    out,
    oz.endingHoldings,
    FORM_8997_PART4_ROWS,
    F.part4ContinuationShortTerm,
    F.part4ContinuationLongTerm,
    F.part4TotalShortTerm,
    F.part4TotalLongTerm,
    "Part IV - Total QOF Investment Holdings at End of Tax Year",
    federal.taxYear,
    federal.roundingMode,
  );

  return out.done();
}
