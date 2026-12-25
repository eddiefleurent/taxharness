import {
  appendSidecarEntries,
  branchExtractionReviews,
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  isExtractionReviewEntry,
  pendingWorkspaceExtractionReviews,
} from "../../workspace/extraction-review.js";
import { readWorkspaceSidecar, type WorkspaceSidecar } from "../../workspace/sidecar-store.js";
import { EXTRACTION_REVIEW_CODE, type ExtractionReview } from "../core/review-queue.js";
import type { WorkspaceLoadedState } from "./binding.js";

export {
  appendSidecarEntries,
  branchExtractionReviews,
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  isExtractionReviewEntry,
  pendingWorkspaceExtractionReviews,
};

const MAX_ENTRY_CODE_LENGTH = 120;

type SubmittedFinding = Omit<ExtractionReview, "revision">;

function reviewEntryCode({ code, pathDigest, pageNumber }: SubmittedFinding): string {
  const page = pageNumber !== undefined && pageNumber < 1_000_000 ? String(pageNumber) : "-";
  return `nr:${pathDigest ?? "-"}:${page}:${code}`.slice(0, MAX_ENTRY_CODE_LENGTH);
}

export function unrecordedExtractionReviews(loaded: WorkspaceLoadedState, findings: readonly SubmittedFinding[]): SubmittedFinding[] {
  const sidecar = readWorkspaceSidecar(loaded.ref);
  const recorded = new Set(
    (sidecar.ok ? branchSidecarEntries(sidecar.value, loaded) : []).map((entry) => JSON.stringify([entry.code, entry.message])),
  );
  return findings.filter(
    (finding) => finding.pathDigest === null || !recorded.has(JSON.stringify([reviewEntryCode(finding), finding.message.slice(0, 2000)])),
  );
}

export function withExtractionReviewEntries(
  current: WorkspaceSidecar,
  findings: readonly SubmittedFinding[],
  revision?: number,
): WorkspaceSidecar {
  if (findings.length === 0) return current;
  return appendSidecarEntries(
    current,
    findings.map((finding) => ({
      code: reviewEntryCode(finding),
      message: finding.message.slice(0, 2000) || EXTRACTION_REVIEW_CODE,
      ...(revision !== undefined ? { revision } : {}),
    })),
  );
}

export function stripReviewedWarning(input: Record<string, unknown>, code: string): Record<string, unknown> {
  if (!Array.isArray(input.reviewedWarnings) || !input.reviewedWarnings.includes(code)) return input;
  const filtered = input.reviewedWarnings.filter((entry) => entry !== code);
  if (filtered.length > 0) return { ...input, reviewedWarnings: filtered };
  const { reviewedWarnings: _removed, ...rest } = input;
  return rest;
}
