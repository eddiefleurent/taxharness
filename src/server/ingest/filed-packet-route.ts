import type { PDFDocument } from "pdf-lib";
import {
  type CallTelemetry,
  extractFiledReturn,
  GatewayRedirectError,
  InvalidOpenRouterModelError,
  resolveNativePdfModels,
} from "../../ai/index.js";
import { flattenPdfAcroForm } from "../../pipeline/index.js";
import { toBase64 } from "../../redaction/index.js";
import {
  bindPdfWidgetPages,
  INGEST_MAX_FILE_BYTES,
  localApiGuard,
  PdfPageCountError,
  preflightPdfBytes,
  readCappedRequest,
  validatePdfAcroForm,
  validatePdfPageTree,
} from "../../security/index.js";
import { hasEncryptDictionary } from "../../security/pdf-preflight.js";
import { unlockLocalPdf } from "../../security/pdf-unlock.js";
import type { IngestServerEnv } from "./env.js";

export const FILED_PACKET_CONSENT_HEADER = "x-taxharness-ai-consent";
export const FILED_PACKET_CONSENT_VALUE = "openrouter-zdr-filed-return";
const FILED_PACKET_MAX_PAGES = 120;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
const MODEL_ENV = "TAXHARNESS_EXTRACTOR_A_MODEL, TAXHARNESS_EXTRACTOR_B_MODEL and TAXHARNESS_ESCALATION_MODEL";

const MESSAGES: Readonly<Record<string, string>> = {
  missing_openrouter_api_key: "Set OPENROUTER_API_KEY for the local server, restart it, and try again.",
  invalid_openrouter_model: `${MODEL_ENV}, and TAXHARNESS_TRIAGE_MODEL must be OpenRouter model IDs such as provider/model. Fix or unset them and restart the local server.`,
  openrouter_auth_failed:
    "OpenRouter rejected the OPENROUTER_API_KEY set for the local server. Check the key, restart the server, and try again.",
  openrouter_credits_exhausted: "Your OpenRouter account has no credits left. Add credits on OpenRouter and try again.",
  openrouter_model_unavailable: `OpenRouter could not run the configured models on zero-data-retention providers. Check ${MODEL_ENV}, restart the server, and try again.`,
  openrouter_gateway_redirect:
    "OpenRouter returned an unexpected redirect and the request was aborted to protect your API key and document. Check your network or proxy settings and try again.",
};

interface FiledPacketRouteDeps {
  fetchImpl?: typeof fetch;
  maxCostUsd?: number;
}

function reject(error: string, status: number): Response {
  const message = MESSAGES[error];
  return Response.json(message ? { error, message } : { error }, { status, headers: { "Cache-Control": "no-store" } });
}

function configFailure(telemetry: readonly CallTelemetry[]): Response | undefined {
  const reads = telemetry.filter((call) => call.stage === "extract_a" || call.stage === "extract_b");
  if (!reads.length || reads.some((call) => call.ok)) return undefined;
  const errors = new Set(reads.map((call) => call.error));
  if (errors.has("http_401") || errors.has("http_403")) return reject("openrouter_auth_failed", 401);
  if (errors.has("http_402")) return reject("openrouter_credits_exhausted", 402);
  if (errors.has("http_400") || errors.has("http_404")) return reject("openrouter_model_unavailable", 422);
  return undefined;
}

function isPdf(bytes: Uint8Array): boolean {
  return PDF_MAGIC.every((byte, i) => bytes[i] === byte);
}

function rejectPdfError(error: PdfPageCountError): Response {
  if (error.reason === "encrypted") return reject("encrypted_pdf", 422);
  if (error.reason === "too_large") return reject("payload_too_large", 413);
  return reject("unreadable_pdf", 422);
}

async function preparePdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; pages: number } | Response> {
  if (!isPdf(bytes)) return reject("unsupported_document", 415);
  let workingBytes = bytes;
  if (hasEncryptDictionary(workingBytes)) {
    const unlocked = await unlockLocalPdf(workingBytes, async () => null, INGEST_MAX_FILE_BYTES, undefined, FILED_PACKET_MAX_PAGES);
    if (unlocked.kind === "unlocked") workingBytes = unlocked.bytes;
    else if (unlocked.kind !== "plain") return reject("encrypted_pdf", 422);
  }
  try {
    await preflightPdfBytes(workingBytes, INGEST_MAX_FILE_BYTES);
    const { EncryptedPDFError, PDFDocument, PDFName, ParseSpeeds } = await import("pdf-lib");
    let loaded: PDFDocument;
    try {
      loaded = await PDFDocument.load(workingBytes, { updateMetadata: false, capNumbers: true, parseSpeed: ParseSpeeds.Fastest });
    } catch (error) {
      throw new PdfPageCountError(error instanceof EncryptedPDFError ? "encrypted" : "unreadable");
    }
    let sourcePages: ReturnType<PDFDocument["getPages"]>;
    try {
      const validatedPages = await validatePdfPageTree(loaded, FILED_PACKET_MAX_PAGES);
      if (validatedPages > FILED_PACKET_MAX_PAGES) return reject("too_many_pages", 413);
      sourcePages = loaded.getPages();
    } catch (error) {
      if (error instanceof PdfPageCountError) throw error;
      throw new PdfPageCountError("unreadable");
    }
    const pages = sourcePages.length;
    if (pages > FILED_PACKET_MAX_PAGES) return reject("too_many_pages", 413);
    if (pages < 1) throw new PdfPageCountError("unreadable");
    let outputBytes = workingBytes;
    if (loaded.catalog.get(PDFName.of("AcroForm"))) {
      try {
        await validatePdfAcroForm(loaded);
        await bindPdfWidgetPages(loaded);
        await flattenPdfAcroForm(loaded, sourcePages);
        outputBytes = await loaded.save({ addDefaultPage: false, updateFieldAppearances: false });
      } catch (error) {
        if (error instanceof PdfPageCountError) throw error;
        throw new PdfPageCountError("unreadable");
      }
    }
    if (outputBytes.byteLength > INGEST_MAX_FILE_BYTES) return reject("payload_too_large", 413);
    return { bytes: outputBytes, pages };
  } catch (error) {
    if (error instanceof PdfPageCountError) return rejectPdfError(error);
    throw error;
  }
}

export async function handleFiledPacketExtract(request: Request, env: IngestServerEnv, deps: FiledPacketRouteDeps = {}): Promise<Response> {
  const blocked = localApiGuard(request);
  if (blocked) return blocked;
  if (request.headers.get(FILED_PACKET_CONSENT_HEADER) !== FILED_PACKET_CONSENT_VALUE) return reject("privacy_consent_required", 403);
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return reject("missing_openrouter_api_key", 503);
  const bytes = await readCappedRequest(request, INGEST_MAX_FILE_BYTES);
  if (bytes === null) return reject("payload_too_large", 413);
  if (!bytes.byteLength) return reject("empty_document", 400);
  const prepared = await preparePdf(bytes);
  if (prepared instanceof Response) return prepared;
  let extracted: Awaited<ReturnType<typeof extractFiledReturn>>;
  try {
    extracted = await extractFiledReturn({
      pdfUrl: `data:application/pdf;base64,${toBase64(prepared.bytes)}`,
      pageCount: prepared.pages,
      models: resolveNativePdfModels(env),
      extractor: { apiKey, ...(deps.fetchImpl && { fetchImpl: deps.fetchImpl }) },
      ...(deps.maxCostUsd !== undefined && { maxCostUsd: deps.maxCostUsd }),
    });
  } catch (error) {
    if (error instanceof InvalidOpenRouterModelError) return reject("invalid_openrouter_model", 422);
    if (error instanceof GatewayRedirectError) return reject("openrouter_gateway_redirect", 502);
    throw error;
  }
  const { draft, telemetry } = extracted;
  const failed = configFailure(telemetry);
  if (failed) return failed;
  const costUsd = telemetry.reduce((total, call) => total + call.estimatedCostUsd, 0);
  return Response.json(
    { draft, pages: prepared.pages, calls: telemetry.length, costUsd, failedCalls: telemetry.filter((call) => !call.ok).length },
    { headers: { "Cache-Control": "no-store" } },
  );
}
