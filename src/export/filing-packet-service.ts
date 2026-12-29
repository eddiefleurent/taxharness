import type { TaxReturnInput } from "../tax/core/schemas.js";
import { calculateReturn } from "../tax/engine.js";
import type { FilingReadiness, FilingReadinessReason } from "../tax/index.js";
import { ExportValidationError, Form8949SheetLimitError, MAX_FORM_8949_PDF_SHEETS, type OfficialIrsFormKey } from "./acroform-filler.js";
import { CORE_IRS_FORM_KEYS, type OfficialStateTemplateKey } from "./acroform-manifest.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { EXPORT_BLOCKED_ERROR } from "./export-gate.js";
import { evaluateExportReadiness } from "./export-readiness.js";
import { shouldAttachScheduleB } from "./federal/f1040sb-fields.js";
import { countForm8949Sheets } from "./federal/f8949-fields.js";
import { loadSupportingTemplates } from "./federal/supporting-forms.js";
import { generateValidatedFilingPacket } from "./filing-pack.js";
import { PdfPacketLimitError } from "./pdf/pdf-packet-limits.js";
import { ExportReconciliationError } from "./reconcile/runtime-reconcile.js";
import { loadStateTemplatesForReturn, stateExportFallbackCodes } from "./states/state-acroform-registry.js";

export interface FilingPacketTemplateLoaders {
  loadIrsTemplate: (key: OfficialIrsFormKey, taxYear: number) => Promise<Uint8Array | undefined>;
  loadSupportingTemplate?: (key: OfficialIrsFormKey, taxYear: number) => Promise<Uint8Array | undefined>;
  loadStateTemplate: (key: OfficialStateTemplateKey, taxYear: number) => Promise<Uint8Array | undefined>;
}

export interface RenderFullFilingPacketOptions {
  mode?: "transfer-sheet" | undefined;
  additionalReasons?: readonly FilingReadinessReason[] | undefined;
  manualSteps?: readonly FilingReadinessReason[] | undefined;
}

export type RenderFullFilingPacketError =
  | { ok: false; code: typeof EXPORT_BLOCKED_ERROR; status: 422; readiness: FilingReadiness; message: string }
  | { ok: false; code: "too_many_form_8949_sheets"; status: 413; sheetCount: number; maxSheets: number; message: string }
  | { ok: false; code: "schedule_8812_template_missing"; status: 503; message: string }
  | { ok: false; code: "irs_template_unavailable"; status: 503; missingTemplates: OfficialIrsFormKey[]; message: string }
  | { ok: false; code: "export_validation_failed"; status: 422; detailCode: string; details: unknown; message: string }
  | { ok: false; code: "export_reconciliation_failed"; status: 422; detailCode: string; details: unknown; message: string }
  | { ok: false; code: "pdf_packet_limit"; status: 413; payload: Record<string, unknown>; message: string };

export type RenderFullFilingPacketResult =
  | { ok: true; pdf: Uint8Array; readiness: FilingReadiness; stateFallbacks: string[]; transferSheetOnly: boolean; warnings: string[] }
  | RenderFullFilingPacketError;

export async function renderFullFilingPacketPdf(
  input: TaxReturnInput,
  loaders: FilingPacketTemplateLoaders,
  options: RenderFullFilingPacketOptions = {},
): Promise<RenderFullFilingPacketResult> {
  const supportedYear = hasOfficialAcroFormTemplates(input.taxYear);
  const transferSheetOnly = options.mode === "transfer-sheet" || !supportedYear;
  const result = calculateReturn(input);
  const sheetCount = countForm8949Sheets(input, result);
  const tooMany8949 = (actualCount = sheetCount): RenderFullFilingPacketError => ({
    ok: false,
    code: "too_many_form_8949_sheets",
    status: 413,
    sheetCount: actualCount,
    maxSheets: MAX_FORM_8949_PDF_SHEETS,
    message: `Form 8949 requires ${actualCount} PDF sheets (limit ${MAX_FORM_8949_PDF_SHEETS}). Export TXF or the transfer sheet instead.`,
  });

  const gate = evaluateExportReadiness(input, result, {
    mode: transferSheetOnly ? "transfer-sheet" : "official",
    additionalReasons: options.additionalReasons,
    manualSteps: options.manualSteps,
    parsedInput: input,
  });
  if (!gate.ok && transferSheetOnly) {
    return {
      ok: false,
      code: EXPORT_BLOCKED_ERROR,
      status: 422,
      readiness: gate.readiness,
      message: result.invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
    };
  }

  try {
    if (transferSheetOnly) {
      const packet = await generateValidatedFilingPacket(result, { input, strict: true });
      if (packet.readiness.status !== "ready" || packet.pdf.byteLength === 0) {
        return {
          ok: false,
          code: EXPORT_BLOCKED_ERROR,
          status: 422,
          readiness: packet.readiness,
          message: "Export blocked: return is not filing-ready.",
        };
      }
      return {
        ok: true,
        pdf: packet.pdf,
        readiness: packet.readiness,
        stateFallbacks: stateExportFallbackCodes(packet.stateExports),
        transferSheetOnly: true,
        warnings: packet.warnings,
      };
    }

    if (!gate.ok && sheetCount <= MAX_FORM_8949_PDF_SHEETS) {
      return {
        ok: false,
        code: EXPORT_BLOCKED_ERROR,
        status: 422,
        readiness: gate.readiness,
        message:
          result.invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
      };
    }

    const loadIrs = (key: OfficialIrsFormKey) => loaders.loadIrsTemplate(key, input.taxYear);
    const loadSupporting = loaders.loadSupportingTemplate
      ? (key: OfficialIrsFormKey) => loaders.loadSupportingTemplate?.(key, input.taxYear) ?? Promise.resolve(undefined)
      : loadIrs;
    const needsScheduleB = shouldAttachScheduleB(input, result);
    const needsSchedule8812 = Boolean(result.federal.dependentCredits.schedule8812);
    const loadCore = gate.ok ? loadIrs : (key: OfficialIrsFormKey) => loadIrs(key).catch(() => undefined);
    const required = CORE_IRS_FORM_KEYS.filter((key) => (key !== "f1040sb" || needsScheduleB) && (key !== "f1040s8" || needsSchedule8812));
    const officialTemplates = Object.fromEntries(await Promise.all(required.map(async (key) => [key, await loadCore(key)] as const)));
    const missingCore = required.filter((key) => !officialTemplates[key]);
    if (missingCore.length === 0 && sheetCount > MAX_FORM_8949_PDF_SHEETS) return tooMany8949();
    if (!gate.ok) {
      return {
        ok: false,
        code: EXPORT_BLOCKED_ERROR,
        status: 422,
        readiness: gate.readiness,
        message:
          result.invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
      };
    }
    if (missingCore.length === 1 && missingCore[0] === "f1040s8") {
      return {
        ok: false,
        code: "schedule_8812_template_missing",
        status: 503,
        message: `Official IRS Schedule 8812 template not found for ${input.taxYear}.`,
      };
    }
    if (missingCore.length > 0) {
      return {
        ok: false,
        code: "irs_template_unavailable",
        status: 503,
        missingTemplates: missingCore,
        message: `Official IRS templates not found locally for ${input.taxYear}. Run make fetch-forms.`,
      };
    }

    const supportingLoad = await loadSupportingTemplates(input, result, loadSupporting);
    const stateTemplates = await loadStateTemplatesForReturn(input, result, (key) => loaders.loadStateTemplate(key, input.taxYear));
    const packet = await generateValidatedFilingPacket(result, {
      input,
      officialTemplates,
      supportingTemplates: supportingLoad.templates,
      supportingTemplateFailures: supportingLoad.failures,
      stateTemplates,
      strict: true,
    });
    if (packet.readiness.status !== "ready" || packet.pdf.byteLength === 0) {
      return {
        ok: false,
        code: EXPORT_BLOCKED_ERROR,
        status: 422,
        readiness: packet.readiness,
        message: "Export blocked: generated filing packet fell back to draft and is not filing-ready.",
      };
    }
    return {
      ok: true,
      pdf: packet.pdf,
      readiness: packet.readiness,
      stateFallbacks: stateExportFallbackCodes(packet.stateExports),
      transferSheetOnly: false,
      warnings: packet.warnings,
    };
  } catch (error) {
    if (error instanceof Form8949SheetLimitError) return tooMany8949(error.sheetCount);
    if (error instanceof PdfPacketLimitError) {
      const payload = error.toPayload();
      return { ok: false, code: "pdf_packet_limit", status: 413, payload, message: String(payload.error) };
    }
    if (error instanceof ExportValidationError) {
      return {
        ok: false,
        code: "export_validation_failed",
        status: 422,
        detailCode: error.code,
        details: error.diagnostics,
        message: error.message,
      };
    }
    if (error instanceof ExportReconciliationError) {
      return {
        ok: false,
        code: "export_reconciliation_failed",
        status: 422,
        detailCode: error.code,
        details: error.issues,
        message: error.message,
      };
    }
    throw error;
  }
}
