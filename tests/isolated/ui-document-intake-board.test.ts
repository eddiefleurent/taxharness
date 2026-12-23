import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileIntakeTelemetry, PageAuditRecord } from "../../src/pipeline/types.js";
import { DocumentIntakeBoard } from "../../src/ui/upload/DocumentIntakeBoard.js";
import {
  buildIntakeBoardRows,
  intakeStatusBadge,
  intakeTelemetryForDoc,
  summarizeImportedDocs,
} from "../../src/ui/upload/imported-docs.js";
import { isRetryableIngestError } from "../../src/ui/upload/ingest-errors.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { UploadPanel, type UploadPanelProps } from "../../src/ui/upload/UploadPanel.js";
import type { QueuedFileStatus } from "../../src/ui/upload/upload-recovery.js";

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

const noop = () => undefined;

function makeFile(name: string, body = "sample"): File {
  return new File([body], name, { type: "application/octet-stream" });
}

function uploadProps(over: Partial<UploadPanelProps>): UploadPanelProps {
  return {
    files: [],
    loading: false,
    names: { primary: "", spouse: "" },
    focusUpload: false,
    compact: false,
    privacyConsent: true,
    onPrivacyConsentChange: noop,
    onNamesChange: noop,
    onAddFiles: noop,
    onRemoveFile: noop,
    onProcess: noop,
    ...over,
  };
}

describe("DocumentIntakeBoard", () => {
  it("renders all five intake statuses, non-PII metadata, and inspect/retry actions", async () => {
    const inspected: string[] = [];
    const retried: string[] = [];
    let openedReview = 0;

    const rows: FileIntakeTelemetry[] = [
      {
        filename: "trades.csv",
        sourceKind: "deterministic",
        pageCount: 0,
        extractedPages: 0,
        recordCount: 14,
        duplicateSuppressedCount: 0,
        unreadPages: [],
        forms: ["1099_b"],
      },
      {
        filename: "w2-2025.pdf",
        sourceKind: "ai_pdf",
        pageCount: 2,
        extractedPages: 1,
        recordCount: 1,
        duplicateSuppressedCount: 0,
        unreadPages: [],
        forms: ["w2"],
        model: "anthropic/claude-haiku-5.5",
        estimatedCostUsd: 0.0024,
      },
      {
        filename: "trades-duplicate.csv",
        sourceKind: "skipped",
        pageCount: 0,
        extractedPages: 0,
        recordCount: 0,
        duplicateSuppressedCount: 14,
        unreadPages: [],
        forms: [],
      },
      {
        filename: "broker-statement.pdf",
        sourceKind: "ai_pdf",
        pageCount: 5,
        extractedPages: 3,
        recordCount: 8,
        duplicateSuppressedCount: 1,
        unreadPages: [2, 5],
        forms: ["1099_div", "1099_b"],
        model: "anthropic/claude-sonnet-5.5",
        estimatedCostUsd: 0.015,
      },
      {
        filename: "rate-limited.pdf",
        sourceKind: "error",
        pageCount: 1,
        extractedPages: 0,
        recordCount: 0,
        duplicateSuppressedCount: 0,
        unreadPages: [1],
        forms: [],
        errorCode: "rate_limited",
        errorMessage: "OpenRouter rate limit hit (HTTP 429). Wait briefly and retry this file.",
        retryable: true,
      },
      {
        filename: "locked.pdf",
        sourceKind: "error",
        pageCount: 0,
        extractedPages: 0,
        recordCount: 0,
        duplicateSuppressedCount: 0,
        unreadPages: [],
        forms: [],
        errorCode: "encrypted_pdf",
        errorMessage: "PDF is password-protected.",
        retryable: false,
      },
    ];

    const m = await mount(
      createElement(DocumentIntakeBoard, {
        rows,
        hasReturn: true,
        onInspectDoc: (row) => inspected.push(row.filename),
        onRetryDoc: (row) => retried.push(row.filename),
        onOpenReview: () => {
          openedReview += 1;
        },
      }),
    );

    const badges = [...m.container.querySelectorAll('[data-testid="intake-status-badge"]')].map((el) => el.textContent);
    expect(badges).toEqual(["Parsed locally", "AI extracted", "Duplicate skipped", "Needs attention", "Failed", "Failed"]);

    const rowEls = [...m.container.querySelectorAll('[data-testid="intake-board-row"]')];
    expect(rowEls).toHaveLength(6);
    expect(rowEls[0]?.textContent).toContain("14 records");
    expect(rowEls[1]?.textContent).toContain("anthropic/claude-haiku-5.5");
    expect(rowEls[1]?.textContent).toContain("$0.0024");
    expect(rowEls[2]?.textContent).toContain("14 duplicates skipped");
    expect(rowEls[3]?.textContent).toContain("Unread pages: 2, 5");
    expect(rowEls[4]?.textContent).toContain("HTTP 429");
    expect(rowEls[5]?.textContent).toContain("Fix file before re-uploading");

    const inspectBtn = rowEls[1]?.querySelector<HTMLButtonElement>('[data-testid="intake-inspect-btn"]');
    expect(inspectBtn?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      inspectBtn?.click();
    });
    expect(inspectBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(inspected).toEqual(["w2-2025.pdf"]);
    expect(rowEls[1]?.querySelector('[data-testid="intake-row-detail"]')?.textContent).toContain("anthropic/claude-haiku-5.5");

    const openReviewBtn = rowEls[1]?.querySelector<HTMLButtonElement>('[data-testid="intake-open-review-btn"]');
    await act(async () => {
      openReviewBtn?.click();
    });
    expect(openedReview).toBe(1);

    const retry429 = rowEls[4]?.querySelector<HTMLButtonElement>('[data-testid="intake-retry-btn"]');
    const retryLocked = rowEls[5]?.querySelector<HTMLButtonElement>('[data-testid="intake-retry-btn"]');
    expect(retry429?.disabled).toBe(false);
    expect(retryLocked?.disabled).toBe(true);

    await act(async () => {
      retry429?.click();
    });
    expect(retried).toEqual(["rate-limited.pdf"]);
  });

  it("integrates failed queued files into UploadPanel intake board and invokes onRetryFile", async () => {
    const failedFile = makeFile("w2-scan.pdf");
    const retriedIndices: number[] = [];
    const fileStatuses = new Map<File, QueuedFileStatus>([
      [failedFile, { kind: "failed", code: "rate_limited", message: "Too many requests. Retry." }],
    ]);

    const m = await mount(
      createElement(
        UploadPanel,
        uploadProps({ files: [makeFile(failedFile.name), failedFile], fileStatuses, onRetryFile: (index) => retriedIndices.push(index) }),
      ),
    );

    const board = m.container.querySelector('[data-testid="document-intake-board"]');
    expect(board?.textContent).toContain("w2-scan.pdf");
    expect(board?.textContent).toContain("Failed");
    const retryBtn = board?.querySelector<HTMLButtonElement>('[data-testid="intake-retry-btn"]');
    expect(retryBtn?.disabled).toBe(false);
    await act(async () => {
      retryBtn?.click();
    });
    expect(retriedIndices).toEqual([1]);
  });

  it("derives rich WeakMap telemetry from summarizeImportedDocs without altering its return shape", () => {
    const audit: PageAuditRecord[] = [
      {
        filename: "statement.pdf",
        pageIndex: 0,
        triage: { formType: "1099_int", formTypeConfidence: 0.97, route: "extract", model: "liquid/d1.3-ultra", costUsd: 0.0004 },
        skippedAsNoise: false,
        outcome: "records_extracted",
        modelUsed: "anthropic/claude-haiku-5.5",
        escalated: false,
        recordsExtracted: 2,
        totalCostUsd: 0.002,
      },
      {
        filename: "statement.pdf",
        pageIndex: 1,
        triage: { formType: "1099_div", formTypeConfidence: 0.91, route: "extract", model: "liquid/d1.3-ultra", costUsd: 0.0004 },
        skippedAsNoise: false,
        outcome: "unresolved",
        modelUsed: "anthropic/claude-sonnet-5.5",
        escalated: true,
        recordsExtracted: 0,
        totalCostUsd: 0.005,
        needsHumanReview: true,
      },
    ];
    const summaries = summarizeImportedDocs(audit, [makeFile("statement.pdf"), makeFile("lots.csv")]);
    expect(summaries).toEqual([
      { filename: "statement.pdf", pageCount: 2, extractedPages: 1, forms: ["1099_int", "1099_div"] },
      { filename: "lots.csv", pageCount: 0, extractedPages: 0, forms: [] },
    ]);

    const pdfTelemetry = summaries[0] ? intakeTelemetryForDoc(summaries[0]) : undefined;
    expect(pdfTelemetry).toMatchObject({
      filename: "statement.pdf",
      sourceKind: "ai_pdf",
      recordCount: 2,
      unreadPages: [2],
      model: "anthropic/claude-sonnet-5.5",
      estimatedCostUsd: 0.007,
    });
    expect(pdfTelemetry ? intakeStatusBadge(pdfTelemetry) : undefined).toEqual({ label: "Needs attention", tone: "warning" });
    expect(isRetryableIngestError("encrypted_pdf")).toBe(false);
    expect(isRetryableIngestError("rate_limited", 429)).toBe(true);

    const rows = buildIntakeBoardRows({ importedDocs: summaries });
    expect(rows.map((row) => row.sourceKind)).toEqual(["ai_pdf", "deterministic"]);
  });

  it("populates fileIntake telemetry for local deterministic CSV ingests including duplicate suppression", async () => {
    const csv =
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Account\n10 sh ACME,2024-01-01,2025-04-01,1200.00,900.00,ACCT-1122\n";
    const outcome = await runLocalDeterministicIngest([makeFile("schwab-lots-1.csv", csv), makeFile("schwab-lots-2.csv", csv)], {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
    });
    expect(outcome.kind).toBe("local");
    if (outcome.kind !== "local") return;
    expect(outcome.data.fileIntake).toEqual([
      {
        filename: "schwab-lots-1.csv",
        sourceKind: "deterministic",
        pageCount: 0,
        extractedPages: 0,
        recordCount: 1,
        duplicateSuppressedCount: 0,
        unreadPages: [],
        forms: ["1099_b"],
      },
      {
        filename: "schwab-lots-2.csv",
        sourceKind: "skipped",
        pageCount: 0,
        extractedPages: 0,
        recordCount: 0,
        duplicateSuppressedCount: 1,
        unreadPages: [],
        forms: [],
      },
    ]);
  });
});

it("keeps structured ZIP member counts through workspace summaries", () => {
  const row = {
    filename: "member.csv",
    sourceKind: "deterministic" as const,
    pageCount: 0,
    extractedPages: 0,
    recordCount: 7,
    duplicateSuppressedCount: 2,
    unreadPages: [],
    forms: [],
  };
  expect(buildIntakeBoardRows({ importedDocs: summarizeImportedDocs([], [], [row]) })).toEqual([row]);
});
