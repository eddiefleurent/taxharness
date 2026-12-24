import type { EngineWarningCode } from "../../tax/core/engine-warning.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { warningReadinessPolicy } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { BlockingReason } from "./input-diagnostics.js";
import { type SanitizedDiagnostic, sanitizeDiagnostics } from "./sanitize.js";

const MAX_RELATED_MESSAGES = 25;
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

interface Readiness {
  filingReadiness: "ready" | "draft";
  blockingReasons: BlockingReason[];
  manualSteps: BlockingReason[];
}

const extractionReviewsByInput = new WeakMap<object, readonly ExtractionReview[]>();

export function attachExtractionReviews(input: Record<string, unknown>, reviews: readonly ExtractionReview[]): void {
  if (reviews.length > 0) extractionReviewsByInput.set(input, reviews);
}

export function extractionReviewsOf(input: unknown): readonly ExtractionReview[] {
  return typeof input === "object" && input !== null ? (extractionReviewsByInput.get(input) ?? []) : [];
}

export function isWarningReviewed(input: { reviewedWarnings?: unknown }, code: string): boolean {
  return Array.isArray(input.reviewedWarnings) && input.reviewedWarnings.includes(code);
}

export function pendingExtractionReviews(rawInput: unknown, input: { reviewedWarnings?: unknown }): readonly ExtractionReview[] {
  return isWarningReviewed(input, EXTRACTION_REVIEW_CODE) ? [] : extractionReviewsOf(rawInput);
}

function isConfirmableCode(code: string): boolean {
  return warningReadinessPolicy(code)?.disposition === "confirmable";
}

export function withConfirmable(warnings: readonly SanitizedDiagnostic[]): (SanitizedDiagnostic & { confirmable: boolean })[] {
  return warnings.map((warning) => ({ ...warning, confirmable: isConfirmableCode(warning.code) }));
}

function extractionReviewSummary(reviews: readonly ExtractionReview[]): string {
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

export function withPendingExtractionReviews<T extends Readiness>(
  report: T,
  reviews: readonly ExtractionReview[],
): T & { needs_review?: ExtractionReview[] } {
  if (reviews.length === 0) return report;
  const policy = warningReadinessPolicy(EXTRACTION_REVIEW_CODE);
  const base = {
    code: EXTRACTION_REVIEW_CODE,
    confirmable: true,
    ...(policy?.confirmLabel ? { confirmLabel: policy.confirmLabel } : {}),
    fieldPath: "reviewedWarnings",
  };
  return {
    ...report,
    filingReadiness: "draft",
    blockingReasons: [...report.blockingReasons, { ...base, message: extractionReviewSummary(reviews) }],
    manualSteps: [...report.manualSteps, ...(policy?.manualStep ? [{ ...base, message: policy.manualStep }] : [])],
    needs_review: [...reviews],
  };
}

export function extractionReviewReasons(reviews: readonly ExtractionReview[]): BlockingReason[] {
  return withPendingExtractionReviews({ filingReadiness: "ready", blockingReasons: [], manualSteps: [] }, reviews).blockingReasons;
}

type UnreadPage = NonNullable<TaxReturnInput["unreadPages"]>[number];
type Coded = Pick<SanitizedDiagnostic, "code" | "message">;

interface McpReviewQueueItem extends BlockingReason {
  category: "blocking" | "unread_page" | "notice" | "manual";
  relatedMessages?: string[];
  pages?: UnreadPage[];
}

interface McpReviewQueue {
  reviewQueue: McpReviewQueueItem[];
  confirmedWarnings: SanitizedDiagnostic[];
}

function messagesByCode(items: readonly Coded[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const { code, message } of items) {
    const messages = grouped.get(code);
    if (!messages) grouped.set(code, [message]);
    else if (!messages.includes(message)) messages.push(message);
  }
  return grouped;
}

function unreadPagesItem(pages: readonly UnreadPage[]): McpReviewQueueItem[] {
  if (pages.length === 0) return [];
  const named = pages.slice(0, MAX_PAGES_IN_MESSAGE).map(({ document, page }) => `document ${document} page ${page}`);
  const rest = pages.length - named.length;
  const where = [...named, ...(rest > 0 ? [`${rest} more in pages`] : [])].join(", ");
  const subject = pages.length === 1 ? "1 unread page needs" : `${pages.length} unread pages need`;
  return [
    {
      category: "unread_page",
      code: "UNREAD_PAGE",
      message: `${subject} manual review: ${where}.`,
      pages: pages.map(({ document, page, reason }) => ({ document, page, reason })),
    },
  ];
}

export function buildMcpReviewQueue(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  readiness: { blockingReasons: readonly BlockingReason[]; manualSteps: readonly BlockingReason[] },
  sanitize: (message: string) => string,
): McpReviewQueue {
  const seen = new Set<string>();
  const takeOnce = <T extends Coded>(items: readonly T[]): T[] =>
    items.filter(({ code }) => {
      if (seen.has(code)) return false;
      seen.add(code);
      return true;
    });
  const warnings = messagesByCode(result.warnings);
  const relatedTo = ({ code, message }: Coded): { relatedMessages?: string[] } => {
    const related = messagesByCode(
      sanitizeDiagnostics(
        (warnings.get(code) ?? []).map((text) => ({ code, message: text })),
        sanitize,
      ),
    )
      .get(code)
      ?.filter((text) => text !== message)
      .slice(0, MAX_RELATED_MESSAGES);
    return related?.length ? { relatedMessages: related } : {};
  };

  const blocking = takeOnce(readiness.blockingReasons);
  const manual = takeOnce(readiness.manualSteps);
  const reviewed = new Set(input.reviewedWarnings ?? []);
  const confirmed = [...warnings].flatMap(([code, [message = ""]]) =>
    reviewed.has(code) && !seen.has(code) && isConfirmableCode(code) ? [{ code, message }] : [],
  );
  for (const { code } of confirmed) seen.add(code);
  const notices = takeOnce([...warnings].map(([code, [message = ""]]) => ({ code, message })));

  return {
    reviewQueue: [
      ...blocking.map(
        (reason): McpReviewQueueItem => ({
          category: "blocking",
          ...reason,
          confirmable: reason.confirmable ?? false,
          ...relatedTo(reason),
        }),
      ),
      ...unreadPagesItem(input.unreadPages ?? []),
      ...withConfirmable(sanitizeDiagnostics(notices, sanitize)).map(
        (notice): McpReviewQueueItem => ({ category: "notice", ...notice, ...relatedTo(notice) }),
      ),
      ...manual.map((step): McpReviewQueueItem => ({ category: "manual", ...step, ...relatedTo(step) })),
    ],
    confirmedWarnings: withConfirmable(sanitizeDiagnostics(confirmed, sanitize)),
  };
}
