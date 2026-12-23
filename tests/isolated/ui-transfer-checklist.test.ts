import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import type { FilingLine } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { LiveAnnouncerProvider } from "../../src/ui/components/primitives.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { type DraftStorage, loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { QuickCheckPanel, type QuickCheckPanelProps } from "../../src/ui/review/QuickCheckPanel.js";
import { TransferSheetTable, transferLineKey } from "../../src/ui/review/TransferSheetTable.js";
import { wizardLineKey } from "../../src/ui/review/WizardSectionsTable.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];

async function mount(el: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    File: win.File,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ win, container, root });
  await act(async () => root.render(el));
  return { win, container, root };
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

const baseInput: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none" } as TaxReturnInputDraft;
const baseOptions = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" } as const;

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

describe("draft-store checklist persistence", () => {
  it("round-trips deferred categories and checked transfer lines", () => {
    const storage = memoryStorage();
    saveDraft(
      {
        taxInput: baseInput,
        options: baseOptions,
        confirmations: {},
        importWarnings: [],
        deferredCategories: ["brokerage"],
        checkedTransferLines: ["Form 1040-1a-Wages"],
      },
      storage,
    );
    const loaded = loadDraft(storage);
    expect(loaded?.deferredCategories).toEqual(["brokerage"]);
    expect(loaded?.checkedTransferLines).toEqual(["Form 1040-1a-Wages"]);
  });

  it("loads legacy drafts without the new fields and never clears them", () => {
    const storage = memoryStorage();
    const key = draftKeyForOwner(DEVICE_OWNER);
    saveDraft({ taxInput: baseInput, options: baseOptions, confirmations: {}, importWarnings: [] }, storage);
    const loaded = loadDraft(storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.deferredCategories).toBeUndefined();
    expect(loaded?.checkedTransferLines).toBeUndefined();
    expect(storage.map.has(key)).toBe(true);
  });

  it("ignores invalid checklist fields but keeps the draft", () => {
    const storage = memoryStorage();
    const key = draftKeyForOwner(DEVICE_OWNER);
    saveDraft({ taxInput: baseInput, options: baseOptions, confirmations: {}, importWarnings: [] }, storage);
    const raw = JSON.parse(storage.map.get(key) ?? "{}") as Record<string, unknown>;
    storage.map.set(key, JSON.stringify({ ...raw, deferredCategories: 5, checkedTransferLines: [1] }));
    const loaded = loadDraft(storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.deferredCategories).toBeUndefined();
    expect(loaded?.checkedTransferLines).toBeUndefined();
    expect(storage.map.has(key)).toBe(true);
  });
});

const LINES: FilingLine[] = [
  { form: "Form 1040", line: "1a", label: "Wages", amountCents: 5000000 },
  { form: "Form 1040", line: "2b", label: "Interest", amountCents: 0 },
  { form: "Schedule B", line: "4", label: "Total interest", amountCents: 12000 },
];

function rowLabels(container: HTMLElement): string[] {
  return [...container.querySelectorAll("tbody tr:not(.group-row) td:nth-child(3)")].map((td) => td.textContent ?? "");
}

function checkbox(container: HTMLElement, form: string, line: string): HTMLInputElement {
  const el = container.querySelector(`input[aria-label="Mark ${form} line ${line} as entered"]`);
  if (!el) throw new Error("checkbox missing");
  return el as HTMLInputElement;
}

describe("TransferSheetTable checklist", () => {
  it("tracks entered rows in uncontrolled mode", async () => {
    const { container } = await mount(createElement(TransferSheetTable, { lines: LINES }));
    const progress = () => container.querySelector('[data-testid="sheet-progress"]')?.textContent;
    expect(progress()).toBe("0 / 3 entered");
    await click(checkbox(container, "Form 1040", "1a"));
    expect(progress()).toBe("1 / 3 entered");
    expect(container.querySelectorAll("tr.is-entered")).toHaveLength(1);
    await click(checkbox(container, "Form 1040", "1a"));
    expect(progress()).toBe("0 / 3 entered");
  });

  it("delegates to callbacks in controlled mode", async () => {
    const toggled: string[] = [];
    const cleared = vi.fn();
    const key = transferLineKey(LINES[0]!);
    const { container } = await mount(
      createElement(TransferSheetTable, {
        lines: LINES,
        checkedLines: [key],
        onToggleCheckedLine: (k: string) => toggled.push(k),
        onClearCheckedLines: cleared,
      }),
    );
    expect(container.querySelector('[data-testid="sheet-progress"]')?.textContent).toBe("1 / 3 entered");
    expect(checkbox(container, "Form 1040", "1a").checked).toBe(true);
    await click(checkbox(container, "Schedule B", "4"));
    expect(toggled).toEqual([transferLineKey(LINES[2]!)]);
    const clear = [...container.querySelectorAll("button")].find((b) => b.textContent === "Clear entered");
    if (!clear) throw new Error("clear missing");
    await click(clear);
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("hides zero lines and filters by form", async () => {
    const { container } = await mount(createElement(TransferSheetTable, { lines: LINES }));
    expect(rowLabels(container)).toEqual(["Wages", "Interest", "Total interest"]);
    await click(container.querySelector('[data-testid="hide-zero-lines"]')!);
    expect(rowLabels(container)).toEqual(["Wages", "Total interest"]);
    expect(container.querySelector('[data-testid="sheet-progress"]')?.textContent).toBe("0 / 2 entered");
    const pills = [...container.querySelectorAll('[data-testid="sheet-form-filter"]')];
    expect(pills.map((p) => p.textContent)).toEqual(["All", "Form 1040", "Schedule B"]);
    await click(pills[2]!);
    expect(rowLabels(container)).toEqual(["Total interest"]);
  });

  it("prints via window.print", async () => {
    const { container, win } = await mount(createElement(TransferSheetTable, { lines: LINES }));
    const spy = vi.fn();
    Object.assign(win, { print: spy });
    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Print summary");
    if (!btn) throw new Error("print missing");
    await click(btn);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("supports wizard 4-column checkboxes, progress, announcements, copy, hide-zero, section filters, and draft persistence", async () => {
    const wizardInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 0,
          state: "NC",
          box17StateWithheldCents: 400_000,
        },
      ],
      capitalLots: [
        {
          id: "c1",
          description: "SYN",
          dateAcquired: "2024-01-02",
          dateSold: "2025-03-04",
          proceedsCents: 50_000,
          costBasisCents: 50_000,
          term: "long",
          reportedOn1099B: true,
          source: "1099-b",
          broker: "Synthetic Broker",
        },
      ],
    } as TaxReturnInputDraft;
    const wizardResult = calculateReturn(wizardInput);
    const plan = buildFilingPlan(wizardInput, wizardResult);
    const wagesSection = plan.sections.find((s) => s.id === "wages");
    if (!wagesSection) throw new Error("wages section missing");
    const box1Index = wagesSection.items.findIndex((i) => i.label.includes("Box 1 Wages"));
    const box1Key = wizardLineKey("wages", wagesSection.items[box1Index]!.label, 0);

    const toggled: string[] = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { container, win } = await mount(
      createElement(
        LiveAnnouncerProvider,
        null,
        createElement(TransferSheetTable, {
          lines: LINES,
          input: wizardInput,
          result: wizardResult,
          checkedLines: [box1Key],
          onToggleCheckedLine: (k: string) => toggled.push(k),
        }),
      ),
    );
    Object.defineProperty(win.navigator, "clipboard", { value: { writeText }, configurable: true });

    await click(container.querySelector('[data-testid="sheet-view-wizard"]')!);

    const headers = [...container.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers).toEqual(["Entered", "Step", "Description", "Amount"]);

    const totalBeforeHideZero = container.querySelectorAll('tbody input[type="checkbox"]').length;
    expect(totalBeforeHideZero).toBeGreaterThan(3);
    expect(container.querySelector('[data-testid="sheet-progress"]')?.textContent).toBe(`1 / ${totalBeforeHideZero} entered`);

    const box1Checkbox = container.querySelector(
      `input[aria-label="Mark ${wagesSection.items[box1Index]!.label} as entered"]`,
    ) as HTMLInputElement | null;
    expect(box1Checkbox?.checked).toBe(true);

    const box17Index = wagesSection.items.findIndex((i) => i.label.includes("Box 17 State withheld"));
    const box17Checkbox = container.querySelector(
      `input[aria-label="Mark ${wagesSection.items[box17Index]!.label} as entered"]`,
    ) as HTMLInputElement | null;
    if (!box17Checkbox) throw new Error("box17 checkbox missing");
    await click(box17Checkbox);
    expect(toggled).toEqual([wizardLineKey("wages", wagesSection.items[box17Index]!.label, 0)]);

    const copyBtn = container.querySelector(
      `button[aria-label^="Copy ${wagesSection.items[box1Index]!.label}"]`,
    ) as HTMLButtonElement | null;
    if (!copyBtn) throw new Error("copy button missing");
    await click(copyBtn);
    expect(writeText).toHaveBeenCalledWith("100000.00");
    expect(copyBtn.classList.contains("is-copied")).toBe(true);
    const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
    expect(liveRegion?.textContent).toContain("Copied");

    await click(container.querySelector('[data-testid="hide-zero-lines"]')!);
    const totalAfterHideZero = container.querySelectorAll('tbody input[type="checkbox"]').length;
    expect(totalAfterHideZero).toBeLessThan(totalBeforeHideZero);
    expect(container.textContent).not.toContain("No entries");

    const sectionPills = [...container.querySelectorAll('[data-testid="sheet-section-filter"]')];
    expect(sectionPills[0]?.textContent).toBe("All");
    const wagesPill = sectionPills.find((p) => p.textContent === "Wages (W-2)");
    if (!wagesPill) throw new Error("wages section pill missing");
    await click(wagesPill);
    const groupHeaders = [...container.querySelectorAll("tbody tr.group-row th")].map((th) => th.textContent);
    expect(groupHeaders).toEqual(["2. Wages (W-2)"]);

    const storage = memoryStorage();
    saveDraft(
      { taxInput: wizardInput, options: baseOptions, confirmations: {}, importWarnings: [], checkedTransferLines: [box1Key] },
      storage,
    );
    expect(loadDraft(storage)?.checkedTransferLines).toEqual([box1Key]);
  });

  it("announces wizard entered progress changes in uncontrolled mode", async () => {
    const wizardInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
    } as TaxReturnInputDraft;
    const wizardResult = calculateReturn(wizardInput);
    const { container } = await mount(
      createElement(
        LiveAnnouncerProvider,
        null,
        createElement(TransferSheetTable, { lines: LINES, input: wizardInput, result: wizardResult }),
      ),
    );
    await click(container.querySelector('[data-testid="sheet-view-wizard"]')!);
    const firstCheckbox = container.querySelector('tbody input[type="checkbox"]') as HTMLInputElement | null;
    if (!firstCheckbox) throw new Error("wizard checkbox missing");
    const total = container.querySelectorAll('tbody input[type="checkbox"]').length;
    await click(firstCheckbox);
    expect(container.querySelector('[data-testid="sheet-progress"]')?.textContent).toBe(`1 / ${total} entered`);
    const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
    expect(liveRegion?.textContent).toBe(`1 of ${total} lines entered.`);
  });

  it("gates inspect buttons with canInspectRow and announces when onInspect returns false", async () => {
    const onInspect = vi.fn((row: FilingLine) => row.line === "1a");
    const { container } = await mount(
      createElement(
        LiveAnnouncerProvider,
        null,
        createElement(TransferSheetTable, { lines: LINES, onInspect, canInspectRow: (row: FilingLine) => row.line !== "2b" }),
      ),
    );
    const inspectButtons = [...container.querySelectorAll("button.sheet-inspect-btn")];
    expect(inspectButtons.map((btn) => btn.textContent)).toEqual(["Wages", "Total interest"]);

    const interestRow = [...container.querySelectorAll("tbody tr:not(.group-row)")].find(
      (tr) => tr.querySelector("th")?.textContent === "2b",
    );
    expect(interestRow?.querySelector("td:nth-child(3)")?.textContent).toBe("Interest");
    expect(interestRow?.querySelector("button.sheet-inspect-btn")).toBeNull();

    await click(inspectButtons[0]!);
    expect(onInspect).toHaveBeenCalledTimes(1);
    const liveRegion = container.querySelector('[role="status"][aria-live="polite"]');
    expect(liveRegion?.textContent).toBe("");

    await click(inspectButtons[1]!);
    expect(onInspect).toHaveBeenCalledTimes(2);
    expect(liveRegion?.textContent).toContain("Schedule B line 4");
  });

  it("keeps all rows inspectable when canInspectRow is omitted", async () => {
    const { container } = await mount(createElement(TransferSheetTable, { lines: LINES, onInspect: () => true }));
    const inspectButtons = [...container.querySelectorAll("button.sheet-inspect-btn")];
    expect(inspectButtons.map((btn) => btn.textContent)).toEqual(["Wages", "Interest", "Total interest"]);
  });
});

function panelProps(overrides: Partial<QuickCheckPanelProps> = {}): QuickCheckPanelProps {
  return {
    input: baseInput,
    result: calculateReturn(baseInput),
    onChange: () => undefined,
    onOptionsChange: () => undefined,
    onJumpToReview: () => undefined,
    onContinueToSheet: () => undefined,
    onAddMissingFiles: () => undefined,
    ...overrides,
  };
}

describe("QuickCheckPanel persistence hooks", () => {
  it("honors controlled deferred categories and shows the waiting badge", async () => {
    const toggled: string[] = [];
    const first = await mount(createElement(QuickCheckPanel, panelProps()));
    const tile = first.container.querySelector('[data-testid^="radar-tile-"]:not(.radar-tile-present)');
    const id = tile?.getAttribute("data-testid")?.replace("radar-tile-", "");
    if (!id) throw new Error("no missing tile");
    const { container } = await mount(
      createElement(QuickCheckPanel, panelProps({ deferredCategories: [id], onToggleDeferredCategory: (c: string) => toggled.push(c) })),
    );
    expect(container.querySelector('[data-testid="radar-waiting-badge"]')?.textContent).toBe("Waiting on 1 doc category");
    const remind = container.querySelector(`[data-testid="radar-tile-${id}"] button[aria-pressed="true"]`);
    if (!remind) throw new Error("remind missing");
    await click(remind);
    expect(toggled).toEqual([id]);
  });

  it("renders the inline process-now button when files are queued", async () => {
    const onProcessNow = vi.fn();
    const { container } = await mount(
      createElement(QuickCheckPanel, panelProps({ queuedFileCount: 2, canProcessNow: true, onProcessNow })),
    );
    const btn = container.querySelector('[data-testid="radar-process-now"]');
    expect(btn?.textContent).toBe("Process queued files now");
    await click(btn!);
    expect(onProcessNow).toHaveBeenCalledTimes(1);
  });

  it("omits process-now without queued files", async () => {
    const { container } = await mount(createElement(QuickCheckPanel, panelProps({ canProcessNow: true, onProcessNow: () => undefined })));
    expect(container.querySelector('[data-testid="radar-process-now"]')).toBeNull();
  });
});
