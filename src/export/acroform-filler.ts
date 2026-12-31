import type { PDFDocument } from "pdf-lib";
import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { type FamilyFilingItem, SCHEDULE_8812_TEMPLATE_MISSING } from "../tax/index.js";
import {
  attachForm,
  attachForm8949,
  attachStatePdfExports,
  attachSupportingForm,
  type OfficialIrsFormKey,
  type OfficialIrsTemplates,
  type PacketBuilder,
} from "./acroform-attachments.js";
import type { OfficialStateTemplateKey } from "./acroform-manifest.js";
import { acroFormYearPipeline } from "./acroform-year-registry.js";
import { capitalFormsNeeded } from "./federal/capital-form-amounts.js";
import { mapScheduleBFields, shouldAttachScheduleB } from "./federal/f1040sb-fields.js";
import { FEDERAL_ATTACHMENT_ORDER } from "./federal/irs-attachment-order.js";
import { countForm8949Sheets, mapSchedule8812Fields, mapScheduleDFields } from "./federal/irs-field-maps.js";
import {
  type CoreAttachedFormKey,
  planSupportingForms,
  type SupportingFormPlan,
  type SupportingIrsFormKey,
  withCoreIdentityForms,
} from "./federal/supporting-forms.js";
import { Form8949SheetLimitError, MAX_FORM_8949_PDF_SHEETS } from "./pdf/form-8949-pdf.js";
import { type PdfFillDiagnostic, UNYIELDING_PDF_SAVE } from "./pdf/pdf-merge.js";
import { createDeterministicPdfDocument, stampDeterministicPdfMetadata } from "./pdf/pdf-metadata.js";
import { assertMergedPageLimit, assertPacketBudget } from "./pdf/pdf-packet-limits.js";
import { type OfficialPdfReconcileInput, reconcileOfficialPdfFields } from "./reconcile/runtime-reconcile.js";
import type { StatePdfExportSummary } from "./states/state-acroform-registry.js";

export {
  type AssembledForm8949Result,
  assembleForm8949Document,
  Form8949SheetLimitError,
  MAX_FORM_8949_PDF_SHEETS,
} from "./pdf/form-8949-pdf.js";
export {
  appendDocumentPages,
  applyFieldValuesToDocument,
  ExportValidationError,
  type PdfFillDiagnostic,
  type PdfFillDiagnosticCode,
} from "./pdf/pdf-merge.js";
export {
  MAX_PDF_PACKET_PAGES,
  MAX_SUPPORTING_FORM_PDF_COPIES,
  PdfPacketLimitError,
  type PdfPacketLimitKind,
} from "./pdf/pdf-packet-limits.js";
export type { OfficialIrsFormKey, OfficialIrsTemplates, StatePdfExportSummary };

export interface FillOfficialIrsOptions {
  flatten?: boolean;
  strict?: boolean;
}

interface AssembleOfficialIrsOptions extends FillOfficialIrsOptions {
  target?: PDFDocument;
  plan?: SupportingFormPlan;
  includeForms?: boolean;
  includeStates?: boolean;
  identityPrefilled?: boolean;
}

interface AssembledIrsFormsResult {
  merged: PDFDocument;
  forms: Partial<Record<OfficialIrsFormKey, Uint8Array>>;
  stateForms?: Partial<Record<OfficialStateTemplateKey, Uint8Array>>;
  stateExports?: StatePdfExportSummary[];
  fieldCounts: Partial<Record<OfficialIrsFormKey, number>>;
  missingTemplates: OfficialIrsFormKey[];
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  attachedForms: SupportingIrsFormKey[];
  manualSteps: FamilyFilingItem[];
  form8949PageIndices?: number[];
}

export type FilledIrsFormsResult = Omit<AssembledIrsFormsResult, "merged"> & { pdf: Uint8Array };

export async function assembleOfficialIrsDocument(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  templates: OfficialIrsTemplates,
  options: AssembleOfficialIrsOptions = {},
): Promise<AssembledIrsFormsResult> {
  const sheetCount = templates.f8949 ? countForm8949Sheets(input, result) : 0;
  if (templates.f8949 && sheetCount > MAX_FORM_8949_PDF_SHEETS) {
    throw new Form8949SheetLimitError(sheetCount, MAX_FORM_8949_PDF_SHEETS);
  }
  const plan =
    options.plan ??
    (templates.f1040
      ? planSupportingForms(input, result, templates)
      : { attach: [], attached: new Set<SupportingIrsFormKey>(), manualSteps: [], reasons: [] });
  assertPacketBudget(plan, templates);
  if (options.target) stampDeterministicPdfMetadata(options.target, input.taxYear);
  const packet: PacketBuilder = {
    merged: options.target ?? (await createDeterministicPdfDocument(input.taxYear)),
    taxYear: input.taxYear,
    flatten: options.flatten ?? false,
    strict: options.strict ?? false,
    includeForms: options.includeForms ?? true,
    forms: {},
    stateForms: {},
    stateExports: [],
    fieldCounts: {},
    missingTemplates: [],
    warnings: [],
    diagnostics: [],
  };
  const readbackCore: OfficialPdfReconcileInput = {};
  const supportingReadbacks: NonNullable<OfficialPdfReconcileInput["supportingForms"]> = {};
  const capital = capitalFormsNeeded(input, result);
  const scheduleB = shouldAttachScheduleB(input, result);
  const coreAttached: CoreAttachedFormKey[] = [
    ...(templates.f1040 && templates.f1040sb && scheduleB ? (["f1040sb"] as const) : []),
    ...(templates.f1040 && templates.f1040sd && capital.scheduleD ? (["f1040sd"] as const) : []),
    ...(templates.f1040 && templates.f8949 && capital.form8949 ? (["f8949"] as const) : []),
    ...(templates.f1040 && templates.f1040s8 && result.federal.dependentCredits.schedule8812 ? (["f1040s8"] as const) : []),
  ];
  const manualSteps = withCoreIdentityForms(plan.manualSteps, coreAttached, options.identityPrefilled === true);

  const noteMissing = (key: OfficialIrsFormKey, message: string): void => {
    packet.missingTemplates.push(key);
    packet.warnings.push(message);
  };
  if (templates.f1040) {
    const map1040 = acroFormYearPipeline(input.taxYear).mapForm1040Fields;
    readbackCore.form1040 = await attachForm(packet, "f1040", "Form 1040", templates.f1040, map1040(input, result, plan.attached));
    packet.warnings.push(...manualSteps.map((step) => step.message));
  } else noteMissing("f1040", "Form 1040 template not provided; skipped.");

  for (const key of FEDERAL_ATTACHMENT_ORDER) {
    if (key === "f1040sb") {
      if (!scheduleB) continue;
      if (templates.f1040sb)
        readbackCore.scheduleB = await attachForm(packet, "f1040sb", "Schedule B", templates.f1040sb, mapScheduleBFields(input, result));
      else noteMissing("f1040sb", "Schedule B template not provided; skipped.");
    } else if (key === "f1040sd") {
      if (!capital.scheduleD) continue;
      if (templates.f1040sd)
        readbackCore.scheduleD = await attachForm(packet, "f1040sd", "Schedule D", templates.f1040sd, mapScheduleDFields(input, result));
      else noteMissing("f1040sd", "Schedule D template not provided; skipped.");
    } else if (key === "f8949") {
      if (!capital.form8949) continue;
      if (templates.f8949) await attachForm8949(packet, input, result, templates.f8949);
      else noteMissing("f8949", "Form 8949 template not provided; skipped.");
    } else if (key === "f1040s8") {
      if (result.federal.dependentCredits.schedule8812 && (templates.f1040s8 || templates.f1040)) {
        if (templates.f1040s8) {
          readbackCore.schedule8812 = await attachForm(
            packet,
            "f1040s8",
            "Schedule 8812",
            templates.f1040s8,
            mapSchedule8812Fields(result.federal),
          );
        } else noteMissing("f1040s8", SCHEDULE_8812_TEMPLATE_MISSING.message);
      }
    } else await attachSupportingForm(packet, plan, templates, key, supportingReadbacks);
  }
  if (options.includeStates !== false) {
    await attachStatePdfExports(packet, input, result, templates.stateTemplates);
  }

  assertMergedPageLimit(packet.merged.getPageCount());
  if (packet.strict) {
    reconcileOfficialPdfFields(input, result, { ...readbackCore, supportingForms: supportingReadbacks });
  }

  return {
    merged: packet.merged,
    forms: packet.forms,
    ...(Object.keys(packet.stateForms).length > 0 ? { stateForms: packet.stateForms } : {}),
    ...(packet.stateExports.length > 0 ? { stateExports: packet.stateExports } : {}),
    fieldCounts: packet.fieldCounts,
    missingTemplates: packet.missingTemplates,
    warnings: packet.warnings,
    diagnostics: packet.diagnostics,
    attachedForms: plan.attach.map((form) => form.key),
    manualSteps,
    ...(packet.form8949PageIndices ? { form8949PageIndices: packet.form8949PageIndices } : {}),
  };
}

export async function fillOfficialIrsForms(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  templates: OfficialIrsTemplates,
  options: FillOfficialIrsOptions = {},
): Promise<FilledIrsFormsResult> {
  const { merged, ...rest } = await assembleOfficialIrsDocument(input, result, templates, { ...options, includeForms: true });
  return { ...rest, pdf: await merged.save(UNYIELDING_PDF_SAVE) };
}
