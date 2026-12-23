import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { type Form8958NamedLineKey, isCommunityPropertyMfsReturn } from "../../tax/index.js";
import { allocateWholeDollarsCents, type ContinuationStatement, formatIrsDollarString } from "../field-format.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

export interface Form8958RowFields {
  readonly description: string;
  readonly total: string;
  readonly taxpayer: string;
  readonly spouse: string;
}

const p1Row = (row: number, firstField: number): Form8958RowFields => ({
  description: `topmostSubform[0].Page1[0].Table_1-8[0].BodyRow${row}[0].f1_${firstField}[0]`,
  total: `topmostSubform[0].Page1[0].Table_1-8[0].BodyRow${row}[0].f1_${firstField + 1}[0]`,
  taxpayer: `topmostSubform[0].Page1[0].Table_1-8[0].BodyRow${row}[0].f1_${firstField + 2}[0]`,
  spouse: `topmostSubform[0].Page1[0].Table_1-8[0].BodyRow${row}[0].f1_${firstField + 3}[0]`,
});

const p2Row = (row: number, firstField: number): Form8958RowFields => ({
  description: `topmostSubform[0].Page2[0].Table_9-12[0].BodyRow${row}[0].f2_${firstField}[0]`,
  total: `topmostSubform[0].Page2[0].Table_9-12[0].BodyRow${row}[0].f2_${firstField + 1}[0]`,
  taxpayer: `topmostSubform[0].Page2[0].Table_9-12[0].BodyRow${row}[0].f2_${firstField + 2}[0]`,
  spouse: `topmostSubform[0].Page2[0].Table_9-12[0].BodyRow${row}[0].f2_${firstField + 3}[0]`,
});

export const FORM_8958_MAX_OTHER_ITEMS = 12;

export const FORM_8958_FIELDS: Readonly<Record<Form8958NamedLineKey, Form8958RowFields>> = {
  wages: p1Row(1, 13),
  interest: p1Row(6, 33),
  dividends: p1Row(9, 45),
  stateTaxRefund: p1Row(12, 57),
  selfEmployment: p1Row(13, 61),
  capitalGains: p1Row(16, 73),
  pension: p1Row(18, 81),
  rentsRoyalties: p1Row(20, 89),
  seTaxDeduction: p2Row(1, 7),
  seTax: p2Row(5, 23),
  taxesWithheld: p2Row(9, 39),
};

export function form8958OtherItemRowFields(index: number): Form8958RowFields {
  return p2Row(13 + index, 55 + index * 4);
}

export function form8958Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return isCommunityPropertyMfsReturn(input, result.filingStatus, result.state.code) && result.federal.form8958?.isComplete === true;
}

export function mapForm8958Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  if (!isCommunityPropertyMfsReturn(input, result.filingStatus, result.state.code)) return out.done();
  const form8958 = federal.form8958;
  if (!form8958) return out.done();

  if (!form8958.allRowsBalanced) {
    out.diverge(
      divergence(
        "FORM_8958_UNBALANCED",
        "Form 8958",
        `line(s) ${form8958.unbalancedLines.join(", ")} do not balance (taxpayer plus spouse must equal total).`,
      ),
    );
    return out.done();
  }

  const otherRows = [];
  for (const row of form8958.lines) {
    if (row.key === "otherItems") {
      otherRows.push(row);
      continue;
    }
    const fields = FORM_8958_FIELDS[row.key];
    out.note(fields.description, row.label);
    out.amount(fields.total, row.totalCents);
    out.amount(fields.taxpayer, row.taxpayerCents);
    out.amount(fields.spouse, row.spouseCents);
  }

  const overflow = otherRows.length > FORM_8958_MAX_OTHER_ITEMS;
  const directRows = overflow ? otherRows.slice(0, FORM_8958_MAX_OTHER_ITEMS - 1) : otherRows;
  const overflowRows = overflow ? otherRows.slice(FORM_8958_MAX_OTHER_ITEMS - 1) : [];

  directRows.forEach((row, index) => {
    const fields = form8958OtherItemRowFields(index);
    out.note(fields.description, row.label);
    out.amount(fields.total, row.totalCents);
    out.amount(fields.taxpayer, row.taxpayerCents);
    out.amount(fields.spouse, row.spouseCents);
  });

  if (overflow) {
    const summaryFields = form8958OtherItemRowFields(FORM_8958_MAX_OTHER_ITEMS - 1);
    const totalRaw = overflowRows.map((row) => row.totalCents);
    const taxpayerRaw = overflowRows.map((row) => row.taxpayerCents);
    const spouseRaw = overflowRows.map((row) => row.spouseCents);
    const totalSum = sumSafeCents(totalRaw);
    const taxpayerSum = sumSafeCents(taxpayerRaw);
    const spouseSum = sumSafeCents(spouseRaw);
    const mode = federal.roundingMode;
    const totalAlloc = mode === "wholeDollar" ? allocateWholeDollarsCents(totalRaw, totalSum) : totalRaw;
    const taxpayerAlloc = mode === "wholeDollar" ? allocateWholeDollarsCents(taxpayerRaw, taxpayerSum) : taxpayerRaw;
    const spouseAlloc = mode === "wholeDollar" ? allocateWholeDollarsCents(spouseRaw, spouseSum) : spouseRaw;
    const fmt = (cents: number) => formatIrsDollarString(cents, mode);

    out.note(summaryFields.description, `Additional other items (${overflowRows.length}) (see attached statement)`);
    out.amount(summaryFields.total, totalSum);
    out.amount(summaryFields.taxpayer, taxpayerSum);
    out.amount(summaryFields.spouse, spouseSum);

    const statement: ContinuationStatement = {
      formTitle: "Form 8958",
      taxYear: federal.taxYear,
      partLabel: "Line 12 - Other Items",
      subtitle: "Overflow community property allocations summarized on Line 12, row 12",
      roundingMode: mode,
      columns: [
        { header: "Description", width: 224 },
        { header: "Total", width: 100, align: "right" },
        { header: "Taxpayer", width: 100, align: "right" },
        { header: "Spouse", width: 100, align: "right" },
      ],
      rows: overflowRows.map((row, idx) => [
        row.label,
        fmt(totalAlloc[idx] ?? row.totalCents),
        fmt(taxpayerAlloc[idx] ?? row.taxpayerCents),
        fmt(spouseAlloc[idx] ?? row.spouseCents),
      ]),
      totalsRow: ["Total (Form 8958, Line 12, row 12)", fmt(totalSum), fmt(taxpayerSum), fmt(spouseSum)],
      totalChecks: [
        { parentField: summaryFields.total, columnIndex: 1 },
        { parentField: summaryFields.taxpayer, columnIndex: 2 },
        { parentField: summaryFields.spouse, columnIndex: 3 },
      ],
    };
    out.addContinuation(statement);
  }

  return out.done();
}
