import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { compareAgainstFiled1040 } from "../../src/tax/cross-check-1040.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CrossCheckPanel } from "../../src/ui/review/CrossCheckPanel.js";
import InteractiveFormPreview from "../../src/ui/review/InteractiveFormPreview.js";
import { extractBrowserPdfText } from "../../src/ui/upload/pdf-layout.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];
const SECRET_EMPLOYER = "Zebra Quux Holdings";

const result = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  w2s: [{ id: "w1", owner: "primary", employer: SECRET_EMPLOYER, box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
});
const taxharness = compareAgainstFiled1040(result, {}).rows;

function taxHarnessCents(line: string): number {
  const row = taxharness.find((candidate) => candidate.line === line);
  if (!row) throw new Error(`No row ${line}`);
  return row.taxHarnessCents;
}

async function mount(el: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    location: win.location,
    history: win.history,
    sessionStorage: win.sessionStorage,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Text: win.Text,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    CustomEvent: win.CustomEvent,
    File: win.File,
    FormData: win.FormData,
    URL: win.URL,
    Blob: win.Blob,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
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
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function query<T extends Element>(m: Mounted, selector: string): T {
  const found = m.container.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}

function buttonByText(m: Mounted, text: string): HTMLButtonElement {
  const found = [...m.container.querySelectorAll("button")].find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`Button "${text}" not found`);
  return found;
}

async function typeLine(m: Mounted, line: string, value: string): Promise<void> {
  const input = query<HTMLInputElement>(m, `[data-testid="cross-check-input-${line}"]`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(m.win.HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function rowText(m: Mounted, line: string): string {
  return query(m, `[data-testid="cross-check-row-${line}"]`).textContent ?? "";
}

function dollarsOf(cents: number): string {
  return String(cents / 100);
}

async function dropFile(m: Mounted, file: File): Promise<void> {
  const input = query<HTMLInputElement>(m, '[data-testid="cross-check-file"]');
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function captureClipboard(): string[] {
  const copied: string[] = [];
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  return copied;
}

describe("CrossCheckPanel", () => {
  it("renders a collapsed panel with every line, TaxHarness values, and nothing entered", async () => {
    const m = await mount(createElement(CrossCheckPanel, { result }));
    const panel = query<HTMLDetailsElement>(m, '[data-testid="cross-check-panel"]');
    expect(panel.textContent).toContain("Cross-check against a filed 1040");
    expect(panel.open).toBe(false);
    expect(m.container.querySelectorAll('[data-testid^="cross-check-row-"]')).toHaveLength(20);
    expect(rowText(m, "11a")).toContain("$");
    expect(rowText(m, "11a")).toContain("Not entered");
    expect(query(m, '[data-testid="cross-check-summary"]').textContent).toContain("20 not entered");
    expect(buttonByText(m, "Copy sanitized diff").disabled).toBe(true);
  });

  it("shows differences and status badges as filed values are typed", async () => {
    const m = await mount(createElement(CrossCheckPanel, { result }));
    const agi = taxHarnessCents("11a");
    const tax = taxHarnessCents("24");
    await typeLine(m, "11a", dollarsOf(agi));
    await typeLine(m, "24", dollarsOf(tax + 100));
    await typeLine(m, "9", dollarsOf(taxHarnessCents("9") - 5000));
    await typeLine(m, "15", "12abc");

    expect(rowText(m, "11a")).toContain("Match");
    expect(query(m, '[data-testid="cross-check-diff-11a"]').textContent).toBe("$0.00");
    expect(rowText(m, "24")).toContain("±$1 Rounding");
    expect(query(m, '[data-testid="cross-check-diff-24"]').textContent).toBe("-$1.00");
    expect(rowText(m, "9")).toContain("Mismatch");
    expect(query(m, '[data-testid="cross-check-diff-9"]').textContent).toBe("+$50.00");
    expect(rowText(m, "15")).toContain("Invalid");
    expect(rowText(m, "15")).toContain("Enter a dollar amount.");
    const invalidInput = query<HTMLInputElement>(m, '[data-testid="cross-check-input-15"]');
    expect(invalidInput.getAttribute("aria-invalid")).toBe("true");
    const describedBy = invalidInput.getAttribute("aria-describedby");
    expect(describedBy).toBe("cross-check-error-15");
    const errorEl = m.container.querySelector(`#${describedBy}`);
    expect(errorEl?.textContent).toBe("Enter a dollar amount.");
    expect(errorEl?.getAttribute("role")).toBe("alert");
    expect(query(m, '[data-testid="cross-check-summary"]').textContent).toContain("1 match · 1 rounding · 1 mismatch · 17 not entered");
    expect(query(m, '[data-testid="cross-check-panel"]').textContent).toContain("1 mismatch");
  });

  it("disables copy and report but keeps clear available while an entered amount is invalid and names the count", async () => {
    const m = await mount(createElement(CrossCheckPanel, { result, onReportDiff: () => undefined }));
    const hint = query(m, '[data-testid="cross-check-invalid-hint"]');
    expect(hint.textContent).toBe("");
    expect(hint.getAttribute("role")).toBe("status");
    await typeLine(m, "11a", dollarsOf(taxHarnessCents("11a")));
    expect(buttonByText(m, "Copy sanitized diff").disabled).toBe(false);
    expect(buttonByText(m, "Report this diff").disabled).toBe(false);

    await typeLine(m, "15", "12abc");
    expect(buttonByText(m, "Copy sanitized diff").disabled).toBe(true);
    expect(buttonByText(m, "Report this diff").disabled).toBe(true);
    expect(buttonByText(m, "Clear").disabled).toBe(false);
    expect(hint.textContent).toContain("Fix 1 invalid line");
    expect(hint.textContent).toContain("copying or reporting");
    expect(buttonByText(m, "Copy sanitized diff").getAttribute("aria-describedby")).toBe(hint.id);

    await act(async () => buttonByText(m, "Clear").click());
    expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-11a"]').value).toBe("");
    expect(hint.textContent).toBe("");
    expect(buttonByText(m, "Copy sanitized diff").disabled).toBe(true);

    await typeLine(m, "15", "12abc");
    expect(buttonByText(m, "Clear").disabled).toBe(false);

    await typeLine(m, "15", dollarsOf(taxHarnessCents("15")));
    expect(hint.textContent).toBe("");
    expect(buttonByText(m, "Copy sanitized diff").disabled).toBe(false);
    expect(buttonByText(m, "Report this diff").disabled).toBe(false);
    expect(buttonByText(m, "Clear").disabled).toBe(false);
  });

  it("fills lines from a dropped text file and from pasted text without any upload", async () => {
    const m = await mount(createElement(CrossCheckPanel, { result }));
    const agi = taxHarnessCents("11a");
    const text = `Form 1040 2025\nFiling Status: Single\n11a Subtract line 10 from line 9. This is your adjusted gross income . . . 11a  ${dollarsOf(agi + 25_000)}\n7a Capital gain or (loss). Attach Schedule D if required . . 7a (3,000)\n`;
    await dropFile(m, new File([text], "return-2025.txt", { type: "text/plain" }));
    expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-11a"]').value).toBe(dollarsOf(agi + 25_000));
    expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-7a"]').value).toBe("-3000");
    expect(rowText(m, "11a")).toContain("Mismatch");
    expect(query(m, '[data-testid="cross-check-notice"]').textContent).toContain("filled 2 lines locally");

    const paste = query<HTMLTextAreaElement>(m, '[data-testid="cross-check-paste"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(m.win.HTMLTextAreaElement.prototype, "value")?.set?.call(
        paste,
        "Line 24: $9,000\nline 33 total payments: 12,000\nLine 11: 80,000",
      );
      paste.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttonByText(m, "Fill from pasted text").click());
    expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-24"]').value).toBe("9000");
    expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-33"]').value).toBe("12000");
  });

  it("reports unreadable PDFs honestly and uses an injected extractor when one is provided", async () => {
    const pdf = () => new File(["%PDF"], "filed.pdf", { type: "application/pdf" });
    const plain = await mount(createElement(CrossCheckPanel, { result }));
    await dropFile(plain, pdf());
    expect(query(plain, '[data-testid="cross-check-notice"]').textContent).toContain("cannot read PDF text locally");

    const extractPdfText = async () => "Form 1040 2025\n24 Add lines 22 and 23. This is your total tax . . . 24  4,321";
    const wired = await mount(createElement(CrossCheckPanel, { result, extractPdfText }));
    await dropFile(wired, pdf());
    expect(query<HTMLInputElement>(wired, '[data-testid="cross-check-input-24"]').value).toBe("4321");
    expect(rowText(wired, "24")).toContain("Mismatch");
  });

  it("shows a reading status while extracting a PDF and recovery alerts for unreadable PDFs", async () => {
    const pdf = () => new File(["%PDF"], "scanned.pdf", { type: "application/pdf" });
    let resolveText!: (value: string) => void;
    const pendingExtractor = () =>
      new Promise<string>((resolve) => {
        resolveText = resolve;
      });
    const pending = await mount(createElement(CrossCheckPanel, { result, extractPdfText: pendingExtractor }));
    const input = query<HTMLInputElement>(pending, '[data-testid="cross-check-file"]');
    Object.defineProperty(input, "files", { configurable: true, value: [pdf()] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const readingNotice = query(pending, '[data-testid="cross-check-notice"]');
    expect(readingNotice.getAttribute("role")).toBe("status");
    expect(readingNotice.textContent).toContain("Reading scanned.pdf locally");

    await act(async () => {
      resolveText("   ");
    });
    const emptyNotice = query(pending, '[data-testid="cross-check-notice"]');
    expect(emptyNotice.getAttribute("role")).toBe("alert");
    expect(emptyNotice.textContent).toContain("no readable text");
    expect(emptyNotice.textContent).toContain("Paste the 1040 text");

    const throwing = await mount(
      createElement(CrossCheckPanel, {
        result,
        extractPdfText: async () => {
          throw new Error("No readable text was found in this PDF locally. Paste the 1040 text below, or type the lines.");
        },
      }),
    );
    await dropFile(throwing, pdf());
    const errorNotice = query(throwing, '[data-testid="cross-check-notice"]');
    expect(errorNotice.getAttribute("role")).toBe("alert");
    expect(errorNotice.textContent).toContain("scanned.pdf:");
    expect(errorNotice.textContent).toContain("Paste the 1040 text below");
  });

  it("rejects oversized PDFs in extractBrowserPdfText with a clear fallback message", async () => {
    const huge = new File(["%PDF"], "huge.pdf", { type: "application/pdf" });
    Object.defineProperty(huge, "size", { value: 65 * 1024 * 1024 });
    await expect(extractBrowserPdfText(huge)).rejects.toThrow(/64 MB.*Paste the 1040 text/i);
  });

  it("warns when the filed return is for another tax year", async () => {
    const m = await mount(createElement(CrossCheckPanel, { result }));
    await dropFile(
      m,
      new File(["Form 1040 2023\nAdjusted gross income  50,000\nTotal tax  5,000\nTaxable income  40,000"], "old.txt", {
        type: "text/plain",
      }),
    );
    expect(query(m, '[data-testid="cross-check-year-warning"]').textContent).toContain("tax year 2023");
  });

  it("copies a sanitized diff and forwards it to onReportDiff without any identifying text", async () => {
    const reported: string[] = [];
    const m = await mount(
      createElement(CrossCheckPanel, {
        result,
        onReportDiff: (json: string) => {
          reported.push(json);
        },
      }),
    );
    const copied = captureClipboard();
    await typeLine(m, "11a", dollarsOf(taxHarnessCents("11a") + 20_000));
    await act(async () => buttonByText(m, "Copy sanitized diff").click());
    await act(async () => buttonByText(m, "Report this diff").click());

    expect(copied).toHaveLength(1);
    expect(reported).toEqual(copied);
    const parsed: unknown = JSON.parse(copied[0]!);
    expect(parsed).toMatchObject({
      taxYear: 2025,
      filingStatus: "single",
      summary: { mismatchCount: 1, missingCount: 19, maxAbsDiffCents: 20_000 },
    });
    expect(copied[0]).not.toContain(SECRET_EMPLOYER);
    expect(query(m, '[data-testid="cross-check-notice"]').textContent).toContain("Sanitized diff copied");

    await act(async () => buttonByText(m, "Clear").click());
    expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-11a"]').value).toBe("");
    expect(buttonByText(m, "Copy sanitized diff").disabled).toBe(true);
  });

  it("hides the report button when no handler is wired", async () => {
    const m = await mount(createElement(CrossCheckPanel, { result }));
    expect([...m.container.querySelectorAll("button")].some((button) => button.textContent?.includes("Report this diff"))).toBe(false);
    await typeLine(m, "15", "12abc");
    const hint = query(m, '[data-testid="cross-check-invalid-hint"]');
    expect(hint.textContent).toBe("Fix 1 invalid line before copying.");
    expect(hint.textContent).not.toContain("reporting");
  });

  it("hides Report this diff in Workspace while keeping Copy sanitized diff and Clear active", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
    const m = await mount(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));
    for (let round = 0; round < 6 && !m.container.querySelector('[data-testid="cross-check-panel"]'); round += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    const panel = query<HTMLDetailsElement>(m, '[data-testid="cross-check-panel"]');
    const panelButtons = () => [...panel.querySelectorAll("button")];
    expect(panelButtons().some((button) => button.textContent?.includes("Report this diff"))).toBe(false);

    const copyBtn = panelButtons().find((button) => button.textContent?.includes("Copy sanitized diff"));
    const clearBtn = panelButtons().find((button) => button.textContent?.includes("Clear"));
    expect(copyBtn?.disabled).toBe(true);
    expect(clearBtn?.disabled).toBe(true);

    await typeLine(m, "11a", "100000");
    expect(copyBtn?.disabled).toBe(false);
    expect(clearBtn?.disabled).toBe(false);
    expect(panelButtons().some((button) => button.textContent?.includes("Report this diff"))).toBe(false);

    await typeLine(m, "15", "bad");
    expect(query(m, '[data-testid="cross-check-invalid-hint"]').textContent).toBe("Fix 1 invalid line before copying.");
    expect(copyBtn?.disabled).toBe(true);
    expect(clearBtn?.disabled).toBe(false);
  });
});

it("replaces rather than combines independent quick-check imports", async () => {
  const m = await mount(createElement(CrossCheckPanel, { result }));
  const file = (text: string) => new File([text], "return.txt", { type: "text/plain" });
  await dropFile(m, file("Form 1040 2023\nLine 1z: $99,000\nAdjusted gross income  50,000\nTotal tax  5,000\nTaxable income  40,000"));
  expect(query(m, '[data-testid="cross-check-year-warning"]').textContent).toContain("2023");
  expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-11a"]').value).not.toBe("");
  await dropFile(m, file("Taxable interest  125\nTotal tax  999\nTaxable income  40,000"));
  expect(m.container.querySelector('[data-testid="cross-check-year-warning"]')).toBeNull();
  expect(query<HTMLInputElement>(m, '[data-testid="cross-check-input-11a"]').value).toBe("");
});

it("clears mirror overlays and year when replacing a packet with just interest", async () => {
  const input = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: SECRET_EMPLOYER, box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
  } as const;
  const m = await mount(
    createElement(InteractiveFormPreview, { input: { ...input, w2s: [...input.w2s] }, result, lines: buildFilingTransferSheet(result) }),
  );
  const el = query<HTMLTextAreaElement>(m, '[data-testid="opinion-input"]');
  const replace = async (packet: unknown) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(m.win.HTMLTextAreaElement.prototype, "value")?.set?.call(el, JSON.stringify(packet));
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const compare = async () => act(async () => buttonByText(m, "Compare packet").click());
  await replace({ taxYear: 2025, lines: [{ form: "Form 1040", line: "1z", amountCents: 100 }] });
  await compare();
  expect(query(m, '[data-testid="opinion-results"]').textContent).toContain("1 of 1");
  expect(query(m, '[data-testid="filed-overlay"]').textContent).toContain("Filed");
  await replace({ lines: [{ form: "Schedule B", line: "4", amountCents: 200 }] });
  expect(m.container.querySelector('[data-testid="filed-overlay"]')).toBeNull();
  expect(m.container.querySelector('[data-testid="opinion-results"]')).toBeNull();
  await compare();
  const detail = query(m, '[data-testid="opinion-results"]').textContent;
  expect(detail).toContain("0 of 1");
  expect(detail).not.toContain("1z");
  expect(detail).toContain("Verify");
});

it.each([1, 20])("overlays 8949 reporting-box totals separately from raw page totals (%i lots)", async (count) => {
  const input = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    capitalLots: Array.from({ length: count }, (_, i) => ({
      id: `lot-${i}`,
      source: "1099-b" as const,
      covered: true,
      broker: "Synthetic",
      description: "Stock",
      term: "long" as const,
      proceedsCents: 32_000,
      costBasisCents: 10_000,
    })),
  } as const;
  const current = calculateReturn(input);
  const m = await mount(createElement(InteractiveFormPreview, { input, result: current, lines: buildFilingTransferSheet(current) }));
  const el = query<HTMLTextAreaElement>(m, '[data-testid="opinion-input"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(m.win.HTMLTextAreaElement.prototype, "value")?.set?.call(
      el,
      JSON.stringify({ taxYear: 2025, lines: [{ form: "Form 8949", line: "D.h", amountCents: count * 22_000 }] }),
    );
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => buttonByText(m, "Compare packet").click());
  await act(async () => {
    const select = m.container.querySelector(".form-preview-picker select");
    if (!(select instanceof m.win.HTMLSelectElement)) throw new Error("Missing form picker");
    select.value = "Form 8949";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const summary = query(m, '[data-testid="audited-8949-box-total"]');
  expect(summary.textContent).toContain("D.h");
  expect(summary.querySelector('[data-testid="filed-overlay"]')?.textContent).toContain("Matches workspace");
  expect([...m.container.querySelectorAll('[data-testid="filed-overlay"]')]).toEqual([
    summary.querySelector('[data-testid="filed-overlay"]'),
  ]);
  expect(m.container.textContent).toContain("Page 1");
  if (count > 1) expect(m.container.textContent).toContain("Page 2");
});
