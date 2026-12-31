import type { EngineWarningCode } from "../tax/core/engine-warning.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { type FilingReadinessOptions, type FilingReadinessReason, warningReadinessPolicy } from "../tax/index.js";
import { hasFormTemplateForYear } from "./acroform-manifest.js";
import { hasOfficialAcroFormTemplates } from "./acroform-years.js";
import { type ExportGateResult, evaluateExportGate } from "./export-gate.js";
import {
  attachedIrsFormSet,
  supportingFormDivergences,
  supportingTemplateKey,
  triggeredSupportingForms,
} from "./federal/supporting-forms.js";

const MAX_PAGES_IN_MESSAGE = 5;

export const EXTRACTION_REVIEW_CODE = "EXTRACTION_NEEDS_REVIEW" satisfies EngineWarningCode;

export interface ExtractionReview {
  code: string;
  message: string;
  pathDigest: string | null;
  pageNumber?: number;
  revision?: number;
  overflowCount?: number;
}

export function isWarningReviewed(input: { reviewedWarnings?: unknown }, code: string): boolean {
  return Array.isArray(input.reviewedWarnings) && input.reviewedWarnings.includes(code);
}

export type ExtractionReviewFacts = Pick<ExtractionReview, "pageNumber" | "overflowCount">;

export function extractionReviewSummary(reviews: readonly ExtractionReviewFacts[]): string {
  const pages = [...new Set(reviews.flatMap(({ pageNumber }) => (pageNumber === undefined ? [] : [pageNumber])))];
  const named = pages.slice(0, MAX_PAGES_IN_MESSAGE).map((page) => `page ${page}`);
  const where = [...named, ...(pages.length > named.length ? [`${pages.length - named.length} more`] : [])].join(", ");
  const older = reviews.reduce((sum, { overflowCount = 0 }) => sum + overflowCount, 0);
  const total = reviews.filter(({ overflowCount }) => overflowCount === undefined).length + older;
  const subject = total === 1 ? "1 extraction finding needs" : `${total} extraction findings need`;
  const unlisted =
    older > 0 ? ` ${older} older finding(s) are no longer listed individually; recheck every submitted source document.` : "";
  return `${subject} manual verification${where ? ` (${where})` : ""}.${unlisted} Check needs_review against the source, then call taxharness_workspace_confirm with confirmWarnings ["${EXTRACTION_REVIEW_CODE}"].`;
}

export function extractionReviewReadiness(reviews: readonly ExtractionReviewFacts[]): {
  reasons: FilingReadinessReason[];
  manualSteps: FilingReadinessReason[];
} {
  if (reviews.length === 0) return { reasons: [], manualSteps: [] };
  const policy = warningReadinessPolicy(EXTRACTION_REVIEW_CODE);
  const base = { code: EXTRACTION_REVIEW_CODE, confirmable: true, ...(policy?.confirmLabel ? { confirmLabel: policy.confirmLabel } : {}) };
  return {
    reasons: [{ ...base, message: extractionReviewSummary(reviews) }],
    manualSteps: policy?.manualStep ? [{ ...base, message: policy.manualStep }] : [],
  };
}

interface ExportReadinessOptions extends FilingReadinessOptions {
  readonly mode?: "official" | "transfer-sheet";
  readonly additionalReasons?: readonly FilingReadinessReason[];
  readonly parsedInput?: TaxReturnInput;
}

export function evaluateExportReadiness(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  options?: ExportReadinessOptions,
): ExportGateResult {
  const officialAcroFormApplies = hasOfficialAcroFormTemplates(input.taxYear) && options?.mode !== "transfer-sheet";
  const divergences = officialAcroFormApplies ? supportingFormDivergences(input, result, options?.parsedInput) : [];
  const divergedKeys = new Set(divergences.map(({ key }) => key));
  const additionalReasons = [...(options?.additionalReasons ?? []), ...divergences.map(({ reason }) => reason)];
  const attachedForms =
    options?.attachedForms !== undefined
      ? options.attachedForms
      : officialAcroFormApplies
        ? new Set([
            "f1040" as const,
            ...attachedIrsFormSet(
              triggeredSupportingForms(input, result, { parsedInput: options?.parsedInput }).filter(
                (key) => !divergedKeys.has(key) && hasFormTemplateForYear(input.taxYear, supportingTemplateKey(key)),
              ),
            ),
          ])
        : undefined;
  return evaluateExportGate(input, result, additionalReasons, { ...options, attachedForms });
}
