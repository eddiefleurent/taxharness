import { InvalidOpenRouterModelError } from "../../ai/index.js";
import { DocumentImportError, documentMimeType, type TxfReferenceProfile, ZipSafetyError } from "../../parsers/index.js";
import { CapitalLotLimitError } from "../../pipeline/capital-lot-limit.js";
import {
  buildOpenRouterIngestDeps,
  type IngestDocument,
  IngestPageLimitError,
  type IngestPipelineDeps,
  type IngestPipelineResult,
  IngestRowLimitError,
  MissingOpenRouterKeyError,
  type OpenRouterAiTransport,
} from "../../pipeline/index.js";
import { MAX_OWNER_NAMES, parseKnownNames } from "../../redaction/index.js";
import {
  checkIngestFiles,
  encryptedPdf,
  enforcePdfPageBudget,
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_PAGES,
  type IngestLimits,
  PdfPageCountError,
  tooManyPages,
  tooManyRows,
  unreadablePdf,
  unsupportedXfaPdf,
} from "../../security/index.js";
import { hasEncryptDictionary } from "../../security/pdf-preflight.js";
import { unlockLocalPdf } from "../../security/pdf-unlock.js";
import type { FilingStatus, StateCode, TaxYear } from "../../tax/core/schemas.js";
import { FilingStatusSchema, StateCodeSchema, TaxYearSchema } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import type { IngestServerEnv as Env } from "./env.js";
import { parseTriageImages } from "./triage-images.js";

export {
  isJpegBytes,
  MAX_TRIAGE_FORM_ENTRIES,
  MAX_TRIAGE_IMAGE_BYTES,
  MAX_TRIAGE_IMAGES_TOTAL_BYTES,
  parseTriageImages,
  renderPageImageFromTriageImages,
} from "./triage-images.js";

interface IngestOptions {
  taxYear: TaxYear;
  txfReferenceProfile: TxfReferenceProfile;
  filingStatus: FilingStatus;
  state: StateCode;
  primaryNames: string[];
  spouseNames: string[];
}

interface ParsedIngestForm {
  options: IngestOptions;
  caseId: string;
  docs: IngestDocument[];
  triageImages: Map<number, Map<number, string>>;
}

const MAX_NAMES_CHARS = 8192;
const CASE_ID_RE = /^case-[0-9a-f-]{36}$/i;

const badRequest = (error: string): Response => Response.json({ error }, { status: 400 });

function resolveCaseId(rawCaseId: FormDataEntryValue | null): string | Response {
  if (rawCaseId === null || rawCaseId === "") return `case-${crypto.randomUUID()}`;
  return typeof rawCaseId === "string" && CASE_ID_RE.test(rawCaseId) ? rawCaseId : badRequest("invalid_case_id");
}

function parseNameLists(raw: { primary: unknown; spouse: unknown }): Pick<IngestOptions, "primaryNames" | "spouseNames"> | Response {
  const primaryNames = parseKnownNames(raw.primary);
  const spouseNames = parseKnownNames(raw.spouse);
  if (primaryNames.length + spouseNames.length > MAX_OWNER_NAMES) return badRequest("too_many_names");
  return { primaryNames, spouseNames };
}

function parseIngestOptions(form: FormData): IngestOptions | Response {
  const taxYear = TaxYearSchema.safeParse(Number(form.get("taxYear") ?? 2025));
  if (!taxYear.success) return badRequest("invalid_tax_year");
  const txfReferenceProfile = form.get("txfReferenceProfile") ?? "v042";
  if (txfReferenceProfile !== "v042" && txfReferenceProfile !== "alternate-brokerage") return badRequest("invalid_txf_reference_profile");
  const filingStatus = FilingStatusSchema.safeParse(form.get("filingStatus") ?? "mfj");
  if (!filingStatus.success) return badRequest("invalid_filing_status");
  const state = StateCodeSchema.safeParse(form.get("state") ?? "none");
  if (!state.success) return badRequest("invalid_state");
  for (const key of ["primaryNames", "spouseNames"]) {
    const raw = form.get(key);
    if (typeof raw === "string" && raw.length > MAX_NAMES_CHARS) return badRequest("names_too_long");
  }
  const names = parseNameLists({ primary: form.get("primaryNames"), spouse: form.get("spouseNames") });
  if (names instanceof Response) return names;
  return { taxYear: taxYear.data, txfReferenceProfile, filingStatus: filingStatus.data, state: state.data, ...names };
}

export async function parseIngestForm(form: FormData, limits?: IngestLimits): Promise<ParsedIngestForm | Response> {
  const options = parseIngestOptions(form);
  if (options instanceof Response) return options;
  const caseId = resolveCaseId(form.get("caseId"));
  if (caseId instanceof Response) return caseId;
  const uploaded = form.getAll("files").filter((item): item is File => typeof item !== "string");
  const fileError = checkIngestFiles(uploaded, limits);
  if (fileError) return fileError;
  const docs: IngestDocument[] = [];
  const pageBudget = { pages: 0 };
  const maxFileBytes = limits?.maxFileBytes ?? INGEST_MAX_FILE_BYTES;
  const maxPages = limits?.maxPages ?? INGEST_MAX_PAGES;
  for (const [uploadIndex, file] of uploaded.entries()) {
    const mimeType = documentMimeType(file.name);
    if (mimeType === undefined) return badRequest("unsupported_file_type");
    let bytes = new Uint8Array(await file.arrayBuffer());
    if (mimeType === "application/pdf" && hasEncryptDictionary(bytes)) {
      const unlocked = await unlockLocalPdf(bytes, async () => null, maxFileBytes, undefined, maxPages);
      if (unlocked.kind === "unlocked") bytes = unlocked.bytes;
      else if (unlocked.kind !== "plain") return encryptedPdf({ filename: file.name, documentIndex: uploadIndex });
    }
    const pageError = await enforcePdfPageBudget(pageBudget, file.name, bytes, uploadIndex, limits?.maxPages);
    if (pageError) return pageError;
    docs.push({
      filename: file.name,
      content: bytes,
      uploadIndex,
      ...(mimeType === "application/x-txf" || mimeType === "application/zip"
        ? { mimeType, txfReferenceProfile: options.txfReferenceProfile }
        : { mimeType }),
    });
  }
  if (docs.length === 0) return badRequest("no_files_uploaded");
  const parsedTriageImages = await parseTriageImages(form, uploaded, limits?.maxPages);
  const triageImages = new Map<number, Map<number, string>>();
  for (const doc of docs) {
    if (doc.uploadIndex === undefined || typeof doc.content === "string") continue;
    const pages = parsedTriageImages.get(doc.uploadIndex);
    if (pages && pages.size > 0) triageImages.set(doc.uploadIndex, pages);
  }
  return { options, caseId, docs, triageImages };
}

export function ingestDeps(
  env: Env,
  options: IngestOptions,
  transport: OpenRouterAiTransport = {},
  renderPageImage?: IngestPipelineDeps["renderPageImage"],
  limits?: IngestLimits,
): IngestPipelineDeps {
  return buildOpenRouterIngestDeps(env, options, transport, renderPageImage, limits);
}

export function ingestErrorResponse(error: unknown): Response | null {
  if (error instanceof InvalidOpenRouterModelError) return Response.json({ error: "invalid_openrouter_model" }, { status: 422 });
  if (error instanceof MissingOpenRouterKeyError) return Response.json({ error: "missing_openrouter_api_key" }, { status: 500 });
  if (error instanceof IngestPageLimitError) return tooManyPages();
  if (error instanceof PdfPageCountError) {
    if (error.reason === "encrypted") return encryptedPdf();
    if (error.reason === "unsupported_xfa") return unsupportedXfaPdf();
    return unreadablePdf();
  }
  if (error instanceof IngestRowLimitError) return tooManyRows();
  if (error instanceof ZipSafetyError) return badRequest("zip_unsafe");
  if (error instanceof CapitalLotLimitError) {
    return Response.json({ error: "too_many_capital_lots", message: error.message }, { status: 400 });
  }
  return error instanceof DocumentImportError ? badRequest("invalid_document") : null;
}

export async function finishIngest(
  caseId: string,
  ingested: IngestPipelineResult,
  signal?: AbortSignal,
  onFinished?: () => Promise<void>,
): Promise<Response> {
  signal?.throwIfAborted();
  const calculated = calculateReturn(ingested.taxInput);
  await onFinished?.();
  return Response.json({
    caseId,
    totalCostUsd: ingested.totalCostUsd,
    audit: ingested.audit,
    fileIntake: ingested.fileIntake,
    recordSources: ingested.recordSources,
    pagesNeedingReview: ingested.pagesNeedingReview,
    importWarnings: ingested.importWarnings,
    ...(ingested.priorReturnSummary ? { priorReturnSummary: ingested.priorReturnSummary } : {}),
    taxInput: ingested.taxInput,
    result: calculated,
  });
}
