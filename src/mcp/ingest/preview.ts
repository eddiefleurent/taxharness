import type { ZipBudget } from "../../parsers/index.js";
import { type BrokerImportFile, MAX_PREVIEW_ROWS, previewBrokerImport } from "../../pipeline/broker-import-preview.js";
import { expandDocuments } from "../../pipeline/structured-import.js";
import type { IngestDocument } from "../../pipeline/types.js";
import { maskAccountIds } from "../../redaction/index.js";
import type { IngestLimits } from "../../security/limits.js";
import {
  FilingStatusSchema,
  StateCodeSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../core/sanitize.js";
import { type IngestWarning, prepareLocalPdf } from "./fs.js";
import { FILED_RETURN_PDF_HINT, looksLikeAcquisitionHistory, withAcquisitionHint } from "./hints.js";

type Guidance = (message: string) => string;

async function guidanceFor(
  doc: IngestDocument,
  limits: Required<IngestLimits>,
  signal: AbortSignal | undefined,
): Promise<Guidance | undefined> {
  if (looksLikeAcquisitionHistory(doc)) return (message) => withAcquisitionHint(message, true);
  if (doc.mimeType !== "application/pdf" || typeof doc.content === "string") return undefined;
  const prepared = await prepareLocalPdf(doc.content, limits, signal).catch(() => undefined);
  return prepared?.kind === "plain" ? (message) => `${message} ${FILED_RETURN_PDF_HINT}` : undefined;
}

export async function buildBrokerDryRunPreview(options: {
  documents: readonly IngestDocument[];
  base: Record<string, unknown>;
  taxYear: TaxYear;
  filingStatus?: string;
  state?: string;
  warnings: readonly IngestWarning[];
  zipBudget: ZipBudget;
  limits: Required<IngestLimits>;
  signal?: AbortSignal;
  workspace?: { id: string; revision: number };
}): Promise<Record<string, unknown>> {
  const labelSet = new Set<string>();
  collectCallerLabels(options.base, labelSet);
  const sanitize = createDiagnosticSanitizer([...labelSet]);
  const previewWarnings: string[] = options.warnings.map((warning) => sanitize(warning.message));
  const guidance = new WeakMap<BrokerImportFile, Guidance>();
  const sanitizePreview = (message: string, file?: BrokerImportFile) => sanitize((file && guidance.get(file)?.(message)) ?? message);
  async function* streamPreviewFiles(): AsyncGenerator<BrokerImportFile> {
    for (const topDoc of options.documents) {
      const unpackWarnings: Array<{ filename: string; message: string }> = [];
      try {
        for await (const doc of expandDocuments([topDoc], options.zipBudget, unpackWarnings)) {
          const bytes = typeof doc.content === "string" ? new TextEncoder().encode(doc.content) : doc.content;
          const file = { name: doc.filename, bytes, ...(doc.txfReferenceProfile ? { txfReferenceProfile: doc.txfReferenceProfile } : {}) };
          const guide = await guidanceFor(doc, options.limits, options.signal);
          if (guide) guidance.set(file, guide);
          yield file;
        }
      } catch (err) {
        if (
          options.zipBudget.exceeded ||
          options.zipBudget.usedEntries > options.zipBudget.maxEntries ||
          options.zipBudget.usedBytes > options.zipBudget.maxTotalBytes
        )
          throw err;
        previewWarnings.push(
          sanitize(`${topDoc.filename}: ${err instanceof Error ? err.message : `Failed to unpack ${topDoc.filename}.`}`),
        );
      } finally {
        for (const warning of unpackWarnings) previewWarnings.push(sanitize(warning.message));
      }
    }
  }
  const parsedStatus = FilingStatusSchema.safeParse(options.filingStatus ?? options.base.filingStatus);
  const parsedState = StateCodeSchema.safeParse(options.state ?? options.base.state);
  const baseDraft: TaxReturnInputDraft = {
    ...options.base,
    ...(options.base.roundingMode === undefined ? { roundingMode: "wholeDollar" as const } : {}),
    taxYear: options.taxYear,
    filingStatus: parsedStatus.success ? parsedStatus.data : "mfj",
    state: parsedState.success ? parsedState.data : "none",
  };
  const preview = await previewBrokerImport(
    streamPreviewFiles(),
    baseDraft,
    (candidate) => calculateReturn(TaxReturnInputSchema.parse(candidate)),
    options.zipBudget,
    sanitizePreview,
  );
  return maskAccountIds({
    dryRun: true,
    taxYear: options.taxYear,
    files: preview.files,
    rows: preview.rows.slice(0, MAX_PREVIEW_ROWS),
    newCount: preview.newCount,
    onReturnCount: preview.onReturnCount,
    ...(preview.acquisitions.length > 0 ? { capitalAcquisitions: preview.acquisitions } : {}),
    otherRecordCount: preview.otherRecordCount,
    proceedsCents: preview.proceedsCents,
    basisCents: preview.basisCents,
    warnings: [...previewWarnings, ...preview.warnings.map(sanitize)],
    ...(preview.before ? { before: preview.before } : {}),
    ...(preview.after ? { after: preview.after } : {}),
    ...(options.workspace ? { workspace: options.workspace.id, revision: options.workspace.revision } : {}),
  });
}
