import { randomUUID } from "node:crypto";
import { linkSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { summarizeFilingProgress } from "../../pipeline/filing-progress.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import {
  AnswersSchema,
  EXPECTED_CATEGORIES,
  InventorySchema,
  MAX_PRIOR_1040_TEXT_CHARS,
  normalizePriorSummary,
  PriorSummaryInputSchema,
  parsePriorYear1040Text,
  priorSummaryToHints,
} from "../../tax/index.js";
import {
  applyWorkspaceConfirmations,
  mergeConfirmations,
  reconcileSidecarConfirmations,
  type WorkspaceConfirmations,
} from "../../workspace/confirmations.js";
import { errorCode, isRecord, type StoreResult } from "../../workspace/fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { sanitizeStoreError, storeErrorFlags } from "../../workspace/lock.js";
import type { RevisionRecord } from "../../workspace/revisions.js";
import {
  PriorHintsSchema,
  readWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  SIDECAR_FILE,
  type WorkspaceSidecar,
  withSidecarRollback,
  writeWorkspaceSidecarUnlocked,
} from "../../workspace/sidecar-store.js";
import { defaultWorkspaceRoot, type WorkspaceRef, withWorkspaceLock } from "../../workspace/store.js";
import { reconcileSidecarSubmittedPathDigests } from "../../workspace/submitted-provenance.js";
import { dispatchInterview } from "../core/interview-tool.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { attachExtractionReviews } from "../core/review-queue.js";
import { exceedsComplexityLimits } from "../core/sanitize.js";
import { loadWorkspaceState, type WorkspaceLoadedState } from "./binding.js";
import { branchExtractionReviews } from "./extraction-review.js";

export { readWorkspaceSidecar, SIDECAR_FILE, type WorkspaceSidecar, WorkspaceSidecarSchema } from "../../workspace/sidecar-store.js";

const REPAIR_HINT =
  "Call taxharness_workspace_open with repairSidecar: true to back up malformed metadata as sidecar.json.*.bak and reset it.";

function inspectWorkspaceSidecar(
  ref: WorkspaceRef,
): { ok: true; sidecar: WorkspaceSidecar } | { ok: false; error: string; warning: string } {
  const read = readWorkspaceSidecar(ref);
  if (read.ok) return { ok: true, sidecar: read.value };
  return { ok: false, error: read.error, warning: `${read.error} ${REPAIR_HINT}` };
}

export function repairWorkspaceSidecar(ref: WorkspaceRef): StoreResult<WorkspaceSidecar> {
  try {
    return withWorkspaceLock(ref, () => {
      const current = readWorkspaceSidecarUnlocked(ref);
      if (current.ok) return current;
      const path = join(ref.dir, SIDECAR_FILE);
      try {
        const stat = lstatSync(path);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          return { ok: false, error: "Refusing to repair workspace sidecar: symlink or non-regular file." };
        }
      } catch (err) {
        if (errorCode(err) !== "ENOENT") return { ok: false, error: sanitizeStoreError(err) };
      }
      linkSync(path, `${path}.${randomUUID()}.bak`);
      return writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1 });
    });
  } catch (err) {
    return { ok: false, error: sanitizeStoreError(err) };
  }
}

export function updateWorkspaceSidecar(
  ref: WorkspaceRef,
  updater: (current: WorkspaceSidecar) => WorkspaceSidecar,
): StoreResult<WorkspaceSidecar> {
  try {
    return withWorkspaceLock(ref, () => {
      const current = readWorkspaceSidecarUnlocked(ref);
      if (!current.ok) return current;
      return writeWorkspaceSidecarUnlocked(ref, updater(current.value));
    });
  } catch (err) {
    return { ok: false, error: sanitizeStoreError(err) };
  }
}

interface EffectiveWorkspace {
  input: Record<string, unknown>;
  confirmations?: WorkspaceConfirmations;
  sidecar: WorkspaceSidecar | null;
  sidecarWarning?: string;
}

interface SidecarReconciliationPlan {
  nextSidecar: WorkspaceSidecar | null;
  targetRevision: number;
  changed: boolean;
  effective: EffectiveWorkspace;
}

function effectiveWorkspaceFromSidecar(
  record: RevisionRecord,
  sidecar: WorkspaceSidecar | null,
  sidecarWarning?: string,
): EffectiveWorkspace {
  if (!sidecar) {
    return {
      input: record.input,
      ...(record.confirmations ? { confirmations: record.confirmations } : {}),
      sidecar: null,
      ...(sidecarWarning ? { sidecarWarning } : {}),
    };
  }
  const legacy = sidecar.confirmations;
  const input = legacy ? applyWorkspaceConfirmations(record.input, legacy, record.revision) : record.input;
  const confirmations = mergeConfirmations(record.confirmations, legacy, record.revision);
  return { input, ...(confirmations ? { confirmations } : {}), sidecar };
}

export function planSidecarReconciliation(ref: WorkspaceRef, targetRecord: RevisionRecord): SidecarReconciliationPlan {
  const inspected = inspectWorkspaceSidecar(ref);
  if (!inspected.ok) {
    return {
      nextSidecar: null,
      targetRevision: targetRecord.revision,
      changed: false,
      effective: effectiveWorkspaceFromSidecar(targetRecord, null, inspected.warning),
    };
  }
  const reconciled = reconcileSidecarConfirmations(inspected.sidecar.confirmations, targetRecord);
  const reconciledDigests = reconcileSidecarSubmittedPathDigests(inspected.sidecar.submittedPathDigests, targetRecord);
  const changed = reconciled.changed || reconciledDigests.changed;
  let nextSidecar = inspected.sidecar;
  if (changed) {
    const { confirmations: _old, submittedPathDigests: _oldDigests, ...rest } = inspected.sidecar;
    nextSidecar = {
      ...rest,
      ...(reconciled.next ? { confirmations: reconciled.next } : {}),
      ...(reconciledDigests.next ? { submittedPathDigests: reconciledDigests.next } : {}),
    };
  }
  return {
    nextSidecar,
    targetRevision: targetRecord.revision,
    changed,
    effective: effectiveWorkspaceFromSidecar(targetRecord, nextSidecar),
  };
}

export function commitSidecarReconciliationUnlocked(ref: WorkspaceRef, plan: SidecarReconciliationPlan, commit: () => void): void {
  if (!plan.changed || plan.nextSidecar === null) {
    commit();
    return;
  }
  withSidecarRollback(
    ref,
    plan.nextSidecar,
    () => {
      commit();
    },
    plan.targetRevision,
  );
}

export function reconcileWorkspaceSidecarUnlocked(ref: WorkspaceRef, targetRecord: RevisionRecord, commit: () => void): void {
  commitSidecarReconciliationUnlocked(ref, planSidecarReconciliation(ref, targetRecord), commit);
}

export function loadEffectiveWorkspaceInput(loaded: WorkspaceLoadedState): EffectiveWorkspace {
  const inspected = inspectWorkspaceSidecar(loaded.ref);
  if (!inspected.ok) return effectiveWorkspaceFromSidecar(loaded.record, null, inspected.warning);
  return effectiveWorkspaceFromSidecar(loaded.record, inspected.sidecar);
}

export function readEffectiveWorkspaceInput(loaded: WorkspaceLoadedState) {
  const effective = loadEffectiveWorkspaceInput(loaded);
  return effective.sidecar
    ? { ok: true as const, input: effective.input }
    : { ok: false as const, error: effective.sidecarWarning ?? "Invalid workspace sidecar." };
}

export function hydrateWorkspaceToolArgs(
  toolName: string,
  rawArgs: Record<string, unknown>,
  loaded: WorkspaceLoadedState,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const { workspace: _workspace, ...rest } = rawArgs;
  const effective = loadEffectiveWorkspaceInput(loaded);
  if (!effective.sidecar) {
    return { ok: false, error: effective.sidecarWarning ?? "Invalid workspace sidecar." };
  }
  attachExtractionReviews(effective.input, branchExtractionReviews(effective.sidecar, loaded));
  if (toolName !== "taxharness_interview" && toolName !== "taxharness_check_gaps") {
    return { ok: true, args: { ...rest, input: effective.input } };
  }
  const { input: effectiveInput, sidecar } = effective;
  if (toolName === "taxharness_interview") {
    const mergedAnswers =
      isRecord(rest.answers) && sidecar.answers
        ? { ...sidecar.answers, ...rest.answers }
        : rest.answers !== undefined
          ? rest.answers
          : sidecar.answers;
    const effectiveInventory = rest.inventory !== undefined ? rest.inventory : sidecar.inventory;
    const effectiveExpected = rest.expected !== undefined ? rest.expected : sidecar.expected;
    const effectivePrior =
      rest.prior !== undefined || rest.prior1040Text !== undefined
        ? rest.prior
        : (sidecar.prior ?? priorSummaryToHints(sidecar.priorSummary));
    return {
      ok: true,
      args: {
        ...rest,
        input: effectiveInput,
        ...(mergedAnswers !== undefined ? { answers: mergedAnswers } : {}),
        ...(effectiveInventory !== undefined ? { inventory: effectiveInventory } : {}),
        ...(effectiveExpected !== undefined ? { expected: effectiveExpected } : {}),
        ...(effectivePrior !== undefined ? { prior: effectivePrior } : {}),
      },
    };
  }
  const effectivePriorSummary =
    rest.priorSummary !== undefined || rest.prior1040Text !== undefined
      ? rest.priorSummary
      : (sidecar.priorSummary ?? (sidecar.prior ? normalizePriorSummary(sidecar.prior) : undefined));
  const effectiveInventory = rest.inventory !== undefined ? rest.inventory : sidecar.inventory;
  return {
    ok: true,
    args: {
      ...rest,
      input: effectiveInput,
      ...(effectivePriorSummary !== undefined ? { priorSummary: effectivePriorSummary } : {}),
      ...(effectiveInventory !== undefined ? { inventory: effectiveInventory } : {}),
    },
  };
}

function parsePrior1040(raw: unknown) {
  return typeof raw === "string" && raw.length <= MAX_PRIOR_1040_TEXT_CHARS ? parsePriorYear1040Text(raw) : null;
}

export function withPriorSummary(current: WorkspaceSidecar, summary: WorkspaceSidecar["priorSummary"]): WorkspaceSidecar {
  if (!summary) return current;
  const { prior: _stalePrior, ...rest } = current;
  const hints = priorSummaryToHints(summary);
  return { ...rest, priorSummary: summary, ...(hints ? { prior: hints } : {}) };
}

export function workspaceFilingProgress(
  ref: WorkspaceRef,
  input: Pick<TaxReturnInputDraft, "state" | "partYearStates">,
  sidecar?: WorkspaceSidecar,
) {
  const loaded = sidecar ? null : readWorkspaceSidecar(ref);
  return summarizeFilingProgress(input, (sidecar ? sidecar.filingProgress : loaded?.ok ? loaded.value.filingProgress : undefined) ?? {});
}

function persistInterviewSidecar(rawArgs: Record<string, unknown>, root: string): StoreResult<void> {
  if (rawArgs.workspace === undefined) return { ok: true, value: undefined };
  const hasUpdate = ["answers", "inventory", "expected", "prior", "prior1040Text"].some((k) => rawArgs[k] !== undefined);
  if (!hasUpdate) return { ok: true, value: undefined };
  const loaded = loadWorkspaceState(rawArgs.workspace, root);
  if (!loaded.ok) return loaded;
  const parsedAnswers = rawArgs.answers !== undefined ? AnswersSchema.safeParse(rawArgs.answers) : null;
  const parsedInventory = rawArgs.inventory !== undefined ? InventorySchema.safeParse(rawArgs.inventory) : null;
  const parsedExpected =
    rawArgs.expected !== undefined
      ? z.array(z.enum(EXPECTED_CATEGORIES)).max(EXPECTED_CATEGORIES.length).safeParse(rawArgs.expected)
      : null;
  const parsedPrior = rawArgs.prior !== undefined ? PriorHintsSchema.safeParse(rawArgs.prior) : null;
  const parsed1040 = parsePrior1040(rawArgs.prior1040Text);
  const updated = updateWorkspaceSidecar(loaded.loaded.ref, (current) => {
    const base = parsed1040?.ok ? withPriorSummary(current, parsed1040.summary) : current;
    const cleared =
      parsedPrior?.success && rawArgs.prior1040Text === undefined
        ? (() => {
            const { priorSummary: _staleSummary, ...rest } = base;
            return rest;
          })()
        : base;
    return {
      ...cleared,
      ...(parsedAnswers?.success ? { answers: { ...(cleared.answers ?? {}), ...parsedAnswers.data } } : {}),
      ...(parsedInventory?.success ? { inventory: parsedInventory.data } : {}),
      ...(parsedExpected?.success ? { expected: parsedExpected.data } : {}),
      ...(parsedPrior?.success ? { prior: parsedPrior.data } : {}),
    };
  });
  return updated.ok ? { ok: true, value: undefined } : updated;
}

export function persistGapSidecar(rawArgs: Record<string, unknown>, root: string): StoreResult<void> {
  if (rawArgs.workspace === undefined) return { ok: true, value: undefined };
  const hasUpdate = rawArgs.priorSummary !== undefined || rawArgs.prior1040Text !== undefined || rawArgs.inventory !== undefined;
  if (!hasUpdate) return { ok: true, value: undefined };
  const loaded = loadWorkspaceState(rawArgs.workspace, root);
  if (!loaded.ok) return loaded;
  const parsedSummary = rawArgs.priorSummary !== undefined ? PriorSummaryInputSchema.safeParse(rawArgs.priorSummary) : null;
  const parsed1040 = parsePrior1040(rawArgs.prior1040Text);
  const parsedInventory = rawArgs.inventory !== undefined ? InventorySchema.safeParse(rawArgs.inventory) : null;
  const nextSummary = parsed1040?.ok ? parsed1040.summary : parsedSummary?.success ? normalizePriorSummary(parsedSummary.data) : undefined;
  const updated = updateWorkspaceSidecar(loaded.loaded.ref, (current) => ({
    ...withPriorSummary(current, nextSummary),
    ...(parsedInventory?.success ? { inventory: parsedInventory.data } : {}),
  }));
  return updated.ok ? { ok: true, value: undefined } : updated;
}

export async function dispatchLocalInterviewTool(
  rawArgs: unknown,
  resolveArgs: (
    toolName: string,
    args: unknown,
    root: string,
  ) => Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; error: string }>,
  root = defaultWorkspaceRoot(),
): Promise<McpToolCallResult> {
  if (exceedsComplexityLimits(rawArgs, LOCAL_COMPLEXITY_LIMITS)) {
    return toolResult({ error: "Input exceeds maximum allowed length or complexity limits." }, true);
  }
  try {
    const resolved = await resolveArgs("taxharness_interview", rawArgs ?? {}, root);
    if (!resolved.ok) return toolResult({ error: resolved.error }, true);
    const result = dispatchInterview(resolved.args, LOCAL_COMPLEXITY_LIMITS);
    if (!result.isError && isRecord(rawArgs) && rawArgs.workspace !== undefined) {
      const persisted = persistInterviewSidecar(rawArgs, root);
      if (!persisted.ok) return toolResult({ error: persisted.error }, true);
    }
    return result;
  } catch (err) {
    return toolResult({ error: sanitizeStoreError(err), ...storeErrorFlags(err) }, true);
  }
}
