import { type RefObject, useEffect, useRef } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { forgetHubReturn, type HubCheckpoint, readRememberedHubReturn } from "./active-hub-return.js";
import { type HubActiveReturn, readHubReturn } from "./hub-client.js";
import { returnFingerprint } from "./hub-sync.js";
import type { HubActiveStore } from "./use-hub-sync.js";

const RETRY_DELAYS_MS = [250, 1_000, 3_000];
const REOPEN_FAILED = "TaxHarness could not reopen your last Returns Hub return. Open it again from the Returns Hub.";

interface HubReloadOptions {
  enabled: boolean;
  hub: HubActiveStore;
  taxInputRef: RefObject<TaxReturnInputDraft | null>;
  openReturn: (input: TaxReturnInputDraft, active: HubActiveReturn) => void;
  applyRemote: (input: TaxReturnInputDraft) => void;
  onFailed: (message: string) => void;
}

function rebind(
  { hub, taxInputRef, openReturn, applyRemote }: HubReloadOptions,
  found: { input: TaxReturnInputDraft; active: HubActiveReturn },
  checkpoint: HubCheckpoint | undefined,
): void {
  const { input, active } = found;
  const local = taxInputRef.current && returnFingerprint(taxInputRef.current);
  const unchanged = local === returnFingerprint(input);
  if (!unchanged && (!checkpoint || local !== checkpoint.local)) {
    openReturn(input, active);
    return;
  }
  const unsaved = !unchanged && checkpoint?.unsaved === true;
  if (!unchanged && !unsaved) applyRemote(input);
  hub.attach(active, input, { conflicted: unsaved && checkpoint.head !== active.head });
}

export function useHubReload(options: HubReloadOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  useEffect(() => {
    const remembered = optionsRef.current.enabled ? readRememberedHubReturn() : null;
    if (!remembered) return;
    const { workspaceId, checkpoint } = remembered;
    const shownAtStart = optionsRef.current.taxInputRef.current;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async (retries: readonly number[]): Promise<void> => {
      const outcome = await readHubReturn(workspaceId);
      const current = optionsRef.current;
      if (!live || current.hub.active || readRememberedHubReturn()?.workspaceId !== workspaceId) return;
      if (outcome.kind === "missing") return forgetHubReturn();
      const editedMeanwhile = current.taxInputRef.current !== shownAtStart;
      if (outcome.kind === "read" && !editedMeanwhile) return rebind(current, outcome, checkpoint);
      const [delayMs, ...later] = retries;
      if (delayMs === undefined || editedMeanwhile) {
        forgetHubReturn();
        return current.onFailed(REOPEN_FAILED);
      }
      timer = setTimeout(() => void attempt(later), delayMs);
    };
    void attempt(RETRY_DELAYS_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
}
