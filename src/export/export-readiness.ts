import type { TaxReturnInput, TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import type { FilingReadinessOptions, FilingReadinessReason } from "../tax/index.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { type ExportGateResult, evaluateExportGate } from "./export-gate.js";
import { supportingFormDivergenceReasons } from "./federal/supporting-forms.js";

interface ExportReadinessOptions extends FilingReadinessOptions {
  readonly mode?: "official" | "transfer-sheet";
  readonly additionalReasons?: readonly FilingReadinessReason[];
  readonly parsedInput?: TaxReturnInput;
}

export function evaluateExportReadiness(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  options?: ExportReadinessOptions,
): ExportGateResult {
  const officialAcroFormApplies = hasOfficialAcroFormTemplates(input.taxYear) && options?.mode !== "transfer-sheet";
  const divergenceReasons = officialAcroFormApplies ? supportingFormDivergenceReasons(input, result, options?.parsedInput) : [];
  const additionalReasons = [...(options?.additionalReasons ?? []), ...divergenceReasons];
  return evaluateExportGate(input, result, additionalReasons, options);
}
