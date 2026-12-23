import { randomUUID } from "node:crypto";
import { linkSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ProgressSchema } from "../pipeline/filing-progress.js";
import { exceedsComplexityLimits } from "../pipeline/input/sanitize.js";
import { parseReturnJson } from "../security/json-guard.js";
import { AnswersSchema, EXPECTED_CATEGORIES, InventorySchema, PriorYearReturnSummarySchema } from "../tax/index.js";
import { applyWorkspaceConfirmations, WorkspaceConfirmationsSchema } from "./confirmations.js";
import { ArchivedFiledReturnSchema } from "./filed-archive-schema.js";
import { readFileRegularNoFollow, type StoreResult, writeAtomicReplace } from "./fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS, LOCAL_STDIO_MAX_FILE_BYTES } from "./local-limits.js";
import type { WorkspaceRef } from "./store.js";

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

export function readWorkspaceSidecar(ref: WorkspaceRef): StoreResult<WorkspaceSidecar> {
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

export function readEffectiveRevisionInput(
  ref: WorkspaceRef,
  record: { revision: number; input: Record<string, unknown> },
): { input: Record<string, unknown>; sidecarError?: string } {
  const sidecar = readWorkspaceSidecar(ref);
  if (!sidecar.ok) return { input: record.input, sidecarError: sidecar.error };
  const legacy = sidecar.value.confirmations;
  return { input: legacy ? applyWorkspaceConfirmations(record.input, legacy, record.revision) : record.input };
}

export function writeWorkspaceSidecarUnlocked(ref: WorkspaceRef, next: WorkspaceSidecar): StoreResult<WorkspaceSidecar> {
  if (exceedsComplexityLimits(next, LOCAL_COMPLEXITY_LIMITS)) {
    return { ok: false, error: "Workspace sidecar exceeds complexity limits." };
  }
  const validated = WorkspaceSidecarSchema.safeParse(next);
  if (!validated.success) {
    return { ok: false, error: "Invalid workspace sidecar update." };
  }
  const bytes = `${JSON.stringify(validated.data, null, 2)}\n`;
  if (Buffer.byteLength(bytes) > LOCAL_STDIO_MAX_FILE_BYTES) return { ok: false, error: "Workspace sidecar too large." };
  writeAtomicReplace(join(ref.dir, SIDECAR_FILE), bytes);
  return { ok: true, value: validated.data };
}

function discardBackup(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    return;
  }
}

export function withSidecarRollback<T>(ref: WorkspaceRef, next: WorkspaceSidecar, append: (value: WorkspaceSidecar) => T): T {
  const path = join(ref.dir, SIDECAR_FILE);
  const backup = join(ref.dir, `.tmp-${randomUUID()}`);
  const original = readFileRegularNoFollow(path, LOCAL_STDIO_MAX_FILE_BYTES, "workspace sidecar");
  if (!original.ok && original.code !== "ENOENT") throw new Error(original.error);
  if (original.ok) linkSync(path, backup);
  let published = false;
  let cleanup = original.ok;
  try {
    const written = writeWorkspaceSidecarUnlocked(ref, next);
    if (!written.ok) throw new Error(written.error);
    published = true;
    return append(written.value);
  } catch (err) {
    if (published && original.ok) {
      cleanup = false;
      const saved = readFileRegularNoFollow(backup, LOCAL_STDIO_MAX_FILE_BYTES, "sidecar backup");
      if (saved.ok && Buffer.from(original.bytes).equals(saved.bytes)) renameSync(backup, path);
      else {
        writeAtomicReplace(path, original.bytes);
        cleanup = true;
      }
    }
    if (published && !original.ok) unlinkSync(path);
    throw err;
  } finally {
    if (cleanup) discardBackup(backup);
  }
}
