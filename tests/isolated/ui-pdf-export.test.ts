import { Window } from "happy-dom";
import { act, createElement, useReducer, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingReadiness } from "../../src/tax/index.js";
import {
  createInitialReturnDocument,
  reduceReturnDocument,
  returnDocumentView,
  workspaceDocumentReadiness,
} from "../../src/ui/draft/return-state.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { usePdfExport } from "../../src/ui/review/ReturnFileActions.js";
import { isTemplateOutageOnlyReadiness, isTemplateOutageReason, requestPdfExport } from "../../src/ui/shared/api.js";

const openMounts: Array<{ win: Window; root: Root }> = [];

async function mountExportHarness() {
  const win = new Window({ url: "http://localhost:8787/" });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const raw = win.document.createElement("div");
  win.document.body.appendChild(raw);
  const container = raw as unknown as HTMLElement;
  const root = createRoot(container);
  const readyInput = {
    taxYear: 2025 as const,
    filingStatus: "single" as const,
    roundingMode: "wholeDollar" as const,
    state: "NC" as const,
    federalDependentCredits: { primaryTin: "work_ssn" as const, spouseTin: "work_ssn" as const, specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
  };
  function Harness() {
    const [doc, dispatchDoc] = useReducer(reduceReturnDocument, undefined, () =>
      createInitialReturnDocument({ taxInput: readyInput, result: calculateReturn(readyInput) }),
    );
    const view = returnDocumentView(doc);
    const [err, setErr] = useState<string | null>(null);
    const pdfExport = usePdfExport({
      taxInput: view.taxInput,
      result: view.result,
      onInvalidAmounts: () => undefined,
      onError: setErr,
      onServerReadiness: (readiness: FilingReadiness) => dispatchDoc({ type: "set_server_readiness", readiness }),
    });
    const blocked = workspaceDocumentReadiness(view.taxInput, view.result, "NC", view.serverReadiness).readiness?.status === "draft";
    return createElement(
      "div",
      null,
      createElement(
        "button",
        { type: "button", "data-testid": "export-pdf", disabled: blocked, onClick: () => void pdfExport.downloadPdf(false) },
        "Export",
      ),
      pdfExport.exportNotice ? createElement("div", { "data-testid": "state-fallback-notice" }, pdfExport.exportNotice) : null,
      pdfExport.transferSheetFallback ? createElement("div", { "data-testid": "transfer-sheet-fallback" }, "Fallback") : null,
      err ? createElement("div", { "data-testid": "export-error" }, err) : null,
    );
  }
  await act(async () => root.render(createElement(Harness)));
  openMounts.push({ win, root });
  return container;
}

afterEach(async () => {
  while (openMounts.length > 0) {
    const { win, root } = openMounts.pop()!;
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

describe("PDF export requests", () => {
  it("requestPdfExport requests ?mode=transfer-sheet when asked for the transfer-sheet fallback", async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seenUrls.push(url);
        return new Response(new Blob(["%PDF-fake"], { type: "application/pdf" }), {
          status: 200,
          headers: { "Content-Disposition": 'attachment; filename="taxharness-2025-transfer-sheet.pdf"' },
        });
      }),
    );
    const transferred = await requestPdfExport(SAMPLE_2025_INPUT, false, undefined, { mode: "transfer-sheet" });
    expect(transferred.ok).toBe(true);
    if (transferred.ok) {
      expect(transferred.filename).toBe("taxharness-2025-transfer-sheet.pdf");
      expect(transferred.stateFallbacks).toBeUndefined();
    }
    expect(seenUrls).toEqual(["/api/export/pdf?mode=transfer-sheet"]);

    seenUrls.length = 0;
    const packet = await requestPdfExport(SAMPLE_2025_INPUT, false);
    expect(packet.ok).toBe(true);
    expect(seenUrls).toEqual(["/api/export/pdf"]);
  });

  it("parses X-TaxHarness-State-Fallbacks on HTTP 200 PDF responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Blob(["%PDF-fake"], { type: "application/pdf" }), {
            status: 200,
            headers: {
              "Content-Disposition": 'attachment; filename="taxharness-2025-filing-packet.pdf"',
              "X-TaxHarness-Readiness": "ready",
              "X-TaxHarness-State-Fallbacks": "STATE_ACROFORM_SHARED_FIELD_UNSAFE,STATE_ACROFORM_RESIDENCY_UNSUPPORTED",
            },
          }),
      ),
    );
    const res = await requestPdfExport(SAMPLE_2025_INPUT, false);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.stateFallbacks).toEqual(["STATE_ACROFORM_SHARED_FIELD_UNSAFE", "STATE_ACROFORM_RESIDENCY_UNSUPPORTED"]);
    }
  });

  it("recognizes all four STATE_ACROFORM_* fallback codes in isTemplateOutageReason", () => {
    const codes = [
      "STATE_ACROFORM_SHARED_FIELD_UNSAFE",
      "STATE_ACROFORM_RESIDENCY_UNSUPPORTED",
      "STATE_ACROFORM_TEMPLATE_MISSING",
      "STATE_ACROFORM_FIELD_UNMAPPED",
    ];
    for (const code of codes) {
      expect(isTemplateOutageReason(code), code).toBe(true);
      expect(isTemplateOutageOnlyReadiness({ status: "draft", reasons: [{ code, message: "fallback" }], manualSteps: [] }), code).toBe(
        true,
      );
    }
    expect(isTemplateOutageReason("W2_OWNER_UNCONFIRMED")).toBe(false);
    expect(
      isTemplateOutageOnlyReadiness({
        status: "draft",
        reasons: [
          { code: "STATE_ACROFORM_SHARED_FIELD_UNSAFE", message: "fallback" },
          { code: "W2_OWNER_UNCONFIRMED", message: "blocker" },
        ],
        manualSteps: [],
      }),
    ).toBe(false);
  });

  it("surfaces HTTP 413 status so the UI exposes the transfer-sheet fallback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "too_many_form_8949_sheets", message: "Too many sheets" }), {
            status: 413,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const res = await requestPdfExport(SAMPLE_2025_INPUT, false);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(413);
  });

  it("usePdfExport shows non-blocking info notice on HTTP 200 with X-TaxHarness-State-Fallbacks and stays ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Blob(["%PDF-1.7"], { type: "application/pdf" }), {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Disposition": 'attachment; filename="taxharness-2025-filing-packet.pdf"',
              "X-TaxHarness-Readiness": "ready",
              "X-TaxHarness-State-Fallbacks": "STATE_ACROFORM_SHARED_FIELD_UNSAFE",
            },
          }),
      ),
    );
    const container = await mountExportHarness();
    const btn = () => container.querySelector<HTMLButtonElement>('[data-testid="export-pdf"]')!;
    await act(async () => btn().click());
    expect(btn().disabled).toBe(false);
    expect(container.querySelector('[data-testid="export-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="state-fallback-notice"]')?.textContent).toContain("worksheet");
  });

  it("usePdfExport does not flip workspace into draft on a 422 containing only STATE_ACROFORM_* codes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: "export_blocked_not_ready",
              status: "draft",
              reasons: [{ code: "STATE_ACROFORM_SHARED_FIELD_UNSAFE", message: "Shared field unsafe" }],
              manualSteps: [],
            }),
            { status: 422, headers: { "Content-Type": "application/json", "X-TaxHarness-Readiness": "draft" } },
          ),
      ),
    );
    const container = await mountExportHarness();
    const btn = () => container.querySelector<HTMLButtonElement>('[data-testid="export-pdf"]')!;
    await act(async () => btn().click());
    expect(btn().disabled).toBe(false);
    expect(container.querySelector('[data-testid="transfer-sheet-fallback"]')).not.toBeNull();
  });
});
