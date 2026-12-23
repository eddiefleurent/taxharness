import { existsSync, readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { resolveNativePdfModels } from "../../src/ai/native-pdf/native-pdf.js";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { calculateReturn } from "../../src/tax/engine.js";

const GATEWAY = "https://openrouter.ai";
const ENVELOPE = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

const TRANSCRIPTIONS = [
  {
    ...ENVELOPE,
    w2s: [
      {
        payerOrEmployerName: "Synthetic Employer",
        employeeName: "Synthetic Employee",
        box1Wages: "150000.00",
        box2FedWithheld: "20000.00",
        box3SsWages: "150000.00",
        box4SsWithheld: "9300.00",
        box5MedicareWages: "150000.00",
        box6MedicareWithheld: "2175.00",
        states: [{ box15State: "NC", box16StateWages: "150000.00", box17StateWithheld: "7000.00" }],
      },
    ],
  },
  { ...ENVELOPE, form1099Ints: [{ payerOrEmployerName: "Synthetic Broker", box1Interest: "1000.00" }] },
  {
    ...ENVELOPE,
    form1099Divs: [{ payerOrEmployerName: "Synthetic Broker", box1aOrdinaryDividends: "2000.00", box1bQualifiedDividends: "1500.00" }],
  },
  {
    ...ENVELOPE,
    capitalLots: [
      { description: "Short lot", term: "short", covered: true, source: "1099-b", proceeds: "4000.00", basis: "3000.00", washSale: "0.00" },
      { description: "Long lot", term: "long", covered: true, source: "1099-b", proceeds: "12000.00", basis: "7000.00", washSale: "0.00" },
    ],
  },
] as const;

async function syntheticPdfBytes(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (const index of TRANSCRIPTIONS.keys()) pdf.addPage([400 + index, 600]);
  return pdf.save();
}

async function syntheticReturn() {
  const bytes = await syntheticPdfBytes();
  const models = resolveNativePdfModels();
  const fetchImpl: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    expect(String(url)).toBe(`${GATEWAY}/api/v1/chat/completions`);
    expect(body.provider).toEqual({ zdr: true });
    expect(body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
    const fileData = String(body.messages[1].content[1].file.file_data);
    const single = await PDFDocument.load(fileData);
    expect(single.getPageCount()).toBe(1);
    const index = single.getPage(0).getWidth() - 400;
    const output = TRANSCRIPTIONS[index];
    if (!output) throw new Error(`unknown synthetic page index ${index}`);
    expect([models.extractorA, models.extractorB, models.escalation]).toContain(body.model);
    return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }], usage: { cost: 0 } });
  };
  const config = { apiKey: "stub", fetchImpl };
  const ingested = await ingestDocuments(
    [{ filename: "synthetic-investor.pdf", mimeType: "application/pdf", content: bytes, uploadIndex: 0 }],
    "synthetic-investor",
    2025,
    {
      decisionsConfig: config,
      extractorConfig: config,
      filingStatus: "mfj",
      state: "NC",
      ownerHints: { primaryNames: ["Synthetic Employee"] },
    },
  );
  expect(ingested.taxInput.w2s).toHaveLength(1);
  expect(ingested.taxInput.form1099Ints).toHaveLength(1);
  expect(ingested.taxInput.form1099Divs).toHaveLength(1);
  expect(ingested.taxInput.capitalLots).toHaveLength(2);
  const input = { ...ingested.taxInput, roundingMode: "wholeDollar" as const };
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  expect(result.federal).toMatchObject({
    wagesCents: 15000000,
    taxableInterestCents: 100000,
    ordinaryDividendsCents: 200000,
    qualifiedDividendsCents: 150000,
    ordinaryTaxCents: 1644800,
    preferentialTaxCents: 97500,
    totalIncomeCents: 15900000,
    agiCents: 15900000,
    deductionCents: 3150000,
    taxableIncomeCents: 12750000,
    incomeTaxCents: 1742300,
    totalTaxCents: 1742300,
    refundOrOwedCents: 257700,
  });
  expect(result.federal.scheduleD).toMatchObject({ netShortTermGainLossCents: 100000, netLongTermGainLossCents: 500000 });
  expect(result.state).toMatchObject({
    code: "NC",
    taxableIncomeCents: 13350000,
    totalTaxCents: 567400,
    withholdingCents: 700000,
    refundCents: 132600,
    amountOwedCents: 0,
  });
  expect(result.state.lines.find((line) => line.line === "6")?.amountCents).toBe(15900000);
  expect(result.state.lines.find((line) => line.line === "11")?.amountCents).toBe(2550000);
  return { input, result };
}

describe("2025 synthetic investor return, native-PDF extraction", () => {
  it("imports multi-form native PDFs and calculates independently derived lines", async () => {
    await syntheticReturn();
  });

  it("reads actual federal PDF fields", async (ctx) => {
    const base = "assets/forms/2025/";
    const required = ["f1040.pdf", "f1040sb.pdf", "f1040sd.pdf", "f8949.pdf"];
    if (!required.every((name) => existsSync(base + name))) {
      ctx.skip("Missing assets/forms/2025/*.pdf; run make fetch-forms");
    }
    const { input, result } = await syntheticReturn();
    const templates = {
      f1040: readFileSync(`${base}f1040.pdf`),
      f1040sb: readFileSync(`${base}f1040sb.pdf`),
      f1040sd: readFileSync(`${base}f1040sd.pdf`),
      f8949: readFileSync(`${base}f8949.pdf`),
    };
    const filled = await fillOfficialIrsForms(input, result, templates);
    expect(filled.warnings).toEqual(["Official NC D-400 PDF template is unavailable; included structured NC filing worksheet instead."]);
    const form = (await PDFDocument.load(filled.forms.f1040!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    for (const [field, value] of [
      [FORM_1040_FIELDS.line1aWages, "150,000"],
      [FORM_1040_FIELDS.line2bTaxableInterest, "1,000"],
      [FORM_1040_FIELDS.line3aQualifiedDividends, "1,500"],
      [FORM_1040_FIELDS.line3bOrdinaryDividends, "2,000"],
      [FORM_1040_FIELDS.line7aCapitalGainLoss, "6,000"],
      [FORM_1040_FIELDS.line11aAgi, "159,000"],
      [FORM_1040_FIELDS.line15TaxableIncome, "127,500"],
      [FORM_1040_FIELDS.line16Tax, "17,423"],
      [FORM_1040_FIELDS.line24TotalTax, "17,423"],
      [FORM_1040_FIELDS.line33TotalPayments, "20,000"],
      [FORM_1040_FIELDS.line34Overpayment, "2,577"],
    ]) {
      expect(form.getTextField(field!).getText()).toBe(value);
    }
  });
});
