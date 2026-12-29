import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, ScheduleCOtherExpense, TaxReturnInput } from "../../tax/core/schemas.js";
import type { OilGasPropertyResult } from "../../tax/index.js";
import { buildTwoColumnContinuation, type FormFieldValues } from "../field-format.js";
import { SCHEDULE_C_FIELDS, SCHEDULE_C_PART_V_ROWS } from "./f1040sc-field-defs.js";
import { SCHEDULE_C_FIELDS_2026, SCHEDULE_C_PART_V_ROWS_2026 } from "./f1040sc-fields-2026.js";
import { supportingFieldWriter } from "./supporting-kit.js";

export function scheduleCFieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_C_FIELDS_2026 : SCHEDULE_C_FIELDS;
}

export function scheduleCPartVRowsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_C_PART_V_ROWS_2026 : SCHEDULE_C_PART_V_ROWS;
}

interface ScalarScheduleC {
  owner: "primary" | "spouse";
  rawProfitCents: number;
  expensesCents: number;
  depreciationCents: number;
  homeOfficeCents: number;
  area: TaxReturnInput["homeOffice"];
  netProfitCents: number;
}

export function fillScalarScheduleCCopy(entry: ScalarScheduleC, mode: RoundingMode, taxYear: TaxReturnInput["taxYear"]): FormFieldValues {
  const out = supportingFieldWriter(mode);
  const F = scheduleCFieldsForYear(taxYear);
  const preExpenseCents = sumSafeCents([entry.rawProfitCents, entry.expensesCents]);
  const grossCents = Math.max(preExpenseCents, 0);
  const otherExpensesCents = sumSafeCents([entry.expensesCents, Math.max(-preExpenseCents, 0)]);
  const totalExpensesCents = sumSafeCents([entry.depreciationCents, otherExpensesCents]);
  const tentativeProfitCents = sumSafeCents([grossCents, -totalExpensesCents]);

  out.check(F.accountingCash);
  out.check(F.materialParticipationYes);
  out.amount(F.line1GrossReceipts, grossCents);
  out.amount(F.line3SubtotalIncome, grossCents);
  out.amount(F.line5GrossProfit, grossCents);
  out.amount(F.line7GrossIncome, grossCents);
  out.nonZero(F.line13Depreciation, entry.depreciationCents);
  out.nonZero(F.line27bOtherExpenses, otherExpensesCents);
  if (otherExpensesCents > 0) {
    out.note(F.partVItem1Desc, "Other business expenses (itemize)");
    out.amount(F.partVItem1Amount, otherExpensesCents);
    out.amount(F.line48TotalOtherExpenses, otherExpensesCents);
  }
  out.nonZero(F.line28TotalExpenses, totalExpensesCents);
  out.amount(F.line29TentativeProfit, tentativeProfitCents);
  if (entry.homeOfficeCents > 0) {
    if (entry.area?.totalHomeSquareFeet) out.note(F.line30aTotalSqFt, String(entry.area.totalHomeSquareFeet));
    if (entry.area?.squareFeet) out.note(F.line30bBusinessSqFt, String(entry.area.squareFeet));
    out.amount(F.line30HomeOffice, entry.homeOfficeCents);
  }
  out.amount(F.line31NetProfit, entry.netProfitCents);
  if (entry.netProfitCents < 0) out.check(F.line32aAllAtRisk);
  const { text, checkboxes, warnings } = out.done();
  return { text, checkboxes, warnings };
}

export function writePartVExpenses(
  out: ReturnType<typeof supportingFieldWriter>,
  partVItems: readonly ScheduleCOtherExpense[],
  otherExpensesTotalCents: number,
  subtitle: string,
  taxYear: TaxReturnInput["taxYear"],
  mode: RoundingMode,
): void {
  const F = scheduleCFieldsForYear(taxYear);
  const partVRows = scheduleCPartVRowsForYear(taxYear);
  if (partVItems.length === 0) return;
  const maxRows = partVRows.length;
  const overflow = partVItems.length > maxRows;
  const directCount = overflow ? maxRows - 1 : partVItems.length;
  for (let i = 0; i < directCount; i++) {
    const row = partVRows[i];
    const item = partVItems[i];
    if (!row || !item) continue;
    out.note(row.desc, item.description);
    out.amount(row.amount, item.amountCents);
  }
  if (overflow) {
    const lastRow = partVRows[maxRows - 1];
    if (lastRow) {
      const overflowItems = partVItems.slice(directCount).map((item) => ({ label: item.description, amountCents: item.amountCents }));
      const restCents = sumSafeCents(overflowItems.map((item) => item.amountCents));
      out.note(lastRow.desc, "Other expenses (see attached statement)");
      out.amount(lastRow.amount, restCents);
      out.addContinuation(
        buildTwoColumnContinuation({
          formTitle: "Schedule C (Form 1040)",
          taxYear,
          partLabel: "Part V - Other Expenses (Line 48)",
          subtitle,
          roundingMode: mode,
          labelHeader: "Expense description",
          items: overflowItems,
          totalLabel: "Total (carried to Schedule C, Part V, row 9)",
          totalCents: restCents,
          parentField: lastRow.amount,
        }),
      );
    }
  }
  out.amount(F.line48TotalOtherExpenses, otherExpensesTotalCents);
  out.amount(F.line27bOtherExpenses, otherExpensesTotalCents);
}

export function fillOilGasScheduleCCopy(
  prop: OilGasPropertyResult,
  extraDepCents: number,
  extraHomeOfficeCents: number,
  area: TaxReturnInput["homeOffice"],
  mode: RoundingMode,
  taxYear: TaxReturnInput["taxYear"],
): { values: FormFieldValues; netProfitCents: number; hasUnitemizedOther: boolean } {
  const out = supportingFieldWriter(mode);
  const F = scheduleCFieldsForYear(taxYear);
  const partVItems: ScheduleCOtherExpense[] = [
    ...(prop.operatingExpensesCents > 0
      ? [{ description: "Oil and gas operating expenses", amountCents: prop.operatingExpensesCents }]
      : []),
    ...(prop.idcDeductionCents > 0 ? [{ description: "Intangible drilling costs (IRC 263(c))", amountCents: prop.idcDeductionCents }] : []),
  ];
  const otherExpensesTotalCents = sumSafeCents(partVItems.map((item) => item.amountCents));
  const totalExpensesCents = sumSafeCents([prop.allowedDepletionCents, extraDepCents, otherExpensesTotalCents]);
  const tentativeProfitCents = sumSafeCents([prop.grossIncomeCents, -totalExpensesCents]);
  const netProfitCents = sumSafeCents([tentativeProfitCents, -extraHomeOfficeCents]);

  out.note(F.lineAPrincipalBusiness, "Oil and gas working interest");
  if (prop.propertyName) out.note(F.lineCBusinessName, prop.propertyName);
  out.check(F.accountingCash);
  out.check(prop.nonpassiveWorkingInterest ? F.materialParticipationYes : F.materialParticipationNo);

  out.amount(F.line1GrossReceipts, prop.grossIncomeCents);
  out.amount(F.line3SubtotalIncome, prop.grossIncomeCents);
  out.amount(F.line5GrossProfit, prop.grossIncomeCents);
  out.amount(F.line7GrossIncome, prop.grossIncomeCents);
  out.nonZero(F.line12Depletion, prop.allowedDepletionCents);
  out.nonZero(F.line13Depreciation, extraDepCents);

  writePartVExpenses(out, partVItems, otherExpensesTotalCents, prop.propertyName || "Oil and gas working interest", taxYear, mode);

  out.nonZero(F.line28TotalExpenses, totalExpensesCents);
  out.amount(F.line29TentativeProfit, tentativeProfitCents);
  if (extraHomeOfficeCents > 0) {
    if (area?.totalHomeSquareFeet) out.note(F.line30aTotalSqFt, String(area.totalHomeSquareFeet));
    if (area?.squareFeet) out.note(F.line30bBusinessSqFt, String(area.squareFeet));
    out.amount(F.line30HomeOffice, extraHomeOfficeCents);
  }
  out.amount(F.line31NetProfit, netProfitCents);
  const { text, checkboxes, warnings, continuations } = out.done();
  return { values: { text, checkboxes, warnings, ...(continuations && { continuations }) }, netProfitCents, hasUnitemizedOther: false };
}
