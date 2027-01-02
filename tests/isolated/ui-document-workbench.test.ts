import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { expect, it, vi } from "vitest";
import { INGEST_MAX_PDF_IMAGE_PIXELS } from "../../src/security/pdf-preflight.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import DocumentWorkbench from "../../src/ui/review/DocumentWorkbench.js";
import type { BrowserPdf } from "../../src/ui/shared/PdfSourceLink.js";
import * as pdfLayout from "../../src/ui/upload/pdf-layout.js";
import { openSectionAndFocus } from "../../src/ui/upload/prior-return-ui.js";
import { actUntil } from "../helpers/act-settle.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

function stubPdfJs(getDocument: Awaited<ReturnType<typeof pdfLayout.loadPdfJs>>["getDocument"]) {
  return vi.spyOn(pdfLayout.browserPdfRuntime, "loadPdfJs").mockResolvedValue({ getDocument });
}

function activeElement() {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement)) throw new Error("Expected a focused element");
  return element;
}

function setupDom() {
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  return win;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakePdfTask(options?: { onRender?: (pageNumber: number) => { promise: Promise<void>; cancel: () => void } }) {
  const renderedPages: number[] = [];
  const cleanup = vi.fn();
  const destroy = vi.fn(async () => undefined);
  const getPage = vi.fn(async (pageNumber: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
    render: vi.fn(() => {
      renderedPages.push(pageNumber);
      if (options?.onRender) return options.onRender(pageNumber);
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }),
    cleanup,
  }));
  return { task: { promise: Promise.resolve({ getPage }), destroy }, renderedPages, getPage, cleanup, destroy };
}

it("opens the queue workbench and scopes shortcuts to safe review actions", async () => {
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const taxInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "one", employer: "Synthetic", owner: "primary", box1WagesCents: 10_000, box2FedWithheldCents: 0 }],
  });
  const field = "review-record-w2s-0";
  const onJump = vi.fn((anchor: string) => openSectionAndFocus(anchor));
  const onConfirmFinding = vi.fn();
  const noop = () => undefined;
  const button = (label: string) => {
    const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
    if (!found) throw new Error(`Missing ${label}`);
    return found;
  };
  const press = async (target: HTMLElement, key: string, ctrlKey = false) => {
    const event = new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  function Harness() {
    const [accepted, setAccepted] = useState(false);
    return createElement(ReturnResultsHarness, {
      tab: "review",
      onTabChange: noop,
      taxInput,
      result: null,
      readiness: null,
      reviewVersion: 0,
      openFindings: [
        ...(accepted
          ? []
          : [
              {
                key: "scan-one",
                message: "Compare wages",
                context: "one",
                confirmable: true,
                source: { uploadIndex: 0, physicalPage: 2 },
                anchor: field,
              },
            ]),
        { key: "w2-0-owner", message: "Choose owner", context: "two", anchor: "review-record-w2s-0" },
      ],
      audit: [],
      importWarnings: [],
      totalCostUsd: null,
      transferLines: [],
      pdfs: new Map([[0, { name: "Synthetic W-2.pdf", url: "blob:http://localhost:5173/synthetic" }]]),
      onJump,
      onChange: noop,
      onOptionsChange: noop,
      onAddMissingFiles: noop,
      onConfirmFinding: (key, context) => {
        onConfirmFinding(key, context);
        if (key === "scan-one" && context === "one") setAccepted(true);
      },
      onAudit: noop,
    });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    const record = await actUntil(() => container.querySelector<HTMLElement>(`#${field}`));
    const editor = await actUntil(() => record.querySelectorAll<HTMLInputElement>("input").item(1));
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="review-queue-toggle"]');
    if (!toggle) throw new Error("Missing guided review");
    await act(async () => toggle.click());
    await act(async () => button("Open document workbench").click());
    const panel = container.querySelector<HTMLElement>('[aria-label="Document workbench"]');
    if (!panel) throw new Error("Missing workbench");
    const source = await actUntil(() => panel.querySelector<HTMLAnchorElement>('[aria-label="Source document"] a'));
    expect(source.href).toBe("blob:http://localhost:5173/synthetic#page=2");
    expect(await press(editor, "j")).toBe(false);
    expect(await press(button("Close document workbench"), "a", true)).toBe(false);
    expect(await press(button("Close document workbench"), "e")).toBe(true);
    expect(onJump).toHaveBeenLastCalledWith(field);
    expect(document.activeElement).toBe(record);
    const setValue = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
    if (!setValue) throw new Error("Missing native input setter");
    await act(async () => {
      setValue.call(editor, "123.456");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(editor.getAttribute("aria-invalid")).toBe("true");
    expect(await press(editor, "Escape")).toBe(true);
    expect(editor.value).toBe("123.456");
    expect(editor.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).not.toBe(editor);
    expect(await press(button("Close document workbench"), "j")).toBe(true);
    expect(panel.querySelector('[aria-label="Selected review item"]')?.textContent).toContain("Choose owner");
    const queue = activeElement();
    expect(queue.classList.contains("document-workbench-queue")).toBe(true);
    expect(await press(queue, "a")).toBe(false);
    expect(onConfirmFinding).not.toHaveBeenCalled();
    expect(await press(queue, "k")).toBe(true);
    expect(await press(button("Edit linked field"), "Escape")).toBe(true);
    expect(document.activeElement).toBe(queue);
    expect(await press(queue, "a")).toBe(true);
    expect(onConfirmFinding).toHaveBeenCalledExactlyOnceWith("scan-one", "one");
    expect(panel.querySelector('[aria-label="Selected review item"]')?.textContent).toContain("Choose owner");
    expect(panel.querySelector('[aria-label="Review items"]')?.textContent).not.toContain("Compare wages");
    expect(await press(queue, "a")).toBe(false);
    await act(async () => button("Close document workbench").click());
    expect(container.querySelector(`#${field}`)).toBe(record);
    expect(record.contains(editor)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.unstubAllGlobals();
  }
});

it("reuses the open PDF handle across review items and pages and destroys it when switching files or closing", async () => {
  const win = setupDom();
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const taskA = createFakePdfTask();
  const taskB = createFakePdfTask();
  const tasks = [taskA.task, taskB.task];
  const getDocument = vi.fn().mockImplementation(() => {
    const next = tasks.shift();
    if (!next) throw new Error("Unexpected getDocument call");
    return next;
  });
  stubPdfJs(getDocument);
  const fileA = new Blob([appendMinimalXref(["%PDF-1.4\n% pdf-a\n"])], { type: "application/pdf" });
  const fileB = new Blob([appendMinimalXref(["%PDF-1.4\n% pdf-b\n"])], { type: "application/pdf" });
  const arrayBufferA = vi.spyOn(fileA, "arrayBuffer");
  const arrayBufferB = vi.spyOn(fileB, "arrayBuffer");
  const taxInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "one", employer: "Synthetic", owner: "primary", box1WagesCents: 10_000, box2FedWithheldCents: 0 }],
  });
  const noop = () => undefined;
  const button = (label: string) => {
    const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
    if (!found) throw new Error(`Missing ${label}`);
    return found;
  };
  const press = async (target: HTMLElement, key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => {
      target.dispatchEvent(event);
    });
  };
  try {
    await act(async () =>
      root.render(
        createElement(ReturnResultsHarness, {
          tab: "review",
          onTabChange: noop,
          taxInput,
          result: null,
          readiness: null,
          reviewVersion: 0,
          openFindings: [
            { key: "scan-1", message: "Item 1 on page 2", context: "1", source: { uploadIndex: 0, physicalPage: 2 } },
            { key: "scan-2", message: "Item 2 on page 2", context: "2", source: { uploadIndex: 0, physicalPage: 2 } },
            { key: "scan-3", message: "Item 3 on page 5", context: "3", source: { uploadIndex: 0, physicalPage: 5 } },
            { key: "scan-4", message: "Item 4 on second PDF", context: "4", source: { uploadIndex: 1, physicalPage: 1 } },
          ],
          audit: [],
          importWarnings: [],
          totalCostUsd: null,
          transferLines: [],
          pdfs: new Map<number, BrowserPdf>([
            [0, { name: "Brokerage.pdf", url: "blob:http://localhost:5173/a", file: fileA }],
            [1, { name: "W2.pdf", url: "blob:http://localhost:5173/b", file: fileB }],
          ]),
          onJump: noop,
          onChange: noop,
          onOptionsChange: noop,
          onAddMissingFiles: noop,
          onConfirmFinding: noop,
          onAudit: noop,
        }),
      ),
    );
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="review-queue-toggle"]');
    if (!toggle) throw new Error("Missing guided review");
    await act(async () => toggle.click());
    await act(async () => button("Open document workbench").click());
    const panel = container.querySelector<HTMLElement>('[aria-label="Document workbench"]');
    if (!panel) throw new Error("Missing workbench");
    const canvas = await actUntil(() => {
      const node = panel.querySelector<HTMLCanvasElement>('canvas[role="img"]');
      return node && !node.hidden && node.getAttribute("aria-label") === "Source PDF page 2" ? node : null;
    });
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledWith({
      data: expect.any(Uint8Array),
      disableFontFace: true,
      isEvalSupported: false,
      maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
      useSystemFonts: true,
      useWasm: false,
      useWorkerFetch: false,
      verbosity: 0,
    });
    expect(arrayBufferA).toHaveBeenCalledTimes(1);
    expect(taskA.renderedPages).toEqual([2]);
    expect(taskA.cleanup).toHaveBeenCalledTimes(1);

    await press(button("Close document workbench"), "j");
    expect(panel.querySelector('[aria-label="Selected review item"]')?.textContent).toContain("Item 2 on page 2");
    expect(panel.querySelector<HTMLCanvasElement>('canvas[role="img"]')).toBe(canvas);
    expect(canvas.hidden).toBe(false);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(arrayBufferA).toHaveBeenCalledTimes(1);
    expect(taskA.renderedPages).toEqual([2]);

    await press(activeElement(), "j");
    await actUntil(() =>
      panel.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute("aria-label") === "Source PDF page 5" && !canvas.hidden
        ? canvas
        : null,
    );
    expect(panel.querySelector<HTMLCanvasElement>('canvas[role="img"]')).toBe(canvas);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(arrayBufferA).toHaveBeenCalledTimes(1);
    expect(taskA.renderedPages).toEqual([2, 5]);
    expect(taskA.cleanup).toHaveBeenCalledTimes(2);
    expect(taskA.destroy).not.toHaveBeenCalled();

    await press(activeElement(), "j");
    await actUntil(() =>
      panel.querySelector<HTMLCanvasElement>('canvas[role="img"]')?.getAttribute("aria-label") === "Source PDF page 1" && !canvas.hidden
        ? canvas
        : null,
    );
    expect(taskA.destroy).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledTimes(2);
    expect(arrayBufferB).toHaveBeenCalledTimes(1);
    expect(taskB.renderedPages).toEqual([1]);
    expect(taskB.destroy).not.toHaveBeenCalled();

    await act(async () => button("Close document workbench").click());
    expect(taskB.destroy).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("cancels in-flight renders on rapid page switches and resets the source dropdown on item change", async () => {
  const win = setupDom();
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const page2Deferred = createDeferred<void>();
  const page2Cancel = vi.fn(() => page2Deferred.reject(new Error("RenderingCancelledException")));
  const page3Deferred = createDeferred<void>();
  const fake = createFakePdfTask({
    onRender: (pageNumber) => {
      if (pageNumber === 2) return { promise: page2Deferred.promise, cancel: page2Cancel };
      if (pageNumber === 3) return { promise: page3Deferred.promise, cancel: vi.fn() };
      return { promise: Promise.resolve(), cancel: vi.fn() };
    },
  });
  const getDocument = vi.fn().mockImplementation(() => fake.task);
  stubPdfJs(getDocument);
  const file = new Blob([appendMinimalXref(["%PDF-1.4\n% pdf-multi\n"])], { type: "application/pdf" });
  const pdfs = new Map<number, BrowserPdf>([[0, { name: "Brokerage.pdf", url: "blob:http://localhost:5173/multi", file }]]);
  const sourcesA = [
    { uploadIndex: 0, physicalPage: 1 },
    { uploadIndex: 0, physicalPage: 2 },
    { uploadIndex: 0, physicalPage: 3 },
  ];
  const sourcesB = [
    { uploadIndex: 0, physicalPage: 1 },
    { uploadIndex: 0, physicalPage: 4 },
  ];
  try {
    await act(async () => root.render(createElement(DocumentWorkbench, { itemId: "item-a", sources: sourcesA, pdfs })));
    const canvas = await actUntil(() => {
      const node = container.querySelector<HTMLCanvasElement>('canvas[role="img"]');
      return node && !node.hidden && node.getAttribute("aria-label") === "Source PDF page 1" ? node : null;
    });
    const select = container.querySelector("select");
    if (!select) throw new Error("Missing source page select");
    const setSelect = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")?.set;
    if (!setSelect) throw new Error("Missing select setter");
    const choose = async (value: string) => {
      await act(async () => {
        setSelect.call(select, value);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };

    await choose("0-2");
    await actUntil(() => (fake.renderedPages.includes(2) ? true : null));
    await choose("0-3");
    await actUntil(() => (page2Cancel.mock.calls.length === 1 && fake.renderedPages.includes(3) ? true : null));
    expect(page2Cancel).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("This page couldn’t be rendered");

    await act(async () => {
      page3Deferred.resolve();
    });
    await actUntil(() => (!canvas.hidden && canvas.getAttribute("aria-label") === "Source PDF page 3" ? canvas : null));
    expect(container.querySelector<HTMLCanvasElement>('canvas[role="img"]')).toBe(canvas);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(fake.cleanup).toHaveBeenCalledTimes(3);

    await act(async () => root.render(createElement(DocumentWorkbench, { itemId: "item-b", sources: sourcesB, pdfs })));
    await actUntil(() => (!canvas.hidden && canvas.getAttribute("aria-label") === "Source PDF page 1" ? canvas : null));
    expect(select.value).toBe("0-1");
    expect(getDocument).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("destroys the open PDF handle on tab switch, file replacement, and workspaceEpoch remount", async () => {
  const win = setupDom();
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const created = [createFakePdfTask(), createFakePdfTask(), createFakePdfTask()];
  let index = 0;
  const getDocument = vi.fn().mockImplementation(() => {
    const next = created[index++];
    if (!next) throw new Error("Unexpected getDocument call");
    return next.task;
  });
  stubPdfJs(getDocument);
  const taxInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "one", employer: "Synthetic", owner: "primary", box1WagesCents: 10_000, box2FedWithheldCents: 0 }],
  });
  const noop = () => undefined;
  let controls!: { setTab: (tab: "documents" | "review" | "results") => void; replaceFile: () => void; bumpEpoch: () => void };
  function Harness() {
    const [tab, setTab] = useState<"documents" | "review" | "results" | "file" | "plan">("review");
    const [epoch, setEpoch] = useState(0);
    const [pdfs, setPdfs] = useState<ReadonlyMap<number, BrowserPdf>>(
      () =>
        new Map([
          [
            0,
            {
              name: "One.pdf",
              url: "blob:http://localhost:5173/1",
              file: new Blob([appendMinimalXref(["%PDF-1.4\n% v1\n"])], { type: "application/pdf" }),
            },
          ],
        ]),
    );
    controls = {
      setTab,
      replaceFile: () =>
        setPdfs(
          new Map([
            [
              0,
              {
                name: "Two.pdf",
                url: "blob:http://localhost:5173/2",
                file: new Blob([appendMinimalXref(["%PDF-1.4\n% v2\n"])], { type: "application/pdf" }),
              },
            ],
          ]),
        ),
      bumpEpoch: () => setEpoch((current) => current + 1),
    };
    return createElement(ReturnResultsHarness, {
      key: epoch,
      tab,
      onTabChange: setTab,
      taxInput,
      result: null,
      readiness: null,
      reviewVersion: 0,
      openFindings: [{ key: "scan-1", message: "Check line 1", context: "1", source: { uploadIndex: 0, physicalPage: 1 } }],
      audit: [],
      importWarnings: [],
      totalCostUsd: null,
      transferLines: [],
      pdfs,
      onJump: noop,
      onChange: noop,
      onOptionsChange: noop,
      onAddMissingFiles: noop,
      onConfirmFinding: noop,
      onAudit: noop,
    });
  }
  const openWorkbench = async () => {
    const findOpen = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Open document workbench");
    if (!findOpen()) {
      const toggle = container.querySelector<HTMLButtonElement>('[data-testid="review-queue-toggle"]');
      if (!toggle) throw new Error("Missing guided review");
      await act(async () => toggle.click());
    }
    const openBtn = findOpen();
    if (!openBtn) throw new Error("Missing Open document workbench button");
    await act(async () => openBtn.click());
    await actUntil(() => {
      const node = container.querySelector<HTMLCanvasElement>('canvas[role="img"]');
      return node && !node.hidden ? node : null;
    });
  };
  try {
    await act(async () => root.render(createElement(Harness)));
    await openWorkbench();
    expect(created[0]?.destroy).not.toHaveBeenCalled();

    await act(async () => controls.setTab("results"));
    expect(created[0]?.destroy).toHaveBeenCalledTimes(1);

    await act(async () => controls.setTab("review"));
    await openWorkbench();
    expect(created[1]?.destroy).not.toHaveBeenCalled();

    await act(async () => controls.replaceFile());
    await actUntil(() => (created[2] && created[2].renderedPages.length === 1 ? true : null));
    expect(created[1]?.destroy).toHaveBeenCalledTimes(1);
    expect(created[2]?.destroy).not.toHaveBeenCalled();

    await act(async () => controls.bumpEpoch());
    expect(created[2]?.destroy).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
