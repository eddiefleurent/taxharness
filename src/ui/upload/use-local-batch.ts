import { useEffect, useState } from "react";
import type { IngestProgress } from "../../pipeline/types.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { buildIngestForm, type IngestNameRoster, requestIngest } from "./ingest-request.js";
import { hasLocalIngestCandidateBatch, isZipFileName } from "./local-ingest-files.js";
import { isDeterministicOnlyBatch } from "./upload-types.js";

type IngestExecutionOutcome =
  { kind: "ok"; unlockedFiles?: File[]; data: Awaited<ReturnType<typeof requestIngest>> } | { kind: "needs_consent" };

export async function executeIngestBatch(params: {
  files: readonly File[];
  options: ReturnOptions;
  names: IngestNameRoster;
  privacyConsent: boolean;
  signal: AbortSignal;
  onProgress: (progress: IngestProgress) => void;
}): Promise<IngestExecutionOutcome> {
  if (hasLocalIngestCandidateBatch(params.files)) {
    const { runLocalDeterministicIngest } = await import("./local-ingest.js");
    const localOutcome = await runLocalDeterministicIngest(params.files, params.options, params.signal, params.onProgress);
    if (localOutcome.kind === "local") return { kind: "ok", data: localOutcome.data };
  }
  if (!params.privacyConsent) return { kind: "needs_consent" };
  const form = buildIngestForm(params.options, params.names, params.files);
  let unlockedFiles: File[] | undefined;
  const data = await requestIngest(form, params.onProgress, params.signal, {
    triageImages: true,
    onUnlocked: (files) => {
      unlockedFiles = files;
    },
  });
  return { kind: "ok", data, ...(unlockedFiles ? { unlockedFiles } : {}) };
}

export function useLocalBatchState(files: readonly File[]) {
  const [zipLocal, setZipLocal] = useState<{ files: readonly File[]; local: boolean } | null>(null);

  const syncLocalOnly = isDeterministicOnlyBatch(files);
  const hasZipFile = files.some((file) => isZipFileName(file.name));
  const zipLocalOnly = zipLocal?.files === files && zipLocal.local;
  const batchLocalOnly = syncLocalOnly || zipLocalOnly;

  useEffect(() => {
    if (syncLocalOnly || !hasZipFile) {
      setZipLocal(null);
      return;
    }
    const controller = new AbortController();
    void import("./local-ingest.js")
      .then(({ classifyBatchForLocalIngest }) => classifyBatchForLocalIngest(files, controller.signal))
      .then((kind) => {
        if (!controller.signal.aborted) setZipLocal({ files, local: kind === "local" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setZipLocal({ files, local: false });
      });
    return () => controller.abort();
  }, [files, syncLocalOnly, hasZipFile]);

  return { batchLocalOnly };
}
