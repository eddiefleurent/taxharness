import { z } from "zod";
import type { TaxReturnInput, TaxReturnInputDraft, UnreadPage } from "../../tax/core/schemas.js";
import type { FiledValues, FilingReadiness } from "../../tax/index.js";
import { HUB_EXPORT_ERRORS, type HubExportScope, scopedExportPath } from "./export-scope.js";
import { apiFetch, readJsonBody } from "./local-client.js";

export {
  apiFetch,
  formatApiError,
  postJson,
  readErrorCode,
} from "./local-client.js";

export async function readJsonSafe(response: Response): Promise<unknown>;
export async function readJsonSafe<T>(response: Response, schema: z.ZodType<T>): Promise<T | null>;
export async function readJsonSafe<T>(response: Response, schema?: z.ZodType<T>): Promise<T | unknown | null> {
  const data = await readJsonBody(response);
  if (!schema) return data;
  const parsed = schema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export const PDF_EXPORT_ERRORS: Record<string, string> = {
  ...HUB_EXPORT_ERRORS,
  export_year_unsupported: "Filled IRS PDFs are available for 2025 returns only. Your transfer sheet is still available.",
  too_many_form_8949_sheets: "Too many Form 8949 sheets for PDF export. Export TXF or the transfer sheet instead.",
  export_validation_failed:
    "PDF export was blocked because an IRS form field could not be filled safely. Export the transfer sheet instead.",
  export_reconciliation_failed:
    "Export was blocked because calculated totals did not reconcile to the exact cent. Review your inputs or export the transfer sheet.",
  irs_template_unavailable:
    "Official IRS PDF templates are temporarily unavailable on the server. Export the transfer sheet or try again shortly.",
  schedule_8812_template_missing: "The IRS Schedule 8812 PDF template is unavailable on the server. Export the transfer sheet instead.",
  form_8949_template_unavailable:
    "The official Form 8949 PDF template is unavailable on the server. Export TXF or the transfer sheet instead.",
  payment_voucher_template_unavailable:
    "The official payment voucher template is temporarily unavailable on the server. Try again shortly.",
  form_1040x_template_unavailable:
    "The official Form 1040-X PDF template is unavailable on the server. Install the IRS form templates or try again shortly.",
  invalid_amendment_request: "Check the original and adjusted inputs, settings, and prior payment amounts before exporting Form 1040-X.",
  missing_state_payments:
    "Prior state tax paid and prior state overpayment are required for every changed state before exporting (enter 0.00 if none).",
  invalid_state_code: "The requested state code is invalid for amendment packet export.",
  state_amendment_packet_not_found: "No changed state amendment packet is available for that state.",
  f1040v_not_applicable: "Form 1040-V is only available when a federal balance is due.",
  f4868_not_applicable: "Form 4868 is not applicable for this return.",
  f1040es_not_applicable: "Form 1040-ES vouchers are only available when the estimated-tax threshold is met.",
  export_blocked_not_ready: "Export is blocked until filing readiness checks pass.",
};

const ReadinessItemSchema = z.object({ code: z.string(), message: z.string() });
const ExportBlockedBodySchema = z.object({
  error: z.literal("export_blocked_not_ready"),
  status: z.enum(["draft", "ready"]).optional(),
  reasons: z.array(ReadinessItemSchema).optional(),
  manualSteps: z.array(ReadinessItemSchema).optional(),
});

export { isTemplateOutageOnlyReadiness, isTemplateOutageReason } from "../../tax/index.js";

function parseExportBlockedBody(body: unknown): FilingReadiness | null {
  const blocked = ExportBlockedBodySchema.safeParse(body);
  if (!blocked.success) return null;
  return { status: blocked.data.status ?? "draft", reasons: blocked.data.reasons ?? [], manualSteps: blocked.data.manualSteps ?? [] };
}

interface ExportErrorOutcome {
  error: string;
  code?: string;
  readiness: FilingReadiness | null;
}

export async function formatExportErrorWithReadiness(
  response: Response,
  messages: Readonly<Record<string, string>>,
  fallback: string,
  includeUnknownCode = false,
): Promise<ExportErrorOutcome> {
  const body = await readJsonSafe(response);
  const readiness = parseExportBlockedBody(body);
  if (readiness) {
    const reasonMessages = readiness.reasons.map((reason) => reason.message).filter((text) => text.length > 0);
    return {
      error:
        reasonMessages.length > 0
          ? reasonMessages.join(" ")
          : (messages.export_blocked_not_ready ?? "Export is blocked until filing readiness checks pass."),
      code: "export_blocked_not_ready",
      readiness,
    };
  }
  const code = typeof body === "object" && body !== null && !Array.isArray(body) && "error" in body ? body.error : undefined;
  if (typeof code === "string" && code.length > 0) {
    const message = Object.hasOwn(messages, code) ? messages[code] : undefined;
    if (typeof message === "string") return { error: message, code, readiness: null };
    if (includeUnknownCode) return { error: code, code, readiness: null };
    return { error: fallback, code, readiness: null };
  }
  return { error: fallback, readiness: null };
}

type PdfExportResult =
  | { ok: true; blob: Blob; filename: string; stateFallbacks?: string[] }
  | { ok: false; error: string; status: number; code?: string; readiness?: FilingReadiness };

export interface PdfExportOptions {
  mode?: "transfer-sheet";
  form?: "1040v" | "4868" | "1040es";
  scope?: HubExportScope | null;
}

export async function requestPdfExport(
  taxInput: TaxReturnInputDraft,
  form8949: boolean,
  signal?: AbortSignal,
  options?: PdfExportOptions,
): Promise<PdfExportResult> {
  const url =
    options?.mode === "transfer-sheet"
      ? "/api/export/pdf?mode=transfer-sheet"
      : options?.form
        ? `/api/export/pdf?form=${options.form}`
        : form8949
          ? "/api/export/pdf?form=8949"
          : "/api/export/pdf";
  const res = await apiFetch(await scopedExportPath(url, options?.scope ?? null), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(taxInput),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const outcome = await formatExportErrorWithReadiness(res, PDF_EXPORT_ERRORS, `PDF export failed (HTTP ${res.status}).`);
    return {
      ok: false,
      error: outcome.error,
      status: res.status,
      ...(outcome.code ? { code: outcome.code } : {}),
      ...(outcome.readiness ? { readiness: outcome.readiness } : {}),
    };
  }
  const blob = await res.blob();
  const filename =
    res.headers.get("Content-Disposition")?.match(/filename="([^"\\]+)"/)?.[1] ?? `taxharness-${taxInput.taxYear}-export.pdf`;
  const rawFallbacks = res.headers.get("X-TaxHarness-State-Fallbacks");
  const stateFallbacks = rawFallbacks
    ? rawFallbacks
        .split(",")
        .map((code) => code.trim())
        .filter(Boolean)
    : [];
  return { ok: true, blob, filename, ...(stateFallbacks.length > 0 ? { stateFallbacks } : {}) };
}

export interface Form1040XExportRequest {
  input: TaxReturnInput;
  amendment: Record<string, unknown>;
  filedValues?: FiledValues;
}

export async function requestForm1040XPdfExport(
  payload: Form1040XExportRequest,
  signal?: AbortSignal,
  stateCode?: string,
  scope: HubExportScope | null = null,
): Promise<PdfExportResult> {
  const normalizedState = stateCode?.trim().toUpperCase();
  const url = normalizedState ? `/api/export/pdf?form=1040x&state=${encodeURIComponent(normalizedState)}` : "/api/export/pdf?form=1040x";
  const res = await apiFetch(await scopedExportPath(url, scope), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const label = normalizedState ? `${normalizedState} amendment packet` : "Form 1040-X";
    const outcome = await formatExportErrorWithReadiness(res, PDF_EXPORT_ERRORS, `${label} PDF export failed (HTTP ${res.status}).`);
    return {
      ok: false,
      error: outcome.error,
      status: res.status,
      ...(outcome.code ? { code: outcome.code } : {}),
      ...(outcome.readiness ? { readiness: outcome.readiness } : {}),
    };
  }
  const blob = await res.blob();
  const fallbackFilename = normalizedState
    ? `taxharness-${payload.input.taxYear}-${normalizedState.toLowerCase()}-amendment-packet.pdf`
    : `taxharness-${payload.input.taxYear}-form-1040x.pdf`;
  const filename = res.headers.get("Content-Disposition")?.match(/filename="([^"\\]+)"/)?.[1] ?? fallbackFilename;
  return { ok: true, blob, filename };
}

export interface CaseAuditSnapshot {
  unreadPages: UnreadPage[];
  ownerUnconfirmedW2Ids: string[];
}
