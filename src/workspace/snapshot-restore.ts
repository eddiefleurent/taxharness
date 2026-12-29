import { type WorkspaceConfirmations, WorkspaceConfirmationsSchema } from "./confirmations.js";
import type { ArchivedFiledReturn } from "./filed-archive-schema.js";
import type { ReturnSnapshot } from "./return-snapshot.js";
import { initWorkspace, type RevisionRecord } from "./revisions.js";
import { type WorkspaceSidecar, WorkspaceSidecarSchema, writeWorkspaceSidecarUnlocked } from "./sidecar-store.js";
import type { WorkspaceRef } from "./store.js";
import { carryForwardProvenance } from "./submitted-provenance.js";

interface SnapshotArchiveFields {
  filedArchives?: readonly ArchivedFiledReturn[];
  archivedFiledReturns?: readonly ArchivedFiledReturn[];
  archivedReturns?: readonly ArchivedFiledReturn[];
  filedReturns?: readonly ArchivedFiledReturn[];
  archives?: readonly ArchivedFiledReturn[];
}

const UNREAD_PREFIX = "unreadPage:";
const W2_OWNER_PREFIX = "w2Owner:";
const REVIEWED_WARNING_PREFIX = "reviewedWarning:";

function parseSnapshotConfirmations(raw: Record<string, string>): WorkspaceConfirmations | undefined {
  const resolvedUnreadPages: string[] = [];
  const confirmedW2Owners: Record<string, "primary" | "spouse"> = {};
  const reviewedWarnings: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith(UNREAD_PREFIX) && value === "resolved") {
      const page = key.slice(UNREAD_PREFIX.length);
      if (page.length > 0) resolvedUnreadPages.push(page);
    } else if (key.startsWith(W2_OWNER_PREFIX) && (value === "primary" || value === "spouse")) {
      const id = key.slice(W2_OWNER_PREFIX.length);
      if (id.length > 0) confirmedW2Owners[id] = value;
    } else if (key.startsWith(REVIEWED_WARNING_PREFIX)) {
      const code = key.slice(REVIEWED_WARNING_PREFIX.length);
      if (code.length > 0) reviewedWarnings.push(code);
    }
  }
  if (resolvedUnreadPages.length === 0 && Object.keys(confirmedW2Owners).length === 0 && reviewedWarnings.length === 0) return undefined;
  const parsed = WorkspaceConfirmationsSchema.safeParse({
    resolvedUnreadPages,
    confirmedW2Owners,
    ...(reviewedWarnings.length > 0 ? { reviewedWarnings } : {}),
  });
  if (!parsed.success) throw new Error("Invalid workspace snapshot confirmations.");
  return parsed.data;
}

export function snapshotArchiveFieldsFromSidecar(sidecar?: WorkspaceSidecar | null): SnapshotArchiveFields {
  if (!sidecar) return {};
  if (sidecar.filedArchives !== undefined) return { filedArchives: sidecar.filedArchives };
  if (sidecar.archivedFiledReturns !== undefined) return { archivedFiledReturns: sidecar.archivedFiledReturns };
  if (sidecar.archivedReturns !== undefined) return { archivedReturns: sidecar.archivedReturns };
  if (sidecar.filedReturns !== undefined) return { filedReturns: sidecar.filedReturns };
  if (sidecar.archives !== undefined) return { archives: sidecar.archives };
  return {};
}

function sidecarCandidate(snapshot: ReturnSnapshot): { candidate: Record<string, unknown>; hasMetadata: boolean } {
  const candidate: Record<string, unknown> = { schemaVersion: 1 };
  let hasMetadata = false;
  if (Object.keys(snapshot.answers).length > 0) {
    candidate.answers = snapshot.answers;
    hasMetadata = true;
  }
  if (snapshot.inventory.length > 0) {
    candidate.inventory = snapshot.inventory;
    hasMetadata = true;
  }
  if (snapshot.expected !== undefined) {
    candidate.expected = snapshot.expected;
    hasMetadata = true;
  } else if (snapshot.expectedIncomeTypes.length > 0) {
    candidate.expected = snapshot.expectedIncomeTypes;
    hasMetadata = true;
  }
  if (snapshot.prior !== undefined) {
    candidate.prior = snapshot.prior;
    hasMetadata = true;
  }
  if (snapshot.priorSummary !== undefined) {
    candidate.priorSummary = snapshot.priorSummary;
    hasMetadata = true;
  }
  if (snapshot.ingestWarnings !== undefined && snapshot.ingestWarnings.length > 0) {
    candidate.ingestWarnings = snapshot.ingestWarnings;
    hasMetadata = true;
  }
  if (Object.keys(snapshot.filingProgress).length > 0) {
    candidate.filingProgress = snapshot.filingProgress;
    hasMetadata = true;
  }
  if (snapshot.priorYearsByDigest !== undefined) {
    candidate.priorYearsByDigest = snapshot.priorYearsByDigest;
    hasMetadata = true;
  }
  if (snapshot.submittedPathDigests !== undefined) {
    candidate.submittedPathDigests = snapshot.submittedPathDigests;
    hasMetadata = true;
  }
  if (snapshot.filedArchives !== undefined) {
    candidate.filedArchives = snapshot.filedArchives;
    hasMetadata = true;
  }
  if (snapshot.archivedFiledReturns !== undefined) {
    candidate.archivedFiledReturns = snapshot.archivedFiledReturns;
    hasMetadata = true;
  }
  if (snapshot.archivedReturns !== undefined) {
    candidate.archivedReturns = snapshot.archivedReturns;
    hasMetadata = true;
  }
  if (snapshot.filedReturns !== undefined) {
    candidate.filedReturns = snapshot.filedReturns;
    hasMetadata = true;
  }
  if (snapshot.archives !== undefined) {
    candidate.archives = snapshot.archives;
    hasMetadata = true;
  }
  return { candidate, hasMetadata };
}

function sidecarFromSnapshot(snapshot: ReturnSnapshot): WorkspaceSidecar | null {
  const { candidate, hasMetadata } = sidecarCandidate(snapshot);
  if (!hasMetadata) return null;
  const parsed = WorkspaceSidecarSchema.safeParse(candidate);
  if (parsed.success) return parsed.data;
  const { expected: _expected, ...withoutExpected } = candidate;
  const fallback = WorkspaceSidecarSchema.safeParse(withoutExpected);
  if (!fallback.success || snapshot.expected !== undefined) throw new Error("Invalid workspace snapshot metadata.");
  return fallback.data;
}

export function openInitialWorkspace(
  ref: WorkspaceRef,
  input: Record<string, unknown>,
  snapshot: ReturnSnapshot | undefined,
  createdAt: string,
): RevisionRecord {
  const confirmations = snapshot ? parseSnapshotConfirmations(snapshot.confirmations) : undefined;
  const submittedProvenance = snapshot?.submittedProvenance ? carryForwardProvenance(snapshot.submittedProvenance, input) : undefined;
  const sidecar = snapshot ? sidecarFromSnapshot(snapshot) : null;
  return initWorkspace(ref, input, createdAt, {
    ...(confirmations ? { confirmations } : {}),
    ...(submittedProvenance ? { submittedProvenance } : {}),
    ...(sidecar
      ? {
          beforePublish: (target) => {
            const written = writeWorkspaceSidecarUnlocked(target, sidecar);
            if (!written.ok) throw new Error(written.error);
          },
        }
      : {}),
  });
}
