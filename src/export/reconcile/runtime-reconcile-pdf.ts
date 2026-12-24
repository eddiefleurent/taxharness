import { taxParamsFor } from "../../tax/core/params.js";
import type { RoundingMode, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { ReportingBox } from "../../tax/index.js";
import { form8949Lots } from "../../tax/index.js";
import { allocateForm8949Lots } from "../federal/capital-form-amounts.js";
import { SCHEDULE_8812_FIELDS } from "../federal/f1040s8-fields.js";
import type { Form1040XDraftReport } from "../federal/f1040x-field-map.js";
import {
  FORM_8949_PART1_BOX_FIELDS,
  FORM_8949_PART2_BOX_FIELDS,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_TOTAL_FIELDS,
  type Form8949SheetPair,
  form8949RowFields,
} from "../federal/f8949-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import type { FilingLine } from "../transfer-sheet.js";
import { reconcileForm1040 } from "./runtime-reconcile-1040.js";
import { reconcileForm1040X } from "./runtime-reconcile-1040x.js";
import { reconcileScheduleB } from "./runtime-reconcile-schedule-b.js";
import { reconcileScheduleDFields } from "./runtime-reconcile-schedule-d.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import {
  checkEqual,
  ExportReconciliationError,
  type ExportReconciliationIssue,
  readFieldCents,
  reconcileTransferSheet,
  roundCents,
  selectFieldsForYear,
} from "./runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "./runtime-reconcile-supporting.js";

export interface OfficialPdfReconcileInput {
  transferSheet?: readonly FilingLine[];
  form1040?: FormFieldValues;
  form1040X?: { report: Form1040XDraftReport; fields: FormFieldValues };
  scheduleB?: FormFieldValues;
  scheduleD?: FormFieldValues;
  form8949Sheets?: readonly Form8949SheetPair[];
  schedule8812?: FormFieldValues;
  supportingForms?: SupportingFormValuesMap;
}

interface Form8949BoxTotals {
  count: number;
  proceeds: bigint;
  basis: bigint;
  adjustment: bigint;
  gain: bigint;
}

function emptyForm8949BoxTotals(): Form8949BoxTotals {
  return { count: 0, proceeds: 0n, basis: 0n, adjustment: 0n, gain: 0n };
}

const ALL_8949_BOXES: readonly ReportingBox[] = ["A", "B", "C", "G", "H", "I", "D", "E", "F", "J", "K", "L"];

function includedCapitalInput(input: TaxReturnInput): TaxReturnInput {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return includesSpouse ? input : { ...input, capitalLots: input.capitalLots.filter((lot) => lot.owner !== "spouse") };
}

function expectedForm8949ByBox(input: TaxReturnInput, mode: RoundingMode): Map<ReportingBox, Form8949BoxTotals> {
  const byBox = new Map<ReportingBox, Form8949BoxTotals>();
  for (const entry of allocateForm8949Lots(form8949Lots(includedCapitalInput(input), mode), mode)) {
    const totals = byBox.get(entry.box) ?? emptyForm8949BoxTotals();
    totals.count += 1;
    totals.proceeds += BigInt(entry.amount.proceedsCents);
    totals.basis += BigInt(entry.amount.basisCents);
    totals.adjustment += BigInt(entry.amount.adjustmentCents);
    totals.gain += BigInt(entry.amount.gainLossCents);
    byBox.set(entry.box, totals);
  }
  return byBox;
}

function reconcileForm8949Sheets(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  sheets: readonly Form8949SheetPair[],
  issues: ExportReconciliationIssue[],
): void {
  const printedByBox = new Map<string, Form8949BoxTotals>();
  const tf = FORM_8949_TOTAL_FIELDS;

  for (const sheet of sheets) {
    for (const [part, section] of [
      [1, sheet.part1],
      [2, sheet.part2],
    ] as const) {
      if (!section) continue;
      const boxFields = part === 1 ? FORM_8949_PART1_BOX_FIELDS : FORM_8949_PART2_BOX_FIELDS;
      const checkedBoxes = Object.entries(boxFields)
        .filter(([, field]) => section.fields.checkboxes[field] === true)
        .map(([box]) => box);
      if (checkedBoxes.length !== 1 || checkedBoxes[0] !== section.box) {
        issues.push({ scope: "f8949", code: "checked_box_mismatch", field: `box_${section.box}` });
      }
      const printed = printedByBox.get(section.box) ?? emptyForm8949BoxTotals();
      printedByBox.set(section.box, printed);
      let pageP = 0n;
      let pageB = 0n;
      let pageA = 0n;
      let pageG = 0n;
      for (let i = 0; i < FORM_8949_ROWS_PER_PAGE; i++) {
        const rf = form8949RowFields(part, i);
        if (Object.values(rf).every((field) => section.fields.text[field] === undefined)) continue;
        const p = readFieldCents(issues, "f8949", section.fields.text, rf.proceeds);
        const b = readFieldCents(issues, "f8949", section.fields.text, rf.basis);
        const a = readFieldCents(issues, "f8949", section.fields.text, rf.adjustment);
        const g = readFieldCents(issues, "f8949", section.fields.text, rf.gainLoss);
        checkEqual(issues, "f8949", "row_gain_mismatch", g, p - b + a, rf.gainLoss);
        pageP += p;
        pageB += b;
        pageA += a;
        pageG += g;
        printed.count += 1;
      }
      const pField = part === 1 ? tf.part1Proceeds : tf.part2Proceeds;
      const bField = part === 1 ? tf.part1Basis : tf.part2Basis;
      const aField = part === 1 ? tf.part1Adjustments : tf.part2Adjustments;
      const gField = part === 1 ? tf.part1GainLoss : tf.part2GainLoss;
      checkEqual(issues, "f8949", "page_total_mismatch", readFieldCents(issues, "f8949", section.fields.text, pField), pageP, pField);
      checkEqual(issues, "f8949", "page_total_mismatch", readFieldCents(issues, "f8949", section.fields.text, bField), pageB, bField);
      checkEqual(issues, "f8949", "page_total_mismatch", readFieldCents(issues, "f8949", section.fields.text, aField), pageA, aField);
      checkEqual(issues, "f8949", "page_total_mismatch", readFieldCents(issues, "f8949", section.fields.text, gField), pageG, gField);
      printed.proceeds += pageP;
      printed.basis += pageB;
      printed.adjustment += pageA;
      printed.gain += pageG;
    }
  }

  const expectedByBox = expectedForm8949ByBox(input, result.federal.roundingMode);
  for (const box of printedByBox.keys()) {
    if (!ALL_8949_BOXES.some((b) => b === box)) {
      issues.push({ scope: "f8949", code: "unexpected_checked_box", field: `box_${box}` });
    }
  }
  for (const box of ALL_8949_BOXES) {
    const printed = printedByBox.get(box) ?? emptyForm8949BoxTotals();
    const expected = expectedByBox.get(box) ?? emptyForm8949BoxTotals();
    checkEqual(issues, "f8949", "lot_count_mismatch", BigInt(printed.count), BigInt(expected.count), `box_${box}_count`);
    checkEqual(issues, "f8949", "proceeds_total_mismatch", printed.proceeds, expected.proceeds, `box_${box}_proceeds`);
    checkEqual(issues, "f8949", "basis_total_mismatch", printed.basis, expected.basis, `box_${box}_basis`);
    checkEqual(issues, "f8949", "adjustment_total_mismatch", printed.adjustment, expected.adjustment, `box_${box}_adjustment`);
    checkEqual(issues, "f8949", "gain_total_mismatch", printed.gain, expected.gain, `box_${box}_gain`);
  }
}

export function reconcileOfficialPdfFields(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
  mapped: OfficialPdfReconcileInput,
): void {
  const input: TaxReturnInput = parseExportInput(rawInput);
  if (mapped.transferSheet) reconcileTransferSheet(result, mapped.transferSheet, mapped.supportingForms);
  const issues: ExportReconciliationIssue[] = [];
  const f = result.federal;
  const exact = (cents: number) => roundCents(BigInt(cents), f.roundingMode === "wholeDollar");

  if (mapped.form1040) reconcileForm1040(input, result, mapped.form1040, issues);
  if (mapped.form1040X) reconcileForm1040X(mapped.form1040X.report, mapped.form1040X.fields, issues);
  if (mapped.supportingForms) reconcileSupportingForms(result, mapped.supportingForms, issues, input);
  if (mapped.scheduleB) reconcileScheduleB(f, mapped.scheduleB, issues);
  if (mapped.scheduleD) reconcileScheduleDFields(input, result, mapped.scheduleD, issues);
  if (mapped.form8949Sheets) reconcileForm8949Sheets(input, result, mapped.form8949Sheets, issues);
  if (mapped.schedule8812 && f.dependentCredits.schedule8812) {
    const s8 = mapped.schedule8812.text;
    const s8Fields = selectFieldsForYear(f.taxYear, SCHEDULE_8812_FIELDS);
    checkEqual(
      issues,
      "f1040s8",
      "line_mismatch",
      readFieldCents(issues, "f1040s8", s8, s8Fields[14]),
      exact(f.childTaxCreditAndOdcCents),
      s8Fields[14],
    );
    if (f.dependentCredits.schedule8812.lines[27] !== undefined) {
      checkEqual(
        issues,
        "f1040s8",
        "line_mismatch",
        readFieldCents(issues, "f1040s8", s8, s8Fields[27]),
        exact(f.additionalChildTaxCreditCents),
        s8Fields[27],
      );
    }
  }
  if (issues.length > 0) throw new ExportReconciliationError(issues);
}
