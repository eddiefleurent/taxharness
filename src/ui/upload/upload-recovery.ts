import { IngestRequestError, PartialIngestError } from "./ingest-errors.js";

export type QueuedFileStatus = { kind: "queued" } | { kind: "ready" } | { kind: "failed"; message: string; code?: string | null };

export function applyIngestFailure(
  current: ReadonlyMap<File, QueuedFileStatus>,
  submittedFiles: readonly File[],
  error: unknown,
): ReadonlyMap<File, QueuedFileStatus> {
  const next = new Map(current);
  if (error instanceof PartialIngestError) {
    const failedByIndex = new Map(error.failedDocuments.map((doc) => [doc.documentIndex, doc]));
    submittedFiles.forEach((file, index) => {
      const failure = failedByIndex.get(index);
      if (failure) {
        next.set(file, { kind: "failed", message: failure.message, code: failure.code });
      } else {
        next.set(file, { kind: "ready" });
      }
    });
    return next;
  }
  if (error instanceof IngestRequestError) {
    let offendingIndex = error.documentIndex;
    if (offendingIndex === undefined && error.filename) {
      const match = submittedFiles.findIndex((file) => file.name === error.filename);
      if (match >= 0) offendingIndex = match;
    }
    if (offendingIndex !== undefined && submittedFiles[offendingIndex]) {
      submittedFiles.forEach((file, index) => {
        if (index === offendingIndex) {
          next.set(file, { kind: "failed", message: error.message, code: error.code });
        } else {
          next.set(file, { kind: "ready" });
        }
      });
      return next;
    }
    for (const file of submittedFiles) {
      next.set(file, { kind: "failed", message: error.message, code: error.code });
    }
    return next;
  }
  const message = error instanceof Error ? error.message : "Import failed";
  for (const file of submittedFiles) {
    next.set(file, { kind: "failed", message });
  }
  return next;
}

export function pruneFileStatuses(
  current: ReadonlyMap<File, QueuedFileStatus>,
  remainingFiles: readonly File[],
): ReadonlyMap<File, QueuedFileStatus> {
  if (current.size === 0) return current;
  const keep = new Set(remainingFiles);
  const next = new Map<File, QueuedFileStatus>();
  for (const [file, status] of current) {
    if (keep.has(file)) next.set(file, status);
  }
  return next;
}

export function partitionRecoveryFiles(
  files: readonly File[],
  statuses: ReadonlyMap<File, QueuedFileStatus>,
): { failedFiles: File[]; readyFiles: File[] } {
  const failedFiles: File[] = [];
  const readyFiles: File[] = [];
  for (const file of files) {
    if (statuses.get(file)?.kind === "failed") failedFiles.push(file);
    else readyFiles.push(file);
  }
  return { failedFiles, readyFiles };
}
