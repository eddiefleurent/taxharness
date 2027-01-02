import { randomUUID } from "node:crypto";
import { linkSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseReturnJson } from "../../security/json-guard.js";
import { readPendingWorkspaceJournal, removeWorkspaceCommitJournal } from "../../workspace/commit-journal.js";
import type { WorkspaceConfirmations } from "../../workspace/confirmations.js";
import {
  appendSidecarEntries,
  branchExtractionReviews,
  branchSidecarEntries,
  detachedBranchSidecarEntries,
  type ExtractionReviewBranch,
  evaluateWorkpaperExtractionReviewGate,
  isExtractionReviewEntry,
  pendingWorkspaceExtractionReviews,
  resolveSupersededSchemaValidationEntries,
} from "../../workspace/extraction-review.js";
import { errorCode, isRecord, readFileRegularNoFollow, type StoreResult } from "../../workspace/fs-safe.js";
import { LOCAL_STDIO_MAX_FILE_BYTES } from "../../workspace/local-limits.js";
import { sanitizeStoreError } from "../../workspace/lock.js";
import {
  findUncommittedRevisionCandidates,
  isUncommittedRevision,
  stripSweptWarningReferences,
  sweepUncommittedRevisionsWithStatus,
} from "../../workspace/orphan-sweep.js";
import { appendRevisionUnlocked, readRevision } from "../../workspace/revisions.js";
import {
  type IngestWarningEntry,
  readWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  SIDECAR_FILE,
  type WorkspaceSidecar,
  withSidecarRollback,
  writeWorkspaceSidecarUnlocked,
} from "../../workspace/sidecar-store.js";
import { listRevisionNumbers, readHead, type WorkspaceRef, withWorkspaceLock } from "../../workspace/store.js";
import { EXTRACTION_REVIEW_CODE, type ExtractionReview } from "../core/review-queue.js";
import type { WorkspaceLoadedState } from "./binding.js";

export {
  appendSidecarEntries,
  branchExtractionReviews,
  branchSidecarEntries,
  detachedBranchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  isExtractionReviewEntry,
  pendingWorkspaceExtractionReviews,
};

const MAX_ENTRY_CODE_LENGTH = 120;

type SubmittedFinding = Omit<ExtractionReview, "revision"> & { syntheticPage?: boolean; formKey?: string };

function reviewEntryCode({ code, pathDigest, pageNumber, syntheticPage }: SubmittedFinding): string {
  const page = pageNumber !== undefined && pageNumber < 1_000_000 ? `${syntheticPage ? "s" : ""}${pageNumber}` : "-";
  return `nr:${pathDigest ?? "-"}:${page}:${code}`.slice(0, MAX_ENTRY_CODE_LENGTH);
}

export const PERSISTED_SUBMIT_WARNING_CODES: ReadonlySet<string> = new Set([
  "cross_format_duplicate",
  "native_duplicate",
  "ambiguous_duplicate_lot",
  "duplicate_lot",
  "prior_return_conflict",
  "iso_bargain_element_conflict",
]);

export function unrecordedExtractionReviews(loaded: WorkspaceLoadedState, findings: readonly SubmittedFinding[]): SubmittedFinding[] {
  const sidecar = readWorkspaceSidecar(loaded.ref);
  const recorded = new Set(
    (sidecar.ok ? branchSidecarEntries(sidecar.value, loaded) : []).map((entry) =>
      JSON.stringify([entry.code, entry.message, entry.formKey ?? null]),
    ),
  );
  return findings.filter((finding) => {
    const canDeduplicate = finding.pathDigest !== null || PERSISTED_SUBMIT_WARNING_CODES.has(finding.code);
    if (!canDeduplicate) return true;
    const key = [reviewEntryCode(finding), finding.message.slice(0, 2000)];
    return !recorded.has(JSON.stringify([...key, finding.formKey ?? null])) && !recorded.has(JSON.stringify([...key, null]));
  });
}

type ResolutionDocument = {
  status: string;
  pathDigest: string | null;
  pageNumber?: number;
  syntheticPage?: boolean;
  alternatePathDigests?: readonly string[];
  recordCounts?: Readonly<Record<string, number>>;
};

function withAppliedSchemaValidationCleared(
  current: WorkspaceSidecar,
  documents?: readonly ResolutionDocument[],
  revision?: number,
  loaded?: ExtractionReviewBranch,
): WorkspaceSidecar {
  if (!documents) return current;
  const applied = documents.filter((doc) => doc.status === "applied" && doc.pathDigest);
  return resolveSupersededSchemaValidationEntries(current, applied, revision, loaded);
}

export function withExtractionReviewEntries(
  current: WorkspaceSidecar,
  findings: readonly SubmittedFinding[],
  revision?: number,
  documents?: readonly ResolutionDocument[],
  loaded?: ExtractionReviewBranch,
): WorkspaceSidecar {
  const cleared = withAppliedSchemaValidationCleared(current, documents, revision, loaded);
  if (findings.length === 0) return cleared;
  return appendSidecarEntries(
    cleared,
    findings.map((finding) => ({
      code: reviewEntryCode(finding),
      message: finding.message.slice(0, 2000) || EXTRACTION_REVIEW_CODE,
      ...(revision !== undefined ? { revision } : {}),
      ...(finding.formKey !== undefined ? { formKey: finding.formKey } : {}),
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

const SalvagedWarningSchema = z.strictObject({
  fileIndex: z.number().int().min(0).optional(),
  code: z.string().min(1).max(120).optional(),
  message: z.string().min(1).max(2000),
  revision: z.number().int().min(1).optional(),
  resolvedAtRevision: z.number().int().min(1).optional(),
  resolvedAtRevisions: z.array(z.number().int().min(1)).max(500).optional(),
  formKey: z.string().max(40).optional(),
});

const SIDECAR_REPAIRED_ENTRY: IngestWarningEntry = {
  code: "nr:-:-:sidecar_repaired",
  message: "Sidecar was repaired after corruption; re-verify extracted sources before filing",
};

function salvageSidecarWarnings(path: string): { entries: IngestWarningEntry[]; complete: boolean } {
  const raw = readFileRegularNoFollow(path, LOCAL_STDIO_MAX_FILE_BYTES, "workspace sidecar");
  if (!raw.ok) return { entries: [], complete: false };
  try {
    const parsed: unknown = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes), LOCAL_STDIO_MAX_FILE_BYTES);
    if (!isRecord(parsed) || !Array.isArray(parsed.ingestWarnings)) return { entries: [], complete: false };
    const entries: IngestWarningEntry[] = [];
    for (const item of parsed.ingestWarnings) {
      const valid = SalvagedWarningSchema.safeParse(item);
      if (valid.success) entries.push(valid.data);
    }
    return { entries, complete: entries.length === parsed.ingestWarnings.length };
  } catch {
    return { entries: [], complete: false };
  }
}

function stripConfirmationCode(confirmations: WorkspaceConfirmations | undefined, code: string): WorkspaceConfirmations | undefined {
  if (!confirmations?.reviewedWarnings?.includes(code)) return confirmations;
  const filtered = confirmations.reviewedWarnings.filter((entry) => entry !== code);
  const { reviewedWarnings: _removed, ...rest } = confirmations;
  return filtered.length > 0 ? { ...rest, reviewedWarnings: filtered } : rest;
}

function futureUncommittedRevisions(
  entries: readonly IngestWarningEntry[],
  head: { head: number; redo: readonly number[] },
  orphanSet: ReadonlySet<number>,
  sweepOpts?: { uncommittedTargetHead?: number; uncommittedTargets?: readonly number[] },
): Set<number> {
  const swept = new Set<number>(orphanSet);
  const addIfUncommitted = (rev: number | undefined): void => {
    if (rev !== undefined && isUncommittedRevision(head, rev, sweepOpts)) swept.add(rev);
  };
  for (const entry of entries) {
    addIfUncommitted(entry.revision);
    addIfUncommitted(entry.resolvedAtRevision);
    if (entry.resolvedAtRevisions) {
      for (const rev of entry.resolvedAtRevisions) addIfUncommitted(rev);
    }
  }
  return swept;
}

export function repairWorkspaceSidecar(
  ref: WorkspaceRef,
  now: () => string = () => new Date().toISOString(),
): StoreResult<WorkspaceSidecar> {
  try {
    return withWorkspaceLock(ref, () => {
      const current = readWorkspaceSidecarUnlocked(ref);
      if (current.ok) return current;
      const path = join(ref.dir, SIDECAR_FILE);
      try {
        const stat = lstatSync(path);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          return { ok: false, error: "Refusing to repair workspace sidecar: symlink or non-regular file." };
        }
      } catch (err) {
        if (errorCode(err) !== "ENOENT") return { ok: false, error: sanitizeStoreError(err) };
      }
      const salvaged = salvageSidecarWarnings(path);
      const head = readHead(ref);
      const record = head.ok ? readRevision(ref, head.value.head) : null;
      const pendingJournal = readPendingWorkspaceJournal(ref.dir);
      const sweepOpts = pendingJournal
        ? { uncommittedTargetHead: pendingJournal.targetHead, uncommittedTargets: pendingJournal.sweepRevisions }
        : undefined;
      const orphanCandidates = head.ok ? findUncommittedRevisionCandidates(ref.dir, head.value, sweepOpts) : [];
      const orphanSet = new Set(orphanCandidates.map((candidate) => candidate.rev));
      const sweepSet = head.ok ? futureUncommittedRevisions(salvaged.entries, head.value, orphanSet, sweepOpts) : orphanSet;
      const salvagedEntries =
        sweepSet.size > 0 ? (stripSweptWarningReferences(salvaged.entries, sweepSet).entries ?? []) : salvaged.entries;
      const candidate =
        salvagedEntries.length > 0 ? appendSidecarEntries({ schemaVersion: 1 }, salvagedEntries) : { schemaVersion: 1 as const };
      const hasActiveSalvaged =
        salvaged.complete &&
        head.ok &&
        record?.ok &&
        branchExtractionReviews(candidate, { ref, head: head.value, record: record.value }).length > 0;
      const repaired = hasActiveSalvaged ? candidate : appendSidecarEntries(candidate, [SIDECAR_REPAIRED_ENTRY]);
      linkSync(path, `${path}.${randomUUID()}.bak`);
      if (head.ok && record?.ok) {
        const hasInputReview =
          Array.isArray(record.value.input.reviewedWarnings) && record.value.input.reviewedWarnings.includes(EXTRACTION_REVIEW_CODE);
        const hasConfReview = Boolean(record.value.confirmations?.reviewedWarnings?.includes(EXTRACTION_REVIEW_CODE));
        if (hasInputReview || hasConfReview) {
          const nextInput = stripReviewedWarning(record.value.input, EXTRACTION_REVIEW_CODE);
          const nextConfirmations = stripConfirmationCode(record.value.confirmations, EXTRACTION_REVIEW_CODE);
          const targetHead = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
          const sweepRevisions = [...orphanSet];
          withSidecarRollback(
            ref,
            repaired,
            () =>
              appendRevisionUnlocked(ref, {
                parent: head.value.head,
                op: "edit",
                changes: [{ op: "repair_sidecar" }],
                input: nextInput,
                ...(nextConfirmations ? { confirmations: nextConfirmations } : {}),
                ...(record.value.submittedProvenance ? { submittedProvenance: record.value.submittedProvenance } : {}),
                createdAt: now(),
              }),
            targetHead,
            sweepRevisions.length > 0 ? { sweepRevisions } : undefined,
          );
          const latest = readWorkspaceSidecarUnlocked(ref);
          return { ok: true, value: latest.ok ? latest.value : repaired };
        }
      }
      const written = writeWorkspaceSidecarUnlocked(ref, repaired);
      if (!written.ok) return written;
      if (head.ok) {
        const sweep = sweepUncommittedRevisionsWithStatus(ref.dir, head.value, sweepOpts);
        if (!sweep.deferred && pendingJournal && pendingJournal.targetHead !== head.value.head) {
          removeWorkspaceCommitJournal(ref.dir);
        }
      }
      return written;
    });
  } catch (err) {
    return { ok: false, error: sanitizeStoreError(err) };
  }
}
