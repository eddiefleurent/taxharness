import {
  buildBlockedReadinessPayload,
  EXPORT_BLOCKED_ERROR,
  mapFilingPacketError,
  type OfficialIrsFormKey,
  type RenderFullFilingPacketError,
} from "../../export/index.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { FilingReadiness } from "../../tax/index.js";
import { attachBlockerFieldPaths } from "../core/input-diagnostics.js";
import { collectCallerLabels, createDiagnosticSanitizer, sanitizeDiagnostics } from "../core/sanitize.js";
import { sanitizePacketError } from "../io/local-fs.js";
import { isTemplateFailureError, LocalTemplateError, templateErrorMessage } from "./template-error.js";

export const CALCULATION_BLOCKED_PAYLOAD = { error: "Export blocked: unresolved tax invariants.", invariants: [] } as const;

export function mcpSanitizerFor(input: unknown): (text: string) => string {
  const labelSet = new Set<string>();
  collectCallerLabels(input, labelSet);
  return createDiagnosticSanitizer([...labelSet].sort((a, b) => b.length - a.length));
}

export function mcpBlockedPayload(
  readiness: Pick<FilingReadiness, "status" | "reasons" | "manualSteps">,
  invariants: readonly TaxCalculationResult["invariants"][number][],
  sanitize: (text: string) => string,
  error?: string,
): Record<string, unknown> {
  return buildBlockedReadinessPayload({
    ...(error !== undefined ? { error } : {}),
    readiness,
    invariants,
    transformReasons: (items) => attachBlockerFieldPaths(sanitizeDiagnostics(items, sanitize)),
    transformManualSteps: (items) => attachBlockerFieldPaths(sanitizeDiagnostics(items, sanitize)),
    transformInvariants: (items) => sanitizeDiagnostics(items, sanitize),
  });
}

function postGenBlock(missingTemplates: readonly OfficialIrsFormKey[], hasMissingField: boolean, suggestedCommand?: string) {
  const hint = suggestedCommand ?? "make fetch-forms";
  const commandExtra = suggestedCommand ? { suggestedCommand } : {};
  if (missingTemplates.length > 0) {
    const onlySchedule8812 = missingTemplates.length === 1 && missingTemplates[0] === "f1040s8";
    return {
      error: `Export blocked: required IRS PDF template is missing locally. Run ${hint}.`,
      details: {
        code: onlySchedule8812 ? "schedule_8812_template_missing" : "irs_template_unavailable",
        missingTemplates: [...missingTemplates],
        ...commandExtra,
      },
    };
  }
  if (hasMissingField) {
    return {
      error: `Export blocked: an installed IRS PDF template lacks an expected form field. Run ${hint}.`,
      details: { code: "missing_field", ...commandExtra },
    };
  }
  return { error: "Export blocked: generated federal packet fell back to draft and is not filing-ready.", details: {} };
}

export function mcpPostGenBlockedPayload(
  readiness: Pick<FilingReadiness, "status" | "reasons" | "manualSteps">,
  invariants: readonly TaxCalculationResult["invariants"][number][],
  missingTemplates: readonly OfficialIrsFormKey[],
  hasMissingField: boolean,
  sanitize: (text: string) => string,
  suggestedCommand?: string,
): Record<string, unknown> {
  const { error, details } = postGenBlock(missingTemplates, hasMissingField, suggestedCommand);
  return { ...mcpBlockedPayload(readiness, invariants, sanitize, error), ...details };
}

export function formatRenderedPacketError(
  rendered: RenderFullFilingPacketError,
  invariants: readonly TaxCalculationResult["invariants"][number][],
  sanitize: (text: string) => string,
): { ok: false; error: string; payload: Record<string, unknown> } {
  switch (rendered.code) {
    case EXPORT_BLOCKED_ERROR:
      return { ok: false, error: rendered.message, payload: mcpBlockedPayload(rendered.readiness, invariants, sanitize, rendered.message) };
    case "too_many_form_8949_sheets":
      return {
        ok: false,
        error: rendered.message,
        payload: { error: rendered.code, sheetCount: rendered.sheetCount, maxSheets: rendered.maxSheets, message: rendered.message },
      };
    case "pdf_packet_limit":
      return { ok: false, error: rendered.message, payload: rendered.payload };
    case "export_validation_failed":
    case "export_reconciliation_failed":
      return {
        ok: false,
        error: rendered.message,
        payload: { error: rendered.code, code: rendered.detailCode, details: rendered.details, message: rendered.message },
      };
    case "schedule_8812_template_missing":
      return {
        ok: false,
        error: rendered.message,
        payload: {
          error: rendered.message,
          code: rendered.code,
          missingTemplates: ["f1040s8"],
          suggestedCommand: rendered.suggestedCommand,
        },
      };
    case "irs_template_unavailable":
      return {
        ok: false,
        error: rendered.message,
        payload: {
          error: rendered.message,
          code: rendered.code,
          missingTemplates: rendered.missingTemplates,
          suggestedCommand: rendered.suggestedCommand,
        },
      };
  }
}

export function mapLocalPacketCatchError(
  err: unknown,
  sanitize: (text: string) => string,
): { error: string; payload?: Record<string, unknown> } {
  const mapped = mapFilingPacketError(err, sanitize);
  if (mapped) return { error: mapped.message, payload: mapped.payload };
  if (err instanceof LocalTemplateError) return { error: err.message };
  if (isTemplateFailureError(err)) {
    return { error: templateErrorMessage("Official IRS PDF template is missing or corrupt locally.") };
  }
  return { error: sanitizePacketError(err) };
}
