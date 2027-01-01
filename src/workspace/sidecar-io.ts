import { join } from "node:path";
import { z } from "zod";
import { ProgressSchema } from "../pipeline/filing-progress.js";
import { exceedsComplexityLimits } from "../pipeline/input/sanitize.js";
import { parseReturnJson } from "../security/json-guard.js";
import { AnswersSchema, EXPECTED_CATEGORIES, InventorySchema, PriorYearReturnSummarySchema } from "../tax/index.js";
import { WorkspaceConfirmationsSchema } from "./confirmations.js";
import { assertNonSymlinkDir, checkNonSymlinkDir } from "./dir-guard.js";
import { ArchivedFiledReturnSchema } from "./filed-archive-schema.js";
import { readFileRegularNoFollow, type StoreResult, writeAtomicReplace } from "./fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS, LOCAL_STDIO_MAX_FILE_BYTES } from "./local-limits.js";
import type { PrunePlan } from "./retention.js";
import { PriorYearsByDigestSchema } from "./return-snapshot-schemas.js";

export const SIDECAR_FILE = "sidecar.json";
export const PriorHintsSchema = z.strictObject({
  priorTaxYear: z.number().int(),
  hadBankInterest: z.boolean().optional(),
  hadRetirement: z.boolean().optional(),
  hadSideGig: z.boolean().optional(),
  hadBrokerage: z.boolean().optional(),
});

const IngestWarningEntrySchema = z.strictObject({
  fileIndex: z.number().int().min(0).optional(),
  code: z.string().min(1).max(120).optional(),
  message: z.string().min(1).max(2000),
  revision: z.number().int().min(1).optional(),
  resolvedAtRevision: z.number().int().min(1).optional(),
  resolvedAtRevisions: z.array(z.number().int().min(1)).max(500).optional(),
  formKey: z.string().max(40).optional(),
});

export type IngestWarningEntry = z.infer<typeof IngestWarningEntrySchema>;

export const WorkspaceSidecarSchema = z.strictObject({
  schemaVersion: z.literal(1),
  answers: AnswersSchema.optional(),
  inventory: InventorySchema.optional(),
  expected: z.array(z.enum(EXPECTED_CATEGORIES)).max(EXPECTED_CATEGORIES.length).optional(),
  prior: PriorHintsSchema.optional(),
  priorSummary: PriorYearReturnSummarySchema.optional(),
  confirmations: WorkspaceConfirmationsSchema.optional(),
  filingProgress: ProgressSchema.optional(),
  ingestWarnings: z.array(IngestWarningEntrySchema).max(500).optional(),
  priorYearsByDigest: PriorYearsByDigestSchema.optional(),
  submittedPathDigests: z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .max(10_000)
    .optional(),
  filedArchives: z.array(ArchivedFiledReturnSchema).max(1_000).optional(),
  archivedFiledReturns: z.array(ArchivedFiledReturnSchema).max(1_000).optional(),
  archivedReturns: z.array(ArchivedFiledReturnSchema).max(1_000).optional(),
  filedReturns: z.array(ArchivedFiledReturnSchema).max(1_000).optional(),
  archives: z.array(ArchivedFiledReturnSchema).max(1_000).optional(),
});

export type WorkspaceSidecar = z.infer<typeof WorkspaceSidecarSchema>;

export function readWorkspaceSidecarUnlocked(ref: { dir: string }): StoreResult<WorkspaceSidecar> {
  const checked = checkNonSymlinkDir(ref.dir, "workspace", { allowMissing: true });
  if (!checked.ok) return { ok: false, error: checked.error };
  const path = join(ref.dir, SIDECAR_FILE);
  const read = readFileRegularNoFollow(path, LOCAL_STDIO_MAX_FILE_BYTES, "workspace sidecar");
  if (!read.ok) {
    if (read.code === "ENOENT") return { ok: true, value: { schemaVersion: 1 } };
    return { ok: false, error: read.error };
  }
  let parsed: unknown;
  try {
    parsed = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes), LOCAL_STDIO_MAX_FILE_BYTES);
  } catch {
    return { ok: false, error: "Invalid workspace sidecar: not valid JSON." };
  }
  if (exceedsComplexityLimits(parsed, LOCAL_COMPLEXITY_LIMITS)) {
    return { ok: false, error: "Invalid workspace sidecar: exceeds complexity limits." };
  }
  const validated = WorkspaceSidecarSchema.safeParse(parsed);
  if (!validated.success) {
    return { ok: false, error: "Invalid workspace sidecar: corrupted metadata file." };
  }
  return { ok: true, value: validated.data };
}

export function prepareWorkspaceSidecar(next: WorkspaceSidecar): StoreResult<{ value: WorkspaceSidecar; bytes: string }> {
  if (exceedsComplexityLimits(next, LOCAL_COMPLEXITY_LIMITS)) {
    return { ok: false, error: "Workspace sidecar exceeds complexity limits." };
  }
  const validated = WorkspaceSidecarSchema.safeParse(next);
  if (!validated.success) {
    return { ok: false, error: "Invalid workspace sidecar update." };
  }
  const bytes = `${JSON.stringify(validated.data, null, 2)}\n`;
  if (Buffer.byteLength(bytes) > LOCAL_STDIO_MAX_FILE_BYTES) return { ok: false, error: "Workspace sidecar too large." };
  return { ok: true, value: { value: validated.data, bytes } };
}

export function writeWorkspaceSidecarUnlocked(ref: { dir: string }, next: WorkspaceSidecar): StoreResult<WorkspaceSidecar> {
  assertNonSymlinkDir(ref.dir, "workspace");
  const prepared = prepareWorkspaceSidecar(next);
  if (!prepared.ok) return prepared;
  writeAtomicReplace(join(ref.dir, SIDECAR_FILE), prepared.value.bytes);
  return { ok: true, value: prepared.value.value };
}

function reconcileIngestWarnings(
  entries: readonly IngestWarningEntry[] | undefined,
  { activeAncestors, keep: retained, existing }: PrunePlan,
): { entries: IngestWarningEntry[] | undefined; changed: boolean } {
  if (!entries || entries.length === 0) return { entries: entries ? [...entries] : undefined, changed: false };
  const isPrunedOffBranch = (rev: number): boolean => existing.has(rev) && !retained.has(rev) && !activeAncestors.has(rev);
  const isPrunedActive = (rev: number): boolean => !retained.has(rev) && activeAncestors.has(rev);
  let changed = false;
  const next: IngestWarningEntry[] = [];
  for (const entry of entries) {
    if (entry.revision !== undefined && isPrunedOffBranch(entry.revision)) {
      changed = true;
      continue;
    }
    const resolved: number[] = [];
    if (entry.resolvedAtRevision !== undefined) resolved.push(entry.resolvedAtRevision);
    if (entry.resolvedAtRevisions) resolved.push(...entry.resolvedAtRevisions);
    const isPrunedOrInheritedActive = entry.revision === undefined || !existing.has(entry.revision) || isPrunedActive(entry.revision);
    if (isPrunedOrInheritedActive && resolved.some(isPrunedActive)) {
      changed = true;
      continue;
    }
    const stripRevision = entry.revision !== undefined && isPrunedActive(entry.revision);
    const stripLegacyResolved = entry.resolvedAtRevision !== undefined && isPrunedOffBranch(entry.resolvedAtRevision);
    const filteredResolved = entry.resolvedAtRevisions?.filter((rev) => !isPrunedOffBranch(rev));
    const resolvedListChanged =
      entry.resolvedAtRevisions !== undefined &&
      filteredResolved !== undefined &&
      filteredResolved.length !== entry.resolvedAtRevisions.length;
    if (!stripRevision && !stripLegacyResolved && !resolvedListChanged) {
      next.push(entry);
      continue;
    }
    changed = true;
    const { revision: _rev, resolvedAtRevision: _legacy, resolvedAtRevisions: _list, ...rest } = entry;
    const updated: IngestWarningEntry = {
      ...rest,
      ...(stripRevision || entry.revision === undefined ? {} : { revision: entry.revision }),
      ...(stripLegacyResolved || entry.resolvedAtRevision === undefined ? {} : { resolvedAtRevision: entry.resolvedAtRevision }),
      ...(filteredResolved && filteredResolved.length > 0 ? { resolvedAtRevisions: filteredResolved } : {}),
    };
    next.push(updated);
  }
  return { entries: next, changed };
}

export type SidecarWriter = (target: { dir: string }, next: WorkspaceSidecar) => StoreResult<WorkspaceSidecar>;

export function reconcileWorkspaceSidecarForPrune(
  ref: { dir: string },
  plan: PrunePlan,
  writeSidecar: SidecarWriter = writeWorkspaceSidecarUnlocked,
): StoreResult<() => void> {
  const current = readWorkspaceSidecarUnlocked(ref);
  if (!current.ok) return current;
  const reconciled = reconcileIngestWarnings(current.value.ingestWarnings, plan);
  if (!reconciled.changed) return { ok: true, value: () => undefined };
  const restore = () => {
    writeWorkspaceSidecarUnlocked(ref, current.value);
  };
  try {
    const written = writeSidecar(ref, { ...current.value, ingestWarnings: reconciled.entries });
    return written.ok ? { ok: true, value: restore } : written;
  } catch (err) {
    restore();
    throw err;
  }
}

const deferredPruneScopes = new Map<string, Array<() => void>>();

export function beginDeferredPrune(dir: string): void {
  if (!deferredPruneScopes.has(dir)) deferredPruneScopes.set(dir, []);
}

export function deferPruneIfActive(dir: string, run: () => void): boolean {
  const queue = deferredPruneScopes.get(dir);
  if (!queue) return false;
  queue.push(run);
  return true;
}

export function flushDeferredPrunes(dir: string): Array<() => void> {
  const queue = deferredPruneScopes.get(dir);
  if (!queue) return [];
  return queue.splice(0);
}

export function endDeferredPrune(dir: string): void {
  deferredPruneScopes.delete(dir);
}
