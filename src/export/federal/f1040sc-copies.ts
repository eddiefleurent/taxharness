import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, ScheduleCOtherExpense, TaxReturnInput } from "../../tax/core/schemas.js";
import type { OilGasPropertyResult } from "../../tax/index.js";
import { buildTwoColumnContinuation, type FormFieldValues } from "../field-format.js";
import { supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const SCHEDULE_C_PART_V_ROWS = [
  { desc: p2("PartVTable[0].Item1[0].f2_15[0]"), amount: p2("PartVTable[0].Item1[0].f2_16[0]") },
  { desc: p2("PartVTable[0].Item2[0].f2_17[0]"), amount: p2("PartVTable[0].Item2[0].f2_18[0]") },
  { desc: p2("PartVTable[0].Item3[0].f2_19[0]"), amount: p2("PartVTable[0].Item3[0].f2_20[0]") },
  { desc: p2("PartVTable[0].Item4[0].f2_21[0]"), amount: p2("PartVTable[0].Item4[0].f2_22[0]") },
  { desc: p2("PartVTable[0].Item5[0].f2_23[0]"), amount: p2("PartVTable[0].Item5[0].f2_24[0]") },
  { desc: p2("PartVTable[0].Item6[0].f2_25[0]"), amount: p2("PartVTable[0].Item6[0].f2_26[0]") },
  { desc: p2("PartVTable[0].Item7[0].f2_27[0]"), amount: p2("PartVTable[0].Item7[0].f2_28[0]") },
  { desc: p2("PartVTable[0].Item8[0].f2_29[0]"), amount: p2("PartVTable[0].Item8[0].f2_30[0]") },
  { desc: p2("PartVTable[0].Item9[0].f2_31[0]"), amount: p2("PartVTable[0].Item9[0].f2_32[0]") },
] as const;

const SCHEDULE_C_PART_V_ROWS_2026 = [
  { desc: p2("f2_15[0]"), amount: p2("f2_16[0]") },
  { desc: p2("f2_17[0]"), amount: p2("f2_18[0]") },
  { desc: p2("f2_19[0]"), amount: p2("f2_20[0]") },
  { desc: p2("f2_21[0]"), amount: p2("f2_22[0]") },
  { desc: p2("f2_23[0]"), amount: p2("f2_24[0]") },
  { desc: p2("f2_25[0]"), amount: p2("f2_26[0]") },
  { desc: p2("f2_27[0]"), amount: p2("f2_28[0]") },
  { desc: p2("f2_29[0]"), amount: p2("f2_30[0]") },
  { desc: p2("f2_31[0]"), amount: p2("f2_32[0]") },
] as const;

export const SCHEDULE_C_FIELDS = {
  lineAPrincipalBusiness: p1("f1_3[0]"),
  lineBBusinessCode: p1("BComb[0].f1_4[0]"),
  lineCBusinessName: p1("f1_5[0]"),
  lineDEin: p1("DComb[0].f1_6[0]"),
  lineEAddress: p1("f1_7[0]"),
  lineECityStateZip: p1("f1_8[0]"),
  accountingCash: p1("c1_1[0]"),
  accountingAccrual: p1("c1_1[1]"),
  accountingOther: p1("c1_1[2]"),
  accountingOtherText: p1("f1_9[0]"),
  materialParticipationYes: p1("c1_2[0]"),
  materialParticipationNo: p1("c1_2[1]"),
  lineHStartedInYear: p1("c1_3[0]"),
  lineI1099Yes: p1("c1_4[0]"),
  lineI1099No: p1("c1_4[1]"),
  lineJ1099Yes: p1("c1_5[0]"),
  lineJ1099No: p1("c1_5[1]"),
  line1StatutoryEmployee: p1("Line1_ReadOrder[0].c1_6[0]"),
  line1GrossReceipts: p1("f1_10[0]"),
  line2ReturnsAllowances: p1("f1_11[0]"),
  line3SubtotalIncome: p1("f1_12[0]"),
  line4CostOfGoodsSold: p1("f1_13[0]"),
  line5GrossProfit: p1("f1_14[0]"),
  line6OtherIncome: p1("f1_15[0]"),
  line7GrossIncome: p1("f1_16[0]"),
  line8Advertising: p1("Lines8-17[0].f1_17[0]"),
  line9CarAndTruck: p1("Lines8-17[0].f1_18[0]"),
  line10CommissionsFees: p1("Lines8-17[0].f1_19[0]"),
  line11ContractLabor: p1("Lines8-17[0].f1_20[0]"),
  line12Depletion: p1("Lines8-17[0].f1_21[0]"),
  line13Depreciation: p1("Lines8-17[0].f1_22[0]"),
  line14EmployeeBenefits: p1("Lines8-17[0].f1_23[0]"),
  line15Insurance: p1("Lines8-17[0].f1_24[0]"),
  line16aInterestMortgage: p1("Lines8-17[0].f1_25[0]"),
  line16bInterestOther: p1("Lines8-17[0].f1_26[0]"),
  line17LegalProfessional: p1("Lines8-17[0].f1_27[0]"),
  line18OfficeExpense: p1("Lines18-27[0].f1_28[0]"),
  line19PensionProfitSharing: p1("Lines18-27[0].f1_29[0]"),
  line20aRentVehicles: p1("Lines18-27[0].f1_30[0]"),
  line20bRentOtherProperty: p1("Lines18-27[0].f1_31[0]"),
  line21RepairsMaintenance: p1("Lines18-27[0].f1_32[0]"),
  line22Supplies: p1("Lines18-27[0].f1_33[0]"),
  line23TaxesLicenses: p1("Lines18-27[0].f1_34[0]"),
  line24aTravel: p1("Lines18-27[0].f1_35[0]"),
  line24bDeductibleMeals: p1("Lines18-27[0].f1_36[0]"),
  line25Utilities: p1("Lines18-27[0].f1_37[0]"),
  line26Wages: p1("Lines18-27[0].f1_38[0]"),
  line27aEnergyEfficient: p1("Lines18-27[0].f1_40[0]"),
  line27bOtherExpenses: p1("Lines18-27[0].f1_39[0]"),
  line28TotalExpenses: p1("f1_41[0]"),
  line29TentativeProfit: p1("f1_42[0]"),
  line30aTotalSqFt: p1("Line30_ReadOrder[0].f1_43[0]"),
  line30bBusinessSqFt: p1("Line30_ReadOrder[0].f1_44[0]"),
  line30HomeOffice: p1("f1_45[0]"),
  line31NetProfit: p1("f1_46[0]"),
  line32aAllAtRisk: p1("c1_7[0]"),
  line32bSomeNotAtRisk: p1("c1_7[1]"),
  partVItem1Desc: SCHEDULE_C_PART_V_ROWS[0].desc,
  partVItem1Amount: SCHEDULE_C_PART_V_ROWS[0].amount,
  line48TotalOtherExpenses: p2("f2_33[0]"),
} as const;

export const SCHEDULE_C_FIELDS_2026 = {
  ...SCHEDULE_C_FIELDS,
  lineBBusinessCode: p1("f1_4[0]"),
  lineDEin: p1("BoxD[0].f1_6[0]"),
  lineECityStateZip: p1("f1_9[0]"),
  lineEState: p1("f1_10[0]"),
  lineEZip: p1("f1_11[0]"),
  accountingOtherText: p1("f1_12[0]"),
  line1GrossReceipts: p1("f1_13[0]"),
  line2ReturnsAllowances: p1("f1_14[0]"),
  line3SubtotalIncome: p1("f1_15[0]"),
  line4CostOfGoodsSold: p1("f1_16[0]"),
  line5GrossProfit: p1("f1_17[0]"),
  line6OtherIncome: p1("f1_18[0]"),
  line7GrossIncome: p1("f1_19[0]"),
  line8Advertising: p1("Lines8-16c_ReadOrder[0].f1_20[0]"),
  line9CarAndTruck: p1("Lines8-16c_ReadOrder[0].f1_21[0]"),
  line10CommissionsFees: p1("Lines8-16c_ReadOrder[0].f1_22[0]"),
  line11ContractLabor: p1("Lines8-16c_ReadOrder[0].f1_23[0]"),
  line12Depletion: p1("Lines8-16c_ReadOrder[0].f1_24[0]"),
  line13Depreciation: p1("Lines8-16c_ReadOrder[0].f1_25[0]"),
  line14EmployeeBenefits: p1("Lines8-16c_ReadOrder[0].f1_26[0]"),
  line15Insurance: p1("Lines8-16c_ReadOrder[0].f1_27[0]"),
  line16aInterestMortgage: p1("Lines8-16c_ReadOrder[0].f1_28[0]"),
  line16bInterestOther: p1("Lines8-16c_ReadOrder[0].f1_31[0]"),
  line17LegalProfessional: p1("Lines8-16c_ReadOrder[0].f1_32[0]"),
  line18OfficeExpense: p1("f1_33[0]"),
  line19PensionProfitSharing: p1("f1_34[0]"),
  line20aRentVehicles: p1("f1_35[0]"),
  line20bRentOtherProperty: p1("f1_36[0]"),
  line21RepairsMaintenance: p1("f1_37[0]"),
  line22Supplies: p1("f1_38[0]"),
  line23TaxesLicenses: p1("f1_39[0]"),
  line24aTravel: p1("f1_40[0]"),
  line24bDeductibleMeals: p1("f1_41[0]"),
  line25Utilities: p1("f1_42[0]"),
  line26Wages: p1("f1_43[0]"),
  line27aEnergyEfficient: p1("f1_44[0]"),
  line27bOtherExpenses: p1("f1_45[0]"),
  line28TotalExpenses: p1("f1_46[0]"),
  line29TentativeProfit: p1("f1_47[0]"),
  line30aTotalSqFt: p1("Line30_ReadOrder[0].f1_48[0]"),
  line30bBusinessSqFt: p1("Line30_ReadOrder[0].f1_49[0]"),
  line30HomeOffice: p1("f1_50[0]"),
  line31NetProfit: p1("f1_51[0]"),
  partVItem1Desc: SCHEDULE_C_PART_V_ROWS_2026[0].desc,
  partVItem1Amount: SCHEDULE_C_PART_V_ROWS_2026[0].amount,
} as const;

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
  homeOfficeSqFt: number;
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
    if (entry.homeOfficeSqFt > 0) out.note(F.line30bBusinessSqFt, String(entry.homeOfficeSqFt));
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
  extraHomeOfficeSqFt: number,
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
    if (extraHomeOfficeSqFt > 0) out.note(F.line30bBusinessSqFt, String(extraHomeOfficeSqFt));
    out.amount(F.line30HomeOffice, extraHomeOfficeCents);
  }
  out.amount(F.line31NetProfit, netProfitCents);
  const { text, checkboxes, warnings, continuations } = out.done();
  return { values: { text, checkboxes, warnings, ...(continuations && { continuations }) }, netProfitCents, hasUnitemizedOther: false };
}
