import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateExportReadiness, type FilingPacketTemplateLoaders, renderFullFilingPacketPdf } from "../../export/index.js";
import { calculateReturn } from "../../tax/engine.js";
import { loadLocalTemplate } from "../../workspace/local-templates.js";
import { type ExtractionReview, extractionReviewManualSteps, extractionReviewReasons } from "../core/review-queue.js";
import { type ComplexityLimits, collectCallerLabels, createDiagnosticSanitizer } from "../core/sanitize.js";
import { parseTaxInput } from "../core/tools.js";
import {
  buildMcpBlockedPayload,
  formatCaughtFilingPacketError,
  formatRenderFullPacketError,
  type LocalFilingPacketErrorResult,
} from "./packet-errors.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SAFE_TEMPLATE_KEY = /^[A-Za-z0-9_-]+$/;

function createLocalFilingPacketTemplateLoaders(): FilingPacketTemplateLoaders {
  const loadLocal = async (taxYear: number, key: string, state: boolean): Promise<Uint8Array | undefined> => {
    if (!SAFE_TEMPLATE_KEY.test(key)) return undefined;
    return loadLocalTemplate(REPO_ROOT, taxYear, key, state);
  };
  return {
    loadIrsTemplate: (key, taxYear) => loadLocal(taxYear, key, false),
    loadSupportingTemplate: (key, taxYear) => loadLocal(taxYear, key, false),
    loadStateTemplate: (key, taxYear) => loadLocal(taxYear, key, true),
  };
}

export async function renderLocalFilingPacketPdf(
  rawInput: unknown,
  limits?: ComplexityLimits,
  extractionReviews: readonly ExtractionReview[] = [],
): Promise<{ ok: true; pdf: Uint8Array } | LocalFilingPacketErrorResult> {
  const parsed = parseTaxInput(rawInput, limits);
  if (!parsed.ok) return { ok: false, error: "Invalid TaxReturnInput: return cannot be rendered as a filing packet." };
  const labelSet = new Set<string>();
  collectCallerLabels(parsed.data, labelSet);
  const sanitize = createDiagnosticSanitizer([...labelSet].sort((a, b) => b.length - a.length));
  let result: ReturnType<typeof calculateReturn>;
  try {
    result = calculateReturn(parsed.data);
  } catch {
    return { ok: false, error: "Export blocked: unresolved tax invariants.", details: { invariants: [] } };
  }
  const additionalReasons = extractionReviewReasons(extractionReviews);
  const manualSteps = extractionReviewManualSteps(extractionReviews);
  if (extractionReviews.length > 0) {
    const gate = evaluateExportReadiness(parsed.data, result, { additionalReasons, manualSteps, parsedInput: parsed.data });
    if (result.invariants.length > 0 || !gate.ok) {
      const { error, ...details } = buildMcpBlockedPayload(gate.readiness, result.invariants, sanitize);
      return { ok: false, error, details };
    }
  }
  try {
    const rendered = await renderFullFilingPacketPdf(parsed.data, createLocalFilingPacketTemplateLoaders(), {
      additionalReasons,
      manualSteps,
    });
    if (!rendered.ok) return formatRenderFullPacketError(rendered, result.invariants, sanitize);
    return { ok: true, pdf: rendered.pdf };
  } catch (err) {
    const payload = formatCaughtFilingPacketError(err, sanitize);
    const { error, ...details } = payload;
    return { ok: false, error: String(error), ...(Object.keys(details).length > 0 ? { details } : {}) };
  }
}
