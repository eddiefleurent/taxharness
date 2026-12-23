import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageAuditRecord, PdfSource, RecordSources } from "../../src/pipeline/ingest.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { DEVICE_OWNER, draftKeyForOwner, invalidateDraftWrites } from "../../src/ui/draft/draft-keys.js";
import { clearDraft } from "../../src/ui/draft/draft-resume.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import {
  createBlankReturnInput,
  createInitialReturnDocument,
  reduceReturnDocument,
  workspaceOpenFindings,
} from "../../src/ui/draft/return-state.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import {
  cancelPendingCommits,
  flushPendingCommits,
  REVIEW_INPUT_DEBOUNCE_MS,
  useDebouncedCommit,
} from "../../src/ui/draft/use-debounced-commit.js";
import { DRAFT_SAVE_DEBOUNCE_MS, type DraftPayload, useDebouncedDraftSave } from "../../src/ui/draft/use-debounced-draft-save.js";
import { updateRowField } from "../../src/ui/review/review-edits.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { buildRecordAnchorIndex, lookupRecordAnchor, recordAnchorForSource, recordAnchorId } from "../../src/ui/shared/review-targets.js";
import { useWorkspacePrefs } from "../../src/ui/workbench/use-workspace-prefs.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];

function setupDom(): { win: Window; container: HTMLElement; root: Root; session: DomSession } {
  const win = new Window({ url: "http://localhost:5173/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "sessionStorage",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "KeyboardEvent",
    "CustomEvent",
    "File",
    "FormData",
    "URL",
    "Blob",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = { win, container, root };
  sessions.push(session);
  return { win, container, root, session };
}

async function renderInto(session: DomSession, el: ReactElement) {
  await act(async () => {
    session.root.render(el);
  });
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  const open = sessions.splice(0);
  for (const session of open) {
    await act(async () => session.root.unmount());
  }
  for (const win of new Set(open.map((session) => session.win))) {
    await win.happyDOM.close();
  }
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  consoleErrorSpy.mockRestore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const baseOptions = { taxYear: 2025 as const, filingStatus: "single" as const, state: "none" as const, roundingMode: "cents" as const };

describe("reduceReturnDocument structural equality and updateRowField guard", () => {
  it("records undo history for real edits and skips identical inputs without calling JSON.stringify", () => {
    const initial = createBlankReturnInput(baseOptions);
    const initialResult = calculateReturn(initial);
    let doc = createInitialReturnDocument({ taxInput: initial, result: initialResult });
    const stringifySpy = vi.spyOn(JSON, "stringify");

    const clonedIdentical: TaxReturnInputDraft = {
      ...initial,
      w2s: [...(initial.w2s ?? [])],
      capitalLots: [...(initial.capitalLots ?? [])],
    };
    doc = reduceReturnDocument(doc, { type: "apply_calculation", taxInput: clonedIdentical, result: initialResult });
    if (doc.kind !== "loaded") throw new Error("expected loaded");
    expect(doc.past).toHaveLength(0);

    const edited: TaxReturnInputDraft = { ...initial, fedEstimatedPaymentsCents: 25_000 };
    const editedResult = calculateReturn(edited);
    doc = reduceReturnDocument(doc, { type: "apply_calculation", taxInput: edited, result: editedResult });
    if (doc.kind !== "loaded") throw new Error("expected loaded");
    expect(doc.past).toHaveLength(1);
    expect(doc.past[0]).toBe(clonedIdentical);

    doc = reduceReturnDocument(doc, { type: "apply_calculation", taxInput: edited, result: editedResult });
    if (doc.kind !== "loaded") throw new Error("expected loaded");
    expect(doc.past).toHaveLength(1);
    expect(stringifySpy).not.toHaveBeenCalled();
  });

  it("returns the original input reference when updateRowField receives an unchanged value", () => {
    const input: TaxReturnInputDraft = { ...SAMPLE_2025_INPUT };
    const lot = input.capitalLots![0]!;
    expect(updateRowField(input, "capitalLots", 0, "proceedsCents", lot.proceedsCents)).toBe(input);
    expect(updateRowField(input, "capitalLots", 0, "broker", lot.broker)).toBe(input);
    expect(updateRowField(input, "capitalLots", 0, "adjustmentCode", undefined)).toBe(input);

    const changed = updateRowField(input, "capitalLots", 0, "proceedsCents", lot.proceedsCents + 100);
    expect(changed).not.toBe(input);
    expect(changed.capitalLots?.[0]?.proceedsCents).toBe(lot.proceedsCents + 100);
    expect(changed.w2s).toBe(input.w2s);
  });
});

describe("indexed record anchor lookups and W-2 scoped review findings", () => {
  it("matches recordAnchorForSource for both exact page and upload-level lookups and keeps findings identical", () => {
    const sources: RecordSources = {
      w2s: { 0: { uploadIndex: 1, physicalPage: 2 } },
      form1099Ints: { 1: { uploadIndex: 1, physicalPage: 2 }, 2: { uploadIndex: 2, physicalPage: 4 } },
      form1099Divs: { 0: { uploadIndex: 3 } },
      capitalLots: { 5: { uploadIndex: 4, physicalPage: 7 }, 6: { uploadIndex: 4, physicalPage: 8 } },
    };
    const index = buildRecordAnchorIndex(sources);
    expect(buildRecordAnchorIndex(sources)).toBe(index);

    const probes: (PdfSource | undefined)[] = [
      { uploadIndex: 1, physicalPage: 2 },
      { uploadIndex: 1 },
      { uploadIndex: 2, physicalPage: 4 },
      { uploadIndex: 2, physicalPage: 9 },
      { uploadIndex: 3 },
      { uploadIndex: 3, physicalPage: 1 },
      { uploadIndex: 4, physicalPage: 7 },
      { uploadIndex: 4, physicalPage: 8 },
      { uploadIndex: 4 },
      { uploadIndex: 99, physicalPage: 1 },
      undefined,
    ];
    for (const probe of probes) {
      expect(lookupRecordAnchor(index, probe)).toBe(recordAnchorForSource(sources, probe));
    }
    expect(lookupRecordAnchor(index, { uploadIndex: 1, physicalPage: 2 })).toBe(recordAnchorId("w2s", 0));
    expect(lookupRecordAnchor(index, { uploadIndex: 4 })).toBe(recordAnchorId("capitalLots", 5));
    expect(lookupRecordAnchor(index, { uploadIndex: 4, physicalPage: 8 })).toBe(recordAnchorId("capitalLots", 6));

    const audit: PageAuditRecord[] = [
      {
        filename: "w2.pdf",
        pageIndex: 0,
        triage: { formType: "w2" },
        skippedAsNoise: false,
        recordsExtracted: 1,
        needsHumanReview: true,
        source: { uploadIndex: 1, physicalPage: 2 },
      },
      {
        filename: "broker.pdf",
        pageIndex: 1,
        triage: { formType: "1099-b" },
        skippedAsNoise: false,
        recordsExtracted: 2,
        needsHumanReview: true,
        source: { uploadIndex: 4 },
      },
      {
        filename: "missing.pdf",
        pageIndex: 2,
        triage: { formType: "1099-int" },
        skippedAsNoise: false,
        recordsExtracted: 0,
        needsHumanReview: true,
        source: { uploadIndex: 9, physicalPage: 1 },
      },
    ] as unknown as PageAuditRecord[];

    const viaInput = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, audit, sources);
    const viaW2s = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, audit, sources);
    expect(viaW2s).toEqual(viaInput);
    expect(viaW2s.map((finding) => finding.anchor)).toEqual([recordAnchorId("w2s", 0), recordAnchorId("capitalLots", 5), undefined]);

    const lotEdited = updateRowField(SAMPLE_2025_INPUT, "capitalLots", 0, "proceedsCents", 999_999);
    expect(workspaceOpenFindings(true, lotEdited.w2s, audit, {}, sources)).toEqual(
      workspaceOpenFindings(true, SAMPLE_2025_INPUT.w2s, audit, {}, sources),
    );
  });
});

describe("debounced draft persistence and stable markSaved", () => {
  function makePayload(fedEstimatedPaymentsCents: number): DraftPayload {
    return {
      taxInput: { ...createBlankReturnInput(baseOptions), fedEstimatedPaymentsCents },
      options: baseOptions,
      confirmations: {},
      importWarnings: [],
    };
  }

  it("coalesces rapid edits into one saveDraft call after 400ms and flushes on pagehide, visibilitychange, and unmount", async () => {
    vi.useFakeTimers();
    const { win, session } = setupDom();
    const saveMock = vi.fn((draft: DraftPayload) => `saved:${draft.taxInput?.fedEstimatedPaymentsCents ?? 0}`);
    const onSaved = vi.fn();
    let api!: ReturnType<typeof useDebouncedDraftSave>;

    function Probe({ payload }: { payload: DraftPayload | null }) {
      api = useDebouncedDraftSave(payload, onSaved, { delayMs: DRAFT_SAVE_DEBOUNCE_MS, save: saveMock });
      return createElement("div");
    }

    await renderInto(session, createElement(Probe, { payload: makePayload(100) }));
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    await renderInto(session, createElement(Probe, { payload: makePayload(200) }));
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    await renderInto(session, createElement(Probe, { payload: makePayload(300) }));
    expect(saveMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS - 1);
    });
    expect(saveMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(300);
    expect(onSaved).toHaveBeenCalledWith("saved:300");

    await renderInto(session, createElement(Probe, { payload: makePayload(400) }));
    expect(saveMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      win.dispatchEvent(new win.Event("pagehide"));
    });
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(400);

    await renderInto(session, createElement(Probe, { payload: makePayload(500) }));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(saveMock).toHaveBeenCalledTimes(3);
    expect(saveMock.mock.calls[2]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(500);

    await renderInto(session, createElement(Probe, { payload: makePayload(600) }));
    api.cancel();
    await act(async () => {
      vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS * 2);
    });
    expect(saveMock).toHaveBeenCalledTimes(3);

    await renderInto(session, createElement(Probe, { payload: makePayload(700) }));
    sessions.splice(sessions.indexOf(session), 1);
    await act(async () => session.root.unmount());
    expect(saveMock).toHaveBeenCalledTimes(4);
    expect(saveMock.mock.calls[3]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(700);
    await win.happyDOM.close();
  });

  it("retains the pending draft when a write fails and persists it on the next flush", async () => {
    vi.useFakeTimers();
    const { win, session } = setupDom();
    const saveMock = vi.fn().mockReturnValueOnce(null).mockReturnValue("saved:retry");
    const onSaved = vi.fn();

    function Probe() {
      useDebouncedDraftSave(makePayload(900), onSaved, { delayMs: DRAFT_SAVE_DEBOUNCE_MS, save: saveMock });
      return createElement("div");
    }

    await renderInto(session, createElement(Probe));
    await act(async () => {
      vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
    });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => {
      win.dispatchEvent(new win.Event("pagehide"));
    });
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledWith("saved:retry");
  });

  it("drops a pending save when the draft was cleared for sign-out or account deletion", async () => {
    vi.useFakeTimers();
    const { win, session } = setupDom();
    let api!: ReturnType<typeof useDebouncedDraftSave>;

    function Probe({ payload }: { payload: DraftPayload | null }) {
      api = useDebouncedDraftSave(payload, () => undefined, { delayMs: DRAFT_SAVE_DEBOUNCE_MS });
      return createElement("div");
    }

    await renderInto(session, createElement(Probe, { payload: makePayload(100) }));
    api!.cancel();
    await renderInto(session, createElement(Probe, { payload: makePayload(200) }));
    clearDraft(DEVICE_OWNER);
    await act(async () => {
      win.dispatchEvent(new win.Event("pagehide"));
    });
    expect(win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toBeNull();

    await renderInto(session, createElement(Probe, { payload: makePayload(300) }));
    clearDraft(DEVICE_OWNER);
    sessions.splice(sessions.indexOf(session), 1);
    await act(async () => session.root.unmount());
    expect(win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toBeNull();
    await win.happyDOM.close();
  });

  it("avoids extra renders within the same saved minute and refreshes the timestamp on a later minute", async () => {
    const { session } = setupDom();
    let renderCount = 0;
    let prefs!: ReturnType<typeof useWorkspacePrefs>;

    function Probe() {
      renderCount += 1;
      prefs = useWorkspacePrefs(null);
      return createElement("div", null, prefs.lastSavedAt ?? "unsaved");
    }

    await renderInto(session, createElement(Probe));
    expect(renderCount).toBe(1);
    expect(prefs.lastSavedAt).toBeNull();

    await act(async () => prefs.markSaved("2026-01-01T00:00:00.000Z"));
    expect(renderCount).toBe(2);
    expect(prefs.lastSavedAt).toBe("2026-01-01T00:00:00.000Z");

    await act(async () => prefs.markSaved("2026-01-01T00:00:01.000Z"));
    await act(async () => prefs.markSaved("2026-01-01T00:00:02.000Z"));
    expect(renderCount).toBe(2);
    expect(prefs.lastSavedAt).toBe("2026-01-01T00:00:00.000Z");

    await act(async () => prefs.markSaved("2026-01-01T00:01:30.000Z"));
    expect(renderCount).toBe(3);
    expect(prefs.lastSavedAt).toBe("2026-01-01T00:01:30.000Z");

    await act(async () => prefs.resetPrefs(true));
    expect(renderCount).toBe(4);
    expect(prefs.lastSavedAt).toBeNull();
  });
});

describe("ReviewEditor conditional mounting and record jump focus", () => {
  it("unmounts ReviewEditor off the 2. Review tab and focuses the target record anchor on jump", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    const { win, container, session } = setupDom();
    const w2Base = SAMPLE_2025_INPUT.w2s![0]!;
    const draftInput: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      state: "OH",
      roundingMode: "wholeDollar",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ ...w2Base, ownerUncertain: true }],
    };
    saveDraft(
      {
        taxInput: draftInput,
        options: { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "wholeDollar" },
        confirmations: {},
        importWarnings: [],
      },
      win.localStorage,
      { ownerId: "device", isSample: false },
    );

    await renderInto(
      session,
      createElement(Workspace, { startWithSample: false, focusUpload: false, resumeRequested: true, onHome: () => undefined }),
    );

    const anchorId = recordAnchorId("w2s", 0);
    expect(container.querySelector(`#${anchorId}`)).toBeNull();

    const jumpBtn = container.querySelector('[data-testid="next-action-cta"]') as HTMLButtonElement | null;
    if (!jumpBtn) throw new Error("Next action CTA button not found");
    await act(async () => {
      jumpBtn.click();
    });
    for (let i = 0; i < 150; i++) {
      const el = container.querySelector(`#${anchorId}`);
      if (el && document.activeElement === el) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    const target = container.querySelector(`#${anchorId}`);
    expect(target).not.toBeNull();
    expect(document.activeElement).toBe(target);

    const sheetTab = [...container.querySelectorAll(".tabs button")].find((button) =>
      button.textContent?.includes("4. File"),
    ) as HTMLButtonElement;
    await act(async () => {
      sheetTab.click();
    });
    for (let i = 0; i < 150; i++) {
      if (container.querySelector(".sheet-table")) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(container.querySelector(`#${anchorId}`)).toBeNull();
  });
});

describe("useDebouncedCommit lifecycle flushes and teardown draft save coordination", () => {
  it("flushes pending edits on unmount, pagehide, and hidden visibilitychange", async () => {
    vi.useFakeTimers();
    const { win, container, session } = setupDom();
    const committed: number[] = [];
    let api!: ReturnType<typeof useDebouncedCommit<number>>;

    function Probe() {
      api = useDebouncedCommit((value: number) => committed.push(value), REVIEW_INPUT_DEBOUNCE_MS);
      return createElement("input", { ...api.inputProps });
    }

    await renderInto(session, createElement(Probe));
    const input = container.querySelector("input");
    if (!input) throw new Error("expected input");

    await act(async () => api.schedule(111));
    expect(input.getAttribute("data-pending-commit")).toBe("true");
    expect(committed).toEqual([]);
    await act(async () => {
      win.dispatchEvent(new win.Event("pagehide"));
    });
    expect(committed).toEqual([111]);
    expect(input.getAttribute("data-pending-commit")).toBeNull();

    await act(async () => api.schedule(222));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(committed).toEqual([111]);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(committed).toEqual([111, 222]);
    expect(input.getAttribute("data-pending-commit")).toBeNull();

    await act(async () => api.schedule(333));
    sessions.splice(sessions.indexOf(session), 1);
    await act(async () => session.root.unmount());
    expect(committed).toEqual([111, 222, 333]);
    await win.happyDOM.close();
  });

  it("drops pending edits on draft invalidation and cancelPendingCommits", async () => {
    vi.useFakeTimers();
    const { win, session } = setupDom();
    const committed: number[] = [];
    let api!: ReturnType<typeof useDebouncedCommit<number>>;

    function Probe() {
      api = useDebouncedCommit((value: number) => committed.push(value), REVIEW_INPUT_DEBOUNCE_MS);
      return createElement("div");
    }

    await renderInto(session, createElement(Probe));
    await act(async () => api.schedule(444));
    await act(async () => invalidateDraftWrites());
    await act(async () => {
      win.dispatchEvent(new win.Event("pagehide"));
    });
    expect(committed).toEqual([]);

    await act(async () => api.schedule(555));
    await act(async () => cancelPendingCommits());
    sessions.splice(sessions.indexOf(session), 1);
    await act(async () => session.root.unmount());
    expect(committed).toEqual([]);
    await win.happyDOM.close();
  });

  it("flushes pending input commits into latest draft payload before pagehide and unmount saves", async () => {
    vi.useFakeTimers();
    const { win, session } = setupDom();
    const latestInputRef: { current: TaxReturnInputDraft } = {
      current: { ...createBlankReturnInput(baseOptions), fedEstimatedPaymentsCents: 100 },
    };
    const makePayload = (input: TaxReturnInputDraft): DraftPayload => ({
      taxInput: input,
      options: baseOptions,
      confirmations: {},
      importWarnings: [],
    });
    const saveMock = vi.fn((draft: DraftPayload) => `saved:${draft.taxInput?.fedEstimatedPaymentsCents ?? 0}`);
    let commitApi!: ReturnType<typeof useDebouncedCommit<number>>;

    function Probe({ payload }: { payload: DraftPayload }) {
      commitApi = useDebouncedCommit((cents: number) => {
        latestInputRef.current = { ...latestInputRef.current, fedEstimatedPaymentsCents: cents };
      }, REVIEW_INPUT_DEBOUNCE_MS);
      useDebouncedDraftSave(payload, () => undefined, {
        delayMs: DRAFT_SAVE_DEBOUNCE_MS,
        save: saveMock,
        beforeFlush: flushPendingCommits,
        getLatestPayload: () => makePayload(latestInputRef.current),
      });
      return createElement("div");
    }

    await renderInto(session, createElement(Probe, { payload: makePayload(latestInputRef.current) }));
    await act(async () => {
      vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
    });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(100);

    await act(async () => commitApi.schedule(750));
    await act(async () => {
      win.dispatchEvent(new win.Event("pagehide"));
    });
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(750);

    await act(async () => commitApi.schedule(925));
    sessions.splice(sessions.indexOf(session), 1);
    await act(async () => session.root.unmount());
    expect(saveMock).toHaveBeenCalledTimes(3);
    expect(saveMock.mock.calls[2]?.[0].taxInput?.fedEstimatedPaymentsCents).toBe(925);
    await win.happyDOM.close();
  });
});
