import { CARRYOVER_CONFIRM_STEP } from "../../workspace/ledger-review.js";
import { SETTABLE_FIELDS, WORKSPACE_COLLECTIONS } from "../../workspace/patch.js";
import { type WorkspaceLoadedState, workspaceHistory } from "./binding.js";
import { totalsOf, type WorkspaceEvaluation } from "./eval.js";
import { sidecarStatusFields } from "./ingest-warnings.js";
import { recordIdSummary } from "./record-ids.js";
import { type WorkspaceSidecar, workspaceFilingProgress } from "./sidecar.js";

export const LEDGER_REVIEW = `Inspect carryoverLedger.warnings with workspace_status includeInput before relying on balances. ${CARRYOVER_CONFIRM_STEP}`;

export function statusPayload(
  loaded: WorkspaceLoadedState,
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
