import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { acroFormYearPipeline } from "../../src/export/acroform-year-registry.js";
import { UNYIELDING_PDF_SAVE } from "../../src/export/pdf/pdf-merge.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeTemplate(names: readonly string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  for (const name of new Set(names)) {
    if (name.includes(".c")) form.createCheckBox(name).addToPage(page, { x: 10, y: 10, width: 12, height: 12 });
    else form.createTextField(name).addToPage(page, { x: 10, y: 10, width: 40, height: 10 });
  }
  return doc.save();
}

async function exportPacket(taxYear: 2025 | 2026) {
  const input = TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 9_200_000, box2FedWithheldCents: 1_100_000 }],
    form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 150_000 }],
  });
  const result = calculateReturn(input);
  const sources = acroFormYearPipeline(taxYear).federalFormSources;
  const f1040Source = sources.find((source) => source.key === "f1040");
  const f1040sbSource = sources.find((source) => source.key === "f1040sb");
  if (!f1040Source || !f1040sbSource) throw new Error(`missing sources for ${taxYear}`);
  const filled = await fillOfficialIrsForms(input, result, {
    f1040: await makeTemplate(f1040Source.signature),
    f1040sb: await makeTemplate(f1040sbSource.signature),
  });
  return { input, pdf: filled.pdf };
}

describe("MCP taxharness_second_opinion supports 2026 packets and year-agnostic errors", { timeout: 120_000 }, () => {
  it("reads exported and untitled 2026 PDFs, flags cross-year mismatches, and returns year-agnostic error copy", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mcp-2026-")));
    dirs.push(dir);
    const packet2026 = await exportPacket(2026);
    const packet2025 = await exportPacket(2025);

    const pdf2026Path = join(dir, "packet-2026.pdf");
    writeFileSync(pdf2026Path, packet2026.pdf);
    const direct = await dispatchLocalReasoningTool("taxharness_second_opinion", { input: packet2026.input, packetPdfPath: pdf2026Path });
    expect(direct.isError).not.toBe(true);
    expect(direct.structuredContent).toMatchObject({ differences: 0, unresolved: 0 });

    const doc = await PDFDocument.load(packet2026.pdf, { parseSpeed: ParseSpeeds.Fastest });
    doc.setTitle("");
    const untitled2026Path = join(dir, "packet-2026-untitled.pdf");
    writeFileSync(untitled2026Path, await doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }));
    const untitled = await dispatchLocalReasoningTool("taxharness_second_opinion", {
      input: packet2026.input,
      packetPdfPath: untitled2026Path,
    });
    expect(untitled.isError).not.toBe(true);
    expect(untitled.structuredContent).toMatchObject({ differences: 0, unresolved: 0 });

    const pdf2025Path = join(dir, "packet-2025.pdf");
    writeFileSync(pdf2025Path, packet2025.pdf);
    const mismatch = await dispatchLocalReasoningTool("taxharness_second_opinion", { input: packet2026.input, packetPdfPath: pdf2025Path });
    expect(mismatch.isError).not.toBe(true);
    expect(JSON.stringify(mismatch.structuredContent)).toContain("same tax year");

    const unrelatedDoc = await PDFDocument.create();
    const page = unrelatedDoc.addPage([612, 792]);
    const field = unrelatedDoc.getForm().createTextField("customField");
    field.setText("500");
    field.addToPage(page, { x: 10, y: 10, width: 40, height: 10 });
    const unrelatedPath = join(dir, "unrelated.pdf");
    writeFileSync(unrelatedPath, await unrelatedDoc.save());
    const rejected = await dispatchLocalReasoningTool("taxharness_second_opinion", {
      input: packet2026.input,
      packetPdfPath: unrelatedPath,
    });
    expect(rejected.isError).toBe(true);
    const rejectedPayload = JSON.parse(rejected.content[0]?.text ?? "{}") as { code?: string; error?: string };
    expect(rejectedPayload.code).toBe("no_recognized_fields");
    expect(rejectedPayload.error).toContain("TaxHarness AcroForm");
    expect(rejectedPayload.error).not.toContain("TaxHarness 2025");
  });
});
