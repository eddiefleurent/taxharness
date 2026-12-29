import { z } from "zod";
import type { IngestPipelineResult, IngestProgress } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { apiFetch, readJsonSafe } from "../shared/api.js";
import { type RenderedTriageImage, withTriageImages, withUnlockedPdfs } from "./client-pdf-triage-images.js";
import { type IngestErrorMeta, IngestRequestError } from "./ingest-errors.js";

export { type RenderedTriageImage, triageImageFieldName, withTriageImages } from "./client-pdf-triage-images.js";
export {
  formatIngestError,
  INGEST_ERROR_MESSAGES,
  type IngestErrorMeta,
  IngestRequestError,
  ingestProgressText,
} from "./ingest-errors.js";

const INGEST_STREAM_TYPE = "application/x-ndjson";

const JsonRecordSchema = z.record(z.string(), z.unknown());

const IngestProgressSchema: z.ZodType<IngestProgress> = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("preparing"), completed: z.number().finite(), total: z.number().finite().optional() }),
  z.object({ stage: z.literal("reading"), completed: z.number().finite(), total: z.number().finite() }),
]);

const IngestEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heartbeat") }),
  z.object({ type: z.literal("progress"), progress: IngestProgressSchema }),
  z.object({ type: z.literal("result"), status: z.number(), data: JsonRecordSchema }),
]);

type IngestEvent = z.infer<typeof IngestEventSchema>;

const IngestSuccessSchema = z.object({
  taxInput: z.custom<TaxReturnInputDraft>((value) => typeof value === "object" && value !== null && !Array.isArray(value)),
  result: z.custom<TaxCalculationResult>((value) => typeof value === "object" && value !== null && !Array.isArray(value)),
  audit: z.custom<IngestPipelineResult["audit"]>(() => true).optional(),
  recordSources: z.custom<IngestPipelineResult["recordSources"]>(() => true).optional(),
  importWarnings: z.custom<IngestPipelineResult["importWarnings"]>(() => true).optional(),
  fileIntake: z.custom<IngestPipelineResult["fileIntake"]>(() => true).optional(),
  totalCostUsd: z.number().optional(),
  priorReturnSummary: z.custom<IngestPipelineResult["priorReturnSummary"]>(() => true).optional(),
});

const ErrorFieldSchema = z.object({
  error: z.string(),
  filename: z.string().optional(),
  documentIndex: z.number().int().min(0).optional(),
  pageIndex: z.number().int().min(0).optional(),
});

function parseIngestEvent(line: string): IngestEvent | null {
  try {
    const parsed = IngestEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readIngestResponse(
  response: Response,
  onProgress: (progress: IngestProgress) => void,
): Promise<{ data: Record<string, unknown>; status: number }> {
  if (response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== INGEST_STREAM_TYPE || !response.body) {
    const body = await readJsonSafe(response, JsonRecordSchema);
    return { data: body ?? {}, status: response.status };
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let partial = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        const tail = partial.trim();
        if (tail) {
          const event = parseIngestEvent(tail);
          if (event?.type === "result") return { data: event.data, status: event.status };
        }
        throw new Error("The import connection closed before the result arrived.");
      }
      const lines = value.split("\n");
      lines[0] = partial + (lines[0] ?? "");
      partial = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const event = parseIngestEvent(line);
        if (!event) throw new Error("The import stream returned an invalid response.");
        if (event.type === "progress") onProgress(event.progress);
        if (event.type === "result") return { data: event.data, status: event.status };
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export interface IngestNameRoster {
  primary: string;
  spouse: string;
}

export function buildIngestForm(
  options: { taxYear: number; filingStatus: string | null; state: string | null },
  names: IngestNameRoster,
  files: readonly File[],
): FormData {
  if (!options.filingStatus?.trim() || !options.state?.trim()) {
    throw new Error("Confirm filing status and resident state before uploading tax documents.");
  }
  const form = new FormData();
  form.set("taxYear", String(options.taxYear));
  form.set("filingStatus", options.filingStatus);
  form.set("state", options.state);
  if (names.primary.trim()) form.set("primaryNames", names.primary.trim());
  if (names.spouse.trim()) form.set("spouseNames", names.spouse.trim());
  for (const file of files) form.append("files", file);
  return form;
}

interface IngestRequestOptions {
  triageImages?: boolean;
  onUnlocked?: (files: File[]) => void;
  renderTriageImages?: (file: File) => Promise<RenderedTriageImage[]>;
}

const errorCodeOf = (data: unknown): string | null => ErrorFieldSchema.safeParse(data).data?.error ?? null;

function errorMetaOf(data: unknown): IngestErrorMeta | undefined {
  const parsed = ErrorFieldSchema.safeParse(data);
  if (!parsed.success) return undefined;
  const meta: IngestErrorMeta = {
    ...(parsed.data.filename !== undefined ? { filename: parsed.data.filename } : {}),
    ...(parsed.data.documentIndex !== undefined ? { documentIndex: parsed.data.documentIndex } : {}),
    ...(parsed.data.pageIndex !== undefined ? { pageIndex: parsed.data.pageIndex } : {}),
  };
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function finishIngest(data: Record<string, unknown>, status: number) {
  const parsed = status >= 200 && status < 300 ? IngestSuccessSchema.safeParse(data) : null;
  if (!parsed?.success) throw new IngestRequestError(errorCodeOf(data), status, errorMetaOf(data));
  return parsed.data;
}

async function postIngestForm(path: string, form: FormData, onProgress: (progress: IngestProgress) => void, signal?: AbortSignal) {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { Accept: INGEST_STREAM_TYPE },
    body: form,
    ...(signal ? { signal } : {}),
  });
  return readIngestResponse(response, onProgress);
}

function requestMonolithicIngest(form: FormData, onProgress: (progress: IngestProgress) => void, signal?: AbortSignal) {
  return postIngestForm("/api/ingest", form, onProgress, signal).then(({ data, status }) => finishIngest(data, status));
}

export async function requestIngest(
  form: FormData,
  onProgress: (progress: IngestProgress) => void,
  signal?: AbortSignal,
  options: IngestRequestOptions = {},
) {
  const upload =
    options.triageImages || options.renderTriageImages
      ? await withTriageImages(form, options.renderTriageImages, signal, options.onUnlocked)
      : await withUnlockedPdfs(form, signal, options.onUnlocked);
  signal?.throwIfAborted();
  return requestMonolithicIngest(upload, onProgress, signal);
}
