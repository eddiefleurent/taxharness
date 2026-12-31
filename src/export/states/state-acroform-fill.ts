import type { PDFDocument } from "pdf-lib";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { FilingReadinessReason } from "../../tax/index.js";
import { type FilingStateCode, isPriorityOfficialStateCode, type StatePdfExportTier } from "../../tax/states/client.js";
import type { OfficialStateTemplateKey } from "../acroform-manifest.js";
import type { FormFieldValues } from "../field-format.js";
import { fillSingleTemplate, fillTemplateDocument, type PdfFillDiagnostic } from "../pdf/pdf-merge.js";
import { splitNj1040SharedWidget } from "./nj-1040-widget-split.js";
import { ostcAttachmentWarning } from "./ostc-schedule-names.js";
import { nj1040AcroformUnsafe, type PlannedStatePdfExport, type StateAcroformFallbackCode } from "./state-pdf-plan.js";
import { reconcileStateReadback } from "./state-reconcile.js";

export type OfficialStateTemplates = Partial<Record<OfficialStateTemplateKey, Uint8Array>>;

export interface StatePdfExportSummary {
  code: FilingStateCode;
  tier: StatePdfExportTier;
  formName: string;
  templateKeys: OfficialStateTemplateKey[];
  fallback?: boolean;
  fallbackReason?: string;
  fallbackCode?: StateAcroformFallbackCode;
  unmappedFields?: string[];
}

export interface FilledStateSpecResult {
  key: OfficialStateTemplateKey;
  doc: PDFDocument;
  savedBytes?: Uint8Array;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  readback: FormFieldValues;
}

export class StateSharedFieldUnsafeError extends Error {
  readonly code = "STATE_ACROFORM_SHARED_FIELD_UNSAFE" as const;

  constructor(message: string) {
    super(message);
    this.name = "StateSharedFieldUnsafeError";
  }
}

export async function fillStatePlanSpecs(
  statePlan: PlannedStatePdfExport,
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  stateTemplates: OfficialStateTemplates,
  options: { includeForms: boolean; flatten: boolean; strict: boolean },
): Promise<{ entries: FilledStateSpecResult[]; unmappedFields: string[] }> {
  const activeSpecs = statePlan.specs.filter((spec) => !spec.optionalSchedule || Boolean(stateTemplates[spec.key]));
  const entries: FilledStateSpecResult[] = [];
  for (const spec of activeSpecs) {
    const templateBytes = stateTemplates[spec.key];
    if (!templateBytes) throw new Error(`Missing state template for ${spec.key}`);
    const values = spec.mapFields(input, statePlan.stateReturn, result, statePlan.residency);
    const prepareDocument =
      spec.key === "nj_1040"
        ? (doc: PDFDocument): void => {
            const split = splitNj1040SharedWidget(doc);
            if (!split.ok && nj1040AcroformUnsafe(statePlan.stateReturn, result.federal.roundingMode)) {
              throw new StateSharedFieldUnsafeError(split.reason);
            }
          }
        : undefined;
    const filled = options.includeForms
      ? await fillSingleTemplate(templateBytes, spec.label, values, options.flatten, options.strict, prepareDocument, input.taxYear)
      : {
          ...(await fillTemplateDocument(
            templateBytes,
            spec.label,
            values,
            options.flatten,
            options.strict,
            prepareDocument,
            input.taxYear,
          )),
          savedBytes: undefined,
        };
    entries.push({ key: spec.key, ...filled });
  }
  const plannedOstc = statePlan.specs.some((spec) => spec.optionalSchedule === "ostc");
  const attachedOstc = activeSpecs.some((spec) => spec.optionalSchedule === "ostc");
  if (plannedOstc && !attachedOstc && isPriorityOfficialStateCode(statePlan.code) && entries[0]) {
    const fallbackWarning = ostcAttachmentWarning(statePlan.code, statePlan.stateReturn, statePlan.residency, entries[0].warnings);
    if (fallbackWarning) entries[0].warnings.push(fallbackWarning);
  }
  const unmappedFields = findMissingStateAcroFormWarnings(entries.flatMap((entry) => entry.warnings));
  if (options.strict && unmappedFields.length === 0) {
    activeSpecs.forEach((spec, index) => {
      const entry = entries[index];
      if (entry) reconcileStateReadback(spec, entry.readback, input, statePlan.stateReturn, result, statePlan.residency);
    });
  }
  return { entries, unmappedFields };
}

export function buildStateFallbackNotice(
  statePlan: PlannedStatePdfExport,
  hasOfficialSpecs: boolean,
  unmappedFields: readonly string[],
): string | undefined {
  if (statePlan.acroformUnavailableReason) return statePlan.acroformUnavailableReason;
  if (unmappedFields.length > 0) {
    return `Official ${statePlan.formName} PDF template failed AcroForm field binding (${unmappedFields.length} unmapped); included structured ${statePlan.code} filing worksheet instead.`;
  }
  if (hasOfficialSpecs) {
    return `Official ${statePlan.formName} PDF template is unavailable; included structured ${statePlan.code} filing worksheet instead.`;
  }
  if (statePlan.tier === "worksheet") {
    return `NOT A FILEABLE TAX FORM: ${statePlan.formName} does not have an official fillable PDF template in this packet; transfer these ${statePlan.code} figures to the official ${statePlan.code} state form or e-file portal before submitting.`;
  }
  return undefined;
}

export function findMissingStateAcroFormWarnings(warnings: readonly string[]): string[] {
  return warnings.filter((warning) => warning.includes("missing AcroForm"));
}

export function stateExportManualSteps(stateExports?: readonly StatePdfExportSummary[]): FilingReadinessReason[] {
  if (!stateExports || stateExports.length === 0) return [];
  return stateExports.flatMap((item) => {
    if (!item.fallback) {
      if (item.tier === "worksheet") {
        return [
          {
            code: "STATE_WORKSHEET_TRANSFER_REQUIRED",
            message: `${item.formName} (${item.code}) is included as a non-fileable worksheet; transfer the figures to the official ${item.code} state form or e-file portal and attach required documents before submitting.`,
          },
        ];
      }
      return [];
    }
    if (item.fallbackReason) return [{ code: item.fallbackCode ?? "STATE_ACROFORM_SHARED_FIELD_UNSAFE", message: item.fallbackReason }];
    const unmapped = item.unmappedFields?.length ?? 0;
    return [
      unmapped > 0
        ? {
            code: "STATE_ACROFORM_FIELD_UNMAPPED",
            message: `Official ${item.formName} PDF template failed AcroForm field binding (${unmapped} unmapped field(s)); included structured ${item.code} filing worksheet instead.`,
          }
        : {
            code: "STATE_ACROFORM_TEMPLATE_MISSING",
            message: `Official ${item.formName} PDF template is unavailable; included structured ${item.code} filing worksheet instead.`,
          },
    ];
  });
}

export const stateExportFallbackCodes = (stateExports?: readonly StatePdfExportSummary[]): string[] => [
  ...new Set(
    stateExportManualSteps(stateExports)
      .map((step) => step.code)
      .filter((code) => code.startsWith("STATE_ACROFORM_")),
  ),
];
