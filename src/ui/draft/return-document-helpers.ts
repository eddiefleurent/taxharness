import {
  EXTRACTION_REVIEW_CODE,
  type ExtractionReviewFacts,
  evaluateExportReadiness,
  extractionReviewReadiness,
  isWarningReviewed,
} from "../../export/export-readiness.js";
import type { PageAuditRecord, RecordSources } from "../../pipeline/types.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { type FilingReadiness, filingReadiness } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { stateSupport } from "../../tax/states/client.js";
import { structuralEqual } from "../../workspace/return-edits.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { activeStateCodes } from "../shared/return-guide.js";
import type { ReturnImportSources, ReturnImportWarnings } from "../shared/return-import-types.js";
import { type ReviewFinding, reviewFindingsForW2s } from "../shared/review-findings.js";
import { emptyInfoReturns } from "./info-returns-edits.js";
import { sampleFor } from "./sample-return.js";
import { mergeServerReadiness } from "./server-readiness.js";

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
export const EMPTY_CONFIRMATIONS: Readonly<Record<string, string>> = {};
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

export function workspaceDocumentReadiness(
  taxInput: TaxReturnInputDraft | null,
  result: TaxCalculationResult | null,
  state: StateCode | null,
  serverReadiness?: FilingReadiness | null,
  extractionReviews: readonly ExtractionReviewFacts[] = [],
  sidecarError?: string,
) {
  const stateView = workspaceStateView(taxInput, state);
  const parsed = taxInput ? TaxReturnInputSchema.safeParse(taxInput) : null;
  const pending = taxInput && isWarningReviewed(taxInput, EXTRACTION_REVIEW_CODE) ? [] : extractionReviews;
  const { reasons, manualSteps } = extractionReviewReadiness(pending);
  const sidecarReasons = sidecarError
    ? [
        {
          code: "sidecar_corrupt",
          confirmable: false,
          message: "Export is blocked because this return's saved review records could not be read.",
        },
      ]
    : [];
  const additionalReasons = [...sidecarReasons, ...reasons];
  const local = result
    ? taxInput && parsed?.success
      ? evaluateExportReadiness(taxInput, result, { parsedInput: parsed.data, additionalReasons, manualSteps }).readiness
      : filingReadiness(taxInput ?? undefined, result, additionalReasons, { manualSteps })
    : null;
  const readiness = mergeServerReadiness(local, serverReadiness ?? null);
  return { ...stateView, readiness };
}

export function retainConfirmations(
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
