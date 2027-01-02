import { isRecord } from "../tax/core/guards.js";
import { normalizeMarketplaceDraft } from "../tax/index.js";
import { carryForwardConfirmations, parseRevisionConfirmations, type WorkspaceConfirmations } from "./confirmations.js";
import type { StoreResult } from "./fs-safe.js";
import { DEFAULT_MAX_REVISIONS } from "./retention.js";
import { sameReviewedWarningsBasis, staleReviewedWarningCodes } from "./return-edits.js";
import { readWorkspaceSidecarUnlocked, type WorkspaceSidecar, withSidecarRollback } from "./sidecar-store.js";
import {
  appendRevision as appendRevisionCore,
  appendRevisionUnlocked as appendRevisionUnlockedCore,
  initWorkspaceEntry,
  listRevisionNumbers,
  type RevisionEntryOf,
  type RevisionRecordOf,
  readRevisionWith,
  type WorkspaceRef,
  withLock,
} from "./store.js";
import {
  carryForwardProvenance,
  isForm8962Populated,
  isScheduleAPopulated,
  parseRevisionProvenance,
  type SubmittedProvenanceEntry,
} from "./submitted-provenance.js";

type RevisionExtras = { confirmations?: WorkspaceConfirmations; submittedProvenance?: SubmittedProvenanceEntry[]; hubCommitId?: string };
export type RevisionRecord = RevisionRecordOf<RevisionExtras>;
export type RevisionEntry = RevisionEntryOf<RevisionExtras>;

function parseRevisionExtras(raw: Record<string, unknown>): RevisionExtras | null {
  const confirmations = parseRevisionConfirmations(raw.confirmations);
  const provenance = parseRevisionProvenance(raw.submittedProvenance);
  if (!confirmations.ok || !provenance.ok) return null;
  if (raw.hubCommitId !== undefined && (typeof raw.hubCommitId !== "string" || raw.hubCommitId.length === 0)) return null;
  const extras: RevisionExtras = {};
  if (confirmations.value) extras.confirmations = confirmations.value;
  if (provenance.value) extras.submittedProvenance = provenance.value;
  if (typeof raw.hubCommitId === "string") extras.hubCommitId = raw.hubCommitId;
  return extras;
}

export function readRevision(ref: WorkspaceRef, revision: number): StoreResult<RevisionRecord> {
  return readRevisionWith(ref, revision, parseRevisionExtras);
}

export function persistableInput(input: Record<string, unknown>): Record<string, unknown> {
  const normalized = normalizeMarketplaceDraft(input);
  return isRecord(normalized) ? normalized : input;
}

function persistableEntry(entry: RevisionEntry): RevisionEntry {
  return { ...entry, input: persistableInput(entry.input) };
}

export interface InitWorkspaceOptions {
  confirmations?: WorkspaceConfirmations;
  submittedProvenance?: SubmittedProvenanceEntry[];
  beforePublish?: (target: WorkspaceRef) => void;
}

export function initWorkspace(
  ref: WorkspaceRef,
  input: Record<string, unknown>,
  createdAt: string,
  options?: InitWorkspaceOptions,
): RevisionRecord {
  const entry: RevisionEntry = { parent: null, op: "init", changes: [], input: persistableInput(input), createdAt };
  if (options?.confirmations) entry.confirmations = options.confirmations;
  if (options?.submittedProvenance) entry.submittedProvenance = options.submittedProvenance;
  return initWorkspaceEntry(ref, entry, options?.beforePublish);
}

export function appendRevisionUnlocked(ref: WorkspaceRef, entry: RevisionEntry, maxRevisions = DEFAULT_MAX_REVISIONS): RevisionRecord {
  return appendRevisionUnlockedCore(ref, persistableEntry(entry), maxRevisions);
}

export function appendRevision(
  ref: WorkspaceRef,
  expectedHead: number,
  entry: RevisionEntry,
  maxRevisions = DEFAULT_MAX_REVISIONS,
): RevisionRecord {
  return appendRevisionCore(ref, expectedHead, persistableEntry(entry), maxRevisions);
}

export function applyEditSidecarCleanup(
  sidecar: WorkspaceSidecar,
  previous: Record<string, unknown>,
  nextInput: Record<string, unknown>,
): { sidecar: WorkspaceSidecar; changed: boolean } {
  const clearedAggregate =
    (isScheduleAPopulated(previous) && !isScheduleAPopulated(nextInput)) ||
    (isForm8962Populated(previous) && !isForm8962Populated(nextInput));
  const shouldDropLegacyDigests = clearedAggregate && !isScheduleAPopulated(nextInput) && !isForm8962Populated(nextInput);
  const shouldStripReviewed = !sameReviewedWarningsBasis(previous, nextInput);
  const staleWarnings = shouldStripReviewed ? undefined : staleReviewedWarningCodes(previous, nextInput);
  let next = sidecar;
  let changed = false;
  if (next.confirmations?.reviewedWarnings?.length) {
    const remainingReviewed = shouldStripReviewed ? [] : next.confirmations.reviewedWarnings.filter((code) => !staleWarnings?.has(code));
    if (remainingReviewed.length !== next.confirmations.reviewedWarnings.length) {
      const { confirmations: _legacy, ...rest } = next;
      const { reviewedWarnings: _removed, ...remaining } = next.confirmations;
      next = { ...rest, confirmations: remainingReviewed.length > 0 ? { ...remaining, reviewedWarnings: remainingReviewed } : remaining };
      changed = true;
    }
  }
  if (shouldDropLegacyDigests && next.submittedPathDigests?.length) {
    const { submittedPathDigests: _dropped, ...rest } = next;
    next = rest;
    changed = true;
  }
  return { sidecar: next, changed };
}

export function appendWorkspaceEditUnlocked(
  ref: WorkspaceRef,
  previous: Pick<RevisionRecord, "input" | "confirmations" | "submittedProvenance">,
  entry: RevisionEntry,
): RevisionRecord {
  const current = readWorkspaceSidecarUnlocked(ref);
  if (!current.ok) throw new Error(current.error);
  const cleaned = applyEditSidecarCleanup(current.value, previous.input, entry.input);
  const confirmations = carryForwardConfirmations(entry.confirmations ?? previous.confirmations, entry.input);
  const provenance = carryForwardProvenance(entry.submittedProvenance ?? previous.submittedProvenance, entry.input);
  const { confirmations: _ignoredConfirmations, submittedProvenance: _ignoredProvenance, ...restEntry } = entry;
  const persisted: RevisionEntry = {
    ...restEntry,
    ...(confirmations ? { confirmations } : {}),
    ...(provenance ? { submittedProvenance: provenance } : {}),
  };
  const append = () => appendRevisionUnlocked(ref, persisted);
  const nextRevision = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
  return cleaned.changed ? withSidecarRollback(ref, cleaned.sidecar, append, nextRevision) : append();
}

export function appendWorkspaceEdit(
  ref: WorkspaceRef,
  expected: number,
  previous: Pick<RevisionRecord, "input" | "confirmations" | "submittedProvenance">,
  entry: RevisionEntry,
): RevisionRecord {
  return withLock(ref, expected, () => appendWorkspaceEditUnlocked(ref, previous, entry));
}
