import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { acroFormYearPipeline } from "../../src/export/acroform-year-registry.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS } from "../../src/export/federal/f1040-fields-2026.js";
import { SCHEDULE_B_FIELDS } from "../../src/export/federal/f1040sb-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { UNYIELDING_PDF_SAVE } from "../../src/export/pdf/pdf-merge.js";
import { stampDeterministicPdfMetadata } from "../../src/export/pdf/pdf-metadata.js";
import { appendStateWorksheetPages, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { TAX_DISCLAIMER } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { buildWorkpaperBundle } from "../../src/export/workpaper/workpaper-bundle.js";
import { verifyWorkpaperBundle } from "../../src/export/workpaper/workpaper-verify.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { secondOpinion } from "../../src/tax/index.js";

const wageReturn = (taxYear: 2024 | 2025 | 2026, wagesCents: number, withheldCents: number): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "single",
  state: "NC",
  roundingMode: "cents",
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
});
const taxYears = fc.constantFrom<(2024 | 2025 | 2026)[]>(2024, 2025, 2026);

afterEach(() => {
  vi.useRealTimers();
});

describe("exports do not depend on the wall clock", () => {
  it("rebuilds byte-identical, verifiable workpapers on any later UTC day", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fc.assert(
      fc.property(
        taxYears,
        fc.integer({ min: 1_000_000, max: 20_000_000 }),
        fc.integer({ min: 1, max: 900 }),
        fc.constantFrom<("full" | "redacted")[]>("full", "redacted"),
        (taxYear, wagesCents, laterDays, mode) => {
          const input = wageReturn(taxYear, wagesCents, 100_000);
          vi.setSystemTime(new Date("2026-04-14T23:59:59.000Z"));
          const first = buildWorkpaperBundle(input, { mode });
          vi.setSystemTime(Date.parse("2026-04-15T00:00:00.000Z") + (laterDays - 1) * 86_400_000);
          const second = buildWorkpaperBundle(input, { mode });
          if (!first.ok || !second.ok) throw new Error("bundle did not build");
          expect(first.manifest.entries.map((entry) => entry.path)).toContain("export.txf");
          expect(verifyWorkpaperBundle(first.zip)).toMatchObject({ ok: true });
          expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);
        },
      ),
      { numRuns: 12 },
    );
  });

  it("dates the TXF header at the close of the exported tax year", () => {
    for (const taxYear of [2024, 2025, 2026] as const) {
      const txf = exportTxf(TaxReturnInputSchema.parse(wageReturn(taxYear, 5_000_000, 0)));
      expect(txf.split("\r\n")[2]).toBe(`D12/31/${taxYear}`);
    }
  });
});

describe("federal mailing guidance follows the balance due", () => {
  it("names the payment address only when the return owes", () => {
    fc.assert(
      fc.property(taxYears, fc.integer({ min: 4_000_000, max: 20_000_000 }), fc.boolean(), (taxYear, wagesCents, owes) => {
        const input = wageReturn(taxYear, wagesCents, owes ? 0 : wagesCents);
        const plan = buildFilingPlan(input, calculateReturn(input));
        const mailing = plan.paperPacket.irsMailingAddress;
        expect(mailing.owesTax).toBe(owes);
        expect(plan.expectedTotals.federal.refundOrOwedCents < 0).toBe(owes);
        expect(mailing.note.includes("has a balance due")).toBe(owes);
        expect(mailing.note.includes("mailWithPaymentEnclosed")).toBe(owes);
        expect(mailing.note.includes("has no balance due")).toBe(!owes);
        expect(mailing.note.includes(`against the ${taxYear} Form 1040 instructions`)).toBe(taxYear !== 2025);
      }),
      { numRuns: 25 },
    );
  });
});

async function titledForm1040(title: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  for (const name of new Set(Object.values(FORM_1040_FIELDS).filter((value) => typeof value === "string"))) {
    if (name.includes(".c")) continue;
    const field = form.createTextField(`f1040.${name}`);
    field.setText("100");
    field.addToPage(page, { x: 10, y: 10, width: 40, height: 10 });
  }
  if (title) doc.setTitle(title);
  return doc.save();
}

describe("filed packet tax year", () => {
  it("uses the declared year, ignores revision dates, and rejects years it does not support", async () => {
    const accepted: [string, number][] = [
      ["2024 Form 1040", 2024],
      ["2025_Form_1040", 2025],
      ["Form 1040 (Rev. December 2023)", 2025],
      ["Form 1040 (Rev. 12-2021) for 2024", 2024],
      ["Form 1040 (Rev. January 1999)", 2025],
      ["N-15 Rev. 2024 Income Tax Return", 2024],
      ["", 2025],
    ];
    for (const [title, taxYear] of accepted) {
      expect(await acroformToFiledPacket(await titledForm1040(title)), title).toMatchObject({ ok: true, packet: { taxYear } });
    }
    for (const title of ["1999 Form 1040", "2019 Form 1040", "Form 1040 for 2031", "Form_1040_2099"]) {
      const bytes = await titledForm1040(title);
      expect(await acroformToFiledPacket(bytes), title).toEqual({ ok: false, error: "no_recognized_fields" });
      expect(await acroformToFiledPacket(bytes, { taxYear: 2025 }), title).toMatchObject({ ok: true, packet: { taxYear: 2025 } });
    }
  }, 60_000);
});

async function readPdfText(bytes: Uint8Array): Promise<string> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    return items.map((item) => ("str" in item ? item.str : "")).join(" ");
  } finally {
    await task.destroy();
  }
}

describe("generated state worksheets", () => {
  it("prints the tax disclaimer", async () => {
    const input = wageReturn(2025, 8_000_000, 900_000);
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result)[0];
    if (!plan) throw new Error("Expected NC state plan");
    const doc = await PDFDocument.create();
    await appendStateWorksheetPages(doc, result, plan, undefined, input);
    const text = (await readPdfText(await doc.save())).replace(/\s+/g, " ");
    expect(text).toContain(TAX_DISCLAIMER);
  });
});

async function syntheticFederalTemplate(fieldNames: readonly string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  for (const name of new Set(fieldNames)) {
    if (name.includes(".c")) {
      form.createCheckBox(name).addToPage(page, { x: 10, y: 10, width: 12, height: 12 });
    } else {
      form.createTextField(name).addToPage(page, { x: 10, y: 10, width: 40, height: 10 });
    }
  }
  return doc.save();
}

async function exportPacketForYear(taxYear: 2025 | 2026, wagesCents: number) {
  const input = TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [
      { id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: Math.round(wagesCents / 8) },
    ],
    form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 210_000 }],
  });
  const result = calculateReturn(input);
  const sources = acroFormYearPipeline(taxYear).federalFormSources;
  const f1040Source = sources.find((entry) => entry.key === "f1040");
  const f1040sbSource = sources.find((entry) => entry.key === "f1040sb");
  if (!f1040Source || !f1040sbSource) throw new Error(`missing sources for ${taxYear}`);
  const filled = await fillOfficialIrsForms(input, result, {
    f1040: await syntheticFederalTemplate(f1040Source.signature),
    f1040sb: await syntheticFederalTemplate(f1040sbSource.signature),
  });
  return { input, result, filled };
}

async function stripPdfTitle(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  doc.setTitle("");
  return doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
}

describe("multi-year PDF metadata stamping and untitled layout probing", { timeout: 120_000 }, () => {
  it("stamps deterministic tax-year titles on exported 2025 and 2026 packets while preserving existing template titles", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const taxYear of [2025, 2026] as const) {
      vi.setSystemTime(new Date("2026-04-14T23:59:59.000Z"));
      const first = await exportPacketForYear(taxYear, 9_500_000);
      vi.setSystemTime(new Date("2027-02-01T12:00:00.000Z"));
      const second = await exportPacketForYear(taxYear, 9_500_000);
      expect(Buffer.from(second.filled.pdf).equals(Buffer.from(first.filled.pdf))).toBe(true);
      const loaded = await PDFDocument.load(first.filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
      expect(loaded.getTitle()).toContain(String(taxYear));
    }

    const titled = await PDFDocument.create();
    titled.setTitle("IT-40");
    stampDeterministicPdfMetadata(titled, 2026);
    expect(titled.getTitle()).toBe("IT-40");
  });

  it("reads exported 2025 and 2026 packets and their untitled copies with zero options", async () => {
    for (const taxYear of [2025, 2026] as const) {
      const { input, result, filled } = await exportPacketForYear(taxYear, 8_400_000);
      const direct = await acroformToFiledPacket(filled.pdf);
      expect(direct.ok, `${taxYear} direct`).toBe(true);
      if (!direct.ok) continue;
      expect(direct.packet.taxYear).toBe(taxYear);
      expect(direct.packet.lines.some((line) => line.form === "Form 1040" && line.line === "1z")).toBe(true);
      expect(secondOpinion(input, result, direct.packet, calculateReturn)).toMatchObject({ differences: 0, unresolved: 0 });

      const untitled = await acroformToFiledPacket(await stripPdfTitle(filled.pdf));
      expect(untitled.ok, `${taxYear} untitled`).toBe(true);
      if (!untitled.ok) continue;
      expect(untitled.packet.taxYear).toBe(taxYear);
      expect(untitled.packet.lines).toEqual(direct.packet.lines);

      const lone1040 = filled.forms.f1040;
      if (!lone1040) throw new Error(`missing standalone f1040 for ${taxYear}`);
      const untitledStandalone = await acroformToFiledPacket(await stripPdfTitle(lone1040));
      expect(untitledStandalone.ok, `${taxYear} standalone untitled`).toBe(true);
      if (!untitledStandalone.ok) continue;
      expect(untitledStandalone.packet.taxYear).toBe(taxYear);
    }
  });

  it("reads untitled standalone 2025 Schedule B with the shared layout", async () => {
    const { filled } = await exportPacketForYear(2025, 8_400_000);
    const schedule = filled.forms.f1040sb;
    if (!schedule) throw new Error("missing standalone Schedule B");
    const extracted = await acroformToFiledPacket(await stripPdfTitle(schedule));
    expect(extracted).toMatchObject({
      ok: true,
      packet: {
        taxYear: 2025,
        lines: expect.arrayContaining([expect.objectContaining({ form: "Schedule B", line: "4", amountCents: 210_000 })]),
      },
    });
  });

  it("fails closed on untitled PDFs with ambiguous multi-year layouts", async () => {
    const dual = await PDFDocument.create();
    const page = dual.addPage([612, 792]);
    const form = dual.getForm();
    const bothNames = new Set([...Object.values(FORM_1040_FIELDS), ...Object.values(FORM_1040_2026_FIELDS)]);
    for (const name of bothNames) {
      if (name.includes(".c")) continue;
      const field = form.createTextField(`f1040.${name}`);
      field.setText("100");
      field.addToPage(page, { x: 10, y: 10, width: 40, height: 10 });
    }
    expect(await acroformToFiledPacket(await dual.save())).toEqual({ ok: false, error: "no_recognized_fields" });

    const standalone = await PDFDocument.load(await syntheticFederalTemplate([...bothNames]));
    standalone.getForm().getTextField(FORM_1040_FIELDS.line1zTotalWages).setText("100");
    expect(await acroformToFiledPacket(await standalone.save())).toEqual({ ok: false, error: "no_recognized_fields" });

    const sharedScheduleB = await PDFDocument.create();
    const sbPage = sharedScheduleB.addPage([612, 792]);
    const sbForm = sharedScheduleB.getForm();
    for (const name of new Set(Object.values(SCHEDULE_B_FIELDS))) {
      if (name.includes(".c")) continue;
      const field = sbForm.createTextField(`f1040sb.${name}`);
      field.setText("250");
      field.addToPage(sbPage, { x: 10, y: 10, width: 40, height: 10 });
    }
    expect(await acroformToFiledPacket(await sharedScheduleB.save())).toEqual({ ok: false, error: "no_recognized_fields" });
  });

  it("surfaces a tax-year mismatch warning when comparing a 2025 PDF against a 2026 workspace", async () => {
    const packet2025 = await exportPacketForYear(2025, 7_500_000);
    const workspace2026 = await exportPacketForYear(2026, 7_500_000);
    const extracted = await acroformToFiledPacket(packet2025.filled.pdf);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.packet.taxYear).toBe(2025);
    const report = secondOpinion(workspace2026.input, workspace2026.result, extracted.packet, calculateReturn);
    expect(report.compared).toBe(0);
    expect(report.warnings.some((warning) => warning.includes("same tax year"))).toBe(true);
  });
});
