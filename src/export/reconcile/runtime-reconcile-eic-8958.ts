import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleEicChildFields } from "../federal/f1040sei-fields.js";
import {
  FORM_8958_FIELDS,
  FORM_8958_MAX_OTHER_ITEMS,
  type Form8958RowFields,
  form8958OtherItemRowFields,
} from "../federal/f8958-fields.js";
import type { FormFieldValues } from "../field-format.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents } from "./runtime-reconcile-shared.js";

function primaryOf(forms: SupportingFormValuesMap, key: "f1040sei" | "f8958"): FormFieldValues | undefined {
  const entry = forms[key];
  if (!entry) return undefined;
  return "text" in entry ? entry : entry[0];
}

function reconcileScheduleEic(
  input: TaxReturnInput | undefined,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const eic = primaryOf(forms, "f1040sei");
  if (!eic || !input) return;
  const count = Math.min(3, input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0);
  const children = (input.federalDependentCredits?.dependents ?? []).map((d) => d.eicDetails).filter((d) => d?.qualifyingForEic === true);
  children.slice(0, count).forEach((d, i) => {
    if (!d) return;
    const fields = scheduleEicChildFields(i);
    if (d.firstName && d.lastName) {
      const expectedName = `${d.firstName} ${d.lastName}`;
      if ((eic.text[fields.name] ?? "") !== expectedName) {
        issues.push({ scope: "supporting", code: "line_mismatch", field: fields.name });
      }
    }
    if (d.ssn && (eic.text[fields.ssn] ?? "") !== d.ssn) {
      issues.push({ scope: "supporting", code: "line_mismatch", field: fields.ssn });
    }
    if (d.birthYear !== undefined) {
      const digits = [...String(d.birthYear)];
      digits.forEach((digit, j) => {
        const digitField = fields.birthYearDigits[j];
        if (digitField && (eic.text[digitField] ?? "") !== digit) {
          issues.push({ scope: "supporting", code: "line_mismatch", field: digitField });
        }
      });
    }
    if (d.relationship && (eic.text[fields.relationship] ?? "") !== d.relationship) {
      issues.push({ scope: "supporting", code: "line_mismatch", field: fields.relationship });
    }
    if (d.monthsInUs !== undefined && (eic.text[fields.monthsInUs] ?? "") !== String(d.monthsInUs)) {
      issues.push({ scope: "supporting", code: "line_mismatch", field: fields.monthsInUs });
    }
    if (d.youngerChild === false) {
      if (d.studentUnder24 !== undefined) {
        const expectedField = d.studentUnder24 ? fields.studentYes : fields.studentNo;
        if (eic.checkboxes[expectedField] !== true) {
          issues.push({ scope: "supporting", code: "checkbox_mismatch", field: expectedField });
        }
      }
      if (d.studentUnder24 === false && d.disabled !== undefined) {
        const expectedField = d.disabled ? fields.disabledYes : fields.disabledNo;
        if (eic.checkboxes[expectedField] !== true) {
          issues.push({ scope: "supporting", code: "checkbox_mismatch", field: expectedField });
        }
      }
    }
  });
}

function reconcileForm8958(result: TaxCalculationResult, forms: SupportingFormValuesMap, issues: ExportReconciliationIssue[]): void {
  const f8958 = primaryOf(forms, "f8958");
  const model = result.federal.form8958;
  if (!f8958 || !model) return;
  if (!model.allRowsBalanced) {
    issues.push({ scope: "supporting", code: "unbalanced_form_8958", field: "f8958" });
    return;
  }
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const checkRow = (fields: Form8958RowFields, totalCents: number, taxpayerCents: number, spouseCents: number) => {
    const readTotal = readFieldCents(issues, "supporting", f8958.text, fields.total);
    const readTaxpayer = readFieldCents(issues, "supporting", f8958.text, fields.taxpayer);
    const readSpouse = readFieldCents(issues, "supporting", f8958.text, fields.spouse);
    checkEqual(issues, "supporting", "line_mismatch", readTotal, exact(totalCents), fields.total);
    checkEqual(issues, "supporting", "line_mismatch", readTaxpayer, exact(taxpayerCents), fields.taxpayer);
    checkEqual(issues, "supporting", "line_mismatch", readSpouse, exact(spouseCents), fields.spouse);
    const diff = readTaxpayer + readSpouse - readTotal;
    const absDiff = diff < 0n ? -diff : diff;
    if (absDiff > (wholeDollar ? 100n : 0n)) {
      issues.push({ scope: "supporting", code: "balance_mismatch", field: fields.total });
    }
  };
  const otherRows = [];
  for (const row of model.lines) {
    if (row.key === "otherItems") {
      otherRows.push(row);
      continue;
    }
    checkRow(FORM_8958_FIELDS[row.key], row.totalCents, row.taxpayerCents, row.spouseCents);
  }
  const overflow = otherRows.length > FORM_8958_MAX_OTHER_ITEMS;
  const directRows = overflow ? otherRows.slice(0, FORM_8958_MAX_OTHER_ITEMS - 1) : otherRows;
  const overflowRows = overflow ? otherRows.slice(FORM_8958_MAX_OTHER_ITEMS - 1) : [];
  directRows.forEach((row, index) => {
    checkRow(form8958OtherItemRowFields(index), row.totalCents, row.taxpayerCents, row.spouseCents);
  });
  if (overflow) {
    const summaryFields = form8958OtherItemRowFields(FORM_8958_MAX_OTHER_ITEMS - 1);
    checkRow(
      summaryFields,
      sumSafeCents(overflowRows.map((row) => row.totalCents)),
      sumSafeCents(overflowRows.map((row) => row.taxpayerCents)),
      sumSafeCents(overflowRows.map((row) => row.spouseCents)),
    );
    const hasContinuation = (f8958.continuations ?? []).some((stmt) =>
      stmt.totalChecks.some((check) => check.parentField === summaryFields.total),
    );
    if (!hasContinuation) {
      issues.push({ scope: "supporting", code: "continuation_missing", field: summaryFields.total });
    }
  }
}

export function reconcileScheduleEicAndForm8958(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
  input?: TaxReturnInput,
): void {
  reconcileScheduleEic(input, forms, issues);
  reconcileForm8958(result, forms, issues);
}
