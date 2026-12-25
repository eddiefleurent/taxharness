import { readRevision } from "../../workspace/revisions.js";
import { type IngestWarningEntry, readWorkspaceSidecar, type WorkspaceSidecar } from "../../workspace/sidecar-store.js";
import type { WorkspaceRef } from "../../workspace/store.js";
import { EXTRACTION_REVIEW_CODE, type ExtractionReview } from "../core/review-queue.js";
import type { WorkspaceLoadedState } from "./binding.js";

type ExtractionReviewBranch = { ref: WorkspaceRef; head: { head: number }; record: { revision: number; parent: number | null } };

const MAX_SIDECAR_ENTRIES = 500;
const MAX_ENTRY_CODE_LENGTH = 120;
const REVIEW_ENTRY_CODE = /^nr:([0-9a-f]{64}|-):(\d{1,6}|-):(.+)$/;
const OVERFLOW_ENTRY_CODE = /^nr:-:-:review_overflow:(\d{1,15})$/;

type SubmittedFinding = Omit<ExtractionReview, "revision">;

function reviewEntryCode({ code, pathDigest, pageNumber }: SubmittedFinding): string {
  const page = pageNumber !== undefined && pageNumber < 1_000_000 ? String(pageNumber) : "-";
  return `nr:${pathDigest ?? "-"}:${page}:${code}`.slice(0, MAX_ENTRY_CODE_LENGTH);
}

export function isExtractionReviewEntry(entry: IngestWarningEntry): boolean {
  return entry.code !== undefined && REVIEW_ENTRY_CODE.test(entry.code);
}

function overflowCountOf({ code }: IngestWarningEntry): number {
  return Number(OVERFLOW_ENTRY_CODE.exec(code ?? "")?.[1] ?? 0);
}

function overflowEntry(count: number): IngestWarningEntry {
  return {
    code: `nr:-:-:review_overflow:${count}`,
    message: `${count} older extraction review finding(s) exceeded the stored history and are no longer listed individually. Manually compare every submitted source document with the return before confirming.`,
  };
}

function decodeReviewEntry(entry: IngestWarningEntry): ExtractionReview[] {
  const overflowCount = overflowCountOf(entry);
  if (overflowCount > 0) return [{ code: "review_overflow", message: entry.message, pathDigest: null, overflowCount }];
  const [, digest, page, code] = REVIEW_ENTRY_CODE.exec(entry.code ?? "") ?? [];
  if (digest === undefined || page === undefined || code === undefined) return [];
  return [
    {
      code,
      message: entry.message,
      pathDigest: digest === "-" ? null : digest,
      ...(page === "-" ? {} : { pageNumber: Number(page) }),
      ...(entry.revision !== undefined ? { revision: entry.revision } : {}),
    },
  ];
}

export function appendSidecarEntries(current: WorkspaceSidecar, added: readonly IngestWarningEntry[]): WorkspaceSidecar {
  const combined = [...(current.ingestWarnings ?? []), ...added];
  const listed = combined.filter((entry) => overflowCountOf(entry) === 0);
  const reviewCount = listed.filter(isExtractionReviewEntry).length;
  const priorOverflow = combined.reduce((sum, entry) => sum + overflowCountOf(entry), 0);
  const reviewCapacity = priorOverflow > 0 || reviewCount > MAX_SIDECAR_ENTRIES ? MAX_SIDECAR_ENTRIES - 1 : MAX_SIDECAR_ENTRIES;
  const excessReviews = Math.max(0, reviewCount - reviewCapacity);
  const overflow = priorOverflow + excessReviews;
  const noticeCapacity = reviewCapacity - (reviewCount - excessReviews);
  let reviewsToFold = excessReviews;
  let noticesToDrop = Math.max(0, listed.length - reviewCount - noticeCapacity);
  const kept = listed.filter((entry) => {
    if (isExtractionReviewEntry(entry)) return reviewsToFold-- <= 0;
    return noticesToDrop-- <= 0;
  });
  return { ...current, ingestWarnings: overflow > 0 ? [overflowEntry(overflow), ...kept] : kept };
}

export function branchSidecarEntries(sidecar: WorkspaceSidecar | null | undefined, loaded: ExtractionReviewBranch): IngestWarningEntry[] {
  const entries = sidecar?.ingestWarnings;
  if (!entries?.length) return [];
  const earliest = Math.min(...entries.map((entry) => entry.revision ?? loaded.head.head));
  const branch = new Set<number>([loaded.record.revision]);
  let oldest: { revision: number; parent: number | null } = loaded.record;
  while (oldest.parent !== null && oldest.parent >= earliest) {
    const parent = readRevision(loaded.ref, oldest.parent);
    if (!parent.ok) return entries;
    oldest = parent.value;
    branch.add(oldest.revision);
  }
  return entries.filter(
    (entry) => entry.revision === undefined || branch.has(entry.revision) || (oldest.parent === null && entry.revision < oldest.revision),
  );
}

export function branchExtractionReviews(sidecar: WorkspaceSidecar | null | undefined, loaded: ExtractionReviewBranch): ExtractionReview[] {
  return branchSidecarEntries(sidecar, loaded).flatMap(decodeReviewEntry);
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
