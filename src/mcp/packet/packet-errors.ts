import {
  type BlockedReadinessDiagnostic,
  buildBlockedReadinessPayload,
  EXPORT_BLOCKED_ERROR,
  filingPacketErrorPayload,
  mapFilingPacketError,
  type RenderFullFilingPacketError,
  sanitizeReconciliationIssues,
  sanitizeValidationDiagnostics,
} from "../../export/index.js";
import type { FilingReadiness } from "../../tax/index.js";
import { attachBlockerFieldPaths } from "../core/input-diagnostics.js";
import { sanitizeDiagnostics } from "../core/sanitize.js";
import { sanitizePacketError } from "../io/local-fs.js";
import { isTemplateFailureError, LocalTemplateError, templateErrorMessage } from "./template-error.js";

export type LocalFilingPacketErrorResult = { ok: false; error: string; details?: Record<string, unknown> };

export function buildMcpBlockedPayload(
  readiness: FilingReadiness,
  invariants: readonly BlockedReadinessDiagnostic[],
  sanitize: (text: string) => string,
  error?: string,
) {
  return buildBlockedReadinessPayload(readiness, {
    ...(error !== undefined ? { error } : {}),
    invariants,
    transformReasons: (items) => attachBlockerFieldPaths(sanitizeDiagnostics(items, sanitize)),
    transformManualSteps: (items) => attachBlockerFieldPaths(sanitizeDiagnostics(items, sanitize)),
    transformInvariants: (items) => sanitizeDiagnostics(items, sanitize),
  });
}

export function formatRenderFullPacketError(
  rendered: RenderFullFilingPacketError,
  invariants: readonly BlockedReadinessDiagnostic[],
  sanitize: (text: string) => string,
): LocalFilingPacketErrorResult {
  switch (rendered.code) {
    case EXPORT_BLOCKED_ERROR: {
      const { error, ...details } = buildMcpBlockedPayload(rendered.readiness, invariants, sanitize, rendered.message);
      return { ok: false, error, details };
    }
    case "too_many_form_8949_sheets":
      return {
        ok: false,
        error: rendered.code,
        details: { sheetCount: rendered.sheetCount, maxSheets: rendered.maxSheets, message: rendered.message },
      };
    case "pdf_packet_limit": {
      const { error, ...rest } = rendered.payload;
      return { ok: false, error, details: { ...rest, message: sanitize(rendered.payload.message) } };
    }
    case "schedule_8812_template_missing":
      return { ok: false, error: rendered.message, details: { code: rendered.code } };
    case "irs_template_unavailable":
      return { ok: false, error: rendered.message, details: { code: rendered.code, missingTemplates: rendered.missingTemplates } };
    case "export_validation_failed":
      return {
        ok: false,
        error: rendered.code,
        details: {
          code: sanitize(rendered.detailCode),
          details: sanitizeValidationDiagnostics(rendered.details, sanitize),
          message: sanitize(rendered.message),
        },
      };
    case "export_reconciliation_failed":
      return {
        ok: false,
        error: rendered.code,
        details: {
          code: sanitize(rendered.detailCode),
          details: sanitizeReconciliationIssues(rendered.details, sanitize),
          message: sanitize(rendered.message),
        },
      };
  }
}

export function formatCaughtFilingPacketError(err: unknown, sanitize: (text: string) => string): Record<string, unknown> {
  const mapped = mapFilingPacketError(err, sanitize);
  if (mapped) return filingPacketErrorPayload(mapped);
  if (err instanceof LocalTemplateError) return { error: err.message };
  if (isTemplateFailureError(err)) {
    return { error: templateErrorMessage("Official IRS PDF template is missing or corrupt locally.") };
  }
  return { error: sanitizePacketError(err) };
}
