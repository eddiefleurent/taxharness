import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodePDFRawStream, ParseSpeeds, PDFArray, PDFDocument, PDFName, PDFRawStream, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  Form8949SheetLimitError,
  fillOfficialIrsForms,
  MAX_FORM_8949_PDF_SHEETS,
  type OfficialIrsTemplates,
} from "../../src/export/acroform-filler.js";
import {
  FORM_1040_FIELDS,
  FORM_8949_TOTAL_FIELDS,
  formatIrsDollarString,
  SCHEDULE_B_FIELDS,
  SCHEDULE_D_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { generateForm8949Pdf, generateValidatedFilingPacket, markDraftDocument } from "../../src/export/filing-pack.js";
import { CA_540_LINE_FIELDS } from "../../src/export/states/ca540-line-map.js";
import { CA_540_FIELDS, CA_540_TAX_METHOD } from "../../src/export/states/state-field-maps.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIRS_2025 = [resolve(process.cwd(), "assets", "forms", "2025"), resolve(process.cwd(), "dist", "forms", "2025")];

function resolveForm2025Path(file: string): string | null {
  return FORMS_DIRS_2025.map((dir) => resolve(dir, file)).find((path) => existsSync(path)) ?? null;
}

const REQUIRE_TEMPLATES = process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";

function textOnPage(pdf: PDFDocument, index: number): string {
  const contents = pdf.getPage(index).node.lookup(PDFName.of("Contents"));
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return refs
    .flatMap((ref) => {
      const stream = ref instanceof PDFRawStream ? ref : pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) return [];
      const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
      return [...operators.matchAll(/<([\dA-F]+)> Tj/g)].map((match) => Buffer.from(match[1]!, "hex").toString("latin1"));
    })
    .join(" ");
}

async function makeSyntheticTemplate(
  pages: Array<{ label: string; textFields?: string[]; checkboxes?: string[]; radioGroups?: Array<{ name: string; options: string[] }> }>,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  for (const spec of pages) {
    const page = doc.addPage([612, 792]);
    page.drawText(spec.label, { x: 40, y: 740, size: 12, font });
    for (const [idx, fieldName] of (spec.textFields ?? []).entries()) {
      form.createTextField(fieldName).addToPage(page, { x: 40, y: 680 - idx * 24, width: 160, height: 18 });
    }
    for (const name of spec.checkboxes ?? []) form.createCheckBox(name).addToPage(page);
    for (const [gIdx, groupSpec] of (spec.radioGroups ?? []).entries()) {
      const group = form.createRadioGroup(groupSpec.name);
      for (const [oIdx, option] of groupSpec.options.entries()) {
        group.addOptionToPage(option, page, { x: 240 + oIdx * 24, y: 680 - gIdx * 24, width: 14, height: 14 });
      }
    }
  }
  return doc.save();
}

function makeMultiSheetReturn(options: { lotCount: number; draft?: boolean }): TaxReturnInputDraft {
  const capitalLots = Array.from({ length: options.lotCount }, (_, i) => {
    const longTerm = i % 2 === 1;
    return {
      id: `lot-${i}`,
      source: "1099-b" as const,
      broker: "Vanguard",
      description: `10 sh ETF${i}`,
      term: longTerm ? ("long" as const) : ("short" as const),
      covered: true,
      dateAcquired: longTerm ? "01/15/2023" : "02/01/2025",
      dateSold: "11/15/2025",
      proceedsCents: 150_000 + i * 100,
      costBasisCents: 120_000 + i * 50,
    };
  });
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        ownerUncertain: options.draft ?? false,
        employer: "Acme Corp",
        box1WagesCents: 12_000_000,
        box2FedWithheldCents: 2_000_000,
      },
    ],
    form1099Ints: [{ id: "int-1", payer: "Ally Bank", box1InterestCents: 180_000 }],
    form1099Divs: [{ id: "div-1", payer: "Vanguard", box1aOrdinaryDividendsCents: 250_000, box1bQualifiedDividendsCents: 200_000 }],
    capitalLots,
    federalDependentCredits: { dependents: [] },
  };
}

async function makeSyntheticTemplates(): Promise<OfficialIrsTemplates> {
  return {
    f1040: await makeSyntheticTemplate([
      { label: "SYNTH-F1040-P1", textFields: [FORM_1040_FIELDS.line1aWages] },
      { label: "SYNTH-F1040-P2" },
    ]),
    f1040sb: await makeSyntheticTemplate([{ label: "SYNTH-SCHB-P1", textFields: [SCHEDULE_B_FIELDS.part1Line4TaxableInterest] }]),
    f1040sd: await makeSyntheticTemplate([{ label: "SYNTH-SCHD-P1", textFields: [SCHEDULE_D_FIELDS.line7NetShortTerm] }]),
    f8949: await makeSyntheticTemplate([
      { label: "SYNTH-F8949-PART1", textFields: [FORM_8949_TOTAL_FIELDS.part1Proceeds] },
      { label: "SYNTH-F8949-PART2", textFields: [FORM_8949_TOTAL_FIELDS.part2Proceeds] },
    ]),
  };
}

async function watermarkDraftPdf(bytes: Uint8Array, readiness: Parameters<typeof markDraftDocument>[1]): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  await markDraftDocument(pdf, readiness);
  return pdf.save();
}

describe("single-pass in-memory filing packet PDF assembly", () => {
  it("saves once and avoids full-packet reloads for multi-sheet Form 8949 packets", async () => {
    const templates = await makeSyntheticTemplates();
    const input = makeMultiSheetReturn({ lotCount: 50 });
    const result = calculateReturn(input);
    const fmt = (cents: number) => formatIrsDollarString(cents, result.federal.roundingMode);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let pdfBytes: Uint8Array;
    try {
      pdfBytes = (await generateValidatedFilingPacket(result, { input, officialTemplates: templates })).pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(4);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const packet = await PDFDocument.load(pdfBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(packet.getPageCount()).toBe(11);
    expect(textOnPage(packet, 0)).toContain("Tax Transfer Sheet");
    expect(textOnPage(packet, 1)).toContain("SYNTH-F1040-P1");
    expect(textOnPage(packet, 2)).toContain("SYNTH-F1040-P2");
    expect(textOnPage(packet, 3)).toContain("SYNTH-SCHB-P1");
    expect(textOnPage(packet, 4)).toContain("SYNTH-SCHD-P1");
    expect(textOnPage(packet, 5)).toContain("SYNTH-F8949-PART1");
    expect(textOnPage(packet, 6)).toContain("SYNTH-F8949-PART2");
    expect(textOnPage(packet, 7)).toContain("SYNTH-F8949-PART1");
    expect(textOnPage(packet, 8)).toContain("SYNTH-F8949-PART2");
    expect(textOnPage(packet, 9)).toContain("SYNTH-F8949-PART1");
    expect(textOnPage(packet, 10)).toContain("SYNTH-F8949-PART2");

    const form = packet.getForm();
    expect(form.getTextField(`f1040.${FORM_1040_FIELDS.line1aWages}`).getText()).toBe(fmt(12_000_000));
    expect(form.getTextField(`f1040sb.${SCHEDULE_B_FIELDS.part1Line4TaxableInterest}`).getText()).toBe(fmt(180_000));
    expect(form.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(form.getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(form.getTextField(`f8949_3.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(packet.getPage(0).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    expect(textOnPage(packet, 0)).not.toContain("DRAFT - NOT READY TO FILE");
  });

  it("stamps draft banners in-memory with one save and zero packet reloads", async () => {
    const templates = await makeSyntheticTemplates();
    const input = makeMultiSheetReturn({ lotCount: 30, draft: true });
    const result = calculateReturn(input);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let pdfBytes: Uint8Array;
    try {
      pdfBytes = (await generateValidatedFilingPacket(result, { input, officialTemplates: templates })).pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(4);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const packet = await PDFDocument.load(pdfBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(packet.getPageCount()).toBe(10);
    for (let i = 0; i < packet.getPageCount(); i++) {
      expect(textOnPage(packet, i)).toContain("DRAFT - NOT READY TO FILE");
      expect(packet.getPage(i).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
      expect(packet.getPage(i).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    }
  });

  it("supports flatten: true and includeTransferSheet: false in single-pass assembly", async () => {
    const templates = await makeSyntheticTemplates();
    const input = makeMultiSheetReturn({ lotCount: 30 });
    const result = calculateReturn(input);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let flattenedBytes: Uint8Array;
    let noCoverBytes: Uint8Array;
    try {
      flattenedBytes = (await generateValidatedFilingPacket(result, { input, officialTemplates: templates, flatten: true })).pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(4);

      loadSpy.mockClear();
      saveSpy.mockClear();

      noCoverBytes = (await generateValidatedFilingPacket(result, { input, officialTemplates: templates, includeTransferSheet: false }))
        .pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(4);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const flattened = await PDFDocument.load(flattenedBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(flattened.getPageCount()).toBe(9);
    expect(flattened.getForm().getFields()).toHaveLength(0);

    const noCover = await PDFDocument.load(noCoverBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(noCover.getPageCount()).toBe(8);
    expect(textOnPage(noCover, 0)).toContain("SYNTH-F1040-P1");
  });

  it("handles empty capital lots and missing f1040 template in single-pass assembly", async () => {
    const templates = await makeSyntheticTemplates();
    const input = makeMultiSheetReturn({ lotCount: 0 });
    const result = calculateReturn(input);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let emptyLotsBytes: Uint8Array;
    let no1040Bytes: Uint8Array;
    try {
      emptyLotsBytes = (await generateValidatedFilingPacket(result, { input, officialTemplates: templates })).pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(2);

      loadSpy.mockClear();
      saveSpy.mockClear();

      no1040Bytes = (
        await generateValidatedFilingPacket(result, {
          input,
          officialTemplates: { f1040sb: templates.f1040sb, f1040sd: templates.f1040sd, f8949: templates.f8949 },
        })
      ).pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const emptyLotsDoc = await PDFDocument.load(emptyLotsBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(emptyLotsDoc.getPageCount()).toBe(4);
    const no1040Doc = await PDFDocument.load(no1040Bytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(no1040Doc.getPageCount()).toBe(2);
    expect(textOnPage(no1040Doc, 1)).toContain("SYNTH-SCHB-P1");
  });

  it("preserves unprefixed single-form bytes in fillOfficialIrsForms and generateValidatedFilingPacket", async () => {
    const templates = await makeSyntheticTemplates();
    const input = makeMultiSheetReturn({ lotCount: 30, draft: true });
    const result = calculateReturn(input);

    const filled = await fillOfficialIrsForms(input, result, templates);
    const single1040 = await PDFDocument.load(filled.forms.f1040!, { parseSpeed: ParseSpeeds.Fastest });
    expect(single1040.getForm().getTextField(FORM_1040_FIELDS.line1aWages).getText()).not.toBe("");
    const multi8949 = await PDFDocument.load(filled.forms.f8949!, { parseSpeed: ParseSpeeds.Fastest });
    expect(multi8949.getPageCount()).toBe(4);
    expect(multi8949.getForm().getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(multi8949.getForm().getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");

    const official = await generateValidatedFilingPacket(result, { input, officialTemplates: templates });
    const official1040 = await PDFDocument.load(await watermarkDraftPdf(filled.forms.f1040!, official.readiness), {
      parseSpeed: ParseSpeeds.Fastest,
    });
    expect(official1040.getForm().getTextField(FORM_1040_FIELDS.line1aWages).getText()).not.toBe("");
    expect(textOnPage(official1040, 0)).toContain("DRAFT - NOT READY TO FILE");
    const officialPacket = await PDFDocument.load(official.pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(officialPacket.getPageCount()).toBe(10);
    expect(officialPacket.getForm().getTextField(`f1040.${FORM_1040_FIELDS.line1aWages}`).getText()).not.toBe("");
    expect(textOnPage(officialPacket, 0)).toContain("DRAFT - NOT READY TO FILE");
  });

  it("watermarks state form pages in generateValidatedFilingPacket and standalone stateForms via watermarkDraftPdf", async () => {
    const templates = await makeSyntheticTemplates();
    const caTemplate = await makeSyntheticTemplate([
      {
        label: "SYNTH-CA540",
        checkboxes: Object.values(CA_540_TAX_METHOD),
        textFields: [...Object.values(CA_540_FIELDS), ...Object.values(CA_540_LINE_FIELDS)],
        radioGroups: [{ name: "540_form_1036 RB", options: ["1 . Single."] }],
      },
    ]);
    const input: TaxReturnInputDraft = {
      ...makeMultiSheetReturn({ lotCount: 1, draft: true }),
      state: "CA",
      stateEstimatedPaymentsCents: { CA: 50_000 },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          ownerUncertain: true,
          employer: "Acme Corp",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 2_000_000,
          state: "CA",
          box16StateWagesCents: 12_000_000,
          box17StateWithheldCents: 600_000,
        },
      ],
    };
    const result = calculateReturn(input);
    const allTemplates = { ...templates, stateTemplates: { ca_540: caTemplate } };
    const official = await generateValidatedFilingPacket(result, { input, officialTemplates: allTemplates });
    expect(official.stateExports).toEqual([expect.objectContaining({ code: "CA", tier: "official", templateKeys: ["ca_540"] })]);
    const packetDoc = await PDFDocument.load(official.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const lastPageIndex = packetDoc.getPageCount() - 1;
    expect(textOnPage(packetDoc, lastPageIndex)).toContain("SYNTH-CA540");
    expect(textOnPage(packetDoc, lastPageIndex)).toContain("DRAFT - NOT READY TO FILE");
    expect(packetDoc.getPage(lastPageIndex).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    expect(packetDoc.getPage(lastPageIndex).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });

    const filled = await fillOfficialIrsForms(input, result, allTemplates);
    const stateBytes = filled.stateForms?.ca_540;
    expect(stateBytes).toBeInstanceOf(Uint8Array);
    const stateDoc = await PDFDocument.load(await watermarkDraftPdf(stateBytes!, official.readiness), { parseSpeed: ParseSpeeds.Fastest });
    expect(stateDoc.getPageCount()).toBe(2);
    expect(textOnPage(stateDoc, 0)).toContain("DRAFT - NOT READY TO FILE");
    expect(textOnPage(stateDoc, 1)).toContain("SYNTH-CA540");
    expect(textOnPage(stateDoc, 1)).toContain("DRAFT - NOT READY TO FILE");
    for (let i = 0; i < stateDoc.getPageCount(); i++) {
      expect(stateDoc.getPage(i).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
      expect(stateDoc.getPage(i).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    }
  });

  it("assembles real 2025 IRS multi-sheet Form 8949 packet with one save and zero full-packet reloads", {
    timeout: 20_000,
  }, async (ctx) => {
    const keys = ["f1040", "f1040sb", "f1040sd", "f8949"] as const;
    const resolved = Object.fromEntries(keys.map((key) => [key, resolveForm2025Path(`${key}.pdf`)])) as Record<
      (typeof keys)[number],
      string | null
    >;
    const missing = keys.filter((key) => resolved[key] === null);
    if (missing.length > 0) {
      if (REQUIRE_TEMPLATES) {
        throw new Error(`Missing 2025 IRS templates: ${missing.join(", ")}`);
      }
      ctx.skip(`Missing 2025 IRS templates (${missing.join(", ")})`);
    }

    const officialTemplates: OfficialIrsTemplates = {
      f1040: new Uint8Array(readFileSync(resolved.f1040!)),
      f1040sb: new Uint8Array(readFileSync(resolved.f1040sb!)),
      f1040sd: new Uint8Array(readFileSync(resolved.f1040sd!)),
      f8949: new Uint8Array(readFileSync(resolved.f8949!)),
    };
    const input = makeMultiSheetReturn({ lotCount: 50, draft: true });
    const result = calculateReturn(input);
    const fmt = (cents: number) => formatIrsDollarString(cents, result.federal.roundingMode);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let pdfBytes: Uint8Array;
    try {
      pdfBytes = (await generateValidatedFilingPacket(result, { input, officialTemplates })).pdf;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(4);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const packet = await PDFDocument.load(pdfBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(packet.getPageCount()).toBe(13);
    const form = packet.getForm();
    expect(form.getTextField(`f1040.${FORM_1040_FIELDS.line1aWages}`).getText()).toBe(fmt(12_000_000));
    expect(form.getTextField(`f1040sb.${SCHEDULE_B_FIELDS.part1Line4TaxableInterest}`).getText()).toBe(fmt(180_000));
    expect(form.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(form.getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(form.getTextField(`f8949_3.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    for (let i = 0; i < packet.getPageCount(); i++) {
      expect(textOnPage(packet, i)).toContain("DRAFT - NOT READY TO FILE");
    }
  });
});

describe("single-pass standalone Form 8949 PDF assembly", () => {
  it("saves once and loads the Form 8949 template once for ready and draft multi-sheet returns", async () => {
    const templates = await makeSyntheticTemplates();
    const readyInput = makeMultiSheetReturn({ lotCount: 50 });
    const readyResult = calculateReturn(readyInput);
    const draftInput = makeMultiSheetReturn({ lotCount: 30, draft: true });
    const draftResult = calculateReturn(draftInput);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let readyBytes: Uint8Array;
    let draftBytes: Uint8Array;
    try {
      readyBytes = await generateForm8949Pdf(readyInput, readyResult, templates.f8949!);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      loadSpy.mockClear();
      saveSpy.mockClear();

      draftBytes = await generateForm8949Pdf(draftInput, draftResult, templates.f8949!);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const readyDoc = await PDFDocument.load(readyBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(readyDoc.getPageCount()).toBe(6);
    const readyForm = readyDoc.getForm();
    expect(readyForm.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(readyForm.getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(readyForm.getTextField(`f8949_3.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(readyDoc.getPage(0).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    expect(textOnPage(readyDoc, 0)).not.toContain("DRAFT - NOT READY TO FILE");

    const draftDoc = await PDFDocument.load(draftBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(draftDoc.getPageCount()).toBe(5);
    const draftForm = draftDoc.getForm();
    expect(draftForm.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(draftForm.getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    for (let i = 0; i < draftDoc.getPageCount(); i++) {
      expect(textOnPage(draftDoc, i)).toContain("DRAFT - NOT READY TO FILE");
      expect(draftDoc.getPage(i).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
      expect(draftDoc.getPage(i).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    }
  });

  it("preserves unprefixed fields and exact page counts for 0-sheet, 1-sheet 1-page, and 1-sheet 2-page returns", async () => {
    const templates = await makeSyntheticTemplates();
    const zeroInput = makeMultiSheetReturn({ lotCount: 0 });
    const onePageInput = makeMultiSheetReturn({ lotCount: 1 });
    const twoPageInput = makeMultiSheetReturn({ lotCount: 2 });

    const loadSpy = vi.spyOn(PDFDocument, "load");
    const saveSpy = vi.spyOn(PDFDocument.prototype, "save");
    let zeroBytes: Uint8Array;
    let onePageBytes: Uint8Array;
    let twoPageBytes: Uint8Array;
    try {
      zeroBytes = await generateForm8949Pdf(zeroInput, calculateReturn(zeroInput), templates.f8949!);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      loadSpy.mockClear();
      saveSpy.mockClear();

      onePageBytes = await generateForm8949Pdf(onePageInput, calculateReturn(onePageInput), templates.f8949!);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      loadSpy.mockClear();
      saveSpy.mockClear();

      twoPageBytes = await generateForm8949Pdf(twoPageInput, calculateReturn(twoPageInput), templates.f8949!);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);
    } finally {
      loadSpy.mockRestore();
      saveSpy.mockRestore();
    }

    const zeroDoc = await PDFDocument.load(zeroBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(zeroDoc.getPageCount()).toBe(2);
    expect(zeroDoc.getForm().getTextField(FORM_8949_TOTAL_FIELDS.part1Proceeds).getText() ?? "").toBe("");

    const onePageDoc = await PDFDocument.load(onePageBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(onePageDoc.getPageCount()).toBe(1);
    expect(textOnPage(onePageDoc, 0)).toContain("SYNTH-F8949-PART1");
    expect(onePageDoc.getForm().getTextField(FORM_8949_TOTAL_FIELDS.part1Proceeds).getText()).not.toBe("");

    const twoPageDoc = await PDFDocument.load(twoPageBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(twoPageDoc.getPageCount()).toBe(2);
    expect(textOnPage(twoPageDoc, 0)).toContain("SYNTH-F8949-PART1");
    expect(textOnPage(twoPageDoc, 1)).toContain("SYNTH-F8949-PART2");
    expect(twoPageDoc.getForm().getTextField(FORM_8949_TOTAL_FIELDS.part1Proceeds).getText()).not.toBe("");
    expect(twoPageDoc.getForm().getTextField(FORM_8949_TOTAL_FIELDS.part2Proceeds).getText()).not.toBe("");
  });

  it("enforces MAX_FORM_8949_PDF_SHEETS and avoids per-sheet reloads in fillOfficialIrsForms", async () => {
    const templates = await makeSyntheticTemplates();
    const overLimit = makeMultiSheetReturn({ lotCount: (MAX_FORM_8949_PDF_SHEETS + 1) * 28 });
    await expect(generateForm8949Pdf(overLimit, calculateReturn(overLimit), templates.f8949!)).rejects.toThrow(Form8949SheetLimitError);

    const input = makeMultiSheetReturn({ lotCount: 30 });
    const result = calculateReturn(input);
    const loadSpy = vi.spyOn(PDFDocument, "load");
    let filled: Awaited<ReturnType<typeof fillOfficialIrsForms>>;
    try {
      filled = await fillOfficialIrsForms(input, result, templates);
      expect(loadSpy).toHaveBeenCalledTimes(4);
    } finally {
      loadSpy.mockRestore();
    }

    const standalone = await PDFDocument.load(filled.forms.f8949!, { parseSpeed: ParseSpeeds.Fastest });
    const merged = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(standalone.getPageCount()).toBe(4);
    expect(standalone.getForm().getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(standalone.getForm().getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(merged.getForm().getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
    expect(merged.getForm().getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).not.toBe("");
  });
});
