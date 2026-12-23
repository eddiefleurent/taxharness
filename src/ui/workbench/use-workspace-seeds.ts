import { useEffect, useRef } from "react";
import type { LoadedDraft } from "../draft/draft-store.js";
import { createInitialReturnDocument, INITIAL_RETURN_DOCUMENT } from "../draft/return-state.js";
import { sampleFor } from "../draft/sample-return.js";
import { SAMPLE_DEFAULT_OPTIONS } from "../draft/setup-wizard.js";
import { initialResultFor } from "../shared/cold-load.js";

export function createSeedReturnDocument(restored: LoadedDraft | null, startWithSample: boolean) {
  const seed = restored
    ? restored.taxInput
      ? {
          taxInput: restored.taxInput,
          confirmations: restored.confirmations,
          importWarnings: restored.importWarnings,
          ...(restored.audit && restored.audit.length > 0 ? { audit: restored.audit } : {}),
          ...(restored.importSources ? { importSources: { files: [], ...restored.importSources } } : {}),
          isSample: restored.isSample ?? false,
        }
      : null
    : startWithSample
      ? { taxInput: sampleFor(SAMPLE_DEFAULT_OPTIONS), isSample: true }
      : null;
  return seed ? createInitialReturnDocument({ ...seed, result: initialResultFor(seed.taxInput) }) : INITIAL_RETURN_DOCUMENT;
}

interface WorkspaceSeedOptions {
  seedKey: number;
  sample: boolean;
  resume: boolean;
  loadSample: () => void;
  flushDraft: () => void;
  resumeDraft: () => void;
}

export function useWorkspaceSeeds({ seedKey, sample, resume, loadSample, flushDraft, resumeDraft }: WorkspaceSeedOptions) {
  const lastKey = useRef(seedKey);
  useEffect(() => {
    if (seedKey === lastKey.current) return;
    lastKey.current = seedKey;
    if (sample) {
      loadSample();
      return;
    }
    if (!resume) return;
    flushDraft();
    resumeDraft();
  }, [seedKey, sample, resume, loadSample, flushDraft, resumeDraft]);
}
