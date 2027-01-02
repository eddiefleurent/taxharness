import { carryForwardConfirmations } from "../../workspace/confirmations.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { sanitizeStoreError, storeErrorFlags, WorkspaceConflictError } from "../../workspace/lock.js";
import { readRevision } from "../../workspace/revisions.js";
import { isRecord, mergeInputs, same } from "../../workspace/three-way-merge.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { exceedsComplexityLimits } from "../core/sanitize.js";
import { appendWorkspaceEdit, hubTaxYearForWorkspace, inputAfterEdit } from "./binding.js";
import { evaluateWorkspaceInput } from "./eval.js";
import { validationFailureExtra } from "./patch-diagnostics.js";
import { loadEffectiveWorkspaceInput } from "./sidecar.js";
import { deltaPayload, loadWorkspace, statusPayload, type WorkspaceLoaded } from "./tools.js";

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.filter((key) => !same(before[key], after[key])).map((target) => ({ op: "edit", target }));
}

function fail(error: string, extra: Record<string, unknown> = {}): McpToolCallResult {
  return toolResult({ error, ...extra }, true);
}

const HEAD_RACE_ATTEMPTS = 3;

export function editWorkspace(
  workspace: unknown,
  args: Record<string, unknown>,
  root: string,
  now: () => string = () => new Date().toISOString(),
): McpToolCallResult {
  if (exceedsComplexityLimits(args, LOCAL_COMPLEXITY_LIMITS)) return fail("Input exceeds maximum allowed length or complexity limits.");
  for (let attempt = 1; ; attempt += 1) {
    const outcome = editOnce(workspace, args, root, now, attempt === HEAD_RACE_ATTEMPTS);
    if (outcome !== "retry") return outcome;
  }
}

function editOnce(
  workspace: unknown,
  args: Record<string, unknown>,
  root: string,
  now: () => string,
  lastAttempt: boolean,
): McpToolCallResult | "retry" {
  const loaded = loadWorkspace(workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const current: WorkspaceLoaded = loaded.loaded;
  const { ref, head, record } = current;
  if (typeof args.baseRevision !== "number" || !Number.isInteger(args.baseRevision) || args.baseRevision < 1)
    return fail("baseRevision must be a positive integer.", { revision: head.head });
  if (!isRecord(args.input)) return fail("input must be an object.", { revision: head.head });
  let next: Record<string, unknown> = args.input;
  if (args.baseRevision !== head.head) {
    const base = readRevision(ref, args.baseRevision);
    if (!base.ok) return fail("baseRevision not found.", { revision: head.head });
    const merged = mergeInputs(base.value.input, record.input, args.input);
    if (!merged.ok)
      return fail("Edit conflicts with newer workspace changes; reload and retry.", {
        conflict: true,
        conflicts: merged.conflicts,
        revision: head.head,
      });
    next = merged.input;
  }
  const candidate = inputAfterEdit(record.input, next);
  const changes = changedFields(record.input, candidate);
  const beforeEffective = loadEffectiveWorkspaceInput(current);
  const beforeOutcome = evaluateWorkspaceInput(beforeEffective.input);
  const before = beforeOutcome.ok ? beforeOutcome.evaluation : null;
  if (changes.length === 0) {
    if (!before) return fail("Workspace input no longer validates; patch it to a valid TaxReturnInput.");
    const { input, sidecar, sidecarWarning } = beforeEffective;
    const opts = { includeInput: true, historyLimit: 5, input, sidecar, sidecarWarning };
    return toolResult({ applied: 0, changes, delta: null, ...statusPayload(current, before, opts) });
  }
  const after = evaluateWorkspaceInput(candidate);
  if (!after.ok) return fail("Edit rejected; workspace unchanged.", validationFailureExtra(after.issues, head.head));
  if (after.evaluation.data.taxYear !== record.input.taxYear) {
    const guard = hubTaxYearForWorkspace(root, ref);
    if (!guard.ok) return fail(guard.error, { revision: head.head, ...guard.extra });
    if (guard.taxYear !== undefined && after.evaluation.data.taxYear !== guard.taxYear)
      return fail("Cannot change taxYear on a hub-indexed workspace; create a new return instead.", { revision: head.head });
  }
  try {
    const confirmations = carryForwardConfirmations(record.confirmations, candidate);
    const appended = appendWorkspaceEdit(ref, head.head, record, {
      parent: head.head,
      op: "edit",
      changes,
      input: candidate,
      ...(confirmations ? { confirmations } : {}),
      createdAt: now(),
    });
    const nextLoaded: WorkspaceLoaded = { ref, head: { head: appended.revision, redo: [] }, record: appended };
    const nextEffective = loadEffectiveWorkspaceInput(nextLoaded);
    const nextOutcome = evaluateWorkspaceInput(nextEffective.input);
    const nextEval = nextOutcome.ok ? nextOutcome.evaluation : after.evaluation;
    const { input, sidecar, sidecarWarning } = nextEffective;
    const opts = { includeInput: true, historyLimit: 5, input, sidecar, sidecarWarning };
    return toolResult({
      applied: changes.length,
      changes,
      delta: deltaPayload(before, nextEval),
      ...statusPayload(nextLoaded, nextEval, opts),
    });
  } catch (err) {
    if (err instanceof WorkspaceConflictError && !lastAttempt) return "retry";
    return fail(sanitizeStoreError(err), { revision: head.head, ...storeErrorFlags(err) });
  }
}
