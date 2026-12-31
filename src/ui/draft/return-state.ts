import type { PageAuditRecord, RecordSources } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type FilingReadiness, isTemplateOutageOnlyReadiness } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { applyInteractiveReturnEdit, structuralEqual } from "../../workspace/return-edits.js";
import type { ReturnImportSources, ReturnImportWarnings } from "../shared/return-import-types.js";
import {
  createBlankReturnInput,
  createInitialReturnDocument,
  EMPTY_CONFIRMATIONS,
  INITIAL_RETURN_DOCUMENT,
  isPristineSample,
  optionsFromInput,
  type ReturnDocumentState,
  retainConfirmations,
  returnDocumentView,
  workspaceDocumentReadiness,
  workspaceOpenFindings,
} from "./return-document-helpers.js";
import { type IngestBatch, mergeIngestBatch } from "./return-merge.js";

export type { ReturnDocumentState, ReturnImportSources, ReturnImportWarnings };
export {
  createBlankReturnInput,
  createInitialReturnDocument,
  INITIAL_RETURN_DOCUMENT,
  isPristineSample,
  optionsFromInput,
  returnDocumentView,
  workspaceDocumentReadiness,
  workspaceOpenFindings,
};

export type ReturnDocumentAction =
  | {
      type: "replace";
      taxInput: TaxReturnInputDraft;
      result: TaxCalculationResult | null;
      audit?: readonly PageAuditRecord[];
      importSources?: ReturnImportSources;
      importWarnings?: ReturnImportWarnings;
      totalCostUsd?: number;
      confirmations?: Readonly<Record<string, string>>;
      isSample?: boolean;
    }
  | {
      type: "merge";
      batch: IngestBatch;
      options?: Partial<Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode" | "qualifyingSurvivingSpouse">>;
    }
  | { type: "clear" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "set_result"; result: TaxCalculationResult }
  | {
      type: "apply_calculation";
      taxInput: TaxReturnInputDraft;
      result: TaxCalculationResult | null;
      exact?: boolean;
      stashedForm1098s?: TaxReturnInputDraft["form1098s"];
    }
  | { type: "set_server_readiness"; readiness: FilingReadiness; submittedInput?: TaxReturnInputDraft; epoch?: number }
  | { type: "clear_server_readiness" }
  | { type: "confirm_finding"; key: string; context: string }
  | { type: "update_record_sources"; records: RecordSources };

export const MAX_UNDO_HISTORY = 50;

export function reduceReturnDocument(state: ReturnDocumentState, action: ReturnDocumentAction): ReturnDocumentState {
  switch (action.type) {
    case "replace":
      return {
        kind: "loaded",
        reviewVersion: state.reviewVersion + 1,
        taxInput: action.taxInput,
        result: action.result,
        past: [],
        future: [],
        previousResult: null,
        audit: action.audit ?? [],
        ...(action.importSources ? { importSources: action.importSources } : {}),
        confirmations: retainConfirmations(action.confirmations, action.taxInput.w2s, action.audit ?? [], action.importSources?.records),
        importWarnings: action.importWarnings ?? [],
        totalCostUsd: action.totalCostUsd ?? 0,
        isSample: action.isSample ?? false,
      };
    case "merge":
      return reduceMerge(state, action.batch, action.options);
    case "clear":
      if (state.kind === "empty") return state;
      return { kind: "empty", reviewVersion: state.reviewVersion + 1 };
    case "undo":
    case "redo": {
      if (state.kind !== "loaded") return state;
      const source = action.type === "undo" ? state.past : state.future;
      const target = source.at(-1);
      if (!target) return state;
      return {
        ...state,
        taxInput: target,
        result: null,
        previousResult: state.result ?? state.previousResult,
        previousInput: state.result ? state.taxInput : state.previousInput,
        past: action.type === "undo" ? source.slice(0, -1) : [...state.past, state.taxInput].slice(-MAX_UNDO_HISTORY),
        future: action.type === "redo" ? source.slice(0, -1) : [...state.future, state.taxInput].slice(-MAX_UNDO_HISTORY),
        confirmations: EMPTY_CONFIRMATIONS,
        serverReadiness: undefined,
        stashedForm1098s: undefined,
      };
    }
    case "set_result":
      if (state.kind !== "loaded") return state;
      return { ...state, result: action.result, serverReadiness: undefined };
    case "set_server_readiness":
      if (state.kind !== "loaded") return state;
      if (action.epoch !== undefined && action.epoch !== (state.serverReadinessEpoch ?? 0)) return state;
      if (action.submittedInput && !structuralEqual(action.submittedInput, state.taxInput)) return state;
      if (isTemplateOutageOnlyReadiness(action.readiness)) return state;
      return { ...state, serverReadiness: action.readiness };
    case "clear_server_readiness":
      if (state.kind !== "loaded") return state;
      return { ...state, serverReadiness: undefined, serverReadinessEpoch: (state.serverReadinessEpoch ?? 0) + 1 };
    case "apply_calculation": {
      if (state.kind !== "loaded") return state;
      const outcome = action.exact
        ? { taxInput: action.taxInput, stashedForm1098s: action.stashedForm1098s }
        : applyInteractiveReturnEdit(state.taxInput, action.taxInput, state.stashedForm1098s);
      const taxInput = outcome.taxInput;
      const changed = !structuralEqual(taxInput, state.taxInput);
      return {
        ...state,
        taxInput,
        stashedForm1098s: changed ? outcome.stashedForm1098s : state.stashedForm1098s,
        result: action.result,
        past: changed ? [...state.past, state.taxInput].slice(-MAX_UNDO_HISTORY) : state.past,
        future: changed ? [] : state.future,
        previousResult: action.result !== state.result ? (state.result ?? state.previousResult) : state.previousResult,
        previousInput: action.result !== state.result && state.result ? state.taxInput : state.previousInput,
        confirmations: retainConfirmations(state.confirmations, taxInput.w2s, state.audit, state.importSources?.records),
        serverReadiness: undefined,
      };
    }
    case "confirm_finding":
      if (state.kind !== "loaded") return state;
      if (Object.hasOwn(state.confirmations, action.key) && state.confirmations[action.key] === action.context) {
        return state;
      }
      return { ...state, confirmations: { ...state.confirmations, [action.key]: action.context } };
    case "update_record_sources":
      if (state.kind !== "loaded" || !state.importSources) return state;
      return { ...state, importSources: { ...state.importSources, records: action.records } };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

function reduceMerge(
  state: ReturnDocumentState,
  batch: IngestBatch,
  options: Partial<Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode" | "qualifyingSurvivingSpouse">> = {},
): ReturnDocumentState {
  if (state.kind !== "loaded" || state.isSample) {
    return reduceReturnDocument(state, {
      type: "replace",
      taxInput: { ...batch.taxInput, ...options },
      result: null,
      ...(batch.audit ? { audit: batch.audit } : {}),
      ...(batch.files
        ? { importSources: { files: batch.files, fileIntake: batch.fileIntake, ...(batch.records ? { records: batch.records } : {}) } }
        : {}),
      ...(batch.importWarnings ? { importWarnings: batch.importWarnings } : {}),
      totalCostUsd: batch.totalCostUsd ?? 0,
      isSample: false,
    });
  }
  const merged = mergeIngestBatch(state, batch);
  if (!merged.stats.changed) {
    return merged.totalCostUsd === state.totalCostUsd ? state : { ...state, totalCostUsd: merged.totalCostUsd };
  }
  return {
    kind: "loaded",
    reviewVersion: state.reviewVersion + 1,
    taxInput: merged.taxInput,
    result: null,
    past: [],
    future: [],
    previousResult: null,
    audit: merged.audit,
    ...(merged.importSources ? { importSources: merged.importSources } : {}),
    confirmations: EMPTY_CONFIRMATIONS,
    importWarnings: merged.importWarnings,
    totalCostUsd: merged.totalCostUsd,
    isSample: false,
  };
}
