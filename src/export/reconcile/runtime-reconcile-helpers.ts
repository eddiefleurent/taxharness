import type { TaxCalculationResult } from "../../tax/engine.js";
import type { SupportingIrsFormKey } from "../federal/supporting-forms.js";
import type { FormFieldValues } from "../field-format.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents } from "./runtime-reconcile-shared.js";

interface SumCheckOptions {
  skipZeroExpected?: boolean;
  skipMissingFields?: boolean;
}

interface SupportingReconciler {
  exact: (cents: number) => bigint;
  check: (values: FormFieldValues, field: string, expectedCents: number) => void;
  checkNz: (values: FormFieldValues, field: string, expectedCents: number) => void;
  checkIfPresent: (values: FormFieldValues, field: string, expectedCents: number) => void;
  sumCheck: (copies: readonly FormFieldValues[], field: string, expectedCents: number, options?: SumCheckOptions) => void;
  sumCheckNz: (copies: readonly FormFieldValues[], field: string, expectedCents: number) => void;
  copiesOf: (key: SupportingIrsFormKey) => readonly FormFieldValues[] | undefined;
  primary: (key: SupportingIrsFormKey) => FormFieldValues | undefined;
}

export function createSupportingReconciler(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): SupportingReconciler {
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  const exact = (cents: number): bigint => roundCents(BigInt(cents), wholeDollar);

  const check = (values: FormFieldValues, field: string, expectedCents: number): void => {
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", values.text, field),
      exact(expectedCents),
      field,
    );
  };

  const checkNz = (values: FormFieldValues, field: string, expectedCents: number): void => {
    if (expectedCents !== 0) check(values, field, expectedCents);
  };

  const checkIfPresent = (values: FormFieldValues, field: string, expectedCents: number): void => {
    if (values.text[field] !== undefined) check(values, field, expectedCents);
  };

  const sumCheck = (copies: readonly FormFieldValues[], field: string, expectedCents: number, options?: SumCheckOptions): void => {
    if (options?.skipZeroExpected && expectedCents === 0) return;
    let total = 0n;
    for (const copy of copies) {
      if (options?.skipMissingFields && copy.text[field] === undefined) continue;
      total += readFieldCents(issues, "supporting", copy.text, field);
    }
    checkEqual(issues, "supporting", "line_mismatch", total, exact(expectedCents), field);
  };

  const sumCheckNz = (copies: readonly FormFieldValues[], field: string, expectedCents: number): void => {
    sumCheck(copies, field, expectedCents, { skipZeroExpected: true, skipMissingFields: true });
  };

  const copiesOf = (key: SupportingIrsFormKey): readonly FormFieldValues[] | undefined => {
    const entry = forms[key];
    if (!entry) return undefined;
    return "text" in entry ? [entry] : entry;
  };

  const primary = (key: SupportingIrsFormKey): FormFieldValues | undefined => copiesOf(key)?.[0];

  return { exact, check, checkNz, checkIfPresent, sumCheck, sumCheckNz, copiesOf, primary };
}
