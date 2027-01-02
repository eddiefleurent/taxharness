import type { TaxReturnInput } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import type { FilingReadiness, FilingReadinessReason } from "../tax/index.js";
import type { OfficialIrsFormKey } from "./acroform-attachments.js";
import { CORE_IRS_FORM_KEYS } from "./acroform-manifest.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { shouldAttachScheduleB } from "./federal/f1040sb-fields.js";
import { Form8949SheetLimitError, MAX_FORM_8949_PDF_SHEETS } from "./pdf/form-8949-pdf.js";
import { ExportValidationError } from "./pdf/pdf-field-apply.js";
import { PdfPacketLimitError, type PdfPacketLimitKind } from "./pdf/pdf-packet-limits.js";
import { ExportReconciliationError } from "./reconcile/runtime-reconcile-shared.js";

export type MappedFilingPacketError =
  | {
      kind: "too_many_form_8949_sheets";
      httpStatus: 413;
      code: "too_many_form_8949_sheets";
      sheetCount: number;
      maxSheets: number;
      message: string;
      payload: { error: "too_many_form_8949_sheets"; sheetCount: number; maxSheets: number; message: string };
    }
  | {
      kind: "pdf_packet_limit";
      httpStatus: 413;
      code: "pdf_packet_limit";
      message: string;
      payload: { error: "pdf_packet_limit_exceeded"; kind: PdfPacketLimitKind; count: number; limit: number; message: string };
    }
  | {
      kind: "export_validation_failed";
      httpStatus: 422;
      code: "export_validation_failed";
      detailCode: string;
      details: Array<Record<string, unknown>>;
      message: string;
      payload: { error: "export_validation_failed"; code: string; details: Array<Record<string, unknown>>; message: string };
    }
  | {
      kind: "export_reconciliation_failed";
      httpStatus: 422;
      code: "export_reconciliation_failed";
      detailCode: string;
      details: Array<Record<string, unknown>>;
      message: string;
      payload: { error: "export_reconciliation_failed"; code: string; details: Array<Record<string, unknown>>; message: string };
    };

export function tooManyForm8949SheetsError(
  sheetCount: number,
  maxSheets = MAX_FORM_8949_PDF_SHEETS,
  sanitize: (text: string) => string = (text) => text,
): Extract<MappedFilingPacketError, { kind: "too_many_form_8949_sheets" }> {
  const message = sanitize(`Form 8949 requires ${sheetCount} PDF sheets (limit ${maxSheets}). Export TXF or the transfer sheet instead.`);
  return {
    kind: "too_many_form_8949_sheets",
    httpStatus: 413,
    code: "too_many_form_8949_sheets",
    sheetCount,
    maxSheets,
    message,
    payload: { error: "too_many_form_8949_sheets", sheetCount, maxSheets, message },
  };
}

export function mapFilingPacketError(error: unknown, sanitize: (text: string) => string = (text) => text): MappedFilingPacketError | null {
  if (error instanceof Form8949SheetLimitError) {
    return tooManyForm8949SheetsError(error.sheetCount, error.maxSheets, sanitize);
  }
  if (error instanceof PdfPacketLimitError) {
    const rawPayload = error.toPayload();
    const message = sanitize(rawPayload.message);
    const payload = { ...rawPayload, message };
    return { kind: "pdf_packet_limit", httpStatus: 413, code: "pdf_packet_limit", message: payload.error, payload };
  }
  if (error instanceof ExportValidationError) {
    const details = error.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      formLabel: sanitize(diagnostic.formLabel),
      fieldName: sanitize(diagnostic.fieldName),
      ...(diagnostic.actualType !== undefined ? { actualType: sanitize(diagnostic.actualType) } : {}),
    }));
    const detailCode = sanitize(error.code);
    const message = sanitize(error.message);
    return {
      kind: "export_validation_failed",
      httpStatus: 422,
      code: "export_validation_failed",
      detailCode,
      details,
      message,
      payload: { error: "export_validation_failed", code: detailCode, details, message },
    };
  }
  if (error instanceof ExportReconciliationError) {
    const details = error.issues.map((issue) => ({
      ...issue,
      code: sanitize(issue.code),
      ...(issue.field !== undefined ? { field: sanitize(issue.field) } : {}),
    }));
    const detailCode = sanitize(error.code);
    const message = sanitize(error.message);
    return {
      kind: "export_reconciliation_failed",
      httpStatus: 422,
      code: "export_reconciliation_failed",
      detailCode,
      details,
      message,
      payload: { error: "export_reconciliation_failed", code: detailCode, details, message },
    };
  }
  return null;
}

export function requiredCoreIrsTemplates(input: TaxReturnInput, result: TaxCalculationResult): OfficialIrsFormKey[] {
  if (!hasOfficialAcroFormTemplates(input.taxYear)) return [];
  const needsScheduleB = shouldAttachScheduleB(input, result);
  const needsSchedule8812 = Boolean(result.federal.dependentCredits.schedule8812);
  return CORE_IRS_FORM_KEYS.filter((key) => (key !== "f1040sb" || needsScheduleB) && (key !== "f1040s8" || needsSchedule8812));
}

export function returnStateCodes(input: Pick<TaxReturnInput, "state" | "partYearStates">): string[] {
  const raw =
    input.partYearStates && input.partYearStates.length > 0
      ? input.partYearStates.map((entry) => entry.state)
      : input.state === "none"
        ? []
        : [input.state];
  return [...new Set(raw.filter((code) => /^[A-Z]{2}$/.test(code)))].sort();
}

export function formatFetchFormsCommand(taxYear: number, stateCodes: readonly string[] = []): string {
  const normalized = [...new Set(stateCodes.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)))].sort();
  const stateArg = normalized.length > 0 ? normalized.join(",") : "none";
  return `make fetch-forms YEAR=${taxYear} STATE=${stateArg}`;
}

export function buildMissingTemplatesPayload(
  taxYear: number,
  missingTemplates: readonly OfficialIrsFormKey[],
  stateCodes: readonly string[] = [],
): {
  error: string;
  code: "schedule_8812_template_missing" | "irs_template_unavailable";
  missingTemplates: OfficialIrsFormKey[];
  suggestedCommand: string;
} {
  const onlySchedule8812 = missingTemplates.length === 1 && missingTemplates[0] === "f1040s8";
  const suggestedCommand = formatFetchFormsCommand(taxYear, stateCodes);
  return {
    error: onlySchedule8812
      ? `Official IRS Schedule 8812 template not found for ${taxYear}. Run ${suggestedCommand}.`
      : `Official IRS templates not found locally for ${taxYear}. Run ${suggestedCommand}.`,
    code: onlySchedule8812 ? "schedule_8812_template_missing" : "irs_template_unavailable",
    missingTemplates: [...missingTemplates],
    suggestedCommand,
  };
}

export function buildBlockedReadinessPayload(options: {
  error?: string;
  readiness: Pick<FilingReadiness, "status" | "reasons" | "manualSteps">;
  invariants?: readonly TaxCalculationResult["invariants"][number][];
  transformReasons?: (items: readonly FilingReadinessReason[]) => unknown[];
  transformManualSteps?: (items: readonly FilingReadinessReason[]) => unknown[];
  transformInvariants?: (items: readonly TaxCalculationResult["invariants"][number][]) => unknown[];
}): { error: string; status: FilingReadiness["status"]; reasons: unknown[]; manualSteps: unknown[]; invariants: unknown[] } {
  const rawInvariants = options.invariants ?? [];
  const error =
    options.error ??
    (rawInvariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.");
  return {
    error,
    status: options.readiness.status,
    reasons: options.transformReasons ? options.transformReasons(options.readiness.reasons) : [...options.readiness.reasons],
    manualSteps: options.transformManualSteps
      ? options.transformManualSteps(options.readiness.manualSteps)
      : [...options.readiness.manualSteps],
    invariants: options.transformInvariants ? options.transformInvariants(rawInvariants) : [...rawInvariants],
  };
}
