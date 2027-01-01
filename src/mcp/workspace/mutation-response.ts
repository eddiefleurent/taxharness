import { type WorkspaceLoadedState, workspaceHistory } from "./binding.js";
import type { WorkspaceEvaluation } from "./eval.js";
import { sidecarStatusFields } from "./ingest-warnings.js";
import type { WorkspaceSidecar } from "./sidecar.js";

interface MutationResponseOptions {
  includeHistory?: boolean;
  input?: Record<string, unknown>;
  sidecar?: WorkspaceSidecar | null;
  sidecarWarning?: string;
}

function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function compactMutationPayload(
  loaded: WorkspaceLoadedState,
  evaluation: WorkspaceEvaluation,
  options: MutationResponseOptions = {},
): Record<string, unknown> {
  const includeHistory = options.includeHistory === true;
  const hist = workspaceHistory(loaded, includeHistory ? 5 : 1);
  const input = options.input ?? loaded.record.input;
  const fields = sidecarStatusFields(options.sidecar, loaded, input, evaluation.report, options.sidecarWarning);
  const ingestWarningCount = countOf(fields.ingestWarnings);
  const needsReviewCount = countOf(fields.needs_review);
  const confirmableWarningCount = countOf(fields.confirmableWarnings);
  return {
    workspace: loaded.ref.id,
    revision: loaded.head.head,
    parentRevision: loaded.record.parent,
    canUndo: hist.canUndo,
    canRedo: loaded.head.redo.length > 0,
    redoCount: loaded.head.redo.length,
    filingReadiness: fields.filingReadiness,
    readiness: {
      blockingReasonCount: countOf(fields.blockingReasons),
      manualStepCount: countOf(fields.manualSteps),
      warningCount: countOf(fields.warnings),
      invariantCount: countOf(fields.invariants),
      ...(needsReviewCount > 0 ? { needsReviewCount } : {}),
      ...(ingestWarningCount > 0 ? { ingestWarningCount } : {}),
      ...(confirmableWarningCount > 0 ? { confirmableWarningCount } : {}),
    },
    ...(options.sidecarWarning ? { sidecarStatus: "corrupt", sidecarWarning: options.sidecarWarning } : {}),
    ...(includeHistory ? { history: hist.entries } : {}),
    ...(includeHistory && hist.missingParent !== null
      ? { historyWarning: `Revision history stopped early: parent revision ${hist.missingParent} is missing or unreadable.` }
      : {}),
  };
}

export function compactOpenPayload(status: Record<string, unknown>, loaded: WorkspaceLoadedState): Record<string, unknown> {
  const { redoRevisions: _redoRevisions, ...rest } = status;
  return { ...rest, parentRevision: loaded.record.parent, redoCount: loaded.head.redo.length };
}
