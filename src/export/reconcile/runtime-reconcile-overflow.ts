import { individualBreaksParamsFor } from "../../tax/core/individual-breaks-params.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { FORM_4137_FIELDS, FORM_4137_MAX_EMPLOYER_ROWS, form4137EmployerRowFields } from "../federal/f4137-fields.js";
import { FORM_4562_MAX_SECTION_179_ROWS, form4562GdsRealRowFields, form4562Section179RowFields } from "../federal/f4562-fields.js";
import { FORM_4797_PART2_LINE10_ROWS } from "../federal/f4797-fields.js";
import { FORM_8582_ALLOCATION_MAX_ROWS, form8582AllocationRow } from "../federal/f8582-allocation.js";
import { FORM_8582_MAX_TABLE_ROWS } from "../federal/f8582-fields.js";
import { FORM_8839_FIELDS, FORM_8839_MAX_CHILDREN_PER_COPY, type Form8839FieldMap } from "../federal/f8839-fields.js";
import { FORM_8839_2026_FIELDS } from "../federal/f8839-fields-2026.js";
import { FORM_8919_FIELDS, FORM_8919_MAX_FIRM_ROWS, form8919FirmRowFields } from "../federal/f8919-fields.js";
import { FORM_8995_FIELDS, FORM_8995_MAX_TRADE_ROWS, form8995TradeRowFields } from "../federal/f8995-fields.js";
import { FORM_8995_2026_FIELDS, form89952026TradeRowFields } from "../federal/f8995-fields-2026.js";
import { FORM_8995A_FIELDS, FORM_8995A_MAX_TRADES, form8995aPartTwoColFields } from "../federal/f8995a-fields.js";
import {
  FORM_8997_FIELDS,
  FORM_8997_PART1_ROWS,
  FORM_8997_PART2_ROWS,
  FORM_8997_PART3_ROWS,
  FORM_8997_PART4_ROWS,
} from "../federal/f8997-fields.js";
import type { SupportingIrsFormKey } from "../federal/supporting-forms.js";
import type { FormFieldValues } from "../field-format.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents, selectFieldsForYear } from "./runtime-reconcile-shared.js";

function copiesOf(forms: SupportingFormValuesMap, key: SupportingIrsFormKey): readonly FormFieldValues[] | undefined {
  const entry = forms[key];
  if (!entry) return undefined;
  return "text" in entry ? [entry] : entry;
}

function reconcileForm8582Tables(forms: SupportingFormValuesMap, issues: ExportReconciliationIssue[], taxYear: number): void {
  const f8582 = copiesOf(forms, "f8582")?.[0];
  if (!f8582) return;
  const f8582Year = acroFormYearPipeline(taxYear).supportingReconcile.f8582;
  const F = f8582Year.fields;
  const checkTable = (
    rowFields: typeof f8582Year.partFourRow,
    totals: { income: string; loss: string; priorLoss: string; gain: string; overallLoss: string },
    summaryLines: { income: string; loss: string; priorLoss: string },
  ) => {
    let inc = 0n;
    let loss = 0n;
    let prior = 0n;
    let gain = 0n;
    let oLoss = 0n;
    for (let i = 0; i < FORM_8582_MAX_TABLE_ROWS; i++) {
      const r = rowFields(i);
      inc += readFieldCents(issues, "supporting", f8582.text, r.netIncome);
      loss += readFieldCents(issues, "supporting", f8582.text, r.netLoss);
      prior += readFieldCents(issues, "supporting", f8582.text, r.priorLoss);
      gain += readFieldCents(issues, "supporting", f8582.text, r.gain);
      oLoss += readFieldCents(issues, "supporting", f8582.text, r.loss);
    }
    const totInc = readFieldCents(issues, "supporting", f8582.text, totals.income);
    const totLoss = readFieldCents(issues, "supporting", f8582.text, totals.loss);
    const totPrior = readFieldCents(issues, "supporting", f8582.text, totals.priorLoss);
    const totGain = readFieldCents(issues, "supporting", f8582.text, totals.gain);
    const totOLoss = readFieldCents(issues, "supporting", f8582.text, totals.overallLoss);
    checkEqual(issues, "supporting", "table_sum_mismatch", inc, totInc, totals.income);
    checkEqual(issues, "supporting", "table_sum_mismatch", loss, totLoss, totals.loss);
    checkEqual(issues, "supporting", "table_sum_mismatch", prior, totPrior, totals.priorLoss);
    checkEqual(issues, "supporting", "table_sum_mismatch", gain, totGain, totals.gain);
    checkEqual(issues, "supporting", "table_sum_mismatch", oLoss, totOLoss, totals.overallLoss);
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      totInc,
      readFieldCents(issues, "supporting", f8582.text, summaryLines.income),
      summaryLines.income,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      totLoss,
      readFieldCents(issues, "supporting", f8582.text, summaryLines.loss),
      summaryLines.loss,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      totPrior,
      readFieldCents(issues, "supporting", f8582.text, summaryLines.priorLoss),
      summaryLines.priorLoss,
    );
  };
  checkTable(
    f8582Year.partFourRow,
    {
      income: F.partFourTotalIncome,
      loss: F.partFourTotalLoss,
      priorLoss: F.partFourTotalPriorLoss,
      gain: F.partFourTotalGain,
      overallLoss: F.partFourTotalOverallLoss,
    },
    { income: F.line1aActiveIncome, loss: F.line1bActiveLoss, priorLoss: F.line1cActivePriorLoss },
  );
  checkTable(
    f8582Year.partFiveRow,
    {
      income: F.partFiveTotalIncome,
      loss: F.partFiveTotalLoss,
      priorLoss: F.partFiveTotalPriorLoss,
      gain: F.partFiveTotalGain,
      overallLoss: F.partFiveTotalOverallLoss,
    },
    { income: F.line2aOtherIncome, loss: F.line2bOtherLoss, priorLoss: F.line2cOtherPriorLoss },
  );
}

const ATTACHED_STATEMENT_MARKER = "(see attached statement)";

function requireContinuation(copy: FormFieldValues, parentField: string, issues: ExportReconciliationIssue[]): void {
  const backed = (copy.continuations ?? []).some((statement) => statement.totalChecks.some((check) => check.parentField === parentField));
  if (!backed) issues.push({ scope: "supporting", code: "continuation_missing", field: parentField });
}

function requireMarkedContinuations(
  copy: FormFieldValues,
  rows: readonly { label: string; amounts: readonly string[] }[],
  issues: ExportReconciliationIssue[],
): void {
  for (const row of rows) {
    const marked = copy.text[row.label]?.includes(ATTACHED_STATEMENT_MARKER) ?? false;
    if (!marked) continue;
    for (const field of row.amounts) {
      if (copy.text[field] !== undefined) requireContinuation(copy, field, issues);
    }
  }
}

function reconcileSummaryRowContinuations(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const f8582Year = acroFormYearPipeline(f.taxYear).supportingReconcile.f8582;
  const last8582 = FORM_8582_MAX_TABLE_ROWS - 1;
  const tableRow = (r: ReturnType<typeof f8582Year.partFourRow>) => ({
    label: r.name,
    amounts: [r.netIncome, r.netLoss, r.priorLoss, r.gain, r.loss],
  });
  for (const copy of copiesOf(forms, "f8582") ?? []) {
    const allocationRows = (["six", "seven", "eight"] as const).map((part) => {
      const row = form8582AllocationRow(part, FORM_8582_ALLOCATION_MAX_ROWS - 1, f.taxYear);
      return { label: row.name, amounts: row.amounts };
    });
    requireMarkedContinuations(
      copy,
      [tableRow(f8582Year.partFourRow(last8582)), tableRow(f8582Year.partFiveRow(last8582)), ...allocationRows],
      issues,
    );
  }
  for (const copy of copiesOf(forms, "f4137") ?? []) {
    const r = form4137EmployerRowFields(FORM_4137_MAX_EMPLOYER_ROWS - 1);
    requireMarkedContinuations(copy, [{ label: r.employerName, amounts: [r.cashReceived, r.cashReported] }], issues);
  }
  for (const copy of copiesOf(forms, "f8919") ?? []) {
    const r = form8919FirmRowFields(FORM_8919_MAX_FIRM_ROWS - 1);
    requireMarkedContinuations(copy, [{ label: r.firmName, amounts: [r.totalWages] }], issues);
  }
  const f8995 = copiesOf(forms, "f8995")?.[0];
  if (f8995) {
    const tradeRow = f.taxYear >= 2026 ? form89952026TradeRowFields : form8995TradeRowFields;
    const r = tradeRow(FORM_8995_MAX_TRADE_ROWS - 1);
    requireMarkedContinuations(f8995, [{ label: r.name, amounts: [r.qbi] }], issues);
    if ((f.qbiTrades?.length ?? 0) > FORM_8995_MAX_TRADE_ROWS && f8995.text[r.qbi] !== undefined) requireContinuation(f8995, r.qbi, issues);
  }
  const f4562 = copiesOf(forms, "f4562")?.[0];
  if (f4562 && f.form4562) {
    const r = form4562Section179RowFields(FORM_4562_MAX_SECTION_179_ROWS - 1);
    requireMarkedContinuations(f4562, [{ label: r.description, amounts: [r.cost, r.elected] }], issues);
    const elected = f.form4562.assets.filter((asset) => asset.section179TentativeCents > 0).length;
    if (elected > FORM_4562_MAX_SECTION_179_ROWS) requireContinuation(f4562, r.elected, issues);
    for (const period of [27.5, 39] as const) {
      const real = form4562GdsRealRowFields(period, 1);
      if (f4562.text[real.monthYear] === "Various") requireContinuation(f4562, real.deduction, issues);
    }
  }
  const f4797 = copiesOf(forms, "f4797")?.[0];
  if (f4797) {
    const lastRow = FORM_4797_PART2_LINE10_ROWS[FORM_4797_PART2_LINE10_ROWS.length - 1];
    if (lastRow) {
      requireMarkedContinuations(f4797, [{ label: lastRow.description, amounts: [lastRow.gainLoss] }], issues);
    }
  }
}

function reconcileForm8997Tables(forms: SupportingFormValuesMap, issues: ExportReconciliationIssue[]): void {
  const f8997 = copiesOf(forms, "f8997")?.[0];
  if (!f8997) return;
  const F = FORM_8997_FIELDS;
  const parts = [
    {
      rows: FORM_8997_PART1_ROWS,
      contShort: F.part1ContinuationShortTerm,
      contLong: F.part1ContinuationLongTerm,
      totalShort: F.part1TotalShortTerm,
      totalLong: F.part1TotalLongTerm,
    },
    {
      rows: FORM_8997_PART2_ROWS,
      contShort: F.part2ContinuationShortTerm,
      contLong: F.part2ContinuationLongTerm,
      totalShort: F.part2TotalShortTerm,
      totalLong: F.part2TotalLongTerm,
    },
    {
      rows: FORM_8997_PART3_ROWS,
      contShort: F.part3ContinuationShortTerm,
      contLong: F.part3ContinuationLongTerm,
      totalShort: F.part3TotalShortTerm,
      totalLong: F.part3TotalLongTerm,
    },
    {
      rows: FORM_8997_PART4_ROWS,
      contShort: F.part4ContinuationShortTerm,
      contLong: F.part4ContinuationLongTerm,
      totalShort: F.part4TotalShortTerm,
      totalLong: F.part4TotalLongTerm,
    },
  ] as const;

  for (const part of parts) {
    let shortSum = 0n;
    let longSum = 0n;
    for (const row of part.rows) {
      shortSum += readFieldCents(issues, "supporting", f8997.text, row.shortTerm);
      longSum += readFieldCents(issues, "supporting", f8997.text, row.longTerm);
    }
    const contShort = readFieldCents(issues, "supporting", f8997.text, part.contShort);
    const contLong = readFieldCents(issues, "supporting", f8997.text, part.contLong);
    if ((f8997.text[part.contShort]?.trim() ?? "") !== "") requireContinuation(f8997, part.contShort, issues);
    if ((f8997.text[part.contLong]?.trim() ?? "") !== "") requireContinuation(f8997, part.contLong, issues);
    const totalShort = readFieldCents(issues, "supporting", f8997.text, part.totalShort);
    const totalLong = readFieldCents(issues, "supporting", f8997.text, part.totalLong);
    checkEqual(issues, "supporting", "table_sum_mismatch", shortSum + contShort, totalShort, part.totalShort);
    checkEqual(issues, "supporting", "table_sum_mismatch", longSum + contLong, totalLong, part.totalLong);
  }
}

export function reconcileOverflowAndMultiCopyForms(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const exact = (cents: number) => roundCents(BigInt(cents), f.roundingMode === "wholeDollar");

  reconcileForm8582Tables(forms, issues, f.taxYear);
  reconcileForm8997Tables(forms, issues);
  reconcileSummaryRowContinuations(result, forms, issues);

  const f8995 = copiesOf(forms, "f8995")?.[0];
  if (f8995) {
    const tradeRow = f.taxYear >= 2026 ? form89952026TradeRowFields : form8995TradeRowFields;
    const line2Field = f.taxYear >= 2026 ? FORM_8995_2026_FIELDS.line2TotalQbi : FORM_8995_FIELDS.line2TotalQbi;
    let qbiSum = 0n;
    for (let i = 0; i < FORM_8995_MAX_TRADE_ROWS; i++) {
      qbiSum += readFieldCents(issues, "supporting", f8995.text, tradeRow(i).qbi);
    }
    const line2 = readFieldCents(issues, "supporting", f8995.text, line2Field);
    checkEqual(issues, "supporting", "table_sum_mismatch", qbiSum, line2, line2Field);
  }

  const f4137Copies = copiesOf(forms, "f4137");
  if (f4137Copies) {
    for (const copy of f4137Copies) {
      let recvSum = 0n;
      let repSum = 0n;
      for (let i = 0; i < FORM_4137_MAX_EMPLOYER_ROWS; i++) {
        const fields = form4137EmployerRowFields(i);
        recvSum += readFieldCents(issues, "supporting", copy.text, fields.cashReceived);
        repSum += readFieldCents(issues, "supporting", copy.text, fields.cashReported);
      }
      const line2 = readFieldCents(issues, "supporting", copy.text, FORM_4137_FIELDS.line2CashTipsReceived);
      const line3 = readFieldCents(issues, "supporting", copy.text, FORM_4137_FIELDS.line3CashTipsReported);
      checkEqual(issues, "supporting", "table_sum_mismatch", recvSum, line2, FORM_4137_FIELDS.line2CashTipsReceived);
      checkEqual(issues, "supporting", "table_sum_mismatch", repSum, line3, FORM_4137_FIELDS.line3CashTipsReported);
    }
  }

  const f8919Copies = copiesOf(forms, "f8919");
  if (f8919Copies) {
    for (const copy of f8919Copies) {
      let wagesSum = 0n;
      for (let i = 0; i < FORM_8919_MAX_FIRM_ROWS; i++) {
        wagesSum += readFieldCents(issues, "supporting", copy.text, form8919FirmRowFields(i).totalWages);
      }
      const line6 = readFieldCents(issues, "supporting", copy.text, FORM_8919_FIELDS.line6TotalWages);
      checkEqual(issues, "supporting", "table_sum_mismatch", wagesSum, line6, FORM_8919_FIELDS.line6TotalWages);
    }
  }

  const f8995aCopies = copiesOf(forms, "f8995a");
  if (f8995aCopies && f8995aCopies.length > 0) {
    const primary = f8995aCopies[0];
    if (primary) {
      let line15Sum = 0n;
      for (const copy of f8995aCopies) {
        for (let col = 0; col < FORM_8995A_MAX_TRADES; col++) {
          line15Sum += readFieldCents(issues, "supporting", copy.text, form8995aPartTwoColFields(col).line15QbiComponent);
        }
      }
      const line16 = readFieldCents(issues, "supporting", primary.text, FORM_8995A_FIELDS.line16TotalQbiComponent);
      const line27 = readFieldCents(issues, "supporting", primary.text, FORM_8995A_FIELDS.line27TotalQbiComponent);
      checkEqual(issues, "supporting", "multi_copy_sum_mismatch", line15Sum, line16, FORM_8995A_FIELDS.line16TotalQbiComponent);
      checkEqual(issues, "supporting", "line_mismatch", line16, line27, FORM_8995A_FIELDS.line27TotalQbiComponent);
    }
  }

  const f8839Copies = copiesOf(forms, "f8839");
  const adoption = f.individualBreaks?.adoptionCredit;
  if (f8839Copies && f8839Copies.length > 0 && adoption) {
    const primary = f8839Copies[0];
    const expectedCopies = Math.max(1, Math.ceil(adoption.children.length / FORM_8839_MAX_CHILDREN_PER_COPY));
    checkEqual(issues, "supporting", "copy_count_mismatch", BigInt(f8839Copies.length), BigInt(expectedCopies), "f8839");
    if (primary) {
      const f8839Fields = selectFieldsForYear<Form8839FieldMap>(f.taxYear, FORM_8839_FIELDS, { 2026: FORM_8839_2026_FIELDS });
      let afterPhaseoutSum = 0n;
      let refundableSum = 0n;
      const refundableCapCents = BigInt(individualBreaksParamsFor(f.taxYear).adoption.refundableCapCents);
      for (const copy of f8839Copies) {
        for (const field of f8839Fields.line11aAfterPhaseout) {
          afterPhaseoutSum += readFieldCents(issues, "supporting", copy.text, field);
        }
        for (const field of f8839Fields.line11bRefundablePerChild) {
          const refundableCents = readFieldCents(issues, "supporting", copy.text, field);
          if (refundableCents > refundableCapCents) issues.push({ scope: "supporting", code: "cap_exceeded", field });
          refundableSum += refundableCents;
        }
      }
      const line12 = readFieldCents(issues, "supporting", primary.text, f8839Fields.line12TotalAfterPhaseout);
      const line11c = readFieldCents(issues, "supporting", primary.text, f8839Fields.line11cRefundableTotal);
      const line13 = readFieldCents(issues, "supporting", primary.text, f8839Fields.line13RefundableCredit);
      const line14 = readFieldCents(issues, "supporting", primary.text, f8839Fields.line14NonrefundableCurrentYear);
      checkEqual(issues, "supporting", "multi_copy_sum_mismatch", afterPhaseoutSum, line12, f8839Fields.line12TotalAfterPhaseout);
      checkEqual(issues, "supporting", "multi_copy_sum_mismatch", refundableSum, line11c, f8839Fields.line11cRefundableTotal);
      checkEqual(issues, "supporting", "line_mismatch", line11c, line13, f8839Fields.line13RefundableCredit);
      checkEqual(issues, "supporting", "line_mismatch", line14, line12 - line13, f8839Fields.line14NonrefundableCurrentYear);
      checkEqual(issues, "supporting", "line_mismatch", line13, exact(adoption.refundableCreditCents), f8839Fields.line13RefundableCredit);
    }
  }
}
