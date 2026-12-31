import type { PDFDocument } from "pdf-lib";
import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import type { OfficialStateTemplateKey } from "./acroform-manifest.js";
import type { FormFieldValues } from "./federal/irs-field-maps.js";
import {
  type SupportingFormPlan,
  type SupportingIrsFormKey,
  type SupportingTemplates,
  supportingTemplateKey,
} from "./federal/supporting-forms.js";
import { appendContinuationPages } from "./pdf/continuation-statement.js";
import { buildForm8949 } from "./pdf/form-8949-pdf.js";
import {
  appendDocumentPages,
  ExportValidationError,
  fillTemplateDocument,
  type PdfFillDiagnostic,
  prepareTemplateDocument,
  UNYIELDING_PDF_SAVE,
} from "./pdf/pdf-merge.js";
import { createDeterministicPdfDocument } from "./pdf/pdf-metadata.js";
import { assertMergedPageLimit, MAX_PDF_PACKET_PAGES } from "./pdf/pdf-packet-limits.js";
import type { OfficialPdfReconcileInput } from "./reconcile/runtime-reconcile.js";
import {
  appendStateWorksheetPages,
  buildStateFallbackNotice,
  fillStatePlanSpecs,
  type OfficialStateTemplates,
  planStatePdfExports,
  type StatePdfExportSummary,
  StateSharedFieldUnsafeError,
} from "./states/state-acroform-registry.js";

export type OfficialIrsFormKey =
  "f1040" | "f1040sb" | "f1040sd" | "f8949" | "f1040s8" | "f1040v" | "f4868" | "f1040es" | "f1040x" | SupportingIrsFormKey;

export interface OfficialIrsTemplates extends SupportingTemplates, Partial<Record<OfficialIrsFormKey, Uint8Array>> {
  stateTemplates?: OfficialStateTemplates;
}

export interface PacketBuilder {
  merged: PDFDocument;
  taxYear: number;
  flatten: boolean;
  strict: boolean;
  includeForms: boolean;
  forms: Partial<Record<OfficialIrsFormKey, Uint8Array>>;
  stateForms: Partial<Record<OfficialStateTemplateKey, Uint8Array>>;
  stateExports: StatePdfExportSummary[];
  fieldCounts: Partial<Record<OfficialIrsFormKey, number>>;
  missingTemplates: OfficialIrsFormKey[];
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  form8949PageIndices?: number[];
}

export async function attachForm(
  packet: PacketBuilder,
  key: OfficialIrsFormKey,
  label: string,
  template: Uint8Array,
  values: FormFieldValues,
): Promise<FormFieldValues> {
  const filled = await fillTemplateDocument(template, label, values, packet.flatten, packet.strict, undefined, packet.taxYear);
  packet.warnings.push(...filled.warnings);
  packet.diagnostics.push(...filled.diagnostics);
  const pagesBeforeContinuations = packet.merged.getPageCount() + filled.doc.getPageCount();
  assertMergedPageLimit(pagesBeforeContinuations);
  await appendContinuationPages([filled.doc], values.continuations, {
    existingPages: pagesBeforeContinuations,
    maxPages: MAX_PDF_PACKET_PAGES,
  });
  if (packet.includeForms) packet.forms[key] = await filled.doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
  packet.fieldCounts[key] = filled.appliedCount;
  await appendDocumentPages(packet.merged, filled.doc, filled.doc.getPageIndices(), { flatten: packet.flatten, fieldPrefix: key });
  assertMergedPageLimit(packet.merged.getPageCount());
  return values.continuations?.length ? { ...filled.readback, continuations: values.continuations } : filled.readback;
}

export async function attachSupportingForm(
  packet: PacketBuilder,
  plan: SupportingFormPlan,
  templates: OfficialIrsTemplates,
  key: SupportingIrsFormKey,
  supportingReadbacks: NonNullable<OfficialPdfReconcileInput["supportingForms"]>,
): Promise<void> {
  const entry = plan.attach.find((form) => form.key === key);
  const template = templates[key] ?? templates[supportingTemplateKey(key)];
  if (!entry || !template) return;
  const extra = entry.values.extraCopies;
  if (!extra || extra.length === 0) {
    const readback = await attachForm(packet, key, entry.label, template, entry.values);
    supportingReadbacks[key] = [readback];
    return;
  }
  const session = await prepareTemplateDocument(template, undefined, packet.taxYear);
  const combined = packet.includeForms ? await createDeterministicPdfDocument(packet.taxYear) : undefined;
  const loopTarget = combined ?? packet.merged;
  let totalCount = 0;
  const copyReadbacks: FormFieldValues[] = [];
  const copies = [
    { prefix: key, label: entry.label, values: entry.values, pageIndices: undefined },
    ...extra.map((copy) => ({ prefix: `${key}_${copy.suffix}`, label: copy.label, values: copy.values, pageIndices: copy.pageIndices })),
  ];
  const allPageIndices = session.getPageIndices();
  for (const copy of copies) {
    const pages = copy.pageIndices ? copy.pageIndices.filter((i) => i >= 0 && i < allPageIndices.length) : allPageIndices;
    const filled = session.fillSheet(copy.label, copy.values, { strict: packet.strict, pageIndices: pages });
    packet.warnings.push(...filled.warnings);
    packet.diagnostics.push(...filled.diagnostics);
    totalCount += filled.appliedCount;
    copyReadbacks.push(
      copy.values.continuations?.length ? { ...filled.readback, continuations: copy.values.continuations } : filled.readback,
    );
    await session.appendCurrentSheetTo(loopTarget, pages, {
      flatten: packet.flatten,
      fieldPrefix: copy.prefix,
      appearanceUpdateFailed: filled.appearanceUpdateFailed,
      touchedFields: filled.touchedFields,
    });
    const pageTotal = () => packet.merged.getPageCount() + (combined?.getPageCount() ?? 0);
    assertMergedPageLimit(pageTotal());
    await appendContinuationPages([loopTarget], copy.values.continuations, { existingPages: pageTotal(), maxPages: MAX_PDF_PACKET_PAGES });
    assertMergedPageLimit(pageTotal());
  }
  if (combined) {
    packet.forms[key] = await combined.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
    await appendDocumentPages(packet.merged, combined, combined.getPageIndices(), { flatten: packet.flatten });
    assertMergedPageLimit(packet.merged.getPageCount());
  }
  packet.fieldCounts[key] = totalCount;
  supportingReadbacks[key] = copyReadbacks;
}

export async function attachForm8949(
  packet: PacketBuilder,
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  template: Uint8Array,
): Promise<void> {
  const built = await buildForm8949(input, result, template, {
    flatten: packet.flatten,
    strict: packet.strict,
    merged: packet.merged,
    includeForms: packet.includeForms,
  });
  packet.warnings.push(...built.warnings);
  packet.diagnostics.push(...built.diagnostics);
  if (built.savedBytes) packet.forms.f8949 = built.savedBytes;
  if (built.mergedPageIndices) packet.form8949PageIndices = built.mergedPageIndices;
  packet.fieldCounts.f8949 = built.fieldCount;
}

export async function attachStatePdfExports(
  packet: PacketBuilder,
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  stateTemplates?: OfficialStateTemplates,
): Promise<void> {
  const statePlans = planStatePdfExports(input, result);
  if (statePlans.length === 0) return;

  for (const statePlan of statePlans) {
    const hasOfficialSpecs = statePlan.tier === "official" && statePlan.specs.length > 0;
    const requiredSpecs = statePlan.specs.filter((spec) => !spec.optionalSchedule);
    const allTemplatesAvailable = hasOfficialSpecs && requiredSpecs.every((spec) => Boolean(stateTemplates?.[spec.key]));

    let unmappedFields: string[] = [];
    let runtimeFallback: { reason: string; code: StatePdfExportSummary["fallbackCode"] } | undefined;
    if (allTemplatesAvailable && stateTemplates) {
      try {
        const { entries, unmappedFields: missing } = await fillStatePlanSpecs(statePlan, input, result, stateTemplates, packet);
        unmappedFields = missing;
        for (const entry of entries) {
          packet.warnings.push(...entry.warnings);
          packet.diagnostics.push(...entry.diagnostics);
        }
        if (unmappedFields.length === 0) {
          for (const entry of entries) {
            if (entry.savedBytes) packet.stateForms[entry.key] = entry.savedBytes;
            await appendDocumentPages(packet.merged, entry.doc, entry.doc.getPageIndices(), {
              flatten: packet.flatten,
              fieldPrefix: entry.key,
            });
          }
          packet.stateExports.push({
            code: statePlan.code,
            tier: "official",
            formName: statePlan.formName,
            templateKeys: entries.map((entry) => entry.key),
          });
          continue;
        }
      } catch (error) {
        if (error instanceof StateSharedFieldUnsafeError) {
          runtimeFallback = { reason: error.message, code: error.code };
        } else if (error instanceof ExportValidationError) {
          packet.diagnostics.push(...error.diagnostics);
          unmappedFields = error.diagnostics.map((d) =>
            d.code === "missing_field"
              ? `${d.formLabel}: missing AcroForm ${d.expectedType === "PDFCheckBox" ? "checkbox" : "text"} field "${d.fieldName}".`
              : `${d.formLabel}: AcroForm validation failed (${d.code}) for field "${d.fieldName}".`,
          );
          if (unmappedFields.length === 0) unmappedFields = [`${statePlan.formName}: ${error.message}`];
          packet.warnings.push(...unmappedFields);
        } else throw error;
      }
    }

    const fallbackReason = runtimeFallback?.reason ?? statePlan.acroformUnavailableReason;
    const fallbackCode = runtimeFallback?.code ?? statePlan.acroformUnavailableCode;
    const fallbackNotice = runtimeFallback?.reason ?? buildStateFallbackNotice(statePlan, hasOfficialSpecs, unmappedFields);
    if (fallbackNotice) packet.warnings.push(fallbackNotice);
    await appendStateWorksheetPages(packet.merged, result, statePlan, fallbackNotice, input);
    packet.stateExports.push({
      code: statePlan.code,
      tier: "worksheet",
      formName: statePlan.formName,
      templateKeys: [],
      ...(hasOfficialSpecs || fallbackReason ? { fallback: true } : {}),
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(fallbackCode ? { fallbackCode } : {}),
      ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
    });
  }
}
