import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FormFieldValues } from "../field-format.js";
import { type ResolvedFilingStatus, resolveCheckboxStatus } from "./state-checkbox-maps.js";
import type { StateCheckboxReconcileCheck } from "./state-pdf-plan.js";

export function orFieldsForYear<K extends string, T extends Record<K, string>>(fields: T, kickerKey: K, taxYear: number) {
  const { [kickerKey]: kicker, ...currentFields } = fields;
  return taxYear >= 2026 ? { fields: currentFields } : { fields, kicker };
}

const filingStatusFields = {
  or_40: ["or-40_p1_33", "or-40-p1-33"],
  or_40p: ["or-40_p2_1", "or-40-p2-5"],
  or_40n: ["or-40_n_p1_35", "or-40-n-p1-35"],
} as const;

const filingStatusNumber: Record<ResolvedFilingStatus, number> = { single: 1, mfj: 2, mfs: 3, hoh: 4, qss: 5 };
type OrFormKey = keyof typeof filingStatusFields;

function filingStatusOptions(key: OrFormKey): [string, number][] {
  return Object.values(filingStatusNumber).map((number) => [`${filingStatusFields[key][1]}-B${number}`, number]);
}

export function orFilingStatusForYear(key: OrFormKey, input: TaxReturnInputDraft): Partial<Pick<FormFieldValues, "checkboxes" | "radios">> {
  const selected = filingStatusNumber[resolveCheckboxStatus(input)];
  return input.taxYear >= 2026
    ? { checkboxes: Object.fromEntries(filingStatusOptions(key).map(([field, number]) => [field, number === selected])) }
    : { radios: { [filingStatusFields[key][0]]: `Choice${selected}` } };
}

export function orFilingStatusCheckboxChecks(key: OrFormKey): StateCheckboxReconcileCheck[] {
  return filingStatusOptions(key).map(([field, number]) => ({
    field,
    expected: (input) => filingStatusNumber[resolveCheckboxStatus(input)] === number,
  }));
}
