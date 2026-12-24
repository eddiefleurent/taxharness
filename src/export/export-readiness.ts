import type { TaxReturnInput, TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import type { FilingReadinessOptions, FilingReadinessReason } from "../tax/index.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { type ExportGateResult, evaluateExportGate } from "./export-gate.js";
import { supportingFormDivergenceReasons } from "./federal/supporting-forms.js";
import type { StatePdfExportSummary } from "./states/state-acroform-registry.js";
import { planStatePdfExportMetadata } from "./states/state-pdf-plan.js";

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

export function transferSheetStateExports(input: TaxReturnInputDraft | undefined, result: TaxCalculationResult): StatePdfExportSummary[] {
  if (!input) return [];
  return planStatePdfExportMetadata(input, result).map((plan) => ({
    code: plan.code,
    tier: "worksheet",
    formName: plan.formName,
    templateKeys: [],
    fallback: true,
    ...(plan.acroformUnavailableReason ? { fallbackReason: plan.acroformUnavailableReason } : {}),
    ...(plan.acroformUnavailableCode ? { fallbackCode: plan.acroformUnavailableCode } : {}),
  }));
}
