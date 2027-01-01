import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import type { FilingReadiness, FilingReadinessReason } from "../tax/index.js";
import {
  ExportValidationError,
  Form8949SheetLimitError,
  MAX_FORM_8949_PDF_SHEETS,
  type OfficialIrsFormKey,
  type PdfFillDiagnostic,
} from "./acroform-filler.js";
import { CORE_IRS_FORM_KEYS } from "./acroform-manifest.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { shouldAttachScheduleB } from "./federal/f1040sb-fields.js";
import { PdfPacketLimitError } from "./pdf/pdf-packet-limits.js";
import { ExportReconciliationError, type ExportReconciliationIssue } from "./reconcile/runtime-reconcile-shared.js";

type PdfPacketLimitPayload = ReturnType<PdfPacketLimitError["toPayload"]>;

export type MappedFilingPacketError =
  | { ok: false; code: "too_many_form_8949_sheets"; status: 413; sheetCount: number; maxSheets: number; message: string }
  | { ok: false; code: "pdf_packet_limit"; status: 413; payload: PdfPacketLimitPayload; message: string }
  | { ok: false; code: "export_validation_failed"; status: 422; detailCode: string; details: PdfFillDiagnostic[]; message: string }
  | {
      ok: false;
      code: "export_reconciliation_failed";
      status: 422;
      detailCode: string;
      details: ExportReconciliationIssue[];
      message: string;
    };

export interface BlockedReadinessDiagnostic {
  code: string;
  message: string;
  confirmable?: boolean;
  confirmLabel?: string;
}

interface BlockedReadinessPayloadOptions<TReason = FilingReadinessReason, TInvariant = BlockedReadinessDiagnostic> {
  error?: string;
  invariants?: readonly BlockedReadinessDiagnostic[];
  transformReasons?: (items: readonly FilingReadinessReason[]) => TReason[];
  transformManualSteps?: (items: readonly FilingReadinessReason[]) => TReason[];
  transformInvariants?: (items: readonly BlockedReadinessDiagnostic[]) => TInvariant[];
}

interface BlockedReadinessPayload<TReason = FilingReadinessReason, TInvariant = BlockedReadinessDiagnostic> {
  error: string;
  status: FilingReadiness["status"];
  reasons: TReason[];
  manualSteps: TReason[];
  invariants: TInvariant[];
}

export function tooManyForm8949SheetsError(
  sheetCount: number,
  maxSheets = MAX_FORM_8949_PDF_SHEETS,
): Extract<MappedFilingPacketError, { code: "too_many_form_8949_sheets" }> {
  return {
    ok: false,
    code: "too_many_form_8949_sheets",
    status: 413,
    sheetCount,
    maxSheets,
    message: `Form 8949 requires ${sheetCount} PDF sheets (limit ${maxSheets}). Export TXF or the transfer sheet instead.`,
  };
}

export function sanitizeValidationDiagnostics(
  diagnostics: readonly PdfFillDiagnostic[],
  sanitize: (text: string) => string,
): PdfFillDiagnostic[] {
  return diagnostics.map((diagnostic) => ({
    ...diagnostic,
    formLabel: sanitize(diagnostic.formLabel),
    fieldName: sanitize(diagnostic.fieldName),
    ...(diagnostic.actualType !== undefined ? { actualType: sanitize(diagnostic.actualType) } : {}),
  }));
}

export function sanitizeReconciliationIssues(
  issues: readonly ExportReconciliationIssue[],
  sanitize: (text: string) => string,
): ExportReconciliationIssue[] {
  return issues.map((issue) => ({
    ...issue,
    code: sanitize(issue.code),
    ...(issue.field !== undefined ? { field: sanitize(issue.field) } : {}),
  }));
}

export function mapFilingPacketError(error: unknown, sanitize: (text: string) => string = (text) => text): MappedFilingPacketError | null {
  if (error instanceof Form8949SheetLimitError) {
    return tooManyForm8949SheetsError(error.sheetCount, error.maxSheets);
  }
  if (error instanceof PdfPacketLimitError) {
    const payload = error.toPayload();
    const message = sanitize(payload.message);
    return { ok: false, code: "pdf_packet_limit", status: 413, payload: { ...payload, message }, message };
  }
  if (error instanceof ExportValidationError) {
    return {
      ok: false,
      code: "export_validation_failed",
      status: 422,
      detailCode: sanitize(error.code),
      details: sanitizeValidationDiagnostics(error.diagnostics, sanitize),
      message: sanitize(error.message),
    };
  }
  if (error instanceof ExportReconciliationError) {
    return {
      ok: false,
      code: "export_reconciliation_failed",
      status: 422,
      detailCode: sanitize(error.code),
      details: sanitizeReconciliationIssues(error.issues, sanitize),
      message: sanitize(error.message),
    };
  }
  return null;
}

export function filingPacketErrorPayload(error: MappedFilingPacketError): Record<string, unknown> {
  switch (error.code) {
    case "too_many_form_8949_sheets":
      return { error: error.code, sheetCount: error.sheetCount, maxSheets: error.maxSheets, message: error.message };
    case "pdf_packet_limit":
      return { ...error.payload };
    case "export_validation_failed":
    case "export_reconciliation_failed":
      return { error: error.code, code: error.detailCode, details: error.details, message: error.message };
  }
}

export function requiredCoreIrsTemplates(input: TaxReturnInputDraft, result: TaxCalculationResult): OfficialIrsFormKey[] {
  if (!hasOfficialAcroFormTemplates(input.taxYear)) return [];
  const needsScheduleB = shouldAttachScheduleB(input, result);
  const needsSchedule8812 = Boolean(result.federal.dependentCredits.schedule8812);
  return CORE_IRS_FORM_KEYS.filter((key) => (key !== "f1040sb" || needsScheduleB) && (key !== "f1040s8" || needsSchedule8812));
}

export function buildBlockedReadinessPayload<TReason, TInvariant>(
  readiness: FilingReadiness,
  options: {
    error?: string;
    invariants?: readonly BlockedReadinessDiagnostic[];
    transformReasons: (items: readonly FilingReadinessReason[]) => TReason[];
    transformManualSteps: (items: readonly FilingReadinessReason[]) => TReason[];
    transformInvariants: (items: readonly BlockedReadinessDiagnostic[]) => TInvariant[];
  },
): BlockedReadinessPayload<TReason, TInvariant>;
export function buildBlockedReadinessPayload(
  readiness: FilingReadiness,
  options?: { error?: string; invariants?: readonly BlockedReadinessDiagnostic[] },
): BlockedReadinessPayload<FilingReadinessReason, BlockedReadinessDiagnostic>;
export function buildBlockedReadinessPayload<TReason = FilingReadinessReason, TInvariant = BlockedReadinessDiagnostic>(
  readiness: FilingReadiness,
  options: BlockedReadinessPayloadOptions<TReason, TInvariant> = {},
): BlockedReadinessPayload<TReason | FilingReadinessReason, TInvariant | BlockedReadinessDiagnostic> {
  const rawInvariants = options.invariants ?? [];
  const defaultError =
    rawInvariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.";
  const reasons = options.transformReasons ? options.transformReasons(readiness.reasons) : [...readiness.reasons];
  const manualSteps = options.transformManualSteps ? options.transformManualSteps(readiness.manualSteps) : [...readiness.manualSteps];
  const invariants = options.transformInvariants ? options.transformInvariants(rawInvariants) : [...rawInvariants];
  return { error: options.error ?? defaultError, status: readiness.status, reasons, manualSteps, invariants };
}
