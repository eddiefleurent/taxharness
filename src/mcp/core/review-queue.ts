import {
  EXTRACTION_REVIEW_CODE,
  type ExtractionReview,
  extractionReviewReadiness,
  isWarningReviewed,
} from "../../export/export-readiness.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { warningReadinessPolicy } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { plainMessageFor } from "./blocker-prompts.js";
import type { BlockingReason } from "./input-diagnostics.js";
import { type SanitizedDiagnostic, sanitizeDiagnostics } from "./sanitize.js";

const MAX_RELATED_MESSAGES = 25;
const MAX_PAGES_IN_MESSAGE = 5;

export { EXTRACTION_REVIEW_CODE, type ExtractionReview, isWarningReviewed };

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

export function pendingExtractionReviews(rawInput: unknown, input: { reviewedWarnings?: unknown }): readonly ExtractionReview[] {
  return isWarningReviewed(input, EXTRACTION_REVIEW_CODE) ? [] : extractionReviewsOf(rawInput);
}

function isConfirmableCode(code: string): boolean {
  return warningReadinessPolicy(code)?.disposition === "confirmable";
}

export function withConfirmable(warnings: readonly SanitizedDiagnostic[]): (SanitizedDiagnostic & { confirmable: boolean })[] {
  return warnings.map((warning) => ({ ...warning, confirmable: isConfirmableCode(warning.code) }));
}

export function withPendingExtractionReviews<T extends Readiness>(
  report: T,
  reviews: readonly ExtractionReview[],
): T & { needs_review?: ExtractionReview[] } {
  if (reviews.length === 0) return report;
  const { reasons, manualSteps } = extractionReviewReadiness(reviews);
  const enrich = (item: BlockingReason): BlockingReason => {
    const plainMessage = plainMessageFor(item.code);
    return { ...item, ...(plainMessage ? { plainMessage } : {}), fieldPath: "reviewedWarnings" };
  };
  return {
    ...report,
    filingReadiness: "draft",
    blockingReasons: [...report.blockingReasons, ...reasons.map(enrich)],
    manualSteps: [...report.manualSteps, ...manualSteps.map(enrich)],
    needs_review: [...reviews],
  };
}

export function extractionReviewReasons(reviews: readonly ExtractionReview[]): BlockingReason[] {
  return withPendingExtractionReviews({ filingReadiness: "ready", blockingReasons: [], manualSteps: [] }, reviews).blockingReasons;
}

export function extractionReviewManualSteps(reviews: readonly ExtractionReview[]): BlockingReason[] {
  return withPendingExtractionReviews({ filingReadiness: "ready", blockingReasons: [], manualSteps: [] }, reviews).manualSteps;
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
