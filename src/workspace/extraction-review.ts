import {
  EXTRACTION_REVIEW_CODE,
  type ExtractionReview,
  evaluateExportReadiness,
  extractionReviewReadiness,
  isWarningReviewed,
} from "../export/index.js";
import { labelsFrom, parseTaxInput } from "../pipeline/input/parse-input.js";
import {
  type ComplexityLimits,
  createDiagnosticSanitizer,
  type SanitizedDiagnostic,
  sanitizeDiagnostics,
} from "../pipeline/input/sanitize.js";
import { calculateReturn } from "../tax/engine.js";
import type { FilingReadiness } from "../tax/index.js";
import { LOCAL_COMPLEXITY_LIMITS } from "./local-limits.js";
import { readRevision } from "./revisions.js";
import type { IngestWarningEntry, WorkspaceSidecar } from "./sidecar-store.js";
import type { WorkspaceRef } from "./store.js";

export type ExtractionReviewBranch = { ref: WorkspaceRef; head: { head: number }; record: { revision: number; parent: number | null } };
type ResolutionTarget = {
  pathDigest: string | null;
  pageNumber?: number;
  syntheticPage?: boolean;
  alternatePathDigests?: readonly string[];
};
type BranchState = { revisions: Set<number>; oldest: { revision: number; parent: number | null } };

type WorkpaperExtractionReviewGateResult =
  | { ok: true }
  | { ok: false; kind: "invalid_return" }
  | { ok: false; kind: "calculation_error" }
  | { ok: false; kind: "blocked"; readiness: FilingReadiness; invariants: SanitizedDiagnostic[] };

const MAX_SIDECAR_ENTRIES = 500;
const REVIEW_ENTRY_CODE = /^nr:([0-9a-f]{64}|-):(s?)(\d{1,6}|-):(.+)$/;
const OVERFLOW_ENTRY_CODE = /^nr:-:-:review_overflow:(\d{1,15})$/;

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
  const [, digest, , page, code] = REVIEW_ENTRY_CODE.exec(entry.code ?? "") ?? [];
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

function resolvedRevisionsOf(entry: IngestWarningEntry): number[] {
  const revisions = new Set<number>();
  if (entry.resolvedAtRevision !== undefined) revisions.add(entry.resolvedAtRevision);
  if (entry.resolvedAtRevisions) {
    for (const rev of entry.resolvedAtRevisions) revisions.add(rev);
  }
  return [...revisions];
}

function branchState(entries: readonly IngestWarningEntry[], loaded: ExtractionReviewBranch): BranchState | null {
  const earliest = Math.min(
    ...entries.map((entry) => Math.min(entry.revision ?? loaded.head.head, ...resolvedRevisionsOf(entry), loaded.head.head)),
  );
  const revisions = new Set<number>([loaded.record.revision]);
  let oldest: { revision: number; parent: number | null } = loaded.record;
  while (oldest.parent !== null && oldest.parent >= earliest) {
    if (revisions.has(oldest.parent)) return null;
    const parent = readRevision(loaded.ref, oldest.parent);
    if (!parent.ok) return null;
    oldest = parent.value;
    revisions.add(oldest.revision);
  }
  return { revisions, oldest };
}

function inBranch(state: BranchState, revision: number): boolean {
  return state.revisions.has(revision) || (state.oldest.parent === null && revision < state.oldest.revision);
}

function isResolvedOnBranch(entry: IngestWarningEntry, state: BranchState | null): boolean {
  const resolved = resolvedRevisionsOf(entry);
  if (resolved.length === 0) return false;
  return state ? resolved.some((rev) => inBranch(state, rev)) : true;
}

function targetMatches(
  target: ResolutionTarget,
  digest: string,
  entrySynthetic: boolean,
  page: string,
  allowCrossPageSynthetic: boolean,
): boolean {
  if (!target.pathDigest) return false;
  if (digest !== target.pathDigest && !target.alternatePathDigests?.includes(digest)) return false;
  if (target.syntheticPage) {
    if (page === "-") return true;
    if (target.pageNumber !== undefined && page === String(target.pageNumber)) return true;
    return entrySynthetic && allowCrossPageSynthetic;
  }
  if (target.pageNumber === undefined) return page === "-";
  return page === String(target.pageNumber);
}

function entryMatches(
  targets: readonly ResolutionTarget[],
  digest: string,
  entrySynthetic: boolean,
  page: string,
  allowCrossPageSynthetic: boolean,
): boolean {
  return targets.some((target) => targetMatches(target, digest, entrySynthetic, page, allowCrossPageSynthetic));
}

function activeSyntheticSchemaPagesByDigest(entries: readonly IngestWarningEntry[], state: BranchState | null): Map<string, Set<string>> {
  const pagesByDigest = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (state && entry.revision !== undefined && !inBranch(state, entry.revision)) continue;
    if (isResolvedOnBranch(entry, state)) continue;
    const match = REVIEW_ENTRY_CODE.exec(entry.code ?? "");
    if (!match) continue;
    const [, digest, syntheticMarker, page, code] = match;
    if (code !== "schema_validation" || digest === undefined || syntheticMarker !== "s" || page === undefined) continue;
    const pages = pagesByDigest.get(digest) ?? new Set<string>();
    pages.add(page);
    pagesByDigest.set(digest, pages);
  }
  return pagesByDigest;
}

export function resolveSupersededSchemaValidationEntries(
  current: WorkspaceSidecar,
  targets: readonly ResolutionTarget[],
  revision?: number,
  loaded?: ExtractionReviewBranch,
): WorkspaceSidecar {
  if (revision === undefined || targets.length === 0 || !current.ingestWarnings?.length) return current;
  if (!targets.some((target) => target.pathDigest)) return current;
  const state = loaded ? branchState(current.ingestWarnings, loaded) : null;
  const activeSyntheticPages = activeSyntheticSchemaPagesByDigest(current.ingestWarnings, state);
  let changed = false;
  const next = current.ingestWarnings.map((entry) => {
    if (state && entry.revision !== undefined && !inBranch(state, entry.revision)) return entry;
    const match = REVIEW_ENTRY_CODE.exec(entry.code ?? "");
    if (!match) return entry;
    const [, digest, syntheticMarker, page, code] = match;
    if (
      code !== "schema_validation" ||
      digest === undefined ||
      syntheticMarker === undefined ||
      page === undefined ||
      !entryMatches(targets, digest, syntheticMarker === "s", page, (activeSyntheticPages.get(digest)?.size ?? 0) === 1)
    )
      return entry;
    const existingResolved = resolvedRevisionsOf(entry);
    if (isResolvedOnBranch(entry, state)) return entry;
    if (existingResolved.includes(revision)) return entry;
    changed = true;
    const { resolvedAtRevision: _legacy, ...rest } = entry;
    return { ...rest, resolvedAtRevisions: [...existingResolved, revision].slice(-MAX_SIDECAR_ENTRIES) };
  });
  return changed ? { ...current, ingestWarnings: next } : current;
}

export function branchSidecarEntries(sidecar: WorkspaceSidecar | null | undefined, loaded: ExtractionReviewBranch): IngestWarningEntry[] {
  const entries = sidecar?.ingestWarnings;
  if (!entries?.length) return [];
  const state = branchState(entries, loaded);
  if (!state) return entries;
  return entries.filter((entry) => {
    if (entry.revision !== undefined && !inBranch(state, entry.revision)) return false;
    if (isResolvedOnBranch(entry, state)) return false;
    return true;
  });
}

export function branchExtractionReviews(sidecar: WorkspaceSidecar | null | undefined, loaded: ExtractionReviewBranch): ExtractionReview[] {
  return branchSidecarEntries(sidecar, loaded).flatMap(decodeReviewEntry);
}

export function pendingWorkspaceExtractionReviews(
  sidecar: WorkspaceSidecar | null | undefined,
  loaded: ExtractionReviewBranch,
  input: { reviewedWarnings?: unknown },
): ExtractionReview[] {
  return isWarningReviewed(input, EXTRACTION_REVIEW_CODE) ? [] : branchExtractionReviews(sidecar, loaded);
}

export function evaluateWorkpaperExtractionReviewGate(
  rawInput: unknown,
  reviews: readonly ExtractionReview[],
  options: { limits?: ComplexityLimits; includeFilingPacket?: boolean } = {},
): WorkpaperExtractionReviewGateResult {
  if (reviews.length === 0) return { ok: true };
  const parsed = parseTaxInput(rawInput, options.limits ?? LOCAL_COMPLEXITY_LIMITS);
  if (!parsed.ok) return { ok: false, kind: "invalid_return" };
  let result: ReturnType<typeof calculateReturn>;
  try {
    result = calculateReturn(parsed.data);
  } catch {
    return { ok: false, kind: "calculation_error" };
  }
  const sanitize = createDiagnosticSanitizer(labelsFrom(parsed.data));
  const invariants = sanitizeDiagnostics(result.invariants, sanitize);
  const reviewReadiness = extractionReviewReadiness(reviews);
  const gate = evaluateExportReadiness(parsed.data, result, {
    mode: options.includeFilingPacket ? "official" : "transfer-sheet",
    additionalReasons: reviewReadiness.reasons,
    manualSteps: reviewReadiness.manualSteps,
    parsedInput: parsed.data,
  });
  if (invariants.length > 0 || !gate.ok) {
    return {
      ok: false,
      kind: "blocked",
      readiness: {
        status: gate.readiness.status,
        reasons: sanitizeDiagnostics(gate.readiness.reasons, sanitize),
        manualSteps: sanitizeDiagnostics(gate.readiness.manualSteps, sanitize),
      },
      invariants,
    };
  }
  return { ok: true };
}
