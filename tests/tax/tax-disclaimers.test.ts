import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildFilingPlan, generateValidatedFilingPacket } from "../../src/export/index.js";
import { buildFilingTransferSheet, formatTransferSheetText, TAX_DISCLAIMER } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { derivedArtifacts } from "../../src/export/workpaper/workpaper-bundle.js";
import { buildCoverChecklistPdf } from "../../src/mcp/packet/cover-checklist.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { WorkspaceFooter } from "../../src/ui/workbench/WorkspaceFooter.js";

const SAMPLE_INPUT = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  state: "none",
  w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 6_500_000, box2FedWithheldCents: 900_000 }],
});

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " "),
      );
    }
    return pages.join(" ");
  } finally {
    await task.destroy();
  }
}

describe("Tax disclaimers on generated artifacts and UI", () => {
  it("defines the concise disclaimer text", () => {
    expect(TAX_DISCLAIMER).toContain("Not tax advice.");
    expect(TAX_DISCLAIMER).toContain("Not an IRS-authorized e-file transmitter.");
    expect(TAX_DISCLAIMER).toContain("Review all figures against official IRS and state instructions before filing.");
  });

  it("includes the tax disclaimer in the cover checklist PDF", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const plan = buildFilingPlan(SAMPLE_INPUT, result);
    const pdf = await buildCoverChecklistPdf(SAMPLE_INPUT.taxYear, plan, []);
    const text = await extractPdfText(pdf);
    expect(text).toContain(TAX_DISCLAIMER);
  });

  it("includes the tax disclaimer in the transfer sheet PDF", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const packet = await generateValidatedFilingPacket(result, { input: SAMPLE_INPUT });
    const text = await extractPdfText(packet.pdf);
    expect(text).toContain(TAX_DISCLAIMER);
  });

  it("includes the tax disclaimer in formatted transfer sheet text and workpaper bundle", () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const lines = buildFilingTransferSheet(result);
    const text = formatTransferSheetText(lines);
    expect(text.startsWith(`${TAX_DISCLAIMER}\n\n`)).toBe(true);
    expect(text).toContain("$65,000.00");

    const { entries } = derivedArtifacts(SAMPLE_INPUT, result);
    const sheetEntry = entries.find((entry) => entry.path === "transfer-sheet.txt");
    expect(sheetEntry?.path).toBe("transfer-sheet.txt");
    const sheetText = new TextDecoder().decode(sheetEntry?.bytes);
    expect(sheetText.startsWith(`${TAX_DISCLAIMER}\n\n`)).toBe(true);
  });

  it("keeps TXF v042 header strict without injecting comment lines", () => {
    const txf = exportTxf(SAMPLE_INPUT);
    const lines = txf.split("\r\n");
    expect(lines[0]).toBe("V042");
    expect(lines[1]).toBe("ATaxHarness");
    expect(lines[2]).toMatch(/^D\d{2}\/\d{2}\/\d{4}$/);
    expect(lines[3]).toBe("^");
    expect(txf).not.toContain("Not tax advice");
  });

  it("renders the tax disclaimer and AGPL-3.0-only source link in WorkspaceFooter", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceFooter));
    expect(html).toContain(TAX_DISCLAIMER);
    expect(html).toContain("AGPL-3.0-only");
    expect(html).toContain('href="https://github.com/eddiefleurent/taxharness"');
  });
});
