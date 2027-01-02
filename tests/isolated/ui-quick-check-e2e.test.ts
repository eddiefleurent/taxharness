import { Window } from "happy-dom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { parseReturnJson } from "../../src/ui/review/QuickEditInspector.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";
import { serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { actUntil } from "../helpers/act-settle.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];

async function mountDom(el: ReactElement): Promise<DomSession> {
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
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = { win, container, root };
  sessions.push(session);
  await act(async () => root.render(createElement(StrictMode, null, el)));
  return session;
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} not found`);
  return value;
}

function q<T extends HTMLElement = HTMLElement>(dom: DomSession, selector: string): T {
  return must(dom.container.querySelector<T>(selector), selector);
}

function all<T extends HTMLElement = HTMLElement>(dom: DomSession, selector: string): T[] {
  return [...dom.container.querySelectorAll<T>(selector)];
}

function buttonByText(dom: DomSession, label: string, scope: HTMLElement = dom.container): HTMLButtonElement {
  return must(
    [...scope.querySelectorAll("button")].find((b) => b.textContent?.includes(label)),
    `button "${label}"`,
  );
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

async function setValue(el: Element, value: string, tag: "input" | "select" = "input") {
  const proto = tag === "select" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function fileOf(name: string, text: string, type: string): File {
  return new File([text], name, { type });
}

function slowFile(name: string, text: string, type: string): File {
  const file = fileOf(name, text, type);
  Object.defineProperty(file, "text", {
    value: async () => {
      await new Promise((r) => setTimeout(r, 20));
      return text;
    },
  });
  return file;
}

async function drop(dom: DomSession, files: File[]) {
  if (dom.container.querySelector(".tabs")) await click(tabButton(dom, "1. Documents"));
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files } });
  await act(async () => {
    q(dom, ".dropzone").dispatchEvent(event);
  });
}

async function pickMissing(dom: DomSession, files: File[]) {
  const input = q<HTMLInputElement>(dom, 'input[aria-label="Add missing documents"]');
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const NO_RECORDS = { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} };

const INGEST_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  roundingMode: "cents",
  state: "NC",
  w2s: [
    {
      id: "w2-acme",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 230_000_00,
      box2FedWithheldCents: 60_000_00,
      state: "CA",
      box16StateWagesCents: 230_000_00,
      box17StateWithheldCents: 12_000_00,
      box10DependentCareBenefitsCents: 5_000_00,
      box12: [
        { code: "W", amountCents: 3_500_00 },
        { code: "V", amountCents: 10_000_00 },
      ],
    },
  ],
  capitalLots: [
    {
      id: "lot-rsu",
      source: "1099-b",
      broker: "Schwab",
      description: "ACME RSU",
      term: "long",
      covered: true,
      proceedsCents: 20_000_00,
      costBasisCents: 0,
      washSaleDisallowedCents: 0,
    },
  ],
};

function ingestPayload(taxInput: TaxReturnInputDraft = INGEST_INPUT): unknown {
  return { taxInput, result: calculateReturn(taxInput), audit: [], recordSources: NO_RECORDS, importWarnings: [], totalCostUsd: 0 };
}

function stubNetwork(payloads: unknown[] = []): string[] {
  const calls: string[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/ingest") return payloads.length > 0 ? reply(payloads.shift()) : reply({ error: "no payload queued" }, 500);
    return reply({ error: "unexpected route" }, 404);
  });
  return calls;
}

function mountWorkspace(over: Partial<WorkspaceProps> = {}) {
  return mountDom(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined, ...over }));
}

function priorMd(agi = "$182,500.00", extra = ""): string {
  return [
    "# Form 1040 U.S. Individual Income Tax Return 2024",
    "Filing status: Married filing jointly",
    "Taxpayer: Jane Q. Public   SSN: 123-45-6789",
    "Dependents: 2",
    `Adjusted gross income: ${agi}`,
    "Total tax: $41,250.00",
    "Short-term capital loss carryover: $3,000.00",
    "Long-term capital loss carryover: $7,500.00",
    "Schedule B interest and ordinary dividends",
    "1099-B proceeds from Fidelity; interest from Chase savings",
    extra,
  ].join("\n");
}

const PRIOR_MD_FILE = () => fileOf("prior-2024-1040.md", priorMd(), "text/markdown");

async function confirmSetup(dom: DomSession, filingStatus = "mfj", state = "NC") {
  const statusEl = dom.container.querySelector('select[aria-label="Filing status"]');
  const stateEl = dom.container.querySelector('select[aria-label="Resident state"]');
  if (!statusEl || !stateEl) return;
  await setValue(statusEl, filingStatus, "select");
  await setValue(stateEl, state, "select");
  await click(q(dom, '[data-testid="setup-continue"]'));
}

async function processCsv(dom: DomSession, name = "statement.txt") {
  await confirmSetup(dom);
  await drop(dom, [fileOf(name, "Form W-2 summary\n", "text/plain")]);
  await actUntil(() => (queuedNames(dom).includes(name) ? true : null));
  await click(buttonByText(dom, "Process 1 file"));
  await actUntil(() => (queuedNames(dom).length === 0 && dom.container.querySelector(".tabs") !== null ? true : null));
}

const stateValue = (dom: DomSession): string => String(Reflect.get(q(dom, 'select[aria-label="State"]'), "value"));
const activeTab = (dom: DomSession) => q(dom, ".tabs button.active").textContent ?? "";
const tabButton = (dom: DomSession, label: string) =>
  must(
    all<HTMLButtonElement>(dom, ".tabs button").find((b) => b.textContent?.includes(label)),
    `tab ${label}`,
  );
const clueRow = (dom: DomSession, title: string) =>
  must(
    all(dom, "li.quick-check-clue").find((li) => li.textContent?.includes(title)),
    `clue ${title}`,
  );
const clueTitles = (dom: DomSession) => all(dom, "li.quick-check-clue strong").map((el) => el.textContent ?? "");
const isOpen = (dom: DomSession, selector: string) => q<HTMLDetailsElement>(dom, selector).open;
const queuedNames = (dom: DomSession) => all(dom, ".file-chip-name").map((el) => el.textContent ?? "");
async function reviewedInput(dom: DomSession): Promise<TaxReturnInputDraft> {
  const textarea = await actUntil(() => dom.container.querySelector<HTMLTextAreaElement>('[data-testid="json-inspector-text"]'));
  const parsed = parseReturnJson(textarea.value);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.input;
}

const PRIOR_CLUES = ["Prior-year payers not yet on this return", "Fewer dependents entered than last year"];

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  while (sessions.length > 0) {
    const session = sessions.pop()!;
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Quick Check e2e: decluttered entry and rounding", () => {
  it("collapses the roster and rounding disclosures, opens the roster on typing, and recalculates live on rounding changes", async () => {
    stubNetwork();
    const dom = await mountWorkspace();
    await confirmSetup(dom);
    expect(isOpen(dom, ".roster-details")).toBe(false);
    expect(isOpen(dom, ".control-advanced")).toBe(false);
    expect(q(dom, ".control-advanced summary").textContent).toBe("Rounding: Whole $");

    await setValue(q(dom, "#primary-names"), "Jane Doe");
    expect(isOpen(dom, ".roster-details")).toBe(true);

    await click(buttonByText(dom, "Load Sample Return"));
    await click(tabButton(dom, "4. File"));
    await actUntil(() => dom.container.querySelector(".sheet-table"));
    const sheetAmounts = () => (q(dom, ".sheet-table").textContent ?? "").match(/-?\$[\d,]+\.\d{2}/g) ?? [];
    const wholeAmounts = sheetAmounts();
    expect(wholeAmounts.every((amount) => amount.endsWith(".00"))).toBe(true);
    await setValue(q(dom, 'select[aria-label="Calculation mode"]'), "cents", "select");
    await actUntil(() => (q(dom, ".control-advanced summary").textContent === "Rounding: Cents" ? true : null));
    expect(q(dom, ".control-advanced summary").textContent).toBe("Rounding: Cents");
    expect(dom.container.textContent).not.toContain("Calculating return");
    const centsAmounts = sheetAmounts();
    expect(centsAmounts.length).toBe(wholeAmounts.length);
    expect(centsAmounts.some((amount) => !amount.endsWith(".00"))).toBe(true);
  });
});

describe("Quick Check e2e: prior-year Form 1040 text drop", () => {
  it.each([
    ["positive", "$182,500.00"],
    ["negative", "-$12,500.00"],
  ])("imports a %s-AGI prior 1040 text with zero network ingest, carryforwards, and no PII leak", async (_label, agi) => {
    const calls = stubNetwork();
    const dom = await mountWorkspace();
    await drop(dom, [fileOf("prior-2024-1040.md", priorMd(agi), "text/markdown")]);
    await actUntil(() => dom.container.querySelector(".tabs"));

    expect(calls.filter((url) => url === "/api/ingest")).toEqual([]);
    await click(tabButton(dom, "1. Documents"));
    const status = (await actUntil(() => dom.container.querySelector('[data-testid="carryforward-import-status"]'))).textContent ?? "";
    expect(status).toContain("Imported 2024 Form 1040 summary");
    expect(status).toContain("ST loss $3,000.00");
    expect(status).toContain("LT loss $7,500.00");
    expect(status).toContain("2 payer(s)");
    expect(status).toMatch(agi.startsWith("-") ? /AGI -\$12,500\.00/ : /AGI \$182,500\.00/);
    expect(queuedNames(dom)).toEqual([]);
    await click(tabButton(dom, "2. Review"));
    const reviewed = await reviewedInput(dom);
    expect(reviewed.priorShortTermLossCarryforwardCents).toBe(300_000);
    expect(reviewed.priorLongTermLossCarryforwardCents).toBe(750_000);

    const stored = [
      ...Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.getItem(sessionStorage.key(i) ?? "") ?? ""),
      ...Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) ?? "") ?? ""),
    ];
    for (const haystack of [dom.container.textContent ?? "", ...stored]) {
      expect(haystack).not.toContain("123-45-6789");
      expect(haystack).not.toContain("Jane Q. Public");
    }
  });

  it("queues a PDF dropped in the same batch as the prior-year .md without losing it", async () => {
    const calls = stubNetwork();
    const dom = await mountWorkspace();
    await drop(dom, [PRIOR_MD_FILE(), fileOf("w2-acme.pdf", "%PDF-1.4", "application/pdf")]);
    await actUntil(() => dom.container.querySelector(".tabs"));
    await click(tabButton(dom, "1. Documents"));
    await actUntil(() =>
      dom.container.querySelector('[data-testid="carryforward-import-status"]')?.textContent?.includes("Imported 2024 Form 1040 summary")
        ? true
        : null,
    );
    expect(queuedNames(dom)).toEqual(["w2-acme.pdf"]);
    expect(q(dom, '[data-testid="carryforward-import-status"]').textContent).toContain("Imported 2024 Form 1040 summary");
    expect(buttonByText(dom, "Process 1 file").disabled).toBe(false);
    await click(tabButton(dom, "2. Review"));
    const reviewed = await reviewedInput(dom);
    expect(reviewed.priorShortTermLossCarryforwardCents).toBe(300_000);
    expect(calls.filter((url) => url === "/api/ingest")).toEqual([]);
  });

  it("processes a carryforward .json and a prior-year .md from one drop sequentially without canceling either", async () => {
    stubNetwork();
    const dom = await mountWorkspace();
    const json = fileOf(
      "carryforward-2024.json",
      JSON.stringify({ schemaVersion: 1, longTermLossCarryforwardCents: 900_000 }),
      "application/json",
    );
    await drop(dom, [json, slowFile("prior-2024-1040.md", priorMd(), "text/markdown")]);
    await actUntil(() => dom.container.querySelector(".tabs"));
    await click(tabButton(dom, "1. Documents"));
    await actUntil(() =>
      dom.container.querySelector('[data-testid="carryforward-import-status"]')?.textContent?.includes("Imported 2024 Form 1040 summary")
        ? true
        : null,
    );
    expect(q(dom, '[data-testid="carryforward-import-status"]').textContent).toContain("Imported 2024 Form 1040 summary");
    expect(queuedNames(dom)).toEqual([]);
    await click(tabButton(dom, "2. Review"));
    const reviewed = await reviewedInput(dom);
    expect(reviewed.priorLongTermLossCarryforwardCents).toBe(900_000);
    expect(reviewed.priorShortTermLossCarryforwardCents).toBe(300_000);
  });
});

describe("Quick Check e2e: fresh ingest → Quick Check → Review → Transfer Sheet", () => {
  it("walks the whole journey through the real Workspace", async () => {
    const calls = stubNetwork([ingestPayload()]);
    const dom = await mountWorkspace();
    await processCsv(dom);
    expect(calls.filter((url) => url === "/api/ingest")).toHaveLength(1);

    expect(activeTab(dom)).toContain("2. Review");
    await click(tabButton(dom, "3. Results & Checks"));
    expect(activeTab(dom)).toContain("3. Results & Checks");
    expect(activeTab(dom)).toContain("4 clues");
    expect(stateValue(dom)).toBe("NC");
    expect(q(dom, ".topbar .badge, .topbar [class*=badge]").textContent).toContain("NC");

    await drop(dom, [PRIOR_MD_FILE()]);
    await actUntil(() => (tabButton(dom, "3. Results & Checks").textContent?.includes("6 clues") ? true : null));
    await click(tabButton(dom, "3. Results & Checks"));
    expect(activeTab(dom)).toContain("6 clues");
    expect(calls.filter((url) => url === "/api/ingest")).toHaveLength(1);

    const basics = q(dom, '[data-testid="quick-check-basics"]');
    expect(basics.textContent).toContain("Married filing jointly");
    await click(buttonByText(dom, "Use detected state (CA)", basics));
    expect(stateValue(dom)).toBe("CA");
    expect(q(dom, ".topbar .badge, .topbar [class*=badge]").textContent).toContain("CA");
    expect(q(dom, '[data-testid="quick-check-basics"]').textContent).not.toContain("Use detected state");
    expect(q(dom, '[data-testid="quick-check-basics"]').textContent).toContain("CA");

    expect(clueTitles(dom)).toEqual([
      "Dependent Care FSA benefits reported without care expenses",
      "Employer HSA contribution detected",
      "1 stock sale lot(s) with $0 cost basis",
      "Only one spouse has W-2s on a joint return",
      "Fewer dependents entered than last year",
      "Prior-year payers not yet on this return",
    ]);
    expect(clueRow(dom, "$0 cost basis").textContent).toMatch(/Est\. impact \$[\d,]+\.\d{2}/);
    expect(clueRow(dom, "Prior-year payers").textContent).toContain("Missing documents from: Fidelity, Chase.");
    expect(clueRow(dom, "Fewer dependents").textContent).toContain("Prior return included 2 dependent(s), while 0 entered so far.");

    const tiles = all(dom, '[data-testid^="radar-tile-"]');
    expect(tiles.map((t) => t.getAttribute("data-testid"))).toEqual([
      "radar-tile-brokerage",
      "radar-tile-bank_interest",
      "radar-tile-crypto",
      "radar-tile-side_gig",
      "radar-tile-retirement_hsa",
      "radar-tile-home_education",
    ]);
    expect(q(dom, '[data-testid="radar-tile-brokerage"]').textContent).toContain("Imported (1)");
    expect(q(dom, '[data-testid="radar-tile-retirement_hsa"]').textContent).toContain("Imported (1)");
    const bank = () => q(dom, '[data-testid="radar-tile-bank_interest"]');
    expect(bank().textContent).toContain("Had last year");
    expect(q(dom, '[data-testid="radar-tile-crypto"]').textContent).not.toContain("Had last year");
    await click(buttonByText(dom, "Remind me", bank()));
    expect(bank().textContent).toContain("Deferred");
    expect(buttonByText(dom, "Remind me", bank()).getAttribute("aria-pressed")).toBe("true");
    await click(buttonByText(dom, "Remind me", bank()));
    expect(bank().textContent).not.toContain("Deferred");

    await click(tabButton(dom, "1. Documents"));
    await click(q(dom, "#ingest-mode-fresh"));
    expect(q<HTMLInputElement>(dom, "#ingest-mode-fresh").checked).toBe(true);
    await click(tabButton(dom, "3. Results & Checks"));
    let pickerOpened = 0;
    q(dom, 'input[aria-label="Add missing documents"]').addEventListener("click", () => {
      pickerOpened += 1;
    });
    await click(buttonByText(dom, "Drop file", bank()));
    expect(pickerOpened).toBe(1);
    await pickMissing(dom, [fileOf("bank-1099-int.csv", "payer,amount\nChase,10\n", "text/csv")]);
    expect(q<HTMLInputElement>(dom, "#ingest-mode-append").checked).toBe(true);
    expect(queuedNames(dom)).toEqual(["bank-1099-int.csv"]);
    await click(tabButton(dom, "3. Results & Checks"));
    expect(q(dom, '[data-testid="radar-queued-notice"]').textContent).toContain("Queued 1 file(s) to append");

    const gap = q(dom, '[data-testid="quick-check-itemized-gap"]').textContent ?? "";
    expect(gap).toContain("Standard deduction: $31,500.00");
    expect(gap).toContain("Current itemized: $12,000.00");
    expect(gap).toContain("You're $19,500.00 below the standard deduction");
    const opportunities = all(dom, "li.opportunity-item strong").map((el) => el.textContent ?? "");
    expect(opportunities).toEqual(
      expect.arrayContaining([
        "Child Tax Credit & Dependents",
        "Child & Dependent Care Credit (Form 2441)",
        "HSA & IRA Contributions",
        "Senior 65+ Additional Deduction",
        "Qualified Auto-Loan Interest Deduction",
      ]),
    );
    expect(opportunities).not.toContain("Student Loan Interest Deduction");
    expect(opportunities).not.toContain("2025+ OBBB Deductions (Tips, Overtime, Auto, Senior)");

    await click(buttonByText(dom, "Review", clueRow(dom, "Dependent Care FSA")));
    expect(activeTab(dom)).toContain("2. Review");

    await click(tabButton(dom, "3. Results & Checks"));
    await click(buttonByText(dom, "Manage dependents"));
    expect(activeTab(dom)).toContain("2. Review");

    await click(tabButton(dom, "3. Results & Checks"));
    await click(buttonByText(dom, "Review", clueRow(dom, "$0 cost basis")));
    expect(activeTab(dom)).toContain("2. Review");

    await click(tabButton(dom, "3. Results & Checks"));
    await click(q(dom, '[data-testid="quick-check-continue"]'));
    expect(activeTab(dom)).toContain("4. File");
    expect(dom.container.querySelector(".quick-check")).toBeNull();
  });
});

describe("Quick Check e2e: prior-year summary isolation", () => {
  async function importPriorAndOpenQuickCheck(): Promise<DomSession> {
    const dom = await mountWorkspace();
    await drop(dom, [PRIOR_MD_FILE()]);
    await actUntil(() => dom.container.querySelector(".tabs"));
    await click(tabButton(dom, "3. Results & Checks"));
    for (const title of PRIOR_CLUES) expect(clueTitles(dom)).toContain(title);
    expect(
      all(dom, ".radar-tile-badges")
        .map((el) => el.textContent)
        .join(""),
    ).toContain("Had last year");
    return dom;
  }

  function expectNoPriorLeak(dom: DomSession) {
    for (const title of PRIOR_CLUES) expect(clueTitles(dom)).not.toContain(title);
    expect(dom.container.textContent).not.toContain("Had last year");
  }

  it("clears prior-year clues when the sample return is loaded", async () => {
    stubNetwork();
    const dom = await importPriorAndOpenQuickCheck();
    await click(buttonByText(dom, "Load Sample Return"));
    const confirm = q(dom, '[data-testid="sample-replace-confirm"] [data-testid="confirm-load-sample"]');
    expect(confirm.textContent).toBe("Load sample");
    await click(confirm);
    await click(tabButton(dom, "3. Results & Checks"));
    expectNoPriorLeak(dom);
  });

  it("clears prior-year clues when a snapshot is restored", async () => {
    stubNetwork();
    const dom = await importPriorAndOpenQuickCheck();
    const options = { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "cents" } as const;
    const saved = await serializeSnapshot({ options, taxInput: SAMPLE_2025_INPUT, confirmations: {}, importWarnings: [] });
    if (!saved.ok) throw new Error(saved.error);
    await drop(dom, [fileOf("sample.taxharness.json", saved.value, "application/json")]);
    await actUntil(() => (activeTab(dom).includes("2. Review") ? true : null));
    expect(activeTab(dom)).toContain("2. Review");
    await click(tabButton(dom, "3. Results & Checks"));
    expectNoPriorLeak(dom);
  });

  it("clears prior-year clues on Clear return before a sample is loaded", async () => {
    stubNetwork();
    const dom = await importPriorAndOpenQuickCheck();
    await click(buttonByText(dom, "Clear return"));
    const dialog = dom.container.querySelector<HTMLElement>('[role="alertdialog"]');
    if (!dialog) throw new Error("Missing clear confirmation dialog");
    const confirmBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear return");
    if (!confirmBtn) throw new Error("Missing confirm Clear return button");
    await click(confirmBtn);
    expect(dom.container.querySelector(".tabs")).toBeNull();
    await click(buttonByText(dom, "Load Sample Return"));
    await click(tabButton(dom, "3. Results & Checks"));
    expectNoPriorLeak(dom);
  });

  it("clears prior-year clues when a start-fresh ingest replaces the return", async () => {
    stubNetwork([ingestPayload()]);
    const dom = await importPriorAndOpenQuickCheck();
    await click(tabButton(dom, "1. Documents"));
    await click(q(dom, "#ingest-mode-fresh"));
    await processCsv(dom);
    expect(activeTab(dom)).toContain("2. Review");
    await click(tabButton(dom, "3. Results & Checks"));
    expect(clueTitles(dom)).toContain("Employer HSA contribution detected");
    expectNoPriorLeak(dom);
  });
});
