import {
  applyReviewedWarningEdits,
  applyWorkspaceConfirmations,
  buildNextConfirmations,
  type ConfirmArgs,
  ConfirmArgsSchema,
  hasFilingProgressUpdate,
  validateConfirmableWarningCodes,
} from "../../workspace/confirmations.js";
import { isRecord } from "../../workspace/fs-safe.js";
import { CARRYOVER_CONFIRM_STEP, reviewCarryoverLedger } from "../../workspace/ledger-review.js";
import type { WorkspaceRef } from "../../workspace/store.js";
import { carryForwardProvenance } from "../../workspace/submitted-provenance.js";
import { same } from "../../workspace/three-way-merge.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import {
  commitRevisionWithSidecar,
  inputAfterEdit,
  loadWorkspaceBaseline,
  normalizeWorkspaceInput,
  type SidecarUpdater,
} from "./binding.js";
import { evaluateWorkspaceInput } from "./eval.js";
import { activeConfirmableWarnings } from "./ingest-warnings.js";
import { validationFailureExtra } from "./patch-diagnostics.js";
import { loadEffectiveWorkspaceInput, type WorkspaceSidecar } from "./sidecar.js";

function omitSidecarConfirmations(sidecar: WorkspaceSidecar): WorkspaceSidecar {
  const { confirmations: _legacy, ...rest } = sidecar;
  return rest;
}

function recordFilingProgressOnly(
  ref: WorkspaceRef,
  revision: number,
  input: Record<string, unknown>,
  update: ConfirmArgs["filingProgress"],
): McpToolCallResult {
  const progress = commitRevisionWithSidecar(ref, revision, null, (current) => ({
    ...current,
    filingProgress: { ...current.filingProgress, ...update },
  }));
  if (!progress.ok) return toolResult({ error: progress.error, revision }, true);
  const unread = Array.isArray(input.unreadPages) ? input.unreadPages.length : 0;
  return toolResult({ workspace: ref.id, revision, remainingUnreadPages: unread, filingProgress: progress.sidecar?.filingProgress });
}

function rejectWarningCode(reason: string, parameter: string, rawArgs: Record<string, unknown>, root: string): McpToolCallResult {
  const error = reason.replace("via reviewedWarnings", `via ${parameter}`);
  const baseline = loadWorkspaceBaseline({ workspace: rawArgs.workspace }, "input", root);
  if (!baseline.ok || !baseline.loaded) return toolResult({ error }, true);
  const { input, sidecar } = loadEffectiveWorkspaceInput(baseline.loaded);
  const evaluated = evaluateWorkspaceInput(input);
  if (!evaluated.ok) return toolResult({ error }, true);
  const active = activeConfirmableWarnings(sidecar, baseline.loaded, input, evaluated.evaluation.report);
  const listed = active.length > 0 ? active.join(", ") : "none";
  return toolResult({ error: `${error} Active confirmable warnings: ${listed}.`, activeConfirmableWarnings: active }, true);
}

export function confirmWorkspaceFindings(
  rawArgs: Record<string, unknown>,
  root: string,
  now: () => string = () => new Date().toISOString(),
): McpToolCallResult {
  const parsedArgs = ConfirmArgsSchema.safeParse(rawArgs);
  if (!parsedArgs.success) {
    const invalidFields = [...new Set(parsedArgs.error.issues.flatMap(({ path }) => (typeof path[0] === "string" ? [path[0]] : [])))];
    const nextStep = invalidFields.includes("confirmCarryoverLedger") ? ` ${CARRYOVER_CONFIRM_STEP}` : "";
    return toolResult({ error: `Invalid workspace confirmation arguments.${nextStep}`, invalidFields }, true);
  }
  const { confirmWarnings, unconfirmWarnings, filingProgress, confirmCarryoverLedger, ...confirmArgs } = parsedArgs.data;
  const hasWarningEdits = Boolean(confirmWarnings?.length || unconfirmWarnings?.length);
  const hasFilingProgress = hasFilingProgressUpdate(parsedArgs.data);
  const hasConfirmationEdits = Boolean(
    confirmArgs.resolveUnreadPageIndices?.length ||
      confirmArgs.resolveUnreadPages?.length ||
      confirmArgs.confirmW2Owners?.length ||
      confirmArgs.reviewedWarnings?.length ||
      confirmCarryoverLedger ||
      hasWarningEdits,
  );
  if (!hasConfirmationEdits && !hasFilingProgress) {
    return toolResult(
      { error: "Provide at least one unread page, W-2 owner, confirmable warning, carryover ledger review, or filing progress update." },
      true,
    );
  }
  const toConfirm = [...(confirmWarnings ?? []), ...(confirmArgs.reviewedWarnings ?? [])];
  for (const codes of [toConfirm, unconfirmWarnings]) {
    const checked = validateConfirmableWarningCodes(codes);
    if (!checked.ok) return rejectWarningCode(checked.error, codes === toConfirm ? "confirmWarnings" : "unconfirmWarnings", rawArgs, root);
  }
  const overlap = toConfirm.find((code) => unconfirmWarnings?.includes(code));
  if (overlap) return toolResult({ error: `Cannot both confirm and unconfirm warning code "${overlap}" in the same call.` }, true);
  const baseline = loadWorkspaceBaseline(parsedArgs.data, "input", root);
  if (!baseline.ok) return toolResult({ error: baseline.error, ...(baseline.extra ?? {}) }, true);
  const loaded = baseline.loaded;
  if (!loaded) return toolResult({ error: "Workspace not found; create it with taxharness_workspace_open." }, true);
  const effective = loadEffectiveWorkspaceInput(loaded);
  const existing = effective.confirmations;
  const warningEdited = hasWarningEdits
    ? applyReviewedWarningEdits(effective.input, confirmWarnings, unconfirmWarnings, existing?.reviewedWarnings ?? [])
    : null;
  const ledgerReview = confirmCarryoverLedger
    ? reviewCarryoverLedger(warningEdited?.input ?? effective.input, confirmCarryoverLedger)
    : null;
  if (ledgerReview && !ledgerReview.ok) return toolResult({ error: ledgerReview.error, revision: loaded.head.head }, true);
  const baseInput = ledgerReview?.input ?? warningEdited?.input ?? effective.input;
  const baseConfirmations = (() => {
    if (!existing || !warningEdited) return existing;
    const { reviewedWarnings: _folded, ...rest } = existing;
    return rest;
  })();
  if (!hasConfirmationEdits) return recordFilingProgressOnly(loaded.ref, loaded.head.head, effective.input, filingProgress);
  const merged = buildNextConfirmations(baseInput, loaded.head.head, confirmArgs, baseConfirmations);
  if (!merged.ok) return toolResult({ error: merged.error }, true);
  const applied = applyWorkspaceConfirmations(baseInput, merged.confirmations, loaded.head.head);
  const afterEdit = inputAfterEdit(effective.input, applied);
  const edited = ledgerReview ? { ...afterEdit, carryoverLedger: ledgerReview.input.carryoverLedger } : afterEdit;
  const reset = applied.reviewedWarnings !== undefined && edited.reviewedWarnings === undefined;
  const nextInput = reset && toConfirm.length ? { ...edited, reviewedWarnings: [...new Set(toConfirm)] } : edited;
  const { reviewedWarnings: _previous, ...otherConfirmations } = merged.confirmations;
  const confirmations = reset
    ? { ...otherConfirmations, ...(confirmArgs.reviewedWarnings?.length ? { reviewedWarnings: confirmArgs.reviewedWarnings } : {}) }
    : merged.confirmations;
  const evaluated = evaluateWorkspaceInput(nextInput);
  if (!evaluated.ok) {
    return toolResult(
      { error: "Confirmed TaxReturnInput is invalid; workspace unchanged.", ...validationFailureExtra(evaluated.issues) },
      true,
    );
  }
  const normalized = normalizeWorkspaceInput(nextInput, evaluated.evaluation.data);
  if (same(loaded.record.input, normalized)) {
    const currentProgress = effective.sidecar?.filingProgress ?? {};
    const filingProgressChanged = hasFilingProgress && !same(currentProgress, { ...currentProgress, ...filingProgress });
    if (filingProgressChanged) return recordFilingProgressOnly(loaded.ref, loaded.head.head, effective.input, filingProgress);
    return toolResult({ error: "Confirmation made no changes to the workspace.", revision: loaded.head.head }, true);
  }
  const editChanges = warningEdited
    ? [
        {
          op: "confirm_warnings",
          ...(confirmWarnings?.length ? { confirmWarnings } : {}),
          ...(unconfirmWarnings?.length ? { unconfirmWarnings } : {}),
        },
        ...merged.changes,
      ]
    : merged.changes;
  const changes = ledgerReview?.ok ? [...editChanges, ledgerReview.change] : editChanges;
  const submittedProvenance = carryForwardProvenance(loaded.record.submittedProvenance, normalized);
  const stripLegacy = Boolean(effective.sidecar?.confirmations);
  const updateSidecar: SidecarUpdater | undefined =
    hasFilingProgress || stripLegacy
      ? (current) => {
          const base = stripLegacy ? omitSidecarConfirmations(current) : current;
          return hasFilingProgress ? { ...base, filingProgress: { ...(base.filingProgress ?? {}), ...filingProgress } } : base;
        }
      : undefined;
  const committed = commitRevisionWithSidecar(
    loaded.ref,
    loaded.head.head,
    {
      parent: loaded.head.head,
      op: "confirm",
      changes,
      input: normalized,
      confirmations,
      ...(submittedProvenance ? { submittedProvenance } : {}),
      createdAt: now(),
    },
    updateSidecar,
  );
  if (!committed.ok || !committed.record) {
    return toolResult(
      {
        error: committed.ok ? "Failed to commit workspace confirmation." : committed.error,
        revision: loaded.head.head,
        ...(committed.ok ? {} : (committed.extra ?? {})),
      },
      true,
    );
  }
  const remainingUnreadPages = Array.isArray(normalized.unreadPages) ? normalized.unreadPages.length : 0;
  const unconfirmedW2Ids = (Array.isArray(normalized.w2s) ? normalized.w2s : [])
    .filter((row): row is Record<string, unknown> => isRecord(row) && row.ownerUncertain === true && typeof row.id === "string")
    .map((row) => String(row.id));
  const effectiveReviewed = Array.isArray(normalized.reviewedWarnings)
    ? normalized.reviewedWarnings.filter((entry): entry is string => typeof entry === "string")
    : [];
  return toolResult({
    workspace: loaded.ref.id,
    revision: committed.record.revision,
    confirmations,
    remainingUnreadPages,
    unconfirmedW2Ids,
    reviewedWarnings: effectiveReviewed,
    activeConfirmableWarnings: activeConfirmableWarnings(
      committed.sidecar,
      { ref: loaded.ref, head: { head: committed.record.revision, redo: [] }, record: committed.record },
      normalized,
      evaluated.evaluation.report,
    ),
    ...(ledgerReview?.ok ? { carryoverLedgerReviewed: true } : {}),
    ...(hasFilingProgress ? { filingProgress: committed.sidecar?.filingProgress ?? {} } : {}),
  });
}
