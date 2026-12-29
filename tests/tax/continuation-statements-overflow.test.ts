import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { scheduleBContinuation } from "../../src/export/federal/f1040sb-fields.js";
import { FORM_6781_LINE1_ROWS } from "../../src/export/federal/f6781-fields.js";
import {
  appendContinuationPages,
  assembleOfficialIrsDocument,
  ExportReconciliationError,
  FORM_4562_FIELDS,
  FORM_4562_PART_VI_ROWS,
  fillOfficialIrsForms,
  generateAmendmentPacket,
  generateValidatedFilingPacket,
  MAX_PDF_PACKET_PAGES,
  mapForm4562Fields,
  mapForm6781Fields,
  mapScheduleBFields,
  mapScheduleCFields,
  type OfficialIrsTemplates,
  PdfPacketLimitError,
  parseAmountCents,
  reconcileOfficialPdfFields,
  renderContinuationStatements,
  SCHEDULE_B_PART1_MAX_ROWS,
  SCHEDULE_B_PART2_MAX_ROWS,
  scheduleBDividendRowFields,
  scheduleBInterestRowFields,
} from "../../src/export/index.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const FORM_DIR = resolve("assets/forms/2025");
const REQUIRED_TEMPLATES = [
  "f1040",
  "f1040s1",
  "f1040s2",
  "f1040s3",
  "f1040sb",
  "f1040sc",
  "f1040sd",
  "f1040sse",
  "f4562",
  "f6781",
  "f8949",
  "f8995",
] as const;
const HAS_TEMPLATES = REQUIRED_TEMPLATES.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`)));
const HAS_1040X = HAS_TEMPLATES && existsSync(resolve(FORM_DIR, "f1040x.pdf"));

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function loadRequiredTemplates(): OfficialIrsTemplates {
  const templates: OfficialIrsTemplates = {};
  for (const key of REQUIRED_TEMPLATES) templates[key] = loadTemplate(key);
  return templates;
}

function makeExpenses(prefix: string, count: number, baseCents: number) {
  return Array.from({ length: count }, (_, idx) => ({ description: `${prefix} expense ${idx + 1}`, amountCents: baseCents + idx * 137 }));
}

function makeOverflowDraft(roundingMode: RoundingMode): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 90_000_00, box2FedWithheldCents: 18_000_00 }],
    form1099Ints: Array.from({ length: 17 }, (_, idx) => ({
      id: `int-${idx + 1}`,
      payer: `Interest Bank ${idx + 1}`,
      box1InterestCents: 10_040 + (idx % 3) * 15,
    })),
    form1099Divs: Array.from({ length: 18 }, (_, idx) => ({
      id: `div-${idx + 1}`,
      payer: `Dividend Fund ${idx + 1}`,
      box1aOrdinaryDividendsCents: 20_060 + (idx % 4) * 11,
    })),
    scheduleCBusinesses: [
      {
        owner: "primary",
        businessName: "Alpha Labs LLC",
        principalBusiness: "Software Development",
        grossReceiptsCents: 60_000_00,
        otherExpenses: makeExpenses("Alpha", 11, 12_533),
        startupCosts: {
          description: "Alpha Launch Costs",
          totalCostCents: 14_000_00,
          placedInServiceDate: "2025-02-01",
          priorAmortizationCents: 0,
        },
      },
      {
        owner: "primary",
        businessName: "Beta Studio LLC",
        principalBusiness: "Design Services",
        grossReceiptsCents: 45_000_00,
        otherExpenses: makeExpenses("Beta", 10, 9_541),
        startupCosts: {
          description: "Beta Launch Costs",
          totalCostCents: 17_000_00,
          placedInServiceDate: "2025-04-01",
          priorAmortizationCents: 0,
        },
      },
      {
        owner: "primary",
        businessName: "Gamma Ventures LLC",
        principalBusiness: "Consulting",
        grossReceiptsCents: 35_000_00,
        otherExpenses: makeExpenses("Gamma", 3, 5_000),
        startupCosts: {
          description: "Gamma Launch Costs",
          totalCostCents: 21_000_00,
          placedInServiceDate: "2025-06-01",
          priorAmortizationCents: 0,
        },
      },
      {
        owner: "primary",
        businessName: "Delta Prior LLC",
        principalBusiness: "Advisory",
        grossReceiptsCents: 25_000_00,
        otherExpenses: [],
        startupCosts: {
          description: "Delta Prior Launch",
          totalCostCents: 15_000_00,
          placedInServiceDate: "2024-01-01",
          priorAmortizationCents: 66_700,
        },
      },
    ],
    form6781: {
      contracts: [
        { description: "ES Mini Futures Q1", lossCents: 120_000, gainCents: 0 },
        { description: "NQ Mini Futures Q2", lossCents: 0, gainCents: 340_000 },
        { description: "CL Crude Futures Q3", lossCents: 85_540, gainCents: 0 },
        { description: "GC Gold Futures Q4", lossCents: 0, gainCents: 215_540 },
        { description: "ZN Treasury Futures", lossCents: 40_040, gainCents: 110_040 },
      ],
    },
  };
}

describe("Continuation statements and overflow reconciliation", () => {
  it.each<RoundingMode>(["wholeDollar", "cents"])(
    "reconciles Form 4562 Part VI, Schedule C Part V, Form 6781 Part I, and Schedule B overflow in %s mode",
    (mode) => {
      const input = TaxReturnInputSchema.parse(makeOverflowDraft(mode));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);

      const f4562 = mapForm4562Fields(input, result);
      expect(f4562.text[FORM_4562_PART_VI_ROWS[0].description]).toBe("Alpha Launch Costs");
      expect(f4562.text[FORM_4562_PART_VI_ROWS[1].description]).toContain("see attached statement");
      expect(f4562.continuations).toHaveLength(1);
      expect(f4562.continuations?.[0]?.rows).toHaveLength(2);
      const r1 = parseAmountCents(f4562.text[FORM_4562_PART_VI_ROWS[0].amortizationForYear]) ?? 0n;
      const r2 = parseAmountCents(f4562.text[FORM_4562_PART_VI_ROWS[1].amortizationForYear]) ?? 0n;
      const l43 = parseAmountCents(f4562.text[FORM_4562_FIELDS.line43PriorAmortization]) ?? 0n;
      const l44 = parseAmountCents(f4562.text[FORM_4562_FIELDS.line44TotalAmortization]) ?? 0n;
      expect(r1 + r2 + l43).toBe(l44);

      const sc = mapScheduleCFields(input, result);
      expect(sc.continuations).toHaveLength(1);
      expect(sc.continuations?.[0]?.rows.length).toBeGreaterThanOrEqual(4);
      expect(sc.extraCopies).toHaveLength(3);
      expect(sc.extraCopies?.[0]?.values.continuations).toHaveLength(1);
      expect(sc.extraCopies?.[0]?.values.continuations?.[0]?.rows.length).toBeGreaterThanOrEqual(3);
      expect(sc.extraCopies?.[1]?.values.continuations).toBeUndefined();

      const f6781 = mapForm6781Fields(input, result);
      expect(f6781.text[FORM_6781_LINE1_ROWS[2].description]).toContain("see attached statement");
      expect(f6781.continuations).toHaveLength(1);
      expect(f6781.continuations?.[0]?.rows).toHaveLength(3);

      const sb = mapScheduleBFields(input, result);
      expect(sb.text[scheduleBInterestRowFields(SCHEDULE_B_PART1_MAX_ROWS - 1).payer]).toContain("see attached statement");
      expect(sb.text[scheduleBDividendRowFields(SCHEDULE_B_PART2_MAX_ROWS - 1).payer]).toContain("see attached statement");
      expect(sb.continuations).toHaveLength(2);
      expect(sb.continuations?.[0]?.rows).toHaveLength(4);
      expect(sb.continuations?.[1]?.rows).toHaveLength(4);

      const sbCont = scheduleBContinuation(input, {
        grossInterestCents: result.federal.taxableInterestCents,
        ordinaryDividendsCents: result.federal.ordinaryDividendsCents,
      });
      const intContSum = sbCont.interest.reduce((acc, [, c]) => acc + BigInt(c), 0n);
      const divContSum = sbCont.dividends.reduce((acc, [, c]) => acc + BigInt(c), 0n);
      expect(intContSum).toBe(parseAmountCents(sb.text[scheduleBInterestRowFields(SCHEDULE_B_PART1_MAX_ROWS - 1).amount]));
      expect(divContSum).toBe(parseAmountCents(sb.text[scheduleBDividendRowFields(SCHEDULE_B_PART2_MAX_ROWS - 1).amount]));

      expect(() =>
        reconcileOfficialPdfFields(input, result, {
          scheduleB: sb,
          supportingForms: { f4562, f1040sc: [sc, ...(sc.extraCopies ?? []).map((copy) => copy.values)], f6781 },
        }),
      ).not.toThrow();
    },
  );

  it.each(["wholeDollar", "cents"] as const)(
    "allocates Schedule B >14-payer overflow against gross interest when Form 8815 exclusion applies (%s)",
    (roundingMode) => {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
        form1099Ints: Array.from({ length: 16 }, (_, idx) => ({
          id: `int-${idx}`,
          payer: `Bond Bank ${idx + 1}`,
          box1InterestCents: 10_049 + idx * 100,
          box3UsTreasuryInterestCents: idx === 0 ? 150_000 : 0,
        })),
        form8815: {
          totalProceedsCents: 400_000,
          interestRedeemedCents: 150_000,
          qualifiedHigherEducationExpensesCents: 400_000,
          ownerAge24BeforeIssue: true,
        },
      });
      const result = calculateReturn(input);
      const applied = result.federal.form8815?.appliedExclusionCents ?? 0;
      expect(applied).toBeGreaterThan(0);
      const grossInterestCents = result.federal.taxableInterestCents + applied;

      const sb = mapScheduleBFields(input, result);
      expect(sb.continuations).toHaveLength(1);
      expect(sb.continuations?.[0]?.rows).toHaveLength(3);
      const sbCont = scheduleBContinuation(input, { grossInterestCents, ordinaryDividendsCents: result.federal.ordinaryDividendsCents });
      const intContSum = sbCont.interest.reduce((acc, [, c]) => acc + BigInt(c), 0n);
      const row14Cents = parseAmountCents(sb.text[scheduleBInterestRowFields(SCHEDULE_B_PART1_MAX_ROWS - 1).amount]);
      expect(intContSum).toBe(row14Cents);
      expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
    },
  );

  it("throws ExportReconciliationError when Form 4562 Part VI rows + line 43 fail to match line 44", () => {
    const input = TaxReturnInputSchema.parse(makeOverflowDraft("wholeDollar"));
    const result = calculateReturn(input);
    const f4562 = mapForm4562Fields(input, result);
    const mutated = { ...f4562, text: { ...f4562.text, [FORM_4562_PART_VI_ROWS[1].amortizationForYear]: "1" } };
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f4562: mutated } })).toThrow(ExportReconciliationError);
  });

  it("throws ExportReconciliationError when any continuation statement sum diverges from its parent summary row", () => {
    const input = TaxReturnInputSchema.parse(makeOverflowDraft("cents"));
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    const badSb = {
      ...sb,
      continuations: sb.continuations?.map((stmt, idx) =>
        idx === 0 ? { ...stmt, rows: stmt.rows.map((r, rIdx) => (rIdx === 0 ? [r[0] ?? "", "999,999.00"] : r)) } : stmt,
      ),
    };
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: badSb })).toThrow(ExportReconciliationError);

    const f6781 = mapForm6781Fields(input, result);
    const bad6781 = {
      ...f6781,
      continuations: f6781.continuations?.map((stmt) => ({
        ...stmt,
        rows: stmt.rows.map((r, rIdx) => (rIdx === 0 ? [r[0] ?? "", "1.00", r[2] ?? ""] : r)),
      })),
    };
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f6781: bad6781 } })).toThrow(ExportReconciliationError);

    const sc = mapScheduleCFields(input, result);
    const badScCopy = {
      ...sc,
      continuations: sc.continuations?.map((stmt) => ({
        ...stmt,
        rows: stmt.rows.map((r, rIdx) => (rIdx === 0 ? [r[0] ?? "", "1.00"] : r)),
      })),
    };
    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        supportingForms: { f1040sc: [badScCopy, ...(sc.extraCopies ?? []).map((copy) => copy.values)] },
      }),
    ).toThrow(ExportReconciliationError);
  });

  it("renders US Letter continuation statement pages with pagination and without fabricated PII", async () => {
    const input = TaxReturnInputSchema.parse(makeOverflowDraft("wholeDollar"));
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    const doc = await renderContinuationStatements(sb.continuations ?? []);
    expect(doc.getPageCount()).toBe(2);
    for (const page of doc.getPages()) {
      const box = page.getMediaBox();
      expect(box.width).toBe(612);
      expect(box.height).toBe(792);
    }
  });

  it.skipIf(!HAS_TEMPLATES)(
    "attaches continuation PDF pages immediately after each overflowing form in strict primary packets",
    async () => {
      const input = TaxReturnInputSchema.parse(makeOverflowDraft("wholeDollar"));
      const result = calculateReturn(input);
      const templates = loadRequiredTemplates();

      const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
      const templatePageCount = async (bytes: Uint8Array | undefined) => {
        if (!bytes) throw new Error("Expected PDF bytes to be present");
        return (await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest })).getPageCount();
      };

      expect(await templatePageCount(filled.forms.f4562)).toBe((await templatePageCount(templates.f4562)) + 1);
      expect(await templatePageCount(filled.forms.f6781)).toBe((await templatePageCount(templates.f6781)) + 1);
      expect(await templatePageCount(filled.forms.f1040sb)).toBe((await templatePageCount(templates.f1040sb)) + 2);
      expect(await templatePageCount(filled.forms.f1040sc)).toBe((await templatePageCount(templates.f1040sc)) * 4 + 2);

      const packet = await generateValidatedFilingPacket(result, {
        input,
        officialTemplates: templates,
        strict: true,
        includeTransferSheet: false,
      });
      expect(packet.diagnostics.filter((d) => d.code === "numeric_truncation" || d.code === "missing_field")).toEqual([]);
      const mergedPdf = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
      expect(mergedPdf.getPageCount()).toBeGreaterThanOrEqual(await templatePageCount(filled.pdf));
    },
    30000,
  );

  it.skipIf(!HAS_1040X)(
    "automatically includes Schedule B continuation pages in Form 1040-X amendment packets",
    async () => {
      const load = async (key: string) => {
        const path = resolve(FORM_DIR, `${key}.pdf`);
        return existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined;
      };
      const base = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 8_000_00 }],
        form1099Ints: Array.from({ length: 16 }, (_, idx) => ({
          id: `int-${idx}`,
          payer: idx === 15 ? "Old Bank" : `Bank ${idx + 1}`,
          box1InterestCents: 15_000,
        })),
      });
      const corrected = AuditInputSchema.parse({
        ...base,
        form1099Ints: base.form1099Ints.map((row, idx) => (idx === 15 ? { ...row, payer: "Renamed Bank" } : row)),
      });
      const packet = await generateAmendmentPacket(
        corrected,
        { original: base, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
        load,
      );
      expect(packet.forms).toContain("f1040sb");
      const pdf = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
      expect(pdf.getPageCount()).toBe(7);
      const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = getDocument({ data: new Uint8Array(packet.pdf), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
      try {
        const parsed = await task.promise;
        const contPage = await parsed.getPage(6);
        const content = await contPage.getTextContent();
        const text = content.items.map((item) => ("str" in item ? item.str : "")).join(" ");
        expect(text).toContain("Schedule B (Form 1040)");
        expect(text).toContain("Renamed Bank");
      } finally {
        await task.destroy();
      }
    },
    30000,
  );

  it.skipIf(!HAS_TEMPLATES)(
    "enforces MAX_PDF_PACKET_PAGES when continuation statement pages exceed the 150-page limit",
    async () => {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 50_000_00, box2FedWithheldCents: 5_000_00 }],
        form1099Ints: Array.from({ length: 18 }, (_, idx) => ({
          id: `int-${idx}`,
          payer: `Overflow Bank ${idx + 1}`,
          box1InterestCents: 10_000,
        })),
      });
      const result = calculateReturn(input);
      const templates: OfficialIrsTemplates = { f1040: loadTemplate("f1040"), f1040sb: loadTemplate("f1040sb") };
      const target = await PDFDocument.create();
      for (let i = 0; i < MAX_PDF_PACKET_PAGES - 3; i++) target.addPage([612, 792]);
      await expect(assembleOfficialIrsDocument(input, result, templates, { target, strict: true, includeForms: false })).rejects.toSatisfy(
        (err: unknown) => err instanceof PdfPacketLimitError && err.kind === "packet_pages" && err.limit === MAX_PDF_PACKET_PAGES,
      );
      const targetWithForms = await PDFDocument.create();
      for (let i = 0; i < MAX_PDF_PACKET_PAGES - 3; i++) targetWithForms.addPage([612, 792]);
      await expect(
        assembleOfficialIrsDocument(input, result, templates, { target: targetWithForms, strict: true, includeForms: true }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof PdfPacketLimitError && err.kind === "packet_pages" && err.limit === MAX_PDF_PACKET_PAGES,
      );
    },
    30000,
  );

  it("enforces maxPages and existingPages early in renderContinuationStatements and appendContinuationPages", async () => {
    const input = TaxReturnInputSchema.parse(makeOverflowDraft("wholeDollar"));
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    const statements = sb.continuations ?? [];
    expect(statements).toHaveLength(2);

    const emptyDoc = await renderContinuationStatements([], { existingPages: MAX_PDF_PACKET_PAGES, maxPages: MAX_PDF_PACKET_PAGES });
    expect(emptyDoc.getPageCount()).toBe(0);

    await expect(
      renderContinuationStatements(statements, { existingPages: MAX_PDF_PACKET_PAGES, maxPages: MAX_PDF_PACKET_PAGES }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PdfPacketLimitError &&
        err.kind === "packet_pages" &&
        err.count === MAX_PDF_PACKET_PAGES + 1 &&
        err.limit === MAX_PDF_PACKET_PAGES,
    );

    await expect(renderContinuationStatements(statements, { maxPages: 0 })).rejects.toSatisfy(
      (err: unknown) => err instanceof PdfPacketLimitError && err.kind === "packet_pages" && err.count === 1 && err.limit === 0,
    );

    await expect(renderContinuationStatements(statements, { existingPages: 1, maxPages: 2 })).rejects.toSatisfy(
      (err: unknown) => err instanceof PdfPacketLimitError && err.kind === "packet_pages" && err.count === 3 && err.limit === 2,
    );

    const target = await PDFDocument.create();
    target.addPage([612, 792]);
    await expect(appendContinuationPages([target], statements, { existingPages: 1, maxPages: 2 })).rejects.toSatisfy(
      (err: unknown) => err instanceof PdfPacketLimitError && err.kind === "packet_pages" && err.count === 3 && err.limit === 2,
    );
    expect(target.getPageCount()).toBe(1);
  });

  it("normalizes newlines and caps cell lines for 500-character newline-delimited payer strings", async () => {
    const newlinePayer = "X\n".repeat(250);
    const crlfPayer = `${"Y\r\n".repeat(166)}YY`;
    expect(newlinePayer.length).toBe(500);
    expect(crlfPayer.length).toBe(500);

    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 100_000_00, box2FedWithheldCents: 20_000_00 }],
      form1099Ints: Array.from({ length: 200 }, (_, idx) => ({
        id: `int-${idx + 1}`,
        payer: idx % 2 === 0 ? newlinePayer : crlfPayer,
        box1InterestCents: 12_345,
      })),
      form1099Divs: Array.from({ length: 200 }, (_, idx) => ({
        id: `div-${idx + 1}`,
        payer: idx % 2 === 0 ? crlfPayer : newlinePayer,
        box1aOrdinaryDividendsCents: 23_456,
      })),
    });
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    expect(sb.continuations).toHaveLength(2);
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();

    const doc = await renderContinuationStatements(sb.continuations ?? []);
    expect(doc.getPageCount()).toBeGreaterThan(2);
    expect(doc.getPageCount()).toBeLessThan(40);

    const bytes = await doc.save();
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
    try {
      const parsed = await task.promise;
      const firstPage = await parsed.getPage(1);
      const content = await firstPage.getTextContent();
      const text = content.items.map((item) => ("str" in item ? item.str : "")).join(" ");
      expect(text).toContain("...");
      expect(text).toContain("123.45");
    } finally {
      await task.destroy();
    }
  }, 30000);

  it("throws PdfPacketLimitError early in assembleOfficialIrsDocument with includeForms: true when continuation pages exceed budget", async () => {
    const blankDoc = await PDFDocument.create();
    blankDoc.addPage([612, 792]);
    const blankTemplate = await blankDoc.save();

    const input = TaxReturnInputSchema.parse(makeOverflowDraft("wholeDollar"));
    const result = calculateReturn(input);
    const templates: OfficialIrsTemplates = { f1040: blankTemplate, f1040sb: blankTemplate, f1040sc: blankTemplate };

    const targetAtFormLimit = await PDFDocument.create();
    for (let i = 0; i < MAX_PDF_PACKET_PAGES - 2; i++) targetAtFormLimit.addPage([612, 792]);
    await expect(
      assembleOfficialIrsDocument(input, result, templates, { target: targetAtFormLimit, strict: false, includeForms: true }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PdfPacketLimitError &&
        err.kind === "packet_pages" &&
        err.count === MAX_PDF_PACKET_PAGES + 1 &&
        err.limit === MAX_PDF_PACKET_PAGES,
    );

    const targetAtSupportingLimit = await PDFDocument.create();
    for (let i = 0; i < MAX_PDF_PACKET_PAGES - 5; i++) targetAtSupportingLimit.addPage([612, 792]);
    await expect(
      assembleOfficialIrsDocument(input, result, templates, { target: targetAtSupportingLimit, strict: false, includeForms: true }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PdfPacketLimitError &&
        err.kind === "packet_pages" &&
        err.count === MAX_PDF_PACKET_PAGES + 1 &&
        err.limit === MAX_PDF_PACKET_PAGES,
    );
  });
});
