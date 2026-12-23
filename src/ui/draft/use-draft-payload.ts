import { useMemo } from "react";
import type { PageAuditRecord } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../tax/index.js";
import { sanitizeImportSources } from "../../workspace/import-sources.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import type { ReturnImportSources, ReturnImportWarnings } from "./return-state.js";
import type { DraftPayload } from "./use-debounced-draft-save.js";

interface DraftPayloadOptions {
  taxInput: TaxReturnInputDraft | null;
  isSample: boolean;
  options: ReturnOptions;
  confirmations: Readonly<Record<string, string>>;
  importWarnings: ReturnImportWarnings;
  deferredCategories: string[];
  checkedTransferLines: string[];
  expectedIncomeTypes: string[];
  filingProgress?: DraftPayload["filingProgress"];
  inventory?: DraftPayload["inventory"];
  answers?: DraftPayload["answers"];
  importSources?: ReturnImportSources;
  audit?: readonly PageAuditRecord[];
  priorSummary?: PriorYearReturnSummary | null;
}

export function hasPreReturnPlanningData({
  answers,
  inventory,
  expectedIncomeTypes,
  filingProgress,
}: Pick<DraftPayloadOptions, "answers" | "inventory" | "expectedIncomeTypes" | "filingProgress">): boolean {
  if (answers && Object.values(answers).some((value) => value !== undefined)) return true;
  if (inventory && inventory.length > 0) return true;
  if (expectedIncomeTypes.length > 0) return true;
  if (filingProgress && Object.keys(filingProgress).length > 0) return true;
  return false;
}

export function buildDraftPayload({
  taxInput,
  isSample,
  options,
  confirmations,
  importWarnings,
  deferredCategories,
  checkedTransferLines,
  expectedIncomeTypes,
  answers,
  inventory,
  filingProgress,
  importSources,
  audit,
  priorSummary,
}: DraftPayloadOptions): DraftPayload | null {
  if (isSample) return null;
  const hasPlanning = hasPreReturnPlanningData({ answers, inventory, expectedIncomeTypes, filingProgress });
  if (!taxInput && !hasPlanning) return null;
  const persistedSources = sanitizeImportSources(importSources);
  return {
    taxInput,
    options: {
      taxYear: options.taxYear,
      filingStatus: options.filingStatus,
      state: options.state,
      roundingMode: options.roundingMode,
      ...(options.filingStatus === "mfj" && options.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
    },
    confirmations: { ...confirmations },
    importWarnings,
    deferredCategories,
    checkedTransferLines,
    expectedIncomeTypes,
    answers,
    inventory,
    filingProgress,
    ...(persistedSources ? { importSources: persistedSources } : {}),
    ...(audit && audit.length > 0 ? { audit } : {}),
    ...(priorSummary ? { priorSummary } : {}),
  };
}

export function useDraftPayload({
  taxInput,
  isSample,
  options,
  confirmations,
  importWarnings,
  deferredCategories,
  checkedTransferLines,
  expectedIncomeTypes,
  answers,
  inventory,
  filingProgress,
  importSources,
  audit,
  priorSummary,
}: DraftPayloadOptions): DraftPayload | null {
  const { taxYear, filingStatus, state, roundingMode, qualifyingSurvivingSpouse } = options;
  return useMemo(
    () =>
      buildDraftPayload({
        taxInput,
        isSample,
        options: { taxYear, filingStatus, state, roundingMode, qualifyingSurvivingSpouse },
        confirmations,
        importWarnings,
        deferredCategories,
        checkedTransferLines,
        expectedIncomeTypes,
        answers,
        inventory,
        filingProgress,
        importSources,
        audit,
        priorSummary,
      }),
    [
      taxInput,
      isSample,
      taxYear,
      filingStatus,
      state,
      roundingMode,
      qualifyingSurvivingSpouse,
      confirmations,
      importWarnings,
      deferredCategories,
      checkedTransferLines,
      expectedIncomeTypes,
      answers,
      inventory,
      filingProgress,
      importSources,
      audit,
      priorSummary,
    ],
  );
}
