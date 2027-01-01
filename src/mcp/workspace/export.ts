import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { buildCarryforwardExport } from "../../workspace/carryforward.js";
import { serializeWorkspaceConfirmations } from "../../workspace/confirmations.js";
import { errorCode, validateOutputDir } from "../../workspace/fs-safe.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { SNAPSHOT_FORMAT, SNAPSHOT_VERSION, serializeSnapshot, snapshotFilename } from "../../workspace/return-snapshot.js";
import { snapshotArchiveFieldsFromSidecar } from "../../workspace/snapshot-restore.js";
import { carryForwardProvenance } from "../../workspace/submitted-provenance.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { validateLocalFilePath, writeBytesExclusive } from "../io/local-fs.js";
import { loadWorkspaceState } from "./binding.js";
import { evaluateWorkspaceInput } from "./eval.js";
import { branchSidecarEntries } from "./extraction-review.js";
import { validationFailureExtra } from "./patch-diagnostics.js";
import { loadEffectiveWorkspaceInput } from "./sidecar.js";

function fail(error: string, extra: Record<string, unknown> = {}): McpToolCallResult {
  return toolResult({ error, ...extra }, true);
}

export function sanitizeExportWriteError(err: unknown): string {
  const code = errorCode(err);
  if (code === "EEXIST") return "Output file already exists; refusing to overwrite.";
  if (code === "ENOENT") return "Parent directory does not exist for outputPath.";
  if (code === "ELOOP") return "Symlink rejected while writing export file.";
  if (code === "EACCES" || code === "EPERM") return "Permission denied writing export file.";
  return "Failed to write export file.";
}

export function resolveExportTarget(
  args: Record<string, unknown>,
  defaultFilename: string,
): { ok: true; path: string } | { ok: false; error: string } {
  const hasPath = args.outputPath !== undefined;
  const hasDir = args.outputDir !== undefined;
  if (!hasPath && !hasDir) {
    return { ok: false, error: "Provide either outputPath or outputDir." };
  }
  if (hasPath && hasDir) {
    return { ok: false, error: "Provide either outputPath or outputDir, not both." };
  }
  if (hasPath) {
    return validateLocalFilePath(args.outputPath, "outputPath");
  }
  const checkedDir = validateOutputDir(args.outputDir);
  if (!checkedDir.ok) return checkedDir;
  try {
    mkdirSync(checkedDir.dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    return { ok: false, error: sanitizeExportWriteError(err) };
  }
  return validateLocalFilePath(join(checkedDir.dir, defaultFilename), "outputDir");
}

export async function exportWorkspaceSnapshot(args: Record<string, unknown>, root: string, now: () => string): Promise<McpToolCallResult> {
  const loaded = loadWorkspaceState(args.workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  if (!effective.sidecar) return fail(effective.sidecarWarning ?? "Invalid workspace sidecar.");
  const outcome = evaluateWorkspaceInput(effective.input);
  if (!outcome.ok)
    return fail("Workspace input no longer validates; patch it to a valid TaxReturnInput.", validationFailureExtra(outcome.issues));
  const data = outcome.evaluation.data;
  const options: ReturnOptions = {
    taxYear: data.taxYear,
    filingStatus: data.filingStatus,
    state: data.state,
    roundingMode: data.roundingMode,
    ...(data.filingStatus === "mfj" && data.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
  };
  const nowDate = new Date(now());
  const target = resolveExportTarget(args, snapshotFilename(options, nowDate));
  if (!target.ok) return fail(target.error);
  const confirmations = serializeWorkspaceConfirmations(effective.confirmations);
  const submittedProvenance = carryForwardProvenance(loaded.loaded.record.submittedProvenance, data);
  const sidecar = effective.sidecar;
  const ingestWarnings = branchSidecarEntries(sidecar, loaded.loaded).map(({ fileIndex, code, message }) => ({
    ...(fileIndex !== undefined ? { fileIndex } : {}),
    ...(code !== undefined ? { code } : {}),
    message,
  }));
  const serialized = await serializeSnapshot(
    {
      options,
      taxInput: data,
      confirmations,
      importWarnings: [],
      ...(sidecar?.expected !== undefined ? { expectedIncomeTypes: sidecar.expected, expected: sidecar.expected } : {}),
      ...(sidecar?.filingProgress !== undefined ? { filingProgress: sidecar.filingProgress } : {}),
      ...(sidecar?.inventory !== undefined ? { inventory: sidecar.inventory } : {}),
      ...(sidecar?.answers !== undefined ? { answers: sidecar.answers } : {}),
      ...(sidecar?.prior !== undefined ? { prior: sidecar.prior } : {}),
      ...(sidecar?.priorSummary !== undefined ? { priorSummary: sidecar.priorSummary } : {}),
      ...(ingestWarnings.length > 0 ? { ingestWarnings } : {}),
      ...(sidecar?.priorYearsByDigest !== undefined ? { priorYearsByDigest: sidecar.priorYearsByDigest } : {}),
      ...(sidecar?.submittedPathDigests !== undefined ? { submittedPathDigests: sidecar.submittedPathDigests } : {}),
      ...(submittedProvenance !== undefined ? { submittedProvenance } : {}),
      ...snapshotArchiveFieldsFromSidecar(sidecar),
    },
    nowDate,
  );
  if (!serialized.ok) return fail(serialized.error);
  const bytes = new TextEncoder().encode(serialized.value);
  try {
    writeBytesExclusive(target.path, bytes);
  } catch (err) {
    return fail(sanitizeExportWriteError(err));
  }
  return toolResult({
    workspace: loaded.loaded.ref.id,
    revision: loaded.loaded.head.head,
    path: target.path,
    filename: basename(target.path),
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    savedAt: nowDate.toISOString(),
    bytes: bytes.byteLength,
  });
}

export function exportWorkspaceCarryforward(args: Record<string, unknown>, root: string): McpToolCallResult {
  const loaded = loadWorkspaceState(args.workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  if (!effective.sidecar) return fail(effective.sidecarWarning ?? "Invalid workspace sidecar.");
  const outcome = evaluateWorkspaceInput(effective.input);
  if (!outcome.ok)
    return fail("Workspace input no longer validates; patch it to a valid TaxReturnInput.", validationFailureExtra(outcome.issues));
  const result = outcome.evaluation.result;
  if (!result || result.invariants.length > 0) {
    return fail("Resolve source return calculation errors before exporting carryforward.");
  }
  const exported = buildCarryforwardExport(result);
  const target = resolveExportTarget(args, exported.filename);
  if (!target.ok) return fail(target.error);
  const bytes = new TextEncoder().encode(exported.json);
  try {
    writeBytesExclusive(target.path, bytes);
  } catch (err) {
    return fail(sanitizeExportWriteError(err));
  }
  return toolResult({
    workspace: loaded.loaded.ref.id,
    revision: loaded.loaded.head.head,
    path: target.path,
    filename: basename(target.path),
    priorTaxYear: result.federal.taxYear,
    nextTaxYear: result.federal.taxYear + 1,
    bytes: bytes.byteLength,
  });
}
