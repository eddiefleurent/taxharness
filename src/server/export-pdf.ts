import type { Context } from "hono";
import type { OfficialIrsFormKey, RenderFullFilingPacketError } from "../export/index.js";
import {
  EXPORT_BLOCKED_ERROR,
  evaluateExportReadiness,
  exportBlockedResponse,
  hasOfficialAcroFormTemplates,
  readinessHeaders,
  renderFullFilingPacketPdf,
} from "../export/index.js";
import { parseJsonBody } from "../security/index.js";
import type { TaxReturnInput } from "../tax/core/schemas.js";
import { TaxReturnInputSchema } from "../tax/core/schemas.js";
import type { FilingReadiness, FilingReadinessReason } from "../tax/index.js";
import { exportReviewGate } from "./hub-review-gate.js";
import type { TemplateAssetEnv } from "./ingest/templates.js";

interface RenderFilingPacketOptions {
  env: TemplateAssetEnv | undefined;
  requestUrl: string;
  form?: string | undefined;
  mode?: string | undefined;
  additionalReasons?: readonly FilingReadinessReason[] | undefined;
  manualSteps?: readonly FilingReadinessReason[] | undefined;
}

type FilingPacketPdfResult =
  | { ok: true; pdf: Uint8Array; readiness: FilingReadiness; stateFallbacks: string[]; filename: string }
  | { ok: false; error: string; response: Response };

function jsonError(error: string, status: number, extra?: Record<string, unknown>): FilingPacketPdfResult {
  return { ok: false, error, response: Response.json({ error, ...extra }, { status }) };
}

function mapFullPacketError(error: RenderFullFilingPacketError): FilingPacketPdfResult {
  switch (error.code) {
    case EXPORT_BLOCKED_ERROR:
      return { ok: false, error: EXPORT_BLOCKED_ERROR, response: exportBlockedResponse(error.readiness) };
    case "too_many_form_8949_sheets":
      return jsonError(error.code, error.status, { sheetCount: error.sheetCount, maxSheets: error.maxSheets, message: error.message });
    case "schedule_8812_template_missing":
      return jsonError(error.code, error.status);
    case "irs_template_unavailable":
      return jsonError(error.code, error.status, { missingTemplates: error.missingTemplates });
    case "pdf_packet_limit":
      return { ok: false, error: String(error.payload.error), response: Response.json(error.payload, { status: error.status }) };
    case "export_validation_failed":
    case "export_reconciliation_failed":
      return jsonError(error.code, error.status, { code: error.detailCode, details: error.details });
  }
}

export async function renderFilingPacketPdf(input: TaxReturnInput, options: RenderFilingPacketOptions): Promise<FilingPacketPdfResult> {
  const { env, requestUrl, form, mode, additionalReasons, manualSteps } = options;
  const voucherKey = form === "1040v" ? "f1040v" : form === "4868" ? "f4868" : form === "1040es" ? "f1040es" : undefined;
  if (form !== undefined && form !== "8949" && !voucherKey) {
    return jsonError("unsupported_pdf_form", 400);
  }
  if (mode !== undefined && (form !== undefined || mode !== "transfer-sheet")) {
    return jsonError("unsupported_pdf_mode", 400);
  }
  const supportedYear = hasOfficialAcroFormTemplates(input.taxYear);
  if (!supportedYear && form !== undefined) {
    return jsonError("export_year_unsupported", 400);
  }

  const { loadOfficialIrsTemplate, loadOfficialStateTemplate } = await import("./ingest/templates.js");
  if (form === undefined) {
    const rendered = await renderFullFilingPacketPdf(
      input,
      {
        loadIrsTemplate: (key, taxYear) => loadOfficialIrsTemplate(env, requestUrl, taxYear, key),
        loadStateTemplate: (key, taxYear) => loadOfficialStateTemplate(env, requestUrl, taxYear, key),
      },
      { mode, additionalReasons, manualSteps },
    );
    if (!rendered.ok) return mapFullPacketError(rendered);
    const suffix = rendered.transferSheetOnly ? "transfer-sheet" : "filing-packet";
    return {
      ok: true,
      pdf: rendered.pdf,
      readiness: rendered.readiness,
      stateFallbacks: rendered.stateFallbacks,
      filename: `taxharness-${input.taxYear}-${suffix}.pdf`,
    };
  }

  const [{ calculateReturn }, exportMod] = await Promise.all([import("../tax/engine.js"), import("../export/index.js")]);
  const result = calculateReturn(input);
  const sheetCount = exportMod.countForm8949Sheets(input, result);
  const tooMany8949Sheets = (actualCount = sheetCount): FilingPacketPdfResult =>
    jsonError("too_many_form_8949_sheets", 413, {
      sheetCount: actualCount,
      maxSheets: exportMod.MAX_FORM_8949_PDF_SHEETS,
      message: `Form 8949 requires ${actualCount} PDF sheets (limit ${exportMod.MAX_FORM_8949_PDF_SHEETS}). Export TXF or the transfer sheet instead.`,
    });

  if (form === "8949" && sheetCount > exportMod.MAX_FORM_8949_PDF_SHEETS) {
    return tooMany8949Sheets();
  }

  const gate = evaluateExportReadiness(input, result, { additionalReasons, manualSteps, parsedInput: input });
  if (!gate.ok) return { ok: false, error: EXPORT_BLOCKED_ERROR, response: gate.response };

  const load = (key: OfficialIrsFormKey) => loadOfficialIrsTemplate(env, requestUrl, input.taxYear, key);
  let pdfBytes: Uint8Array;
  try {
    if (form === "8949") {
      const f8949 = await load("f8949");
      if (!f8949) return jsonError("form_8949_template_unavailable", 503);
      pdfBytes = await exportMod.generateForm8949Pdf(input, result, f8949, { strict: true, readiness: gate.readiness });
    } else if (voucherKey) {
      const template = await load(voucherKey);
      if (!template) return jsonError("payment_voucher_template_unavailable", 503);
      const filled =
        voucherKey === "f1040v"
          ? await exportMod.fillForm1040VPdf(result, template, undefined, {
              strict: true,
              letIrsCalculatePenalty: input.form2210?.letIrsCalculatePenalty === true,
            })
          : voucherKey === "f4868"
            ? await exportMod.fillForm4868Pdf(result, template, undefined, { strict: true })
            : await exportMod.fillForm1040ESPdf(result, template, undefined, { strict: true });
      if (!filled) return jsonError(`${voucherKey}_not_applicable`, 422);
      pdfBytes = filled.pdf;
    } else {
      return jsonError("unsupported_pdf_form", 400);
    }
  } catch (error) {
    if (error instanceof exportMod.Form8949SheetLimitError) return tooMany8949Sheets(error.sheetCount);
    if (error instanceof exportMod.PdfPacketLimitError) {
      const payload = error.toPayload();
      return { ok: false, error: payload.error, response: Response.json(payload, { status: 413 }) };
    }
    if (error instanceof exportMod.ExportValidationError) {
      return jsonError("export_validation_failed", 422, { code: error.code, details: error.diagnostics });
    }
    if (error instanceof exportMod.ExportReconciliationError) {
      return jsonError("export_reconciliation_failed", 422, { code: error.code, details: error.issues });
    }
    throw error;
  }

  return {
    ok: true,
    pdf: pdfBytes,
    readiness: gate.readiness,
    stateFallbacks: [],
    filename: `taxharness-${input.taxYear}-form-${form}.pdf`,
  };
}

export async function handleExportPdf<E extends TemplateAssetEnv>(c: Context<{ Bindings: E }>): Promise<Response> {
  const form = c.req.query("form");
  if (form === "1040x") {
    const { handleExportForm1040XPdf } = await import("./export-1040x.js");
    return handleExportForm1040XPdf(c);
  }
  const checked = await parseJsonBody(c, TaxReturnInputSchema);
  if (!checked.ok) return checked.response;
  const gated = await exportReviewGate(c, checked.data);
  if (!gated.ok) return gated.response;
  const rendered = await renderFilingPacketPdf(checked.data, {
    env: c.env,
    requestUrl: c.req.url,
    form,
    mode: c.req.query("mode"),
    additionalReasons: gated.review.reasons,
    manualSteps: gated.review.manualSteps,
  });
  if (!rendered.ok) return rendered.response;
  const bodyBytes = new Uint8Array(new ArrayBuffer(rendered.pdf.byteLength));
  bodyBytes.set(rendered.pdf);
  return new Response(bodyBytes, {
    headers: {
      ...readinessHeaders(rendered.readiness, rendered.stateFallbacks),
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${rendered.filename}"`,
    },
  });
}
