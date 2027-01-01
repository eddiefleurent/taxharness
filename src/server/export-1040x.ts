import type { Context } from "hono";
import { z } from "zod";
import {
  AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  type AmendmentStateTemplateKey,
  exportBlockedResponse,
  generateAmendmentPacket,
  mapAmendmentExportError,
  OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  type OfficialIrsFormKey,
  type OfficialStateTemplateKey,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
  preflightAmendmentExport,
  readinessHeaders,
} from "../export/index.js";
import { parseJsonBody } from "../security/index.js";
import { US_STATE_CODES } from "../tax/core/schemas.js";
import { AuditInputSchema, FiledValuesSchema } from "../tax/index.js";
import { exportReviewGate } from "./hub-review-gate.js";
import { loadOfficialIrsTemplate, loadOfficialStateTemplate, type TemplateAssetEnv } from "./ingest/templates.js";

const Form1040XExportRequestSchema = z.strictObject({
  input: AuditInputSchema,
  amendment: z.unknown(),
  filedValues: FiledValuesSchema.optional(),
});

const StateQuerySchema = z.enum(US_STATE_CODES);

const IRS_TEMPLATE_KEYS = new Map<string, OfficialIrsFormKey>(
  [...OFFICIAL_IRS_FORM_TEMPLATE_KEYS, ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS, ...AMENDMENT_IRS_FORM_TEMPLATE_KEYS].map(
    (key): [string, OfficialIrsFormKey] => [key, key],
  ),
);

const STATE_TEMPLATE_KEYS = new Map<string, OfficialStateTemplateKey | AmendmentStateTemplateKey>(
  [...OFFICIAL_STATE_FORM_TEMPLATE_KEYS, ...AMENDMENT_STATE_FORM_TEMPLATE_KEYS].map(
    (key): [string, OfficialStateTemplateKey | AmendmentStateTemplateKey] => [key, key],
  ),
);

export async function handleExportForm1040XPdf<E extends TemplateAssetEnv>(c: Context<{ Bindings: E }>): Promise<Response> {
  const mode = c.req.query("mode");
  if (mode !== undefined) {
    return c.json({ error: "unsupported_pdf_mode" }, 400);
  }
  const rawState = c.req.query("state");
  let requestedState: z.infer<typeof StateQuerySchema> | undefined;
  if (rawState !== undefined) {
    const parsedState = StateQuerySchema.safeParse(rawState.trim().toUpperCase());
    if (!parsedState.success) {
      return c.json({ error: "invalid_state_code" }, 400);
    }
    requestedState = parsedState.data;
  }

  const checked = await parseJsonBody(c, Form1040XExportRequestSchema);
  if (!checked.ok) return checked.response;
  const { input, amendment, filedValues } = checked.data;
  const gated = await exportReviewGate(c, input);
  if (!gated.ok) return gated.response;

  let preflight: ReturnType<typeof preflightAmendmentExport>;
  try {
    preflight = preflightAmendmentExport(input, amendment, gated.review.reasons, {
      mode: "packet",
      filedValues,
      manualSteps: gated.review.manualSteps,
    });
  } catch {
    return c.json({ error: "invalid_amendment_request" }, 400);
  }

  if (!preflight.ok) {
    if (preflight.error === "missing_state_payments") {
      return c.json({ error: preflight.error, missingStates: preflight.missingStates, message: preflight.message }, 422);
    }
    const reasons = [...preflight.corrected.reasons, ...preflight.baseline.reasons];
    return exportBlockedResponse({ status: preflight.status, reasons, manualSteps: preflight.manualSteps });
  }
  const { gate } = preflight;

  let missingFederalTemplate = false;
  const loadTemplate = async (key: string): Promise<Uint8Array | undefined> => {
    if (key.startsWith("states/")) {
      const stateKey = STATE_TEMPLATE_KEYS.get(key.slice("states/".length));
      if (!stateKey) return undefined;
      return loadOfficialStateTemplate(c.env, c.req.url, gate.input.taxYear, stateKey);
    }
    const irsKey = IRS_TEMPLATE_KEYS.get(key);
    if (!irsKey) return undefined;
    const bytes = await loadOfficialIrsTemplate(c.env, c.req.url, gate.input.taxYear, irsKey);
    if (!bytes && irsKey !== "f1040x") {
      missingFederalTemplate = true;
    }
    return bytes;
  };

  let packet: Awaited<ReturnType<typeof generateAmendmentPacket>>;
  try {
    packet = await generateAmendmentPacket(input, amendment, loadTemplate, filedValues);
  } catch (error) {
    const mapped = mapAmendmentExportError(error);
    if (mapped) {
      return c.json({ error: mapped.payload.error, code: mapped.payload.code, details: mapped.details }, mapped.httpStatus);
    }
    if (
      error instanceof Error &&
      (error.message === "Missing f1040x template." || error.message.includes("pinned continuous-use Form 1040-X template"))
    ) {
      return c.json({ error: "form_1040x_template_unavailable" }, 503);
    }
    if (
      error instanceof Error &&
      (/^Missing f[a-z0-9]+ template\.$/.test(error.message) ||
        (missingFederalTemplate && error.message.includes("missing or inconsistent supporting form")))
    ) {
      return c.json({ error: "irs_template_unavailable" }, 503);
    }
    throw error;
  }

  let pdfBytes = packet.pdf;
  let filename = `taxharness-${gate.input.taxYear}-form-1040x.pdf`;
  if (requestedState !== undefined) {
    const statePacket = packet.statePackets.find((entry) => entry.code === requestedState);
    if (!statePacket) {
      return c.json({ error: "state_amendment_packet_not_found" }, 404);
    }
    pdfBytes = statePacket.pdf;
    filename = `taxharness-${gate.input.taxYear}-${statePacket.filename}`;
  }

  const bodyBytes = new Uint8Array(new ArrayBuffer(pdfBytes.byteLength));
  bodyBytes.set(pdfBytes);
  return new Response(bodyBytes, {
    headers: {
      ...readinessHeaders({ status: "ready", reasons: [], manualSteps: gate.correctedGate.manualSteps }),
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
