import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankReturnInput, createInitialReturnDocument, reduceReturnDocument } from "../../src/ui/draft/return-state.js";
import { SAMPLE_DEFAULT_OPTIONS } from "../../src/ui/draft/setup-wizard.js";
import { useReturnEditing } from "../../src/ui/draft/use-return-editing.js";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "CustomEvent",
  "localStorage",
  "sessionStorage",
] as const;

const blank = createBlankReturnInput(SAMPLE_DEFAULT_OPTIONS);
const edited = { ...blank, fedEstimatedPaymentsCents: 125_000 };
const base = createInitialReturnDocument({ taxInput: blank, result: null });
const doc = reduceReturnDocument(base, { type: "apply_calculation", taxInput: edited, result: null });

interface DomHandle {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const openHandles: DomHandle[] = [];

function createDom(): DomHandle {
  const win = new Window({ url: "http://localhost/" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of DOM_GLOBALS) vi.stubGlobal(key, key === "window" ? win : (win as unknown as Record<string, unknown>)[key]);
  const container = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.appendChild(container as never);
  const root = createRoot(container as never);
  const handle = { win, container, root };
  openHandles.push(handle);
  return handle;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

function Harness({
  visible,
  onBeforeHistoryStep,
  dispatchDoc,
}: {
  visible: boolean;
  onBeforeHistoryStep: () => void;
  dispatchDoc: (action: unknown) => void;
}) {
  useReturnEditing({
    doc,
    taxInput: doc.kind === "loaded" ? doc.taxInput : null,
    dispatchDoc: dispatchDoc as never,
    setError: () => undefined,
    onCalcError: () => undefined,
    canUndo: true,
    canRedo: false,
    visible,
    onBeforeHistoryStep,
  });
  return createElement("button", { type: "button" }, "workspace");
}

function pressCtrlZ(dom: DomHandle): boolean {
  const event = new dom.win.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true } as never);
  dom.win.document.body.dispatchEvent(event as never);
  return event.defaultPrevented;
}

const coldBlank = createBlankReturnInput({ ...SAMPLE_DEFAULT_OPTIONS, state: "none" });
const coldDoc = createInitialReturnDocument({ taxInput: coldBlank, result: null });

function ColdHarness({ dispatchDoc }: { dispatchDoc: (action: unknown) => void }) {
  useReturnEditing({
    doc: coldDoc,
    taxInput: coldDoc.kind === "loaded" ? coldDoc.taxInput : null,
    dispatchDoc: dispatchDoc as never,
    setError: () => undefined,
    onCalcError: () => undefined,
    canUndo: false,
    canRedo: false,
    visible: true,
    onBeforeHistoryStep: () => undefined,
  });
  return createElement("button", { type: "button" }, "workspace");
}

afterEach(async () => {
  const handles = openHandles.splice(0);
  for (const handle of handles) {
    await act(async () => handle.root.unmount());
    await handle.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useReturnEditing owns the return calculation and undo/redo shortcuts", () => {
  it("applies undo shortcuts only while the workspace is visible", async () => {
    const dom = createDom();
    const onBeforeHistoryStep = vi.fn();
    const dispatchDoc = vi.fn();
    await act(async () => dom.root.render(createElement(Harness, { visible: false, onBeforeHistoryStep, dispatchDoc })));
    await flush();
    dispatchDoc.mockClear();

    expect(pressCtrlZ(dom)).toBe(false);
    expect(onBeforeHistoryStep).not.toHaveBeenCalled();
    expect(dispatchDoc).not.toHaveBeenCalled();

    await act(async () => dom.root.render(createElement(Harness, { visible: true, onBeforeHistoryStep, dispatchDoc })));
    await flush();
    dispatchDoc.mockClear();

    expect(pressCtrlZ(dom)).toBe(true);
    expect(onBeforeHistoryStep).toHaveBeenCalledTimes(1);
    expect(dispatchDoc).toHaveBeenCalledWith({ type: "undo" });
  });

  it("calculates a loaded document that has no result once on mount", async () => {
    const dom = createDom();
    const dispatchDoc = vi.fn();
    await act(async () => dom.root.render(createElement(ColdHarness, { dispatchDoc })));
    await flush();

    const actions = dispatchDoc.mock.calls.map(([action]) => action as { type?: string; result?: unknown });
    const calculated = actions.find((action) => action.type === "set_result");
    expect(calculated?.type).toBe("set_result");
    expect(calculated?.result).not.toBeNull();
  });
});
