import { evaluateExportReadiness } from "../../export/export-readiness.js";
import type { PageAuditRecord, RecordSources } from "../../pipeline/types.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { type FilingReadiness, filingReadiness, isTemplateOutageOnlyReadiness } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { stateSupport } from "../../tax/states/client.js";
import { applyInteractiveReturnEdit, structuralEqual } from "../../workspace/return-edits.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { activeStateCodes } from "../shared/return-guide.js";
import type { ReturnImportSources, ReturnImportWarnings } from "../shared/return-import-types.js";
import { type ReviewFinding, reviewFindingsForW2s } from "../shared/review-findings.js";
import { emptyInfoReturns } from "./info-returns-edits.js";
import { type IngestBatch, mergeIngestBatch } from "./return-merge.js";
import { sampleFor } from "./sample-return.js";

export type { ReturnImportSources, ReturnImportWarnings };
export type ReturnDocumentState =
  | { kind: "empty"; reviewVersion: number }
  | {
      kind: "loaded";
      reviewVersion: number;
      taxInput: TaxReturnInputDraft;
      result: TaxCalculationResult | null;
      past: readonly TaxReturnInputDraft[];
      future: readonly TaxReturnInputDraft[];
      previousResult: TaxCalculationResult | null;
      previousInput?: TaxReturnInputDraft | undefined;
      audit: readonly PageAuditRecord[];
      importSources?: ReturnImportSources;
      confirmations: Readonly<Record<string, string>>;
      importWarnings: ReturnImportWarnings;
      totalCostUsd: number;
      isSample: boolean;
      serverReadiness?: FilingReadiness | null;
      serverReadinessEpoch?: number;
      stashedForm1098s?: TaxReturnInputDraft["form1098s"];
    };
interface InitialReturnDocumentOptions {
  taxInput: TaxReturnInputDraft;
  result: TaxCalculationResult | null;
  audit?: readonly PageAuditRecord[];
  importSources?: ReturnImportSources;
  confirmations?: Readonly<Record<string, string>>;
  importWarnings?: ReturnImportWarnings;
  totalCostUsd?: number;
  isSample?: boolean;
}
export const INITIAL_RETURN_DOCUMENT: ReturnDocumentState = { kind: "empty", reviewVersion: 0 };

const EMPTY_AUDIT: readonly PageAuditRecord[] = [];
const EMPTY_CONFIRMATIONS: Readonly<Record<string, string>> = {};
const EMPTY_WARNINGS: ReturnImportWarnings = [];

export function returnDocumentView(doc: ReturnDocumentState) {
  if (doc.kind === "empty") {
    return {
      reviewVersion: doc.reviewVersion,
      taxInput: null,
      result: null,
      canUndo: false,
      canRedo: false,
      previousResult: null,
      previousInput: undefined,
      audit: EMPTY_AUDIT,
      importSources: undefined,
      confirmations: EMPTY_CONFIRMATIONS,
      importWarnings: EMPTY_WARNINGS,
      totalCostUsd: null,
      isSample: false,
      serverReadiness: null,
      serverReadinessEpoch: 0,
    };
  }
  return {
    reviewVersion: doc.reviewVersion,
    taxInput: doc.taxInput,
    result: doc.result,
    canUndo: doc.past.length > 0,
    canRedo: doc.future.length > 0,
    previousResult: doc.previousResult,
    previousInput: doc.previousInput,
    audit: doc.audit,
    importSources: doc.importSources,
    confirmations: doc.confirmations,
    importWarnings: doc.importWarnings,
    totalCostUsd: doc.totalCostUsd,
    isSample: doc.isSample,
    serverReadiness: doc.serverReadiness ?? null,
    serverReadinessEpoch: doc.serverReadinessEpoch ?? 0,
  };
}

export function createInitialReturnDocument(initial: InitialReturnDocumentOptions | null): ReturnDocumentState {
  if (!initial) return INITIAL_RETURN_DOCUMENT;
  return {
    kind: "loaded",
    reviewVersion: 0,
    taxInput: initial.taxInput,
    result: initial.result,
    past: [],
    future: [],
    previousResult: null,
    audit: initial.audit ?? [],
    ...(initial.importSources ? { importSources: initial.importSources } : {}),
    confirmations: initial.confirmations ?? EMPTY_CONFIRMATIONS,
    importWarnings: initial.importWarnings ?? [],
    totalCostUsd: initial.totalCostUsd ?? 0,
    isSample: initial.isSample ?? false,
  };
}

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

export function createBlankReturnInput(
  options:
    | ReturnOptions
    | {
        taxYear: ReturnOptions["taxYear"];
        filingStatus: ReturnOptions["filingStatus"] | null;
        state: ReturnOptions["state"] | null;
        roundingMode: ReturnOptions["roundingMode"];
        qualifyingSurvivingSpouse?: boolean;
      },
): TaxReturnInputDraft {
  if (!options.filingStatus || !options.state) {
    throw new Error("Confirm filing status and resident state before starting a blank return.");
  }
  return {
    taxYear: options.taxYear,
    filingStatus: options.filingStatus,
    state: options.state,
    roundingMode: options.roundingMode,
    ...(options.filingStatus === "mfj" && options.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    ...emptyInfoReturns(),
    capitalLots: [],
  };
}

export function optionsFromInput(input: TaxReturnInputDraft, fallback: ReturnOptions): ReturnOptions {
  const filingStatus = input.filingStatus ?? fallback.filingStatus;
  return {
    taxYear: input.taxYear,
    filingStatus,
    state: input.state ?? fallback.state,
    roundingMode: input.roundingMode ?? fallback.roundingMode,
    ...(filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
  };
}

function workspaceStateView(taxInput: TaxReturnInputDraft | null, state: StateCode | null) {
  const activeStates = taxInput ? activeStateCodes(taxInput) : state === null || state === "none" ? [] : [state];
  const calculatedStates = activeStates.filter((code) => stateSupport(code) === "calculated");
  return {
    calculatedStates,
    stateCalculated: calculatedStates.length > 0,
    headerState: state === null ? (activeStates[0] ?? null) : state === "none" ? (activeStates[0] ?? state) : state,
  };
}

function mergeServerReadiness(local: FilingReadiness | null, server: FilingReadiness | null): FilingReadiness | null {
  if (!server) return local;
  if (!local) return server;
  const seen = new Set<string>();
  const reasons = [...server.reasons, ...local.reasons].filter((item) => {
    const key = `${item.code}\u0000${item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const stepSeen = new Set<string>();
  const manualSteps = [...server.manualSteps, ...local.manualSteps].filter((item) => {
    const key = `${item.code}\u0000${item.message}`;
    if (stepSeen.has(key)) return false;
    stepSeen.add(key);
    return true;
  });
  return { status: server.status === "draft" || local.status === "draft" || reasons.length > 0 ? "draft" : "ready", reasons, manualSteps };
}

export function workspaceDocumentReadiness(
  taxInput: TaxReturnInputDraft | null,
  result: TaxCalculationResult | null,
  state: StateCode | null,
  serverReadiness?: FilingReadiness | null,
) {
  const stateView = workspaceStateView(taxInput, state);
  const parsed = taxInput ? TaxReturnInputSchema.safeParse(taxInput) : null;
  const local = result
    ? taxInput && parsed?.success
      ? evaluateExportReadiness(taxInput, result, { parsedInput: parsed.data }).readiness
      : filingReadiness(taxInput ?? undefined, result)
    : null;
  const readiness = mergeServerReadiness(local, serverReadiness ?? null);
  return { ...stateView, readiness };
}

function retainConfirmations(
  confirmations: Readonly<Record<string, string>> | undefined,
  w2s: TaxReturnInputDraft["w2s"],
  audit: readonly PageAuditRecord[],
  records: RecordSources | undefined,
): Readonly<Record<string, string>> {
  if (!confirmations || Object.keys(confirmations).length === 0) return EMPTY_CONFIRMATIONS;
  const kept = reviewFindingsForW2s(w2s, audit, records)
    .filter((f) => Object.hasOwn(confirmations, f.key) && confirmations[f.key] === f.context)
    .map((f) => [f.key, f.context] as const);
  return kept.length > 0 ? Object.fromEntries(kept) : EMPTY_CONFIRMATIONS;
}

export function workspaceOpenFindings(
  hasReturn: boolean,
  w2s: TaxReturnInputDraft["w2s"],
  audit: readonly PageAuditRecord[],
  confirmations: Readonly<Record<string, string>>,
  records: RecordSources | undefined,
): ReviewFinding[] {
  if (!hasReturn) return [];
  return reviewFindingsForW2s(w2s, audit, records).filter((finding) => confirmations[finding.key] !== finding.context);
}

export function isPristineSample(taxInput: TaxReturnInputDraft): boolean {
  return structuralEqual(
    taxInput,
    sampleFor({
      taxYear: taxInput.taxYear,
      filingStatus: taxInput.filingStatus ?? "mfj",
      state: taxInput.state ?? "none",
      roundingMode: taxInput.roundingMode ?? "cents",
    }),
  );
}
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
