import { maskAccountIds, restoreMaskedAccountIds } from "../../redaction/index.js";
import { carryForwardConfirmations } from "../../workspace/confirmations.js";
import { isRecord } from "../../workspace/fs-safe.js";
import { HubNotFoundError, HubRuleError, LabelSchema, readHubIndexAt } from "../../workspace/hub.js";
import { CARRYOVER_CONFIRM_STEP } from "../../workspace/ledger-review.js";
import { rollForwardHubReturn } from "../../workspace/lineage.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { sanitizeStoreError, storeErrorFlags } from "../../workspace/lock.js";
import { applyOperations, parseOperations, SETTABLE_FIELDS, WORKSPACE_COLLECTIONS } from "../../workspace/patch.js";
import { clearedReviewedWarnings } from "../../workspace/return-edits.js";
import { readRevision } from "../../workspace/revisions.js";
import { openInitialWorkspace } from "../../workspace/snapshot-restore.js";
import {
  defaultWorkspaceRoot,
  readHead,
  resolveWorkspaceRef,
  WORKSPACE_ID_PATTERN,
  withWorkspaceLock,
  workspaceState,
  writeHead,
} from "../../workspace/store.js";
import { same } from "../../workspace/three-way-merge.js";
import { validateIntent } from "../core/intent.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { diffSnapshots } from "../core/return-diff.js";
import { exceedsComplexityLimits } from "../core/sanitize.js";
import { INPUT_PATH_TOOLS, resolveLocalInputPathArgs } from "../io/local-input.js";
import { amendReturn } from "../packet/amend.js";
import {
  appendWorkspaceEdit,
  CORRUPT_WORKSPACE_ERROR,
  checkExpectedRevision,
  hubTaxYearForWorkspace,
  inputAfterEdit,
  loadWorkspaceState,
  normalizeWorkspaceInput,
  resolveExistingWorkspaceRef,
  resolveInitialWorkspaceInput,
  type WorkspaceLoadedState,
  workspaceHistory,
} from "./binding.js";
import { confirmWorkspaceFindings } from "./confirm.js";
import { WORKSPACE_PROPERTY } from "./defs.js";
import { evaluateWorkspaceInput, totalsOf, type WorkspaceEvaluation } from "./eval.js";
import { exportWorkspaceCarryforward, exportWorkspaceSnapshot } from "./export.js";
import { dispatchHubTool, HUB_TOOL_NAMES } from "./hub.js";
import { sidecarStatusFields } from "./ingest-warnings.js";
import { applyFailureExtra, invalidOperationsExtra, validationFailureExtra } from "./patch-diagnostics.js";
import { recordIdSummary } from "./record-ids.js";
import {
  commitSidecarReconciliationUnlocked,
  dispatchLocalInterviewTool,
  hydrateWorkspaceToolArgs,
  loadEffectiveWorkspaceInput,
  planSidecarReconciliation,
  readEffectiveWorkspaceInput,
  repairWorkspaceSidecar,
  type WorkspaceSidecar,
  workspaceFilingProgress,
} from "./sidecar.js";

export { WORKSPACE_TOOL_NAMES, WORKSPACE_TOOLS } from "./defs.js";

export interface WorkspaceToolOptions {
  root?: string;
  fullAccountIds?: boolean;
  now?: () => string;
}

export type WorkspaceLoaded = WorkspaceLoadedState;
const LEDGER_REVIEW = `Inspect carryoverLedger.warnings with workspace_status includeInput before relying on balances. ${CARRYOVER_CONFIRM_STEP}`;
const fail = (error: string, extra: Record<string, unknown> = {}): McpToolCallResult => toolResult({ error, ...extra }, true);
const invalidIncludeHistory = (value: unknown) => value !== undefined && typeof value !== "boolean";
export const loadWorkspace = loadWorkspaceState;

export function statusPayload(
  loaded: WorkspaceLoaded,
  evaluation: WorkspaceEvaluation,
  options: {
    includeInput?: boolean;
    includeFields?: boolean;
    includeHistory?: boolean;
    historyLimit?: number;
    sidecarWarning?: string;
    input?: Record<string, unknown>;
    sidecar?: WorkspaceSidecar | null;
  } = {},
) {
  const hist = workspaceHistory(loaded, options.historyLimit ?? 20);
  const { carryoverLedger } = evaluation.data;
  const includeHistory = options.includeHistory !== false;
  return {
    workspace: loaded.ref.id,
    path: loaded.ref.dir,
    revision: loaded.head.head,
    ...recordIdSummary(options.input ?? loaded.record.input),
    canUndo: hist.canUndo,
    canRedo: loaded.head.redo.length > 0,
    redoRevisions: [...loaded.head.redo].reverse(),
    ...(includeHistory ? { history: hist.entries } : {}),
    ...(includeHistory && hist.missingParent !== null
      ? { historyWarning: `Revision history stopped early: parent revision ${hist.missingParent} is missing or unreadable.` }
      : {}),
    ...(options.sidecarWarning ? { sidecarStatus: "corrupt", sidecarWarning: options.sidecarWarning } : {}),
    totals: totalsOf(evaluation),
    filingProgress: workspaceFilingProgress(loaded.ref, evaluation.data, options.sidecar ?? undefined),
    ...sidecarStatusFields(options.sidecar, loaded, options.input ?? loaded.record.input, evaluation.report, options.sidecarWarning),
    ...(carryoverLedger && {
      continuity: {
        sourceYear: carryoverLedger.sourceYear,
        provenance: carryoverLedger.provenance,
        expectedDocuments: carryoverLedger.expectedDocuments.length,
        warningCount: carryoverLedger.warnings.length,
        review: carryoverLedger.reviewed ? "Ledger confirmed. Adding records clears the review." : LEDGER_REVIEW,
      },
    }),
    ...(options.includeFields ? { settableFields: SETTABLE_FIELDS, collections: Object.keys(WORKSPACE_COLLECTIONS) } : {}),
    ...(options.includeInput ? { input: options.input ?? loaded.record.input } : {}),
  };
}

function evaluateLoaded(loaded: WorkspaceLoaded): WorkspaceEvaluation | null {
  const outcome = evaluateWorkspaceInput(loadEffectiveWorkspaceInput(loaded).input);
  return outcome.ok ? outcome.evaluation : null;
}

export function deltaPayload(before: WorkspaceEvaluation | null, after: WorkspaceEvaluation) {
  return before?.snapshot && after.snapshot ? diffSnapshots(before.snapshot, after.snapshot) : null;
}

async function openWorkspace(args: Record<string, unknown>, root: string, now: () => string): Promise<McpToolCallResult> {
  if (args.repairSidecar !== undefined && typeof args.repairSidecar !== "boolean") return fail("repairSidecar must be a boolean.");
  const ref = resolveWorkspaceRef(args.workspace, root);
  if (!ref.ok) return fail(ref.error);
  const initial = await resolveInitialWorkspaceInput(args, root, evaluateLoaded);
  if (!initial.ok) return fail(initial.error);
  const state = workspaceState(ref.value);
  if (state === "corrupt") return fail(CORRUPT_WORKSPACE_ERROR);
  if (state === "foreign") return fail("Path exists and is not a TaxHarness workspace; choose an empty or new directory.");
  if (state === "workspace") {
    if (initial.input !== null) return fail("Workspace already exists; change it with taxharness_workspace_patch.");
    let loaded = loadWorkspace(args.workspace, root);
    if (!loaded.ok) return fail(loaded.error);
    if (args.repairSidecar === true) {
      const repaired = repairWorkspaceSidecar(loaded.loaded.ref, now);
      if (!repaired.ok) return fail(repaired.error);
      loaded = loadWorkspace(args.workspace, root);
      if (!loaded.ok) return fail(loaded.error);
    }
    const { input, sidecar, sidecarWarning } = loadEffectiveWorkspaceInput(loaded.loaded);
    const outcome = evaluateWorkspaceInput(input);
    if (!outcome.ok)
      return fail("Workspace input no longer validates; patch it to a valid TaxReturnInput.", validationFailureExtra(outcome.issues));
    const flag = args.repairSidecar === true ? { sidecarRepaired: true } : {};
    return toolResult({ created: false, ...flag, ...statusPayload(loaded.loaded, outcome.evaluation, { sidecarWarning, sidecar, input }) });
  }
  if (initial.input === null)
    return fail("Workspace does not exist; pass input, inputPath, taxYear, or rollForwardFromPacket to create it.");
  const outcome = evaluateWorkspaceInput(initial.input);
  if (!outcome.ok) return fail("Invalid TaxReturnInput", validationFailureExtra(outcome.issues));
  const normalized = normalizeWorkspaceInput(initial.input, outcome.evaluation.data);
  try {
    const record = openInitialWorkspace(ref.value, normalized, initial.snapshot, now());
    return toolResult({
      created: true,
      ...statusPayload({ ref: ref.value, head: { head: record.revision, redo: [] }, record }, outcome.evaluation),
      ...(initial.rollover && { rollover: initial.rollover }),
    });
  } catch (err) {
    return fail(sanitizeStoreError(err), storeErrorFlags(err));
  }
}

function patchWorkspace(args: Record<string, unknown>, root: string, now: () => string): McpToolCallResult {
  const loaded = loadWorkspace(args.workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const { ref, head, record } = loaded.loaded;
  if (invalidIncludeHistory(args.includeHistory)) return fail("includeHistory must be a boolean.");
  const revError = checkExpectedRevision(args.expectedRevision, head.head);
  if (revError) return fail(revError.error, revError.extra);
  const operations = parseOperations(args.operations);
  if (!operations.ok) return fail("Invalid operations", invalidOperationsExtra(operations.issues, head.head));
  const applied = applyOperations(record.input, operations.operations);
  if (!applied.ok) return fail("Patch rejected; workspace unchanged.", applyFailureExtra(applied.issues, head.head));
  const candidate = inputAfterEdit(record.input, restoreMaskedAccountIds(record.input, applied.input));
  const after = evaluateWorkspaceInput(candidate);
  if (!after.ok) return fail("Patch rejected; workspace unchanged.", validationFailureExtra(after.issues, head.head));
  const hubTaxYear = hubTaxYearForWorkspace(root, ref);
  if (hubTaxYear !== undefined && after.evaluation.data.taxYear !== hubTaxYear)
    return fail("Cannot change taxYear on a hub-indexed workspace; create a new return instead.", { revision: head.head });
  const normalized = inputAfterEdit(record.input, normalizeWorkspaceInput(candidate, after.evaluation.data));
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  const beforeOutcome = evaluateWorkspaceInput(effective.input);
  const beforeEval = beforeOutcome.ok ? beforeOutcome.evaluation : null;
  const includeHistory = args.includeHistory !== false;
  if (same(record.input, normalized)) {
    const { input, sidecar, sidecarWarning } = effective;
    const opts = { historyLimit: 5, includeHistory, input, sidecar, sidecarWarning };
    return toolResult({ applied: 0, changes: [], delta: null, ...statusPayload(loaded.loaded, beforeEval ?? after.evaluation, opts) });
  }
  try {
    const confirmations = carryForwardConfirmations(record.confirmations, normalized);
    const next = appendWorkspaceEdit(ref, head.head, record, {
      parent: head.head,
      op: "patch",
      changes: applied.changes,
      input: normalized,
      ...(confirmations ? { confirmations } : {}),
      createdAt: now(),
    });
    const nextLoaded: WorkspaceLoaded = { ref, head: { head: next.revision, redo: [] }, record: next };
    const nextEffective = loadEffectiveWorkspaceInput(nextLoaded);
    const nextOutcome = evaluateWorkspaceInput(nextEffective.input);
    const nextEval = nextOutcome.ok ? nextOutcome.evaluation : after.evaluation;
    const { input, sidecar, sidecarWarning } = nextEffective;
    const opts = { historyLimit: 5, includeHistory, input, sidecar, sidecarWarning };
    return toolResult({
      applied: applied.changes.length,
      changes: applied.changes,
      ...clearedReviewedWarnings(effective.input, nextEffective.input),
      delta: deltaPayload(beforeEval, nextEval),
      ...statusPayload(nextLoaded, nextEval, opts),
    });
  } catch (err) {
    return fail(sanitizeStoreError(err), { revision: head.head, ...storeErrorFlags(err) });
  }
}

function stepWorkspace(direction: "undo" | "redo", args: Record<string, unknown>, root: string): McpToolCallResult {
  const steps = args.steps === undefined ? 1 : args.steps;
  if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 1 || steps > 100)
    return fail("steps must be an integer from 1 to 100.");
  const resolved = resolveExistingWorkspaceRef(args.workspace, root);
  if (!resolved.ok) return fail(resolved.error);
  const { ref } = resolved;
  try {
    return withWorkspaceLock(ref, () => {
      const currentHead = readHead(ref);
      if (!currentHead.ok) return fail(currentHead.error);
      const revError = checkExpectedRevision(args.expectedRevision, currentHead.value.head);
      if (revError) return fail(revError.error, revError.extra);
      const currentRecord = readRevision(ref, currentHead.value.head);
      if (!currentRecord.ok) return fail(currentRecord.error);
      const beforeEval = evaluateLoaded({ ref, head: currentHead.value, record: currentRecord.value });
      let { head, redo } = currentHead.value;
      redo = [...redo];
      let record = currentRecord.value;
      for (let step = 0; step < steps; step += 1) {
        const target = direction === "undo" ? record.parent : (redo.at(-1) ?? null);
        if (target === null) {
          if (step === 0) return fail(direction === "undo" ? "Nothing to undo." : "Nothing to redo.", { revision: head });
          break;
        }
        const next = readRevision(ref, target);
        if (!next.ok) return fail(next.error);
        if (direction === "undo") redo.push(head);
        else redo.pop();
        head = target;
        record = next.value;
      }
      const nextLoaded: WorkspaceLoaded = { ref, head: { head, redo }, record };
      if (!evaluateWorkspaceInput(record.input).ok) return fail("Target revision no longer validates.");
      const plan = planSidecarReconciliation(ref, record);
      const after = evaluateWorkspaceInput(plan.effective.input);
      if (!after.ok) return fail("Target revision no longer validates.");
      commitSidecarReconciliationUnlocked(ref, plan, () => writeHead(ref, nextLoaded.head));
      const opts = { historyLimit: 5, sidecarWarning: plan.effective.sidecarWarning, sidecar: plan.effective.sidecar };
      return toolResult({ delta: deltaPayload(beforeEval, after.evaluation), ...statusPayload(nextLoaded, after.evaluation, opts) });
    });
  } catch (err) {
    return fail(sanitizeStoreError(err), { ...storeErrorFlags(err) });
  }
}

function workspaceStatus(args: Record<string, unknown>, root: string, fullAccountIds: boolean): McpToolCallResult {
  if (invalidIncludeHistory(args.includeHistory)) return fail("includeHistory must be a boolean.");
  const loaded = loadWorkspace(args.workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  const outcome = evaluateWorkspaceInput(effective.input);
  if (!outcome.ok)
    return fail("Workspace input no longer validates; patch it to a valid TaxReturnInput.", validationFailureExtra(outcome.issues));
  const historyLimit =
    typeof args.historyLimit === "number" && Number.isInteger(args.historyLimit) ? Math.min(Math.max(args.historyLimit, 1), 500) : 20;
  const opts = {
    includeInput: args.includeInput === true,
    includeFields: args.includeFields === true,
    includeHistory: args.includeHistory !== false,
    historyLimit,
    sidecarWarning: effective.sidecarWarning,
    input: fullAccountIds ? effective.input : maskAccountIds(effective.input),
    sidecar: effective.sidecar,
  };
  return toolResult(statusPayload(loaded.loaded, outcome.evaluation, opts));
}

export async function dispatchWorkspaceTool(
  name: string,
  rawArgs: unknown,
  options: WorkspaceToolOptions = {},
): Promise<McpToolCallResult> {
  const args = isRecord(rawArgs) ? rawArgs : {};
  const root = options.root ?? defaultWorkspaceRoot();
  const now = options.now ?? (() => new Date().toISOString());
  if (exceedsComplexityLimits(rawArgs, LOCAL_COMPLEXITY_LIMITS)) return fail("Input exceeds maximum allowed length or complexity limits.");
  const intentCheck = validateIntent(args);
  if (!intentCheck.ok) return intentCheck.result;
  const { intent: _intent, ...cleanArgs } = args;
  try {
    switch (name) {
      case "taxharness_amend_return": {
        const resolved = await resolveLocalToolArgs("taxharness_amend_return", cleanArgs, root);
        if (!resolved.ok) return fail(resolved.error);
        return await amendReturn(resolved.args);
      }
      case "taxharness_roll_forward": {
        if (typeof cleanArgs.workspace !== "string" || typeof cleanArgs.rollForwardFrom !== "string" || Object.keys(cleanArgs).length !== 2)
          return fail("Supply only a new workspace and rollForwardFrom source.");
        const parentId = cleanArgs.rollForwardFrom;
        if (WORKSPACE_ID_PATTERN.test(parentId)) {
          try {
            if (readHubIndexAt(root).returns.some((entry) => entry.workspaceId === parentId)) {
              const label = LabelSchema.safeParse(cleanArgs.workspace);
              if (!label.success) return fail("Invalid label for rolled-forward hub return.");
              const { entry, preview } = rollForwardHubReturn(root, parentId, { label: label.data, now: now() });
              const { sourceYear, targetYear, rows, totals, warnings, digest, seed } = preview;
              const continuity = {
                sourceYear,
                provenance: "prior_workspace",
                expectedDocuments: seed.carryoverLedger?.expectedDocuments?.length ?? 0,
                warningCount: warnings.length,
                review: LEDGER_REVIEW,
              };
              const summary = { sourceYear, targetYear, rows, totals, warnings, digest };
              return toolResult({ created: true, workspace: entry.workspaceId, revision: 1, entry, preview: summary, continuity });
            }
          } catch (err) {
            if (err instanceof HubNotFoundError || err instanceof HubRuleError) return fail(err.message);
            throw err;
          }
        }
        const result = await openWorkspace(cleanArgs, root, now);
        if (result.isError || !result.structuredContent) return fail("Cannot create next-year draft. Verify source and unused target.");
        const { created, revision, continuity } = result.structuredContent;
        return toolResult({ created, revision, continuity });
      }
      case "taxharness_workspace_open":
        return await openWorkspace(cleanArgs, root, now);
      case "taxharness_workspace_patch":
        return patchWorkspace(cleanArgs, root, now);
      case "taxharness_workspace_undo":
        return stepWorkspace("undo", cleanArgs, root);
      case "taxharness_workspace_redo":
        return stepWorkspace("redo", cleanArgs, root);
      case "taxharness_workspace_status":
        return workspaceStatus(cleanArgs, root, options.fullAccountIds === true);
      case "taxharness_workspace_export_snapshot":
        return await exportWorkspaceSnapshot(cleanArgs, root, now);
      case "taxharness_workspace_export_carryforward":
        return exportWorkspaceCarryforward(cleanArgs, root);
      case "taxharness_workspace_confirm":
        return confirmWorkspaceFindings(cleanArgs, root, now);
      default:
        return HUB_TOOL_NAMES.has(name) ? await dispatchHubTool(name, cleanArgs, root, now) : fail("Unknown workspace tool.");
    }
  } catch (err) {
    return fail(sanitizeStoreError(err), storeErrorFlags(err));
  }
}

export function readWorkspaceInput(raw: unknown, root = defaultWorkspaceRoot(), revision?: unknown) {
  const loaded = loadWorkspace(raw, root);
  if (!loaded.ok) return loaded;
  if (revision === undefined) return readEffectiveWorkspaceInput(loaded.loaded);
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1)
    return { ok: false as const, error: "revision must be a positive integer." };
  const record = readRevision(loaded.loaded.ref, revision);
  return record.ok ? { ok: true as const, input: record.value.input } : { ok: false as const, error: "Workspace revision not found." };
}

export function withLocalWorkspaceSchema(tool: McpToolDefinition): McpToolDefinition {
  const schema = tool.inputSchema;
  if (!INPUT_PATH_TOOLS.has(tool.name) || !isRecord(schema.properties) || !("inputPath" in schema.properties)) return tool;
  return { ...tool, inputSchema: { ...schema, properties: { ...schema.properties, workspace: WORKSPACE_PROPERTY } } };
}

export async function resolveLocalToolArgs(toolName: string, rawArgs: unknown, root = defaultWorkspaceRoot()) {
  if (!isRecord(rawArgs) || !INPUT_PATH_TOOLS.has(toolName) || rawArgs.workspace === undefined)
    return resolveLocalInputPathArgs(toolName, rawArgs);
  if (rawArgs.input !== undefined || rawArgs.inputPath !== undefined)
    return { ok: false as const, error: "Provide only one of input, inputPath, or workspace." };
  const loaded = loadWorkspace(rawArgs.workspace, root);
  return loaded.ok ? hydrateWorkspaceToolArgs(toolName, rawArgs, loaded.loaded) : loaded;
}

export async function dispatchLocalInterview(rawArgs: unknown, root = defaultWorkspaceRoot()): Promise<McpToolCallResult> {
  return dispatchLocalInterviewTool(rawArgs, resolveLocalToolArgs, root);
}
