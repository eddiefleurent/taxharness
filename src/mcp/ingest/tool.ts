import { basename, dirname } from "node:path";
import { createZipBudget, type ZipBudget } from "../../parsers/index.js";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "../../pipeline/prior-return.js";
import { expandDocuments, importStructuredDocument, type StructuredImportSink } from "../../pipeline/structured-import.js";
import { ingestLimitsFor } from "../../security/limits.js";
import { isRecord } from "../../tax/core/guards.js";
import { FilingStatusSchema, StateCodeSchema, TAX_YEARS, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary, parsePriorYear1040Text } from "../../tax/prior-return-summary.js";
import { validateOutputDir } from "../../workspace/fs-safe.js";
import { resolveInlineDraft } from "../core/inline-draft.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { collectCallerLabels, createDiagnosticSanitizer, sanitizeIssues } from "../core/sanitize.js";
import { validateLocalFilePath, writeBytesExclusive } from "../io/local-fs.js";
import { commitWorkspaceRevision, inputAfterEdit, loadWorkspaceBaseline } from "../workspace/binding.js";
import { stripReviewedIngestWarning, withIngestWarnings } from "../workspace/ingest-warnings.js";
import { recordIdSummary } from "../workspace/record-ids.js";
import { withPriorSummary } from "../workspace/sidecar.js";
import { LOCAL_INGEST_TOOL } from "./definition.js";
import { discoverIngestPaths, type IngestWarning, prepareLocalPdf, readIngestDocuments, readJsonRecord } from "./fs.js";
import { FILED_RETURN_PDF_HINT, looksLikeAcquisitionHistory, withAcquisitionHint } from "./hints.js";
import { mergeStructuredIngest } from "./merge.js";
import { formCountsOf, parseOwnerNames, sparseCountsOf } from "./metadata.js";
import { ingestPdfPages } from "./pages.js";
import { buildBrokerDryRunPreview } from "./preview.js";
import { createWarningIndex } from "./warning-index.js";

export { LOCAL_INGEST_TOOL };

function budgetExceeded(zipBudget: ZipBudget): boolean {
  return zipBudget.exceeded || zipBudget.usedEntries > zipBudget.maxEntries || zipBudget.usedBytes > zipBudget.maxTotalBytes;
}

function budgetErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "ZIP exceeds the cumulative unpacked file or size limit.";
}

function localResult(payload: Record<string, unknown>, isError = false): McpToolCallResult {
  const result: McpToolCallResult = { content: [{ type: "text", text: JSON.stringify(payload) }] };
  if (!isError) result.structuredContent = payload;
  if (isError) result.isError = true;
  return result;
}

export async function dispatchLocalIngestFiles(
  rawArgs: unknown,
  options: { root?: string; now?: () => string; signal?: AbortSignal } = {},
): Promise<McpToolCallResult> {
  if (options.signal?.aborted) return localResult({ error: "Local ingest aborted." }, true);
  const limits = ingestLimitsFor(true);
  if (!isRecord(rawArgs)) return localResult({ error: "Invalid params: expected object." }, true);
  if (Object.keys(rawArgs).some((key) => !Object.hasOwn(LOCAL_INGEST_TOOL.inputSchema.properties ?? {}, key)))
    return localResult({ error: "Unexpected tool argument. Never send passwords in tool arguments." }, true);
  if (rawArgs.includeInput !== undefined && typeof rawArgs.includeInput !== "boolean")
    return localResult({ error: "Invalid includeInput: must be a boolean." }, true);
  if (rawArgs.dryRun !== undefined && typeof rawArgs.dryRun !== "boolean") {
    return localResult({ error: "Invalid dryRun: must be a boolean." }, true);
  }
  if (rawArgs.recursive !== undefined && typeof rawArgs.recursive !== "boolean") {
    return localResult({ error: "Invalid recursive: must be a boolean." }, true);
  }
  const dryRun = rawArgs.dryRun === true;
  const rawProfile = rawArgs.txfReferenceProfile;
  if (rawProfile !== undefined && rawProfile !== "v042" && rawProfile !== "alternate-brokerage")
    return localResult({ error: 'Invalid txfReferenceProfile: expected "v042" or "alternate-brokerage".' }, true);
  const txfReferenceProfile = rawProfile ?? "v042";
  const ownerNames = parseOwnerNames(rawArgs);
  if (!ownerNames.ok) return localResult({ error: ownerNames.error }, true);
  if (dryRun && rawArgs.outputPath !== undefined) {
    return localResult({ error: "dryRun cannot be combined with outputPath." }, true);
  }
  if (rawArgs.workspace !== undefined && rawArgs.outputPath !== undefined) {
    return localResult({ error: "Provide either workspace or outputPath, not both." }, true);
  }
  if (dryRun && rawArgs.pdfPages !== undefined) {
    return localResult({ error: "dryRun cannot be combined with pdfPages." }, true);
  }
  if (rawArgs.pdfPages !== undefined) {
    const result = await ingestPdfPages(rawArgs, limits, options.signal);
    return localResult(result, "error" in result);
  }
  const ws = loadWorkspaceBaseline(rawArgs, "baseInputPath", options.root);
  if (!ws.ok) return localResult({ error: ws.error, ...(ws.extra ?? {}) }, true);
  const discovery = discoverIngestPaths({
    rawPaths: rawArgs.paths,
    rawDirectories: rawArgs.directories,
    recursive: rawArgs.recursive ?? true,
    maxFiles: limits.maxFiles,
  });
  if (!discovery.ok) return localResult({ error: discovery.error }, true);

  let base: Record<string, unknown> = ws.loaded ? ws.loaded.record.input : {};
  if (rawArgs.baseInputPath !== undefined) {
    const read = readJsonRecord(rawArgs.baseInputPath, "baseInputPath", limits.maxJsonBodyBytes);
    if (!read.ok) return localResult({ error: read.error }, true);
    base = isRecord(read.value.input) ? read.value.input : read.value;
  }
  let outputPath: string | undefined;
  if (rawArgs.outputPath !== undefined) {
    const checked = validateLocalFilePath(rawArgs.outputPath, "outputPath");
    if (!checked.ok) return localResult({ error: checked.error }, true);
    const dirCheck = validateOutputDir(dirname(checked.path));
    if (!dirCheck.ok) return localResult({ error: dirCheck.error.replaceAll("outputDir", "outputPath") }, true);
    outputPath = checked.path;
  }
  const taxYearArg = TAX_YEARS.find((year) => year === rawArgs.taxYear);
  if (rawArgs.taxYear !== undefined && taxYearArg === undefined)
    return localResult({ error: "Invalid taxYear: unsupported tax year." }, true);
  const filingStatus = rawArgs.filingStatus !== undefined ? FilingStatusSchema.safeParse(rawArgs.filingStatus) : undefined;
  if (filingStatus && !filingStatus.success) return localResult({ error: "Invalid filingStatus." }, true);
  const state = rawArgs.state !== undefined ? StateCodeSchema.safeParse(rawArgs.state) : undefined;
  if (state && !state.success) return localResult({ error: "Invalid state." }, true);
  const baseTaxYear = TAX_YEARS.find((year) => year === base.taxYear);
  if (ws.loaded) {
    if (taxYearArg !== undefined && baseTaxYear !== undefined && taxYearArg !== baseTaxYear) {
      return localResult(
        {
          error: `taxYear (${taxYearArg}) does not match workspace taxYear (${baseTaxYear}). Use taxharness_workspace_patch to change workspace return metadata.`,
        },
        true,
      );
    }
    if (filingStatus?.success && typeof base.filingStatus === "string" && filingStatus.data !== base.filingStatus) {
      return localResult(
        {
          error: `filingStatus (${filingStatus.data}) does not match workspace filingStatus (${base.filingStatus}). Use taxharness_workspace_patch to change workspace return metadata.`,
        },
        true,
      );
    }
    if (state?.success && typeof base.state === "string" && state.data !== base.state) {
      return localResult(
        {
          error: `state (${state.data}) does not match workspace state (${base.state}). Use taxharness_workspace_patch to change workspace return metadata.`,
        },
        true,
      );
    }
  }
  const taxYear = taxYearArg ?? baseTaxYear ?? 2025;

  const loaded = readIngestDocuments(discovery.paths, limits, txfReferenceProfile);
  if (!loaded.ok) return localResult({ error: loaded.error }, true);
  let preview: Record<string, unknown> | undefined;
  if (dryRun) {
    const previewBudget = createZipBudget(limits.maxUnpackedZipFiles, limits.maxUnpackedZipBytes);
    try {
      preview = await buildBrokerDryRunPreview({
        documents: loaded.documents,
        base,
        taxYear,
        zipBudget: previewBudget,
        limits,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(filingStatus?.success ? { filingStatus: filingStatus.data } : {}),
        ...(state?.success ? { state: state.data } : {}),
        warnings: [...discovery.warnings, ...loaded.warnings],
        ...(ws.loaded ? { workspace: { id: ws.loaded.ref.id, revision: ws.loaded.head.head } } : {}),
      });
    } catch (err) {
      if (!budgetExceeded(previewBudget)) throw err;
      return localResult({ error: budgetErrorMessage(err) }, true);
    }
    if (rawArgs.includeInput !== true) return localResult(preview);
  }
  const zipBudget = createZipBudget(limits.maxUnpackedZipFiles, limits.maxUnpackedZipBytes);

  const sink: StructuredImportSink = {
    capitalLots: [],
    capitalAcquisitions: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map<string, number>(),
    duplicatesDropped: 0,
    importWarnings: [],
    tabularIncomeIdentities: new WeakMap(),
    sources: new WeakMap(),
    sourceFormats: new WeakMap(),
    carryforwardTaxInput: {},
    carryforwards: [],
    carryforwardKeys: new Set<string>(),
    taxYear,
    ...(filingStatus?.success
      ? { filingStatus: filingStatus.data }
      : FilingStatusSchema.safeParse(base.filingStatus).success
        ? { filingStatus: FilingStatusSchema.parse(base.filingStatus) }
        : {}),
  };
  const labelSet = new Set<string>([...ownerNames.primaryNames, ...ownerNames.spouseNames]);
  collectCallerLabels(base, labelSet);
  const sanitizeBase = createDiagnosticSanitizer([...labelSet]);
  const warnings: IngestWarning[] = [...discovery.warnings, ...loaded.warnings];
  const priorSummaries: PriorYearReturnSummary[] = [];
  const rowBudget = { max: limits.maxStructuredRows, used: 0 };
  let documentIndex = 0;

  const files = discovery.paths.map((filePath) => basename(filePath));
  const documentNames = [...files];
  const warningIndex = createWarningIndex(files, loaded.origins, discovery.warnings);
  for (const topDoc of loaded.documents) {
    if (options.signal?.aborted) return localResult({ error: "Local ingest aborted." }, true);
    const topIndex = loaded.origins.get(topDoc);
    const warningStart = warnings.length;
    const importStart = sink.importWarnings.length;
    try {
      for await (const doc of expandDocuments([topDoc], zipBudget, sink.importWarnings)) {
        if (options.signal?.aborted) return localResult({ error: "Local ingest aborted." }, true);
        documentIndex++;
        documentNames.push(doc.filename);
        warningIndex.addName(doc.filename, topIndex);
        try {
          if (doc.mimeType === "application/pdf" && typeof doc.content !== "string") {
            const prepared = await prepareLocalPdf(doc.content, limits, options.signal);
            if (prepared.kind === "unlocked") {
              warnings.push({
                filename: doc.filename,
                code: "needs_ai_or_manual_review",
                message: `Unlocked ${prepared.pages} PDF page(s) locally. No unlocked copy was saved. Review the document locally and pass structured fields to taxharness_validate / taxharness_calculate. Never send your password.`,
              });
              continue;
            }
            if (prepared.kind !== "plain")
              return localResult(
                {
                  error:
                    "PDF unlock failed. Set TAXHARNESS_PDF_PASSWORD privately in your local server environment, or use an unrestricted copy. Never send passwords in chat or tool arguments.",
                },
                true,
              );
          }
          if (await importStructuredDocument(doc, documentIndex, sink, rowBudget, zipBudget)) continue;
          if (doc.mimeType === "application/pdf" || /\.(?:png|jpe?g|gif|webp|tiff?|heic|heif)$/i.test(doc.filename)) {
            warnings.push({
              filename: doc.filename,
              code: "needs_ai_or_manual_review",
              message: `Unstructured document ${doc.filename} was not parsed by taxharness_ingest_files (structured files only: CSV/XLS/XLSX/TXF/JSON). Read/extract this PDF or image directly as the calling LLM agent and submit the structured fields with taxharness_submit_extraction, then run taxharness_validate and taxharness_calculate.${doc.mimeType === "application/pdf" ? ` ${FILED_RETURN_PDF_HINT}` : ""}`,
            });
            continue;
          }
          const text =
            doc.mimeType === "text/markdown" || /\.txt$/i.test(doc.filename)
              ? typeof doc.content === "string"
                ? doc.content
                : new TextDecoder().decode(doc.content)
              : undefined;
          if (text !== undefined) {
            const parsedPrior = parsePriorYear1040Text(text);
            if (parsedPrior.ok) {
              priorSummaries.push(parsedPrior.summary);
              continue;
            }
          }
          warnings.push({
            filename: doc.filename,
            code: "needs_ai_or_manual_review",
            message: `File ${doc.filename} is not a structured tax file (CSV/XLS/XLSX/TXF/JSON) or prior-year Form 1040 text; read/extract it directly as the calling LLM agent and submit the structured fields with taxharness_submit_extraction, then run taxharness_validate and taxharness_calculate.`,
          });
        } catch (err) {
          if (options.signal?.aborted) return localResult({ error: "Local ingest aborted." }, true);
          if (budgetExceeded(zipBudget)) return localResult({ error: budgetErrorMessage(err) }, true);
          warnings.push({
            filename: doc.filename,
            message: sanitizeBase(
              withAcquisitionHint(
                err instanceof Error ? err.message : `Failed to parse ${doc.filename}.`,
                looksLikeAcquisitionHistory(doc),
              ),
            ),
          });
        }
      }
    } catch (err) {
      if (options.signal?.aborted) return localResult({ error: "Local ingest aborted." }, true);
      if (budgetExceeded(zipBudget)) return localResult({ error: budgetErrorMessage(err) }, true);
      warnings.push({
        filename: topDoc.filename,
        message: sanitizeBase(err instanceof Error ? err.message : `Failed to unpack ${topDoc.filename}.`),
      });
    }
    warningIndex.claim(warnings, warningStart, topIndex);
    warningIndex.claim(sink.importWarnings, importStart, topIndex);
  }
  const baseStatus = FilingStatusSchema.safeParse(base.filingStatus);
  const resolvedFilingStatus = filingStatus?.success
    ? filingStatus.data
    : baseStatus.success
      ? baseStatus.data
      : (priorSummaries[0]?.filingStatus ?? "mfj");
  const baseState = StateCodeSchema.safeParse(base.state);
  const resolvedState = state?.success ? state.data : baseState.success ? baseState.data : "none";
  const { merged, duplicatesDropped: structuredDuplicates } = mergeStructuredIngest(base, sink, warnings, {
    taxYear,
    filingStatus: resolvedFilingStatus,
    state: resolvedState,
  });
  let draft = merged;
  const duplicatesDropped = structuredDuplicates;
  const matchingPriors = priorSummaries.filter((summary) => {
    if (summary.priorTaxYear === undefined || summary.priorTaxYear === taxYear - 1) return true;
    warnings.push({
      filename: "prior-year-1040",
      message: `Prior-year Form 1040 is for ${summary.priorTaxYear}; not applied to a ${taxYear} return.`,
    });
    return false;
  });
  const mergedPrior = mergePriorReturnSummaries(matchingPriors);
  if (mergedPrior) draft = inputAfterEdit(draft, applyPriorReturnSummaryToInput(draft, mergedPrior.summary));
  warnings.push(...priorReturnConflictWarnings(mergedPrior));
  collectCallerLabels(draft, labelSet);
  const parsed = TaxReturnInputSchema.safeParse(draft);
  if (!parsed.success) {
    return localResult(
      {
        error: "Merged TaxReturnInput is invalid.",
        issues: sanitizeIssues(
          parsed.error.issues.map((issue) => ({
            path: issue.path.map(String).join(".") || "root",
            message: issue.code === "unrecognized_keys" ? "Unrecognized field(s) in input." : issue.message,
          })),
          [...labelSet],
        ),
      },
      true,
    );
  }
  const input = parsed.data;
  const sanitizeWarning = createDiagnosticSanitizer([...labelSet]);
  const sanitizedWarnings = warnings.map((w) => {
    const fileIndex = warningIndex.indexOf(w);
    return {
      ...w,
      ...(fileIndex !== undefined ? { fileIndex } : {}),
      filename: sanitizeWarning(w.filename),
      message: sanitizeWarning(w.message),
    };
  });
  if (options.signal?.aborted) return localResult({ error: "Local ingest aborted." }, true);
  if (preview) {
    return localResult({ ...preview, ...resolveInlineDraft("input", input, { includeInput: rawArgs.includeInput, dryRun: true }) });
  }
  let workspaceCommit: { workspace: string; revision: number } | undefined;
  if (outputPath !== undefined) {
    try {
      writeBytesExclusive(outputPath, new TextEncoder().encode(`${JSON.stringify(input, null, 2)}\n`));
    } catch (err) {
      const code = isRecord(err) ? err.code : undefined;
      return localResult(
        { error: code === "EEXIST" ? "Output file already exists at outputPath; refusing to overwrite." : "Failed to write outputPath." },
        true,
      );
    }
  } else if (ws.loaded) {
    const commitInput = sanitizedWarnings.length > 0 ? stripReviewedIngestWarning(input) : input;
    const updateSidecar =
      mergedPrior || sanitizedWarnings.length > 0
        ? (current: Parameters<typeof withPriorSummary>[0], nextRevision?: number) => {
            const withPrior = mergedPrior ? withPriorSummary(current, mergedPrior.summary) : current;
            return sanitizedWarnings.length > 0 ? withIngestWarnings(withPrior, sanitizedWarnings, documentNames, nextRevision) : withPrior;
          }
        : undefined;
    const committed = commitWorkspaceRevision(ws.loaded, commitInput, [{ op: "ingest", files }], options.now, undefined, updateSidecar);
    if (!committed.ok) return localResult({ error: committed.error, ...(committed.extra ?? {}) }, true);
    workspaceCommit = { workspace: committed.workspace, revision: committed.revision };
  }
  const inlineInput = resolveInlineDraft("input", input, {
    includeInput: rawArgs.includeInput,
    destination: outputPath !== undefined ? "outputPath" : ws.loaded ? "workspace" : undefined,
  });
  const baseParsedCounts = {
    ...formCountsOf({}),
    capitalLots: sink.capitalLots.length,
    capitalAcquisitions: sink.capitalAcquisitions?.length ?? 0,
    form1099Ints: sink.structured1099Ints.length,
    form1099Divs: sink.structured1099Divs.length,
    form1098s: 0,
  };
  return localResult({
    taxYear,
    filingStatus: input.filingStatus,
    ...recordIdSummary(input),
    counts: sparseCountsOf(formCountsOf(input)),
    parsedCounts: sparseCountsOf(baseParsedCounts),
    duplicatesDropped,
    warnings: sanitizedWarnings,
    files,
    ...(outputPath !== undefined ? { outputPath } : {}),
    ...(workspaceCommit ?? {}),
    ...(mergedPrior ? { priorReturnSummary: mergedPrior.summary } : {}),
    ...inlineInput,
  });
}
