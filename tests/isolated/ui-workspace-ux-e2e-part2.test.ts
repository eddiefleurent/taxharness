import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import { actUntil } from "../helpers/act-settle.js";
import {
  activeTab,
  all,
  buttonByText,
  click,
  type DomSession,
  draftStored,
  drop,
  fileOf,
  has,
  hasButton,
  ingestCalls,
  ingestPayload,
  mountWorkspace,
  pickMissing,
  q,
  settleUntil,
  stubNetwork,
  tabButton,
  tile,
} from "../helpers/ui-workspace-ux-e2e-helpers.js";

describe("Workspace UX e2e: local-only uploads, prior-1040 ingest, imported documents", () => {
  it("processes a CSV locally without AI consent or /api/ingest, lists imported docs, shows prior clues, and processes inline from Quick Check", async () => {
    const calls = stubNetwork([ingestPayload(true)]);
    const dom = await mountWorkspace();
    expect(has(dom, '[data-testid="upload-privacy-consent"]')).toBe(false);
    expect(has(dom, '[data-testid="upload-privacy-reassurance"]')).toBe(true);
    expect(has(dom, '[data-testid="local-only-parse-note"]')).toBe(false);
    const validCsv = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n10 sh ACME,2024-01-10,2025-06-15,1500.00,1000.00\n";
    await drop(dom, [fileOf("lots.csv", validCsv, "text/csv")]);
    expect(has(dom, '[data-testid="upload-privacy-consent"]')).toBe(false);
    expect(q(dom, '[data-testid="local-only-parse-note"]').textContent).toContain("no server upload, and no AI model calls needed");
    expect(buttonByText(dom, "Parse 1 file locally").disabled).toBe(false);
    expect(ingestCalls(calls)).toBe(0);
    await click(buttonByText(dom, "Parse 1 file locally"));
    await settleUntil(() => has(dom, ".tabs button.active"));
    expect(ingestCalls(calls)).toBe(0);

    expect(activeTab(dom)).toContain("2. Review");
    await click(tabButton(dom, "1. Documents"));
    expect(all(dom, ".file-chip-name")).toHaveLength(0);
    const localDocs = q(dom, '[data-testid="imported-docs-list"]');
    expect(localDocs.querySelector("summary")?.textContent).toBe("Imported documents (1)");
    expect([...localDocs.querySelectorAll(".imported-docs-name")].map((el) => el.textContent)).toEqual(["lots.csv"]);

    await click(tabButton(dom, "3. Results & Checks"));
    await pickMissing(dom, [
      fileOf(
        "bank-1099-int.csv",
        "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n5 sh BETA,2024-02-01,2025-07-01,800.00,500.00\n",
        "text/csv",
      ),
    ]);
    await click(tabButton(dom, "3. Results & Checks"));
    expect(q(dom, '[data-testid="radar-queued-notice"]').textContent).toContain("Queued 1 file(s) to append");
    const processNow = q(dom, '[data-testid="radar-process-now"]');
    expect(processNow.textContent).toContain("Process queued files now");
    await click(processNow);
    await settleUntil(() => all(dom, ".file-chip-name").length === 0);
    expect(ingestCalls(calls)).toBe(0);
    expect(all(dom, ".file-chip-name")).toHaveLength(0);
    expect(has(dom, '[data-testid="radar-process-now"]')).toBe(false);

    await click(tabButton(dom, "1. Documents"));
    await click(q<HTMLInputElement>(dom, "#ingest-mode-fresh"));
    await drop(dom, [fileOf("statement.txt", "Form W-2 summary\n", "text/plain")]);
    await click(q<HTMLInputElement>(dom, '[data-testid="upload-privacy-consent"]'));
    await click(buttonByText(dom, "Process 1 file"));
    await settleUntil(() => ingestCalls(calls) === 1);
    await click(tabButton(dom, "1. Documents"));
    const docs = q(dom, '[data-testid="imported-docs-list"]');
    expect(docs.querySelector("summary")?.textContent).toBe("Imported documents (3)");
    const names = [...docs.querySelectorAll(".imported-docs-name")].map((el) => el.textContent);
    expect(names).toEqual(["w2-acme.pdf", "prior-2024-1040.pdf", "statement.txt"]);
    const metas = [...docs.querySelectorAll(".imported-docs-meta")].map((el) => el.textContent);
    expect(metas[0]).toContain("w2");
    expect(metas[1]).toContain("prior_year_1040");

    await click(tabButton(dom, "3. Results & Checks"));
    const titles = all(dom, "li.quick-check-clue strong").map((el) => el.textContent);
    expect(titles).toContain("Prior-year payers not yet on this return");
    expect(titles).toContain("Fewer dependents entered than last year");
    expect(tile(dom, "bank_interest").textContent).toContain("Had last year");
  });

  it("keeps Process disabled for a PDF until consent is given", async () => {
    const calls = stubNetwork([ingestPayload(false)]);
    const dom = await mountWorkspace();
    await drop(dom, [fileOf("w2.pdf", "%PDF-1.4", "application/pdf")]);
    expect(has(dom, '[data-testid="local-only-parse-note"]')).toBe(false);
    expect(buttonByText(dom, "Process 1 file").disabled).toBe(true);
    await click(q(dom, '[data-testid="upload-privacy-consent"]'));
    expect(buttonByText(dom, "Process 1 file").disabled).toBe(false);
    await click(buttonByText(dom, "Process 1 file"));
    await settleUntil(() => ingestCalls(calls) === 1);
    expect(ingestCalls(calls)).toBe(1);
  });
});
describe("Workspace UX e2e: sample isolation and automatic replacement", () => {
  it("keeps sample data out of localStorage and replaces it with a clean real return on upload", async () => {
    vi.useFakeTimers();
    const calls = stubNetwork([ingestPayload(false)]);
    const dom = await mountWorkspace();
    await click(buttonByText(dom, "Load Sample Return"));
    expect(q(dom, '[data-testid="sample-return-badge"]').textContent).toBe("Sample return");
    expect(has(dom, '[data-testid="draft-saved-badge"]')).toBe(false);
    expect(q(dom, '[data-testid="sample-return-banner"]').textContent).toContain("Sample return active.");
    expect(has(dom, '[data-testid="ingest-mode"]')).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DEBOUNCE_MS + 80);
    });
    expect(draftStored(dom)).toBeNull();

    await drop(dom, [fileOf("w2.pdf", "%PDF-1.4", "application/pdf")]);
    await click(q<HTMLInputElement>(dom, '[data-testid="upload-privacy-consent"]'));
    expect(q(dom, '[data-testid="sample-replace-note"]').textContent).toContain("replace the sample return");
    await click(buttonByText(dom, "Process 1 file"));
    await settleUntil(() => ingestCalls(calls) === 1);
    await settleUntil(() => has(dom, ".tabs button.active"));

    expect(has(dom, '[data-testid="sample-return-badge"]')).toBe(false);
    expect(has(dom, '[data-testid="sample-return-banner"]')).toBe(false);
    await click(buttonByText(dom, "Keep this return on this device"));
    await settleUntil(() => draftStored(dom) !== null);
    const stored = draftStored(dom) ?? "";
    expect(stored).toContain("Acme Corp");
    expect(stored).not.toContain("Primary Employer");
    expect(JSON.parse(stored).isSample).toBe(false);
    expect(dom.container.textContent).not.toContain("$292,250.00");
    expect(dom.container.textContent).not.toContain("Primary Employer");
  });

  it("announces a sample upload failure inline, keeps the sample, and preserves the staged file without a draft", async () => {
    const calls = stubNetwork();
    const dom = await mountWorkspace();
    await click(buttonByText(dom, "Load Sample Return"));
    await drop(dom, [fileOf("w2.pdf", "%PDF-1.4", "application/pdf")]);
    await click(q<HTMLInputElement>(dom, '[data-testid="upload-privacy-consent"]'));
    await click(buttonByText(dom, "Process 1 file"));
    await settleUntil(() => ingestCalls(calls) === 1);
    await settleUntil(() => dom.container.textContent?.includes("no payload queued") ?? false);
    expect(q(dom, '[data-testid="sample-return-badge"]').textContent).toBe("Sample return");
    expect(q(dom, '[data-testid="sample-return-banner"]').textContent).toContain("Sample return active.");
    expect(all(dom, ".file-chip-name")).toHaveLength(1);
    expect(draftStored(dom)).toBeNull();
  });
});
describe("Workspace UX e2e: responsive layout constraints on mobile, tablet, and desktop", () => {
  const styleOf = (el: Element) => getComputedStyle(el);

  function expectConstrainedShell(dom: DomSession) {
    const shell = q(dom, ".shell.workspace");
    expect(styleOf(shell).gridTemplateColumns).toMatch(/^minmax\(0(?:px)?,\s*1fr\)$/);
    for (const child of [...shell.children]) {
      expect(styleOf(child).minWidth).toMatch(/^0(?:px)?$/);
    }
    expect(styleOf(q(dom, ".topbar")).flexWrap).toBe("wrap");
    expect(styleOf(q(dom, ".topbar-actions")).flexWrap).toBe("wrap");
    for (const btn of all(dom, ".topbar-actions .btn, .export-actions .btn, .return-file-actions-buttons .btn")) {
      expect(styleOf(btn).maxWidth).toBe("100%");
    }
  }

  it("constrains grid tracks, wraps header controls, and wraps all tabs at 390x844 in empty and sample-loaded states", async () => {
    stubNetwork();
    const dom = await mountWorkspace(undefined, { width: 390, height: 844, withStyles: true });
    expectConstrainedShell(dom);
    expect(styleOf(q(dom, ".topbar .badge")).display).toBe("inline-flex");
    expect(styleOf(q(dom, ".topbar-actions")).width).toBe("100%");
    expect(hasButton(dom, "Load Sample Return")).toBe(true);
    expect(hasButton(dom, "Start blank return")).toBe(true);
    const emptyExportButtons = all<HTMLButtonElement>(dom, ".export-actions button");
    expect(emptyExportButtons).toHaveLength(2);
    expect(emptyExportButtons.every((btn) => btn.disabled)).toBe(true);
    for (const btn of all(dom, ".topbar-actions .btn, .export-actions .btn, .return-file-actions-buttons .btn")) {
      expect(styleOf(btn).whiteSpace).toBe("normal");
    }

    await click(buttonByText(dom, "Load Sample Return"));
    expectConstrainedShell(dom);
    expect(all(dom, ".export-actions button")).toHaveLength(2);
    for (const btn of all(dom, ".export-actions .btn")) {
      expect(styleOf(btn).whiteSpace).toBe("normal");
    }
    await click(buttonByText(dom, "Clear return"));
    expect(has(dom, '[role="alertdialog"]')).toBe(true);
    expect(hasButton(dom, "Cancel")).toBe(true);

    const tabs = q(dom, '.tabs[aria-label="Return views"]');
    expect(styleOf(tabs).getPropertyValue("scrollbar-width")).toBe("thin");
    expect(styleOf(tabs).flexWrap).toBe("wrap");
    const tabButtons = all<HTMLButtonElement>(dom, '.tabs[aria-label="Return views"] button');
    expect(tabButtons).toHaveLength(4);
    for (const btn of tabButtons) {
      expect(styleOf(btn).whiteSpace).toBe("normal");
      expect(styleOf(btn).maxWidth).toBe("100%");
      expect(styleOf(btn).minWidth).toMatch(/^0(?:px)?$/);
    }
  });

  it("keeps the jurisdiction badge and wraps the receipts drawer at 320x800", async () => {
    stubNetwork();
    const dom = await mountWorkspace(undefined, { width: 320, height: 800, withStyles: true });
    expectConstrainedShell(dom);
    const badge = q(dom, ".topbar .badge");
    expect(styleOf(badge).display).toBe("inline-flex");
    expect(badge.textContent).toContain("Federal");

    await click(buttonByText(dom, "Load Sample Return"));
    expectConstrainedShell(dom);

    const summary = await actUntil(() => dom.container.querySelector<HTMLElement>('[data-testid="receipts-drawer"] > summary'));
    expect(styleOf(summary).flexWrap).toBe("wrap");
    expect(styleOf(q(dom, '[data-testid="receipts-drawer"] > summary > .review-section-title')).minWidth).toMatch(/^0(?:px)?$/);
    await click(summary);
    const receipt = await actUntil(() => dom.container.querySelector<HTMLElement>(".receipt"));
    expect(styleOf(receipt).minWidth).toMatch(/^0(?:px)?$/);
    expect(styleOf(q(dom, ".receipt-head")).flexWrap).toBe("wrap");
    expect(styleOf(q(dom, ".receipt-steps > li")).flexWrap).toBe("wrap");
    const statute = q(dom, ".receipt-step-statute");
    expect(styleOf(statute).whiteSpace).toBe("normal");
    expect(styleOf(statute).getPropertyValue("overflow-wrap")).toBe("anywhere");
  });

  it("wraps tabs without clipping and preserves desktop single-row tabs at 768x1024 and 1280x800", async () => {
    stubNetwork();
    const tablet = await mountWorkspace(undefined, { width: 768, height: 1024, withStyles: true });
    expectConstrainedShell(tablet);
    await click(buttonByText(tablet, "Load Sample Return"));
    const tabletTabs = q(tablet, '.tabs[aria-label="Return views"]');
    expect(styleOf(tabletTabs).getPropertyValue("scrollbar-width")).toBe("thin");
    expect(styleOf(tabletTabs).flexWrap).toBe("wrap");
    for (const btn of all(tablet, '.tabs[aria-label="Return views"] button')) {
      expect(styleOf(btn).whiteSpace).toBe("normal");
    }

    const desktop = await mountWorkspace(undefined, { width: 1280, height: 800, withStyles: true });
    expectConstrainedShell(desktop);
    await click(buttonByText(desktop, "Load Sample Return"));
    const desktopTabs = q(desktop, '.tabs[aria-label="Return views"]');
    expect(styleOf(desktopTabs).getPropertyValue("scrollbar-width")).toBe("thin");
    expect(styleOf(desktopTabs).flexWrap).not.toBe("wrap");
    for (const btn of all(desktop, '.tabs[aria-label="Return views"] button')) {
      expect(styleOf(btn).whiteSpace).toBe("nowrap");
    }
  });
});
