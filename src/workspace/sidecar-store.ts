import { join } from "node:path";
import { z } from "zod";
import { ProgressSchema } from "../pipeline/filing-progress.js";
import { exceedsComplexityLimits } from "../pipeline/input/sanitize.js";
import { parseReturnJson } from "../security/json-guard.js";
import { AnswersSchema, EXPECTED_CATEGORIES, InventorySchema, PriorYearReturnSummarySchema } from "../tax/index.js";
import { inferNextTargetHead, removeWorkspaceCommitJournal, stageWorkspaceCommitJournal } from "./commit-journal.js";
import { applyWorkspaceConfirmations, WorkspaceConfirmationsSchema } from "./confirmations.js";
import { assertNonSymlinkDir, checkNonSymlinkDir } from "./dir-guard.js";
import { ArchivedFiledReturnSchema } from "./filed-archive-schema.js";
import { readFileRegularNoFollow, type StoreResult, writeAtomicReplace } from "./fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS, LOCAL_STDIO_MAX_FILE_BYTES } from "./local-limits.js";
import { PriorYearsByDigestSchema } from "./return-snapshot-schemas.js";
import { type WorkspaceRef, withWorkspaceReadRecovery } from "./store.js";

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

export function readWorkspaceSidecarUnlocked(ref: WorkspaceRef): StoreResult<WorkspaceSidecar> {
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

export function readWorkspaceSidecar(ref: WorkspaceRef): StoreResult<WorkspaceSidecar> {
  return withWorkspaceReadRecovery(ref, () => readWorkspaceSidecarUnlocked(ref));
}

export function readEffectiveRevisionInputUnlocked(
  ref: WorkspaceRef,
  record: { revision: number; input: Record<string, unknown> },
): { input: Record<string, unknown>; sidecar?: WorkspaceSidecar; sidecarError?: string } {
  const sidecar = readWorkspaceSidecarUnlocked(ref);
  if (!sidecar.ok) return { input: record.input, sidecarError: sidecar.error };
  const legacy = sidecar.value.confirmations;
  return { input: legacy ? applyWorkspaceConfirmations(record.input, legacy, record.revision) : record.input, sidecar: sidecar.value };
}

function prepareWorkspaceSidecar(next: WorkspaceSidecar): StoreResult<{ value: WorkspaceSidecar; bytes: string }> {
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

export function writeWorkspaceSidecarUnlocked(ref: WorkspaceRef, next: WorkspaceSidecar): StoreResult<WorkspaceSidecar> {
  assertNonSymlinkDir(ref.dir, "workspace");
  const prepared = prepareWorkspaceSidecar(next);
  if (!prepared.ok) return prepared;
  writeAtomicReplace(join(ref.dir, SIDECAR_FILE), prepared.value.bytes);
  return { ok: true, value: prepared.value.value };
}

export function withSidecarRollback<T>(
  ref: WorkspaceRef,
  next: WorkspaceSidecar,
  append: (value: WorkspaceSidecar) => T,
  targetHead?: number,
): T {
  assertNonSymlinkDir(ref.dir, "workspace");
  const prepared = prepareWorkspaceSidecar(next);
  if (!prepared.ok) throw new Error(prepared.error);
  const resolvedTarget = targetHead ?? inferNextTargetHead(ref.dir);
  stageWorkspaceCommitJournal(ref.dir, resolvedTarget, prepared.value.value);
  let committed = false;
  try {
    const result = append(prepared.value.value);
    committed = true;
    writeAtomicReplace(join(ref.dir, SIDECAR_FILE), prepared.value.bytes);
    removeWorkspaceCommitJournal(ref.dir);
    return result;
  } catch (err) {
    if (!committed) removeWorkspaceCommitJournal(ref.dir);
    throw err;
  }
}
