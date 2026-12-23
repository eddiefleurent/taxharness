import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageAuditRecord } from "../../src/pipeline/types.js";
import { summarizeImportedDocs } from "../../src/ui/upload/imported-docs.js";
import { isDeterministicOnlyBatch, UploadPanel, type UploadPanelProps } from "../../src/ui/upload/UploadPanel.js";
import { executeIngestBatch } from "../../src/ui/upload/use-local-batch.js";
import { WorkspaceBanners, WorkspaceHeader } from "../../src/ui/workbench/WorkspaceChrome.js";
import { makeZip } from "../helpers/import-fixtures.js";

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

function uploadProps(over: Partial<UploadPanelProps>): UploadPanelProps {
  return {
    files: [],
    loading: false,
    names: { primary: "", spouse: "" },
    focusUpload: false,
    compact: false,
    privacyConsent: false,
    onPrivacyConsentChange: noop,
    onNamesChange: noop,
    onAddFiles: noop,
    onRemoveFile: noop,
    onProcess: noop,
    ...over,
  };
}

function makeFile(name: string): File {
  return new File(["sample"], name, { type: "application/octet-stream" });
}

function processButton(container: HTMLElement): HTMLButtonElement {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Process") || b.textContent?.includes("Parse"));
  if (!(btn instanceof HTMLButtonElement)) throw new Error("Process button not found");
  return btn;
}

describe("isDeterministicOnlyBatch", () => {
  it("returns false for empty batch and true only when all files are deterministic extensions", () => {
    expect(isDeterministicOnlyBatch([])).toBe(false);
    expect(isDeterministicOnlyBatch([makeFile("trades.csv"), makeFile("broker.TXF"), makeFile("cf.json")])).toBe(true);
    expect(isDeterministicOnlyBatch([makeFile("bank.xls"), makeFile("div.xlsx")])).toBe(true);
    expect(isDeterministicOnlyBatch([makeFile("trades.csv"), makeFile("w2.pdf")])).toBe(false);
    expect(isDeterministicOnlyBatch([makeFile("archive.zip")])).toBe(false);
  });
});

describe("summarizeImportedDocs", () => {
  it("groups audit records by filename, deduplicates forms, and includes structured files not in audit", () => {
    const noiseTriage = { formType: "noise", formTypeConfidence: 1, route: "skip", model: "deterministic", costUsd: 0 } as const;
    const audit: PageAuditRecord[] = [
      {
        filename: "bundle.pdf",
        pageIndex: 0,
        triage: { ...noiseTriage, formType: "w2", formTypeConfidence: 0.99 },
        skippedAsNoise: false,
        outcome: "records_extracted",
        modelUsed: "m",
        escalated: false,
        recordsExtracted: 1,
        totalCostUsd: 0.001,
      },
      {
        filename: "bundle.pdf",
        pageIndex: 1,
        triage: { ...noiseTriage, formType: "w2", formTypeConfidence: 0.98 },
        skippedAsNoise: false,
        outcome: "records_extracted",
        modelUsed: "m",
        escalated: false,
        recordsExtracted: 1,
        totalCostUsd: 0.001,
      },
      {
        filename: "bundle.pdf",
        pageIndex: 2,
        triage: { ...noiseTriage, formType: "1099_r", formTypeConfidence: 0.95 },
        skippedAsNoise: false,
        outcome: "records_extracted",
        modelUsed: "m",
        escalated: false,
        recordsExtracted: 1,
        totalCostUsd: 0.001,
      },
      {
        filename: "prior.pdf",
        pageIndex: 0,
        triage: noiseTriage,
        skippedAsNoise: true,
        outcome: "nothing_to_import",
        skipReason: "prior_year_1040",
        modelUsed: null,
        escalated: false,
        recordsExtracted: 0,
        totalCostUsd: 0,
      },
    ];

    const summary = summarizeImportedDocs(audit, [makeFile("bundle.pdf"), makeFile("crypto.csv")]);
    expect(summary).toEqual([
      { filename: "bundle.pdf", pageCount: 3, extractedPages: 3, forms: ["w2", "1099_r"] },
      { filename: "prior.pdf", pageCount: 1, extractedPages: 0, forms: ["prior_year_1040"] },
      { filename: "crypto.csv", pageCount: 0, extractedPages: 0, forms: [] },
    ]);
  });
});

describe("UploadPanel local-only UX and importedDocs drawer", () => {
  it("shows plain-language privacy reassurance and omits consent and Process CTA when no files are queued", async () => {
    const m = await mount(createElement(UploadPanel, uploadProps({ files: [], privacyConsent: false })));
    const reassurance = m.container.querySelector('[data-testid="upload-privacy-reassurance"]');
    expect(reassurance?.textContent).toContain("processed locally");
    expect(reassurance?.textContent).not.toContain("AES-GCM");
    expect(m.container.querySelector('[data-testid="upload-privacy-notice"]')).toBeNull();
    expect(m.container.querySelector('[data-testid="upload-privacy-consent"]')).toBeNull();
    expect(m.container.querySelector('[data-testid="upload-footer-actions"]')).toBeNull();
    expect(m.container.querySelector("#browse-files")?.textContent).toContain("Choose files");
  });

  it("enables local parsing without privacy consent, hides server-upload consent, and shows local-only note for deterministic batches", async () => {
    const m = await mount(
      createElement(UploadPanel, uploadProps({ files: [makeFile("trades.csv"), makeFile("robinhood.txf")], privacyConsent: false })),
    );
    const btn = processButton(m.container);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("Parse 2 files locally");
    const note = m.container.querySelector('[data-testid="local-only-parse-note"]');
    expect(note?.textContent).toContain("no sign-in, no server upload, and no AI model calls needed");
    expect(m.container.querySelector('[data-testid="upload-privacy-consent"]')).toBeNull();
    expect(m.container.querySelector('[data-testid="upload-privacy-notice"]')).toBeNull();
    expect(m.container.querySelector(".dropzone-actions .btn-primary")).toBeNull();
    expect(m.container.querySelector('[data-testid="upload-footer-actions"] .btn-primary')).toBe(btn);
  });

  it("shows plain-language summary, collapsible technical details, consent, and bottom pluralized CTA for cloud batches", async () => {
    const m = await mount(
      createElement(UploadPanel, uploadProps({ files: [makeFile("trades.csv"), makeFile("w2.pdf")], privacyConsent: false })),
    );
    const btn = processButton(m.container);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain("Process 2 files");
    expect(m.container.querySelector(".dropzone-actions .btn-primary")).toBeNull();
    expect(m.container.querySelector('[data-testid="local-only-parse-note"]')).toBeNull();
    expect(m.container.querySelector('[data-testid="upload-privacy-consent"]')).not.toBeNull();
    const details = m.container.querySelector<HTMLDetailsElement>('[data-testid="upload-privacy-details"]');
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Technical & retention details");
    const notice = m.container.querySelector('[data-testid="upload-privacy-notice"]')?.textContent ?? "";
    expect(notice).toContain("OpenRouter");
    expect(notice).toContain("unredacted");
    const noticeEl = m.container.querySelector('[data-testid="upload-privacy-notice"]')!;
    const footerEl = m.container.querySelector('[data-testid="upload-footer-actions"]')!;
    expect(Boolean(noticeEl.compareDocumentPosition(footerEl) & 4)).toBe(true);
  });

  it("renders collapsible importedDocs drawer with filenames, page counts, and detected forms", async () => {
    const m = await mount(
      createElement(
        UploadPanel,
        uploadProps({
          importedDocs: [
            { filename: "w2-2025.pdf", pageCount: 2, extractedPages: 1, forms: ["w2"] },
            { filename: "crypto.csv", pageCount: 0, extractedPages: 0, forms: [] },
          ],
        }),
      ),
    );
    const details = m.container.querySelector('[data-testid="imported-docs-list"]');
    expect(details?.tagName).toBe("DETAILS");
    expect(details?.querySelector("summary")?.textContent).toBe("Imported documents (2)");
    expect(details?.textContent).toContain("w2-2025.pdf");
    expect(details?.textContent).toContain("2 page(s)");
    expect(details?.textContent).toContain("w2");
    expect(details?.textContent).toContain("crypto.csv");
  });

  it("hides the ingest-mode radio group and shows the auto-replace note when isSample is true", async () => {
    const m = await mount(
      createElement(
        UploadPanel,
        uploadProps({ compact: true, hasReturn: true, isSample: true, ingestMode: "append", onIngestModeChange: noop }),
      ),
    );
    expect(m.container.querySelector('[data-testid="ingest-mode"]')).toBeNull();
    const note = m.container.querySelector('[data-testid="sample-replace-note"]');
    expect(note?.textContent).toContain("Uploading your files will replace the sample return automatically.");
  });
});

describe("Sample return indicators in WorkspaceHeader and WorkspaceBanners", () => {
  it("renders Sample return badge instead of Saved locally when isSample is true", async () => {
    const sampleMount = await mount(
      createElement(WorkspaceHeader, {
        state: "NC",
        stateCalculated: true,
        hasReturn: true,
        isSample: true,
        onHome: noop,
        onLoadSample: noop,
        onClear: noop,
        lastSavedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    expect(sampleMount.container.querySelector('[data-testid="sample-return-badge"]')?.textContent).toBe("Sample return");
    expect(sampleMount.container.querySelector('[data-testid="draft-saved-badge"]')).toBeNull();

    const realMount = await mount(
      createElement(WorkspaceHeader, {
        state: "NC",
        stateCalculated: true,
        hasReturn: true,
        isSample: false,
        onHome: noop,
        onLoadSample: noop,
        onClear: noop,
        lastSavedAt: "2026-01-01T00:00:00.000Z",
        persisted: true,
      }),
    );
    expect(realMount.container.querySelector('[data-testid="sample-return-badge"]')).toBeNull();
    expect(realMount.container.querySelector('[data-testid="draft-saved-badge"]')?.textContent).toBe("Saved on this device");
  });

  it("renders sample return alert with Start blank return action when isSample is true", async () => {
    const onStartBlank = vi.fn();
    const sampleMount = await mount(
      createElement(WorkspaceBanners, {
        calculating: false,
        isSample: true,
        onStartBlank,
        readiness: null,
        exportMode: "ready",
        showFindings: false,
        openFindings: [],
        error: null,
        canRetry: false,
        ingestNotice: null,
        onReview: noop,
        onJump: noop,
        onRetry: noop,
      }),
    );
    const banner = sampleMount.container.querySelector('[data-testid="sample-return-banner"]');
    expect(banner?.textContent).toContain("Sample return active.");
    expect(banner?.textContent).toContain("Uploading your own documents will replace this sample return automatically.");
    const blankButton = [...(banner?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("Start blank return"));
    expect(blankButton?.textContent).toBe("Start blank return");
    await act(async () => {
      blankButton?.click();
    });
    expect(onStartBlank).toHaveBeenCalledTimes(1);

    const realMount = await mount(
      createElement(WorkspaceBanners, {
        calculating: false,
        isSample: false,
        onStartBlank,
        readiness: null,
        exportMode: "ready",
        showFindings: false,
        openFindings: [],
        error: null,
        canRetry: false,
        ingestNotice: null,
        onReview: noop,
        onJump: noop,
        onRetry: noop,
      }),
    );
    expect(realMount.container.querySelector('[data-testid="sample-return-banner"]')).toBeNull();
  });
});

describe("monolithic PDF upload", () => {
  it("shows the plain retry for failed files without a remote-conversion button", async () => {
    const scan = makeFile("scan.pdf");
    const m = await mount(
      createElement(
        UploadPanel,
        uploadProps({
          files: [scan],
          privacyConsent: true,
          fileStatuses: new Map([[scan, { kind: "failed", message: "Unreadable.", code: "unreadable_pdf" }]]),
          onRetryFile: noop,
        }),
      ),
    );
    expect(m.container.querySelector('[data-testid="retry-remote-conversion"]')).toBeNull();
    expect(m.container.querySelector('[aria-label="Retry scan.pdf"]')?.textContent).toContain("Retry");
  });

  it("posts directly to /api/ingest and never sends allowRemotePdfConversion", async () => {
    const urls: string[] = [];
    const bodies: FormData[] = [];
    vi.stubGlobal("fetch", async (url: unknown, init?: { body?: unknown }) => {
      urls.push(String(url));
      if (init?.body instanceof FormData) bodies.push(init.body);
      return Response.json({ taxInput: {}, result: {} });
    });
    const scanPdf = new File(["not-a-real-pdf"], "scan.pdf", { type: "application/pdf" });
    const base = {
      files: [scanPdf],
      options: { taxYear: 2025 as const, filingStatus: "mfj" as const, state: "NC" as const, roundingMode: "cents" as const },
      names: { primary: "", spouse: "" },
      privacyConsent: true,
      signal: new AbortController().signal,
      onProgress: noop,
    };
    await expect(executeIngestBatch(base)).resolves.toMatchObject({ kind: "ok" });
    expect(urls).toEqual(["/api/ingest"]);
    expect(bodies.length).toBe(1);
    for (const body of bodies) expect(body.get("allowRemotePdfConversion")).toBeNull();
  });

  it("expands a PDF inside a ZIP for triage upload", async () => {
    const bodies: FormData[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: { body?: unknown }) => {
      if (init?.body instanceof FormData) bodies.push(init.body);
      return Response.json({ taxInput: {}, result: {} });
    });
    const zipPdf = new File([makeZip([{ name: "scan.pdf", content: "not-a-real-pdf" }])], "bundle.zip", { type: "application/zip" });
    const base = {
      files: [zipPdf],
      options: { taxYear: 2025 as const, filingStatus: "mfj" as const, state: "NC" as const, roundingMode: "cents" as const },
      names: { primary: "", spouse: "" },
      privacyConsent: true,
      signal: new AbortController().signal,
      onProgress: noop,
    };
    await expect(executeIngestBatch(base)).resolves.toMatchObject({ kind: "ok" });
    expect(bodies.length).toBe(1);
    for (const body of bodies) {
      expect(body.get("allowRemotePdfConversion")).toBeNull();
      const uploaded = body.getAll("files").filter((f): f is File => typeof f !== "string");
      expect(uploaded.map((f) => f.name)).toEqual(["scan.pdf"]);
    }
  });
});
