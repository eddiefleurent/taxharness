import type { FormFieldValues } from "../field-format.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import {
  checkEqual,
  type ExportReconciliationIssue,
  parseAmountCents,
  type ReconciliationScope,
  readFieldCents,
} from "./runtime-reconcile-shared.js";

export function reconcileFormContinuations(scope: ReconciliationScope, values: FormFieldValues, issues: ExportReconciliationIssue[]): void {
  const statements = values.continuations;
  if (!statements || statements.length === 0) return;
  for (const statement of statements) {
    if (statement.rows.length === 0) {
      issues.push({ scope, code: "continuation_empty", field: statement.totalChecks[0]?.parentField ?? statement.formTitle });
      continue;
    }
    for (const check of statement.totalChecks) {
      let rowSum = 0n;
      let valid = true;
      for (const row of statement.rows) {
        const parsed = parseAmountCents(row[check.columnIndex]);
        if (parsed === null) {
          issues.push({ scope, code: "unparseable_amount", field: check.parentField });
          valid = false;
          break;
        }
        rowSum += parsed;
      }
      if (!valid) continue;
      const parentVal = readFieldCents(issues, scope, values.text, check.parentField);
      checkEqual(issues, scope, "continuation_total_mismatch", rowSum, parentVal, check.parentField);
      if (statement.totalsRow) {
        const parsedTotal = parseAmountCents(statement.totalsRow[check.columnIndex]);
        if (parsedTotal === null) {
          issues.push({ scope, code: "unparseable_amount", field: check.parentField });
        } else {
          checkEqual(issues, scope, "continuation_totals_row_mismatch", parsedTotal, rowSum, check.parentField);
        }
      }
    }
  }
}

export function reconcileSupportingContinuations(forms: SupportingFormValuesMap, issues: ExportReconciliationIssue[]): void {
  for (const entry of Object.values(forms)) {
    if (!entry) continue;
    const copies = "text" in entry ? [entry] : entry;
    for (const copy of copies) {
      reconcileFormContinuations("supporting", copy, issues);
    }
  }
}
