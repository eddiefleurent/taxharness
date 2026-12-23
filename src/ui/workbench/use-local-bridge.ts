import { type Dispatch, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { ReturnDocumentAction } from "../draft/return-state.js";
import { initialResultFor } from "../shared/cold-load.js";
import { parseTaxReturnInput } from "../shared/return-parse-cache.js";
import { readBridgeLink, storeBridgeLink, takeBridgeLinkFragment } from "./bridge-link-storage.js";
import { createBridgeClient, createBridgeSync, parseBridgeFragment } from "./local-bridge.js";

const POLL_MS = 1000;
const PUSH_DEBOUNCE_MS = 500;

interface LocalBridgeOptions {
  taxInput: TaxReturnInputDraft | null;
  taxInputRef?: RefObject<TaxReturnInputDraft | null>;
  hasResult: boolean;
  dispatchDoc: Dispatch<ReturnDocumentAction>;
  applyCalculation: (next: TaxReturnInputDraft) => void;
  calculateIntoDoc: (next: TaxReturnInputDraft, commitInput: boolean) => void;
  setError: (message: string | null) => void;
  beforeFlush?: () => boolean | undefined;
  resetForWorkspaceReturn?: () => void;
  pollMs?: number;
  pushDebounceMs?: number;
}

function isValidForBridgeSync(input: TaxReturnInputDraft): boolean {
  if (!parseTaxReturnInput(input).success) return false;
  try {
    initialResultFor(input);
    return true;
  } catch {
    return false;
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function isLoopbackPage(): boolean {
  return typeof window !== "undefined" && LOOPBACK_HOSTS.has(window.location.hostname);
}

function takeBridgeConfig() {
  if (!isLoopbackPage()) return null;
  const hash = takeBridgeLinkFragment();
  const link = hash ?? readBridgeLink();
  const config = link === null ? null : parseBridgeFragment(link);
  if (hash !== null && config !== null) storeBridgeLink(hash);
  return config;
}

export interface BridgeNotice {
  tone: "info" | "warning";
  text: string;
}

export interface LiveBridge {
  workspace: string;
  notice: BridgeNotice;
  unlink: () => void;
  holdsWorkspaceReturn: boolean;
  backed: boolean;
  linkLost: boolean;
  flushPending: () => boolean;
  needsUnloadWarning: () => boolean;
}

type LinkState = "live" | "replaced" | "lost";

export function bridgeDraftPolicy(live: LiveBridge | null, base: { canAutoRestore: boolean }) {
  const held = live?.holdsWorkspaceReturn === true;
  return { persist: !held, canAutoRestore: base.canAutoRestore && !held, discardOnRevoke: !held };
}

export function useLocalBridge(options: LocalBridgeOptions): LiveBridge | null {
  const [config, setConfig] = useState(takeBridgeConfig);
  const [link, setLink] = useState<LinkState>("live");
  const [holdsWorkspaceReturn, setHoldsWorkspaceReturn] = useState(false);
  const linked = link === "live";
  const [clash, setClash] = useState<string | null>(null);
  const syncRef = useRef<ReturnType<typeof createBridgeSync> | null>(null);
  const unlink = useCallback(() => {
    storeBridgeLink(null);
    syncRef.current?.stop();
    syncRef.current = null;
    setHoldsWorkspaceReturn(false);
    setLink("replaced");
  }, []);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const renderedGeneration = useRef(0);
  renderedGeneration.current = syncRef.current?.generation() ?? 0;

  const syncLatestLocal = useCallback(() => {
    const sync = syncRef.current;
    if (!sync) return null;
    const current = optionsRef.current;
    const flushed = current.beforeFlush?.() === true;
    const latest = current.taxInputRef ? current.taxInputRef.current : current.taxInput;
    if (latest !== null) {
      if (flushed || latest !== current.taxInput) {
        sync.noteLocal(latest, isValidForBridgeSync(latest), sync.generation());
      } else {
        sync.noteLocal(latest, current.hasResult, renderedGeneration.current);
      }
    }
    return sync;
  }, []);

  const flushPending = useCallback(() => {
    const sync = syncLatestLocal();
    return sync ? sync.flushUnload() : false;
  }, [syncLatestLocal]);

  const needsUnloadWarning = useCallback(() => {
    const sync = syncLatestLocal();
    return sync ? sync.needsUnloadWarning() : false;
  }, [syncLatestLocal]);

  useEffect(() => {
    const relink = () => {
      if (!isLoopbackPage()) return;
      const hash = takeBridgeLinkFragment();
      if (hash === null) return;
      const next = parseBridgeFragment(hash);
      if (!next) return;
      if (linked && config?.url === next.url && config.token === next.token && config.workspace === next.workspace) return;
      if (holdsWorkspaceReturn || optionsRef.current.taxInput !== null) {
        if (!window.confirm("Open this local workspace and replace the return on this page? Any unsynced edits will be lost.")) return;
      }
      storeBridgeLink(hash);
      syncRef.current?.stop();
      syncRef.current = null;
      setClash(null);
      setConfig(next);
      setLink("live");
    };
    window.addEventListener("hashchange", relink);
    return () => window.removeEventListener("hashchange", relink);
  }, [config, holdsWorkspaceReturn, linked]);

  useEffect(() => {
    if (!config || !linked) return;
    const sync = createBridgeSync(createBridgeClient(config), {
      onRemote: (input, _revision, first) => {
        const current = optionsRef.current;
        if (first) {
          setHoldsWorkspaceReturn(true);
          current.resetForWorkspaceReturn?.();
          current.dispatchDoc({ type: "replace", taxInput: input, result: null, totalCostUsd: 0, isSample: false });
          current.calculateIntoDoc(input, false);
        } else {
          current.applyCalculation(input);
        }
      },
      onError: (message) => optionsRef.current.setError(message),
      onNotice: setClash,
      onLost: () => {
        storeBridgeLink(null);
        setLink("lost");
      },
    });
    syncRef.current = sync;
    void sync.poll();
    const pollMs = optionsRef.current.pollMs ?? POLL_MS;
    const timer = window.setInterval(() => void sync.poll(), pollMs);
    const onPageHide = () => {
      flushPending();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushPending();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!needsUnloadWarning()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeunload", onBeforeUnload);
      sync.stop();
      syncRef.current = null;
    };
  }, [config, linked, flushPending, needsUnloadWarning]);

  const { taxInput, hasResult } = options;
  useEffect(() => {
    if (!config || !linked || taxInput === null) return;
    const sync = syncRef.current;
    if (!sync) return;
    const seen = renderedGeneration.current;
    sync.noteLocal(taxInput, hasResult, seen);
    if (!hasResult) return;
    const pushDebounceMs = optionsRef.current.pushDebounceMs ?? PUSH_DEBOUNCE_MS;
    const timer = window.setTimeout(() => void sync.pushLocal(taxInput, seen), pushDebounceMs);
    return () => window.clearTimeout(timer);
  }, [config, linked, taxInput, hasResult]);

  if (!config) return null;
  const label = `local workspace "${config.workspace}"`;
  const notice: BridgeNotice =
    link === "replaced"
      ? {
          tone: "info",
          text: `The live link to ${label} is off because this page now shows a different return. Ask your assistant for a new link to reconnect.`,
        }
      : link === "lost"
        ? {
            tone: "warning",
            text: `The live link to ${label} ended because the local bridge stopped answering. Edits here are no longer saved to the workspace, so ask your assistant for a new link to reconnect.`,
          }
        : clash
          ? { tone: "warning", text: clash }
          : { tone: "info", text: `Live-linked to ${label}. Edits here and from your assistant sync both ways.` };
  return {
    workspace: config.workspace,
    notice,
    unlink,
    holdsWorkspaceReturn,
    backed: holdsWorkspaceReturn && linked,
    linkLost: holdsWorkspaceReturn && link === "lost",
    flushPending,
    needsUnloadWarning,
  };
}
