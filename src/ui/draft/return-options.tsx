import { hasOfficialAcroFormTemplates, SUPPORTED_ACROFORM_YEARS } from "../../export/acroform-years.js";
import type { TaxYear } from "../../tax/core/schemas.js";
import { ALL_FILING_STATES, type StateSupport, stateName, stateSupport } from "../../tax/states/client.js";

export const ACROFORM_YEARS_LABEL = SUPPORTED_ACROFORM_YEARS.join(", ");

export type ExportMode = "ready" | "summary" | "unsupported";

export function exportModeFor(taxYear: TaxYear): ExportMode {
  if (!hasOfficialAcroFormTemplates(taxYear)) return "summary";
  return "ready";
}

export function stateOptions(support: StateSupport) {
  return ALL_FILING_STATES.filter((code) => stateSupport(code) === support)
    .sort((a, b) => stateName(a).localeCompare(stateName(b)))
    .map((code) => (
      <option key={code} value={code}>
        {stateName(code)}
      </option>
    ));
}
