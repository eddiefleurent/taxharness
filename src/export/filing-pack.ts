import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import {
  type FamilyFilingItem,
  type FilingReadiness,
  type FilingReadinessReason,
  filingReadiness,
  SCHEDULE_8812_TEMPLATE_MISSING,
} from "../tax/index.js";
import {
  assembleForm8949Document,
  assembleOfficialIrsDocument,
  type FilledIrsFormsResult,
  type FillOfficialIrsOptions,
  type OfficialIrsFormKey,
  type OfficialIrsTemplates,
  type PdfFillDiagnostic,
} from "./acroform-filler.js";
import type { OfficialStateTemplateKey } from "./acroform-manifest.js";
import { evaluateExportReadiness } from "./export-readiness.js";
import {
  attachedIrsFormSet,
  loadSupportingTemplates,
  planSupportingForms,
  type SupportingIrsFormKey,
  type SupportingTemplateLoadFailure,
  type SupportingTemplates,
} from "./federal/supporting-forms.js";
import { buildTransferSheetDocument, markDraftDocument } from "./filing-pack-render.js";
import { UNYIELDING_PDF_SAVE } from "./pdf/pdf-merge.js";
import { assertMergedPageLimit } from "./pdf/pdf-packet-limits.js";
import { reconcileTransferSheet } from "./reconcile/runtime-reconcile.js";
import {
  loadStateTemplatesForReturn,
  type OfficialStateTemplates,
  type StatePdfExportSummary,
  stateExportManualSteps,
} from "./states/state-acroform-registry.js";
import { buildFilingTransferSheet } from "./transfer-sheet.js";

export {
  type FilledIrsFormsResult,
  type FillOfficialIrsOptions,
  fillOfficialIrsForms,
  type OfficialIrsFormKey,
  type OfficialIrsTemplates,
} from "./acroform-filler.js";
export { markDraftDocument } from "./filing-pack-render.js";
export { buildFilingTransferSheet, type FilingLine, formatUsd } from "./transfer-sheet.js";

export function packetReadiness(
  input: TaxReturnInputDraft,
  res: TaxCalculationResult,
  filled: Pick<FilledIrsFormsResult, "attachedForms" | "manualSteps"> & {
    fieldCounts?: FilledIrsFormsResult["fieldCounts"];
    reasons?: readonly FilingReadinessReason[];
    stateExports?: readonly StatePdfExportSummary[];
  },
): FilingReadiness {
  const attachedForms: readonly string[] = (filled.fieldCounts?.f1040 ?? 0) > 0 ? [...filled.attachedForms, "f1040"] : filled.attachedForms;
  return filingReadiness(input, res, [...(filled.reasons ?? [])], {
    attachedForms: attachedIrsFormSet(attachedForms),
    manualSteps: [...filled.manualSteps, ...stateExportManualSteps(filled.stateExports)],
  });
}

export interface FilingPacketOptions {
  input?: TaxReturnInputDraft;
  missingSchedule8812?: boolean;
  officialTemplates?: OfficialIrsTemplates;
  supportingTemplates?: SupportingTemplates;
  supportingTemplateFailures?: readonly SupportingTemplateLoadFailure[];
  stateTemplates?: OfficialStateTemplates;
  loadSupportingTemplate?: (key: SupportingIrsFormKey) => Promise<Uint8Array | undefined>;
  loadStateTemplate?: (key: OfficialStateTemplateKey) => Promise<Uint8Array | undefined>;
  flatten?: boolean;
  includeTransferSheet?: boolean;
  includeStates?: boolean;
  strict?: boolean;
  identityPrefilled?: boolean;
}

export interface ValidatedFilingPacket {
  pdf: Uint8Array;
  readiness: FilingReadiness;
  missingTemplates: OfficialIrsFormKey[];
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  fieldCounts: FilledIrsFormsResult["fieldCounts"];
  stateExports: StatePdfExportSummary[];
  attachedForms: SupportingIrsFormKey[];
  manualSteps: FamilyFilingItem[];
  form8949PageIndices?: number[];
}

export async function generateValidatedFilingPacket(
  res: TaxCalculationResult,
  options?: FilingPacketOptions,
): Promise<ValidatedFilingPacket> {
  const missingSchedule8812 =
    options?.missingSchedule8812 ||
    !!(res.federal.dependentCredits.schedule8812 && options?.officialTemplates && !options.officialTemplates.f1040s8);
  const readiness = filingReadiness(options?.input, res, missingSchedule8812 ? [SCHEDULE_8812_TEMPLATE_MISSING] : []);
  if (options?.strict && options.includeTransferSheet !== false) {
    reconcileTransferSheet(res, buildFilingTransferSheet(res));
  }
  if (!options?.officialTemplates || !options.input || missingSchedule8812) {
    const pdf = await buildTransferSheetDocument(res, readiness, options?.includeStates !== false);
    await markDraftDocument(pdf, readiness);
    return {
      pdf: await pdf.save(UNYIELDING_PDF_SAVE),
      readiness,
      missingTemplates: missingSchedule8812 ? ["f1040s8"] : [],
      warnings: missingSchedule8812 ? [SCHEDULE_8812_TEMPLATE_MISSING.message] : [],
      diagnostics: [],
      fieldCounts: {},
      stateExports: [],
      attachedForms: [],
      manualSteps: readiness.manualSteps,
    };
  }

  const [supportingLoad, loadedStates] = await Promise.all([
    options.supportingTemplates
      ? Promise.resolve({ templates: options.supportingTemplates, failures: options.supportingTemplateFailures ?? [] })
      : options.loadSupportingTemplate
        ? loadSupportingTemplates(options.input, res, options.loadSupportingTemplate)
        : Promise.resolve({ templates: {}, failures: [] }),
    options.stateTemplates ??
      (options.loadStateTemplate ? loadStateTemplatesForReturn(options.input, res, options.loadStateTemplate) : Promise.resolve({})),
  ]);
  const stateTemplates = { ...loadedStates, ...(options.officialTemplates.stateTemplates ?? {}) };
  const templates: OfficialIrsTemplates = {
    ...supportingLoad.templates,
    ...options.officialTemplates,
    ...(Object.keys(stateTemplates).length > 0 ? { stateTemplates } : {}),
  };
  const plan = templates.f1040
    ? planSupportingForms(options.input, res, templates, supportingLoad.failures)
    : { attach: [], attached: new Set<SupportingIrsFormKey>(), manualSteps: [], reasons: [] };
  const assembled = await assembleOfficialIrsDocument(options.input, res, templates, {
    flatten: options.flatten,
    strict: options.strict,
    plan,
    includeForms: false,
    includeStates: options.includeStates,
    identityPrefilled: options.identityPrefilled,
  });
  const finalReadiness = packetReadiness(options.input, res, {
    attachedForms: assembled.attachedForms,
    fieldCounts: assembled.fieldCounts,
    manualSteps: assembled.manualSteps,
    reasons: plan.reasons,
    stateExports: assembled.stateExports,
  });
  const combined = assembled.merged;
  let form8949PageIndices = assembled.form8949PageIndices ? [...assembled.form8949PageIndices] : undefined;
  const shiftForm8949Pages = (count: number) => {
    if (form8949PageIndices) form8949PageIndices = form8949PageIndices.map((index) => index + count);
  };
  if (options.includeTransferSheet !== false) {
    const transferSheet = await buildTransferSheetDocument(res, finalReadiness, options.includeStates !== false);
    const transferPages = await combined.copyPages(transferSheet, transferSheet.getPageIndices());
    for (const [index, page] of transferPages.entries()) combined.insertPage(index, page);
    shiftForm8949Pages(transferPages.length);
  }
  assertMergedPageLimit(combined.getPageCount());
  const pagesBeforeMark = combined.getPageCount();
  await markDraftDocument(combined, finalReadiness, options.includeTransferSheet === false ? finalReadiness.manualSteps : []);
  shiftForm8949Pages(combined.getPageCount() - pagesBeforeMark);
  return {
    pdf: await combined.save(UNYIELDING_PDF_SAVE),
    readiness: finalReadiness,
    missingTemplates: assembled.missingTemplates,
    warnings: assembled.warnings,
    diagnostics: assembled.diagnostics,
    fieldCounts: assembled.fieldCounts,
    stateExports: assembled.stateExports ?? [],
    attachedForms: assembled.attachedForms,
    manualSteps: assembled.manualSteps,
    ...(form8949PageIndices ? { form8949PageIndices } : {}),
  };
}

export async function generateForm8949Pdf(
  input: TaxReturnInputDraft,
  res: TaxCalculationResult,
  template: Uint8Array,
  options: FillOfficialIrsOptions & { readiness?: Pick<FilingReadiness, "status" | "reasons"> } = {},
): Promise<Uint8Array> {
  const assembled = await assembleForm8949Document(input, res, template, { flatten: options.flatten, strict: options.strict });
  const readiness = options.readiness ?? evaluateExportReadiness(input, res).readiness;
  await markDraftDocument(assembled.doc, readiness);
  return assembled.doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
}
