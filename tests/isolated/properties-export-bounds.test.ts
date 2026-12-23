import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  Form8949SheetLimitError,
  fillOfficialIrsForms,
  MAX_FORM_8949_PDF_SHEETS,
  MAX_PDF_PACKET_PAGES,
  MAX_SUPPORTING_FORM_PDF_COPIES,
  type OfficialIrsFormKey,
  PdfPacketLimitError,
} from "../../src/export/acroform-filler.js";
import { countForm8949Sheets, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { app, type Env } from "../../src/server/app.js";
import { MAX_CAPITAL_LOTS, MAX_TAX_FORM_RECORDS, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { MAX_TEXT_FIELD_LENGTH } from "../../src/tax/core/schemas-primitives.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const ARRAY_CASES: ReadonlyArray<{ name: keyof TaxReturnInputDraft; max: number; makeItem: (i: number) => Record<string, unknown> }> = [
  {
    name: "w2s",
    max: MAX_TAX_FORM_RECORDS,
    makeItem: (i) => ({ id: `w${i}`, owner: "primary", employer: "E", box1WagesCents: 100, box2FedWithheldCents: 0 }),
  },
  { name: "form1099Ints", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `i${i}`, payer: "B", box1InterestCents: 100 }) },
  { name: "form1099Divs", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `d${i}`, payer: "B", box1aOrdinaryDividendsCents: 100 }) },
  { name: "form1099Rs", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `r${i}`, payer: "P", box1GrossDistributionCents: 100 }) },
  { name: "ssa1099s", max: MAX_TAX_FORM_RECORDS, makeItem: () => ({ box5NetBenefitsCents: 100 }) },
  {
    name: "form1099Necs",
    max: MAX_TAX_FORM_RECORDS,
    makeItem: (i) => ({ id: `n${i}`, payer: "C", box1NonemployeeCompensationCents: 100 }),
  },
  { name: "form1099Miscs", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `m${i}`, payer: "C", box3OtherIncomeCents: 100 }) },
  { name: "form1099SAs", max: MAX_TAX_FORM_RECORDS, makeItem: () => ({ box1GrossDistributionCents: 100 }) },
  { name: "qbiTrades", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `q${i}`, name: "T", qbiCents: 100 }) },
  { name: "qbiAggregations", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `a${i}`, name: "A", tradeIds: ["q0", "q1"] }) },
  { name: "passiveActivities", max: MAX_TAX_FORM_RECORDS, makeItem: (i) => ({ id: `p${i}`, name: "P", currentIncomeOrLossCents: 100 }) },
  {
    name: "capitalLots",
    max: MAX_CAPITAL_LOTS,
    makeItem: (i) => ({
      id: `l${i}`,
      source: "1099-b",
      broker: "B",
      description: "S",
      term: "short",
      proceedsCents: 100,
      costBasisCents: 90,
    }),
  },
  {
    name: "capitalAcquisitions",
    max: MAX_CAPITAL_LOTS,
    makeItem: (i) => ({ id: `c${i}`, broker: "B", description: "AAPL", dateAcquired: "2025-01-15" }),
  },
];

async function blankTemplate(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.addPage();
  return doc.save();
}

describe("Export and schema record bounds properties", () => {
  it("accepts every bounded top-level record array at its cap and rejects cap + 1", async () => {
    let index = 0;
    await runAsyncProperty({
      name: "schema record array bounds",
      runs: ARRAY_CASES.length,
      baseSeed: 0x8949_0001,
      generate: (rng) => ({ spec: ARRAY_CASES[index++ % ARRAY_CASES.length]!, extra: rng.int(1, 5) }),
      check: async ({ spec, extra }) => {
        const atCap = { taxYear: 2025, [spec.name]: Array.from({ length: spec.max }, (_, i) => spec.makeItem(i)) };
        expect(TaxReturnInputSchema.safeParse(atCap).success).toBe(true);

        const overCap = { taxYear: 2025, [spec.name]: Array.from({ length: spec.max + extra }, (_, i) => spec.makeItem(i)) };
        expect(TaxReturnInputSchema.safeParse(overCap).success).toBe(false);

        const res = await app.request("/api/export/pdf?form=8949", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(overCap),
        });
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ error: "invalid_input" });
      },
    });
  });

  it("matches mapForm8949Sheets sheet count across mixed Part I/II boxes and enforces the PDF sheet ceiling", async () => {
    const f8949 = await blankTemplate();

    runProperty({
      name: "countForm8949Sheets matches mapForm8949Sheets",
      runs: 25,
      baseSeed: 0x8949_0002,
      generate: (rng) => {
        const count = rng.int(0, 700);
        const capitalLots = Array.from({ length: count }, (_, i) => ({
          id: `lot-${i}`,
          source: rng.bool(0.25) ? ("crypto" as const) : ("1099-b" as const),
          broker: "B",
          description: `LOT ${i}`,
          term: rng.bool(0.5) ? ("short" as const) : ("long" as const),
          covered: rng.bool(0.5),
          reportedOn1099B: rng.bool(0.8),
          proceedsCents: 10_000,
          costBasisCents: 9_000,
        }));
        return { taxYear: 2025 as const, capitalLots };
      },
      check: (input) => {
        const result = calculateReturn(input);
        const expected = mapForm8949Sheets(input, result).sheets.length;
        expect(countForm8949Sheets(input)).toBe(expected);
      },
    });

    await runAsyncProperty({
      name: "over-limit Form 8949 sheet counts fail closed",
      runs: 8,
      baseSeed: 0x8949_0003,
      generate: (rng) => {
        const shortCount = rng.int(551, 900);
        const longCount = rng.int(0, 400);
        const capitalLots = [
          ...Array.from({ length: shortCount }, (_, i) => ({
            id: `s-${i}`,
            source: "1099-b" as const,
            broker: "B",
            description: `S ${i}`,
            term: "short" as const,
            proceedsCents: 10_000,
            costBasisCents: 9_000,
          })),
          ...Array.from({ length: longCount }, (_, i) => ({
            id: `l-${i}`,
            source: "1099-b" as const,
            broker: "B",
            description: `L ${i}`,
            term: "long" as const,
            proceedsCents: 10_000,
            costBasisCents: 9_000,
          })),
        ];
        return { taxYear: 2025 as const, capitalLots };
      },
      check: async (input) => {
        const sheets = countForm8949Sheets(input);
        expect(sheets).toBeGreaterThan(MAX_FORM_8949_PDF_SHEETS);

        await expect(fillOfficialIrsForms(input, calculateReturn(input), { f8949 })).rejects.toThrow(Form8949SheetLimitError);

        const res = await app.request("/api/export/pdf?form=8949", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        expect(res.status).toBe(413);
        expect(await res.json()).toMatchObject({
          error: "too_many_form_8949_sheets",
          sheetCount: sheets,
          maxSheets: MAX_FORM_8949_PDF_SHEETS,
        });
      },
    });
  });

  it("enforces MAX_TEXT_FIELD_LENGTH on nonEmpty and optText fields with HTTP 400", async () => {
    const atLimit = "A".repeat(MAX_TEXT_FIELD_LENGTH);
    const overLimit = "A".repeat(MAX_TEXT_FIELD_LENGTH + 1);
    const paddedOverLimit = `${" ".repeat(MAX_TEXT_FIELD_LENGTH)}A`;

    const validInput: TaxReturnInputDraft = {
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: atLimit, box1WagesCents: 100_000, box2FedWithheldCents: 0 }],
      capitalLots: [
        {
          id: "l1",
          source: "1099-b",
          broker: atLimit,
          description: atLimit,
          symbol: atLimit,
          term: "short",
          proceedsCents: 10_000,
          costBasisCents: 9_000,
        },
      ],
      scheduleCBusinesses: [{ businessName: atLimit, businessAddress: atLimit, grossReceiptsCents: 50_000 }],
    };
    expect(TaxReturnInputSchema.safeParse(validInput).success).toBe(true);

    const oversizedCases: Array<Record<string, unknown>> = [
      { taxYear: 2025, w2s: [{ id: "w1", owner: "primary", employer: overLimit, box1WagesCents: 100_000, box2FedWithheldCents: 0 }] },
      {
        taxYear: 2025,
        capitalLots: [
          {
            id: "l1",
            source: "1099-b",
            broker: "B",
            description: "X".repeat(4000),
            term: "short",
            proceedsCents: 10_000,
            costBasisCents: 9_000,
          },
        ],
      },
      { taxYear: 2025, scheduleCBusinesses: [{ businessName: overLimit, grossReceiptsCents: 50_000 }] },
      { taxYear: 2025, scheduleCBusinesses: [{ businessName: paddedOverLimit, grossReceiptsCents: 50_000 }] },
    ];

    for (const payload of oversizedCases) {
      expect(TaxReturnInputSchema.safeParse(payload).success).toBe(false);
      const res = await app.request("/api/export/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_input" });
    }
  });

  it("enforces supporting-form copy budgets before filling and actual packet-page limits and maps to HTTP 413", async () => {
    const blank = await blankTemplate();
    const manyBusinesses = Array.from({ length: MAX_SUPPORTING_FORM_PDF_COPIES + 2 }, (_, i) => ({
      businessName: `Biz ${i}`,
      grossReceiptsCents: 200_000,
    }));
    const overCopyInput: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "none",
      roundingMode: "wholeDollar",
      fedEstimatedPaymentsCents: 100_000_00,
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      scheduleCBusinesses: manyBusinesses,
    };

    expect(TaxReturnInputSchema.safeParse(overCopyInput).success).toBe(true);
    const overCopyResult = calculateReturn(overCopyInput);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    try {
      await expect(
        fillOfficialIrsForms(overCopyInput, overCopyResult, {
          f1040: blank,
          f1040sb: blank,
          f1040sd: blank,
          f8949: blank,
          f1040sc: blank,
          f1040s1: blank,
          f1040s2: blank,
          f1040sse: blank,
          f8995: blank,
        }),
      ).rejects.toThrow(PdfPacketLimitError);
      expect(loadSpy).not.toHaveBeenCalled();
    } finally {
      loadSpy.mockRestore();
    }

    const env: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async (_key: OfficialIrsFormKey) => blank };
    const copyRes = await app.request(
      "/api/export/pdf",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(overCopyInput) },
      env,
    );
    expect(copyRes.status).toBe(413);
    expect(await copyRes.json()).toMatchObject({
      error: "pdf_packet_limit_exceeded",
      kind: "supporting_copies",
      limit: MAX_SUPPORTING_FORM_PDF_COPIES,
    });

    const pageBudgetInput: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      capitalLots: Array.from({ length: 50 * 11 }, (_, i) => ({
        id: `lot-${i}`,
        source: "1099-b",
        broker: "B",
        description: `S ${i}`,
        term: "short",
        proceedsCents: 10_000,
        costBasisCents: 9_000,
      })),
      scheduleCBusinesses: Array.from({ length: 25 }, (_, i) => ({ businessName: `Biz ${i}`, grossReceiptsCents: 200_000 })),
    };
    const packet = await fillOfficialIrsForms(pageBudgetInput, calculateReturn(pageBudgetInput), {
      f1040: blank,
      f8949: blank,
      f1040sc: blank,
    });
    expect((await PDFDocument.load(packet.pdf)).getPageCount()).toBe(102);

    const oversized = await PDFDocument.create();
    for (let i = 0; i <= MAX_PDF_PACKET_PAGES; i++) oversized.addPage();
    const oversizedBytes = await oversized.save();
    const simple: TaxReturnInputDraft = { taxYear: 2025, state: "none" };
    await expect(fillOfficialIrsForms(simple, calculateReturn(simple), { f1040: oversizedBytes })).rejects.toMatchObject({
      kind: "packet_pages",
      count: MAX_PDF_PACKET_PAGES + 1,
      limit: MAX_PDF_PACKET_PAGES,
    });
  });

  it("assembles multi-copy supporting forms without re-parsing savedBytes via PDFDocument.load", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    doc.getForm().createTextField("topmostSubform[0].Page1[0].f1_1[0]").addToPage(page, { x: 10, y: 10, width: 120, height: 16 });
    const templateWithField = await doc.save();

    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "none",
      scheduleCBusinesses: [
        { businessName: "Alpha Consulting", grossReceiptsCents: 100_000 },
        { businessName: "Beta Consulting", grossReceiptsCents: 200_000 },
      ],
    };
    const result = calculateReturn(input);

    const loadSpy = vi.spyOn(PDFDocument, "load");
    let filled: Awaited<ReturnType<typeof fillOfficialIrsForms>>;
    try {
      filled = await fillOfficialIrsForms(input, result, { f1040: templateWithField, f1040sc: templateWithField });
      expect(loadSpy).toHaveBeenCalledTimes(2);
    } finally {
      loadSpy.mockRestore();
    }

    const schedule = filled.forms.f1040sc;
    if (!schedule) throw new Error("Missing standalone Schedule C");
    const standalone = await PDFDocument.load(schedule);
    const merged = await PDFDocument.load(filled.pdf);
    expect(standalone.getPageCount()).toBe(2);
    expect(merged.getPageCount()).toBe(3);

    const mergedFieldNames = merged
      .getForm()
      .getFields()
      .map((field) => field.getName());
    expect(mergedFieldNames.some((name) => name.startsWith("f1040sc.f1040sc."))).toBe(false);
    expect(mergedFieldNames.some((name) => name.startsWith("f1040sc."))).toBe(true);
  });
});
