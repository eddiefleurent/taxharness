import { ok511FieldsForYear } from "./ok-sc-wv-field-maps.js";
import { OK_511_2026_FILING_STATUS, resolveCheckboxStatus } from "./state-checkbox-maps.js";
import type { StateReconciliationDescriptor } from "./state-pdf-plan.js";

export function ok511ReconcileDescriptor2026(descriptor: StateReconciliationDescriptor): StateReconciliationDescriptor {
  const priorAgi = ok511FieldsForYear(2025).federalAgi;
  const currentAgi = ok511FieldsForYear(2026).federalAgi;
  return {
    ...descriptor,
    fields: descriptor.fields?.map((check) => (check.field === priorAgi ? { ...check, field: currentAgi } : check)),
    arithmetic: descriptor.arithmetic?.map((check) => ({
      ...check,
      add: check.add.map((field) => (field === priorAgi ? currentAgi : field)),
    })),
    checkboxes: Object.values(OK_511_2026_FILING_STATUS).map((field) => ({
      field,
      expected: (input) => OK_511_2026_FILING_STATUS[resolveCheckboxStatus(input)] === field,
    })),
  };
}
