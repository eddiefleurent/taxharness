import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FilingLine } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { App } from "../../src/ui/App.js";
import type { AppLazyLoaders } from "../../src/ui/components/LazyBoundary.js";
import { Field, fieldDescribedBy, LiveAnnouncerProvider, useLiveAnnouncer } from "../../src/ui/components/primitives.js";
import { WorkspaceBoundary } from "../../src/ui/LazyBoundaries.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { CountInput, MoneyInput, StateCodeInput, TextInput } from "../../src/ui/review/ReviewInputs.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { UploadPanel } from "../../src/ui/upload/UploadPanel.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { WorkspaceHeader } from "../../src/ui/workbench/WorkspaceChrome.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];
const noop = () => undefined;

async function mount(el: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    File: win.File,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const entry = { win, container, root };
  mounted.push(entry);
  await act(async () => root.render(el));
  return entry;
}

afterEach(async () => {
  vi.useRealTimers();
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function typeInto(m: Mounted, input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = input instanceof m.win.HTMLTextAreaElement ? m.win.HTMLTextAreaElement.prototype : m.win.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

function liveText(m: Mounted): string {
  return m.container.querySelector('[data-testid="live-announcer"]')?.textContent ?? "";
}

function accessibleName(container: HTMLElement, input: HTMLInputElement | HTMLTextAreaElement): string | null {
  const labelledBy = input.getAttribute("aria-labelledby");
  if (labelledBy) {
    const ids = labelledBy.split(/\s+/).filter(Boolean);
    if (ids.length > 0) {
      const text = ids.map((id) => container.querySelector(`[id="${id}"]`)?.textContent ?? "").join(" ");
      return text.trim() || null;
    }
  }
  const label = container.querySelector(`label[for="${input.id}"]`);
  return label?.textContent?.trim() ?? null;
}

function describedByElements(container: HTMLElement, input: HTMLInputElement | HTMLTextAreaElement): Element[] {
  const ids = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return ids.map((id) => container.querySelector(`[id="${id}"]`)).filter((el): el is Element => el !== null);
}

function assertLinkedError(container: HTMLElement, input: HTMLInputElement | HTMLTextAreaElement, labelText: string, expectedText: string) {
  expect(input.id).toMatch(/\S+/);
  expect(accessibleName(container, input)).toBe(labelText);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  const elements = describedByElements(container, input);
  const errorEl = elements.find((el) => el.getAttribute("role") === "alert");
  expect(errorEl).not.toBeUndefined();
  expect(errorEl?.textContent).toBe(expectedText);
  const namedBy = (input.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  expect(namedBy).not.toContain(errorEl?.getAttribute("id"));
}

describe("Field primitive error wiring", () => {
  it("computes consistent aria-describedby tokens via fieldDescribedBy", () => {
    expect(fieldDescribedBy("wages", {})).toBeUndefined();
    expect(fieldDescribedBy("wages", { hint: "Box 1" })).toBe("wages-hint");
    expect(fieldDescribedBy("wages", { error: "Required" })).toBe("wages-error");
    expect(fieldDescribedBy("wages", { hint: "Box 1", error: "Required" })).toBe("wages-hint wages-error");
  });

  it("renders a deterministic alert element when Field receives an error", async () => {
    const m = await mount(
      createElement(Field, {
        id: "sample-field",
        label: "Amount",
        hint: "Whole dollars",
        error: "Invalid amount.",
        children: createElement("input", {
          id: "sample-field",
          "aria-invalid": true,
          "aria-describedby": fieldDescribedBy("sample-field", { hint: "Whole dollars", error: "Invalid amount." }),
        }),
      }),
    );
    const errorEl = m.container.querySelector("#sample-field-error");
    expect(errorEl?.tagName).toBe("P");
    expect(errorEl?.className).toBe("field-error");
    expect(errorEl?.getAttribute("role")).toBe("alert");
    expect(errorEl?.textContent).toBe("Invalid amount.");
    expect(m.container.querySelector("#sample-field-hint")?.textContent).toBe("Whole dollars");
  });
});

describe("ReviewInputs programmatic error associations", () => {
  it("links label, aria-invalid, and role=alert error text for MoneyInput, CountInput, TextInput, and StateCodeInput", async () => {
    const m = await mount(
      createElement(
        "div",
        null,
        createElement(MoneyInput, { label: "Wages", value: 10000, onChange: noop }),
        createElement(CountInput, { label: "Dependents", value: 1, max: 10, onChange: noop }),
        createElement(TextInput, { label: "Employer", value: "Acme", onChange: noop }),
        createElement(StateCodeInput, { label: "Box 15 state", value: "CA", onChange: noop }),
      ),
    );
    const inputs = [...m.container.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs).toHaveLength(4);

    await typeInto(m, inputs[0]!, "-5");
    assertLinkedError(m.container, inputs[0]!, "Wages", "Enter a valid amount with at most two decimal places.");
    await typeInto(m, inputs[0]!, "125.00");
    expect(inputs[0]!.getAttribute("aria-invalid")).toBe("false");
    expect(inputs[0]!.getAttribute("aria-describedby")).toBeNull();

    await typeInto(m, inputs[1]!, "99");
    assertLinkedError(m.container, inputs[1]!, "Dependents", "Enter a whole number from 0 to 10.");
    await typeInto(m, inputs[1]!, "2");
    expect(inputs[1]!.getAttribute("aria-invalid")).toBe("false");

    await typeInto(m, inputs[2]!, "   ");
    assertLinkedError(m.container, inputs[2]!, "Employer", "Enter a value.");
    await typeInto(m, inputs[2]!, "Beta Corp");
    expect(inputs[2]!.getAttribute("aria-invalid")).toBe("false");

    await typeInto(m, inputs[3]!, "ZZ");
    assertLinkedError(m.container, inputs[3]!, "Box 15 state", "Enter a 2-letter state code, or leave blank.");
    await typeInto(m, inputs[3]!, "NY");
    expect(inputs[3]!.getAttribute("aria-invalid")).toBe("false");
  });

  it("keeps identical error text scoped per field without cross-referencing", async () => {
    const m = await mount(
      createElement(
        "div",
        null,
        createElement(MoneyInput, { label: "Wages", value: 1000, onChange: noop }),
        createElement(MoneyInput, { label: "Interest", value: 1000, onChange: noop }),
      ),
    );
    const inputs = [...m.container.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs).toHaveLength(2);
    await typeInto(m, inputs[0]!, "-1");
    await typeInto(m, inputs[1]!, "-1");
    expect(inputs[0]!.id).not.toBe(inputs[1]!.id);
    assertLinkedError(m.container, inputs[0]!, "Wages", "Enter a valid amount with at most two decimal places.");
    assertLinkedError(m.container, inputs[1]!, "Interest", "Enter a valid amount with at most two decimal places.");

    const ids = inputs.map((input) => (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean));
    expect(ids[0]).toHaveLength(1);
    expect(ids[1]).toHaveLength(1);
    expect(ids[0]![0]).not.toBe(ids[1]![0]);
    expect(ids[0]![0]).not.toBe(inputs[0]!.id);
    const errorNodes = inputs.map((input) => m.container.querySelector(`[id="${input.getAttribute("aria-describedby")}"]`));
    expect(errorNodes[0]?.textContent).toBe(errorNodes[1]?.textContent);
    expect(errorNodes[0]).not.toBe(errorNodes[1]);
    expect(errorNodes[0]?.closest(".review-field")?.querySelector("input")).toBe(inputs[0]);
    expect(errorNodes[1]?.closest(".review-field")?.querySelector("input")).toBe(inputs[1]);
  });

  it("announces validation errors through role=alert only, never through the live region", async () => {
    const m = await mount(
      createElement(LiveAnnouncerProvider, null, createElement(MoneyInput, { label: "Wages", value: 1000, onChange: noop })),
    );
    const input = m.container.querySelector<HTMLInputElement>("input")!;
    await typeInto(m, input, "-5");
    expect(m.container.querySelector('[role="alert"]')?.textContent).toContain("Enter a valid amount");
    expect(liveText(m)).toBe("");
  });
});

describe("LiveAnnouncerProvider and workspace live status announcements", () => {
  it("mounts a persistent polite region, re-announces identical messages, and is a safe no-op outside provider", async () => {
    function Trigger() {
      const announce = useLiveAnnouncer();
      return createElement("button", { type: "button", onClick: () => announce("Copied amount.") }, "Announce");
    }

    const standalone = await mount(createElement(Trigger));
    await click(standalone.container.querySelector("button")!);
    expect(standalone.container.querySelector('[data-testid="live-announcer"]')).toBeNull();

    vi.useFakeTimers();
    const m = await mount(createElement(LiveAnnouncerProvider, null, createElement(Trigger)));
    const region = m.container.querySelector('[data-testid="live-announcer"]')!;
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.getAttribute("aria-atomic")).toBe("true");
    expect(region.textContent).toBe("");

    const btn = m.container.querySelector("button")!;
    await click(btn);
    expect(region.textContent).toBe("Copied amount.");

    await click(btn);
    expect(region.textContent).toBe("");
    await act(async () => {
      vi.advanceTimersByTime(25);
    });
    expect(region.textContent).toBe("Copied amount.");
  });

  it("mounts LiveAnnouncerProvider once in App", async () => {
    const m = await mount(createElement("div"));
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    // Loaded modules keep every Suspense wake-up inside act(); a chunk that is still loading can finish after it.
    const lazyLoaders: AppLazyLoaders = {
      workspaceBoundary: async () => ({ default: WorkspaceBoundary }),
      workspace: async () => ({ default: Workspace }),
    };
    await act(async () => {
      m.root.render(createElement(App, { lazyLoaders }));
    });
    expect(m.container.querySelector("main")?.getAttribute("aria-busy")).toBeNull();
    expect(m.container.querySelectorAll('[data-testid="live-announcer"]')).toHaveLength(1);
  });

  it("announces copy success, copy failure, and entered-line progress in TransferSheetTable", async () => {
    const lines: FilingLine[] = [
      { form: "Form 1040", line: "1a", label: "Wages", amountCents: 5000000 },
      { form: "Form 1040", line: "11", label: "AGI", amountCents: 5000000 },
    ];
    const m = await mount(createElement(LiveAnnouncerProvider, null, createElement(TransferSheetTable, { lines })));
    expect(liveText(m)).toBe("");

    vi.stubGlobal("navigator", { clipboard: { writeText: async () => undefined } });
    await click(m.container.querySelector('button[aria-label*="Copy Form 1040 line 1a"]')!);
    expect(liveText(m)).toBe("Copied Form 1040 line 1a amount $50,000.00.");

    vi.stubGlobal("navigator", { clipboard: { writeText: async () => Promise.reject(new Error("denied")) } });
    await click(m.container.querySelector('button[aria-label*="Copy Form 1040 line 11"]')!);
    expect(liveText(m)).toBe("Could not copy Form 1040 line 11 amount.");

    await click(m.container.querySelector('input[aria-label="Mark Form 1040 line 1a as entered"]')!);
    expect(liveText(m)).toBe("1 of 2 lines entered.");
  });

  it("announces Undo, Redo, Clear confirmation, Cancel, and Clear completion in WorkspaceHeader", async () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const onClear = vi.fn();
    const m = await mount(
      createElement(
        LiveAnnouncerProvider,
        null,
        createElement(WorkspaceHeader, {
          state: "NC",
          stateCalculated: true,
          hasReturn: true,
          onHome: noop,
          onLoadSample: noop,
          onClear,
          canUndo: true,
          canRedo: true,
          onUndo,
          onRedo,
        }),
      ),
    );
    const findBtn = (label: string) => [...m.container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;

    await click(findBtn("Undo"));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(liveText(m)).toBe("Undid last change.");

    await click(findBtn("Redo"));
    expect(onRedo).toHaveBeenCalledTimes(1);
    expect(liveText(m)).toBe("Redid change.");

    await click(findBtn("Clear return"));
    const dialog1 = m.container.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog1).not.toBeNull();
    const dialogBtn = (dialog: HTMLElement, label: string) =>
      [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;

    await click(dialogBtn(dialog1, "Cancel"));
    expect(liveText(m)).toBe("Clear return canceled.");

    await click(findBtn("Clear return"));
    const dialog2 = m.container.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await click(dialogBtn(dialog2, "Clear return"));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(liveText(m)).toBe("Return cleared.");
  });

  it("debounces and announces settled federal and state total updates in SummaryCards", async () => {
    vi.useFakeTimers();
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "NC",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 900_000,
          box17StateWithheldCents: 300_000,
        },
      ],
    };
    const r1 = calculateReturn(base);
    const r2 = calculateReturn({ ...base, w2s: [{ ...base.w2s![0]!, box1WagesCents: 7_000_000 }] });
    const r3 = calculateReturn({ ...base, w2s: [{ ...base.w2s![0]!, box1WagesCents: 9_000_000 }] });

    const m = await mount(createElement(LiveAnnouncerProvider, null, createElement(SummaryCards, { result: r1 })));
    expect(liveText(m)).toBe("");

    await act(async () => {
      m.root.render(createElement(LiveAnnouncerProvider, null, createElement(SummaryCards, { result: r2 })));
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(liveText(m)).toBe("");

    await act(async () => {
      m.root.render(createElement(LiveAnnouncerProvider, null, createElement(SummaryCards, { result: r3 })));
    });
    await act(async () => {
      vi.advanceTimersByTime(360);
    });
    expect(liveText(m)).toContain("Updated totals: Federal ");
    expect(liveText(m)).toContain("NC");
  });

  it("uses role=status on dynamic notices in UploadPanel and ReturnBar", async () => {
    const csv = new File(["a,b\n1,2"], "trades.csv", { type: "text/csv" });
    const pdf = new File(["%PDF"], "w2.pdf", { type: "application/pdf" });
    const uploadLocal = await mount(
      createElement(UploadPanel, {
        files: [csv],
        loading: false,
        names: { primary: "", spouse: "" },
        focusUpload: false,
        compact: false,

        onNamesChange: noop,
        onAddFiles: noop,
        onRemoveFile: noop,
        onProcess: noop,
      }),
    );
    expect(uploadLocal.container.querySelector('[data-testid="local-only-parse-note"]')?.getAttribute("role")).toBe("status");

    const uploadPdf = await mount(
      createElement(UploadPanel, {
        files: [pdf],
        loading: false,
        names: { primary: "", spouse: "" },
        focusUpload: false,
        compact: false,

        onNamesChange: noop,
        onAddFiles: noop,
        onRemoveFile: noop,
        onProcess: noop,
      }),
    );
    expect(uploadPdf.container.textContent).toContain("MCP agent");

    const bar = await mount(
      createElement(ReturnBar, {
        taxYear: 2024,
        filingStatus: "single",
        state: "NC",
        roundingMode: "cents",
        loading: false,
        hasReturn: false,
        exportMode: "summary",
        busy: null,
        onOptionsChange: noop,
        onExport: noop,
        onExport8949: noop,
      }),
    );
    const notes = [...bar.container.querySelectorAll(".export-note")];
    expect(notes.length).toBeGreaterThanOrEqual(1);
    for (const note of notes) expect(note.getAttribute("role")).toBe("status");
  });
});
