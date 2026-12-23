import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  FORM_4797_FIELDS,
  FORM_4797_PART2_LINE10_ROWS,
  FORM_6251_FIELDS,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8997_FIELDS,
  FORM_8997_PART1_ROWS,
  FORM_8997_PART2_ROWS,
  FORM_8997_PART3_ROWS,
  FORM_8997_PART4_ROWS,
  form8949RowFields,
  formatIrsDollarString,
  mapForm4797Fields,
  mapForm6251Fields,
  mapForm8949Sheets,
  mapForm8997Fields,
  mapSchedule1Fields,
  planSupportingForms,
  SCHEDULE_1_FIELDS,
  triggeredSupportingForms,
} from "../../src/export/index.js";
import { fillTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import { reconcileFormContinuations } from "../../src/export/reconcile/runtime-reconcile-continuations.js";
import { reconcileOverflowAndMultiCopyForms } from "../../src/export/reconcile/runtime-reconcile-overflow.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 180_000_00, box2FedWithheldCents: 30_000_00 }],
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

function locatePdf(filename: string): string | undefined {
  for (const candidate of [resolve("assets/forms/2025", filename), resolve(tmpdir(), "irs-inspect", filename)]) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

describe("PDF AcroForm export parity for investor and startup tax breaks", () => {
  it("prints Form 8949 codes R (IRC 1045) and Z (QOF) and triggers Form 8997 with Parts I-IV", () => {
    const { input, result } = parseAndCalc({
      capitalLots: [
        {
          id: "qsbs-1045",
          source: "1099-b",
          description: "Alpha Startup QSBS",
          broker: "Carta",
          dateAcquired: "2024-01-10",
          dateSold: "2025-04-15",
          proceedsCents: 120_000_00,
          costBasisCents: 40_000_00,
          term: "long",
          covered: true,
          isQsbs: true,
          qsbsAcquiredDate: "2024-01-10",
          section1045RolloverCostCents: 120_000_00,
          section1045ReplacementDate: "2025-05-20",
          section1045ReplacementIssuer: "Beta Startup",
        },
        {
          id: "qof-lot",
          source: "1099-b",
          description: "Public Index Fund",
          broker: "Vanguard",
          dateAcquired: "2021-01-01",
          dateSold: "2025-03-01",
          proceedsCents: 150_000_00,
          costBasisCents: 50_000_00,
          term: "long",
          covered: true,
          qofDeferredGainCents: 100_000_00,
          qofEin: "84-1234567",
          qofInvestmentDate: "2025-06-01",
        },
      ],
      opportunityZones: {
        beginningHoldings: [
          {
            qofEin: "84-7654321",
            dateAcquired: "2023-02-01",
            description: "Midwest QOF LP",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: 40_000_00,
          },
        ],
        currentYearDeferrals: [],
        inclusionEvents: [],
        endingHoldings: [],
      },
    });
    expect(result.invariants).toEqual([]);
    const { sheets } = mapForm8949Sheets(input, result);
    const allValues = sheets.flatMap((sheet) => [
      ...Object.values(sheet.part1?.fields.text ?? {}),
      ...Object.values(sheet.part2?.fields.text ?? {}),
    ]);
    expect(allValues.includes("R")).toBe(true);
    expect(allValues.includes("Z")).toBe(true);
    expect(allValues.includes("(80,000)")).toBe(true);
    expect(allValues.includes("(100,000)")).toBe(true);

    const printedRows: Array<{
      description: string;
      dateAcquired: string | undefined;
      dateSold: string | undefined;
      code: string | undefined;
      proceeds: string | undefined;
      basis: string | undefined;
      adjustment: string | undefined;
      gainLoss: string | undefined;
    }> = [];
    for (const sheet of sheets) {
      for (const [part, section] of [
        [1, sheet.part1],
        [2, sheet.part2],
      ] as const) {
        if (!section) continue;
        for (let index = 0; index < FORM_8949_ROWS_PER_PAGE; index++) {
          const fields = form8949RowFields(part, index);
          const description = section.fields.text[fields.description];
          if (description === undefined) continue;
          printedRows.push({
            description,
            dateAcquired: section.fields.text[fields.dateAcquired],
            dateSold: section.fields.text[fields.dateSold],
            code: section.fields.text[fields.code],
            proceeds: section.fields.text[fields.proceeds],
            basis: section.fields.text[fields.basis],
            adjustment: section.fields.text[fields.adjustment],
            gainLoss: section.fields.text[fields.gainLoss],
          });
        }
      }
    }
    const qofSaleRow = printedRows.find((row) => row.description === "Public Index Fund");
    const qofDeferralRow = printedRows.find((row) => row.description === "84-1234567");
    if (!qofSaleRow || !qofDeferralRow) throw new Error("Missing printed QOF Form 8949 rows");
    expect(qofSaleRow.code).toBeUndefined();
    expect(qofSaleRow.adjustment).toBeUndefined();
    expect(qofSaleRow.gainLoss).toBe("100,000");
    expect(qofDeferralRow.code).toBe("Z");
    expect(qofDeferralRow.dateAcquired).toBe("06/01/2025");
    expect(qofDeferralRow.dateSold).toBeUndefined();
    expect(qofDeferralRow.proceeds).toBeUndefined();
    expect(qofDeferralRow.basis).toBeUndefined();
    expect(qofDeferralRow.adjustment).toBe("(100,000)");
    expect(qofDeferralRow.gainLoss).toBe("-100,000");

    const triggered = triggeredSupportingForms(input, result);
    expect(triggered.includes("f8997")).toBe(true);

    const f8997 = mapForm8997Fields(input, result);
    expect(f8997.divergence).toBeUndefined();
    expect(f8997.text[FORM_8997_PART1_ROWS[0]?.ein ?? ""]).toBe("84-7654321");
    expect(f8997.text[FORM_8997_PART1_ROWS[0]?.date ?? ""]).toBe("02/01/2023");
    expect(f8997.text[FORM_8997_PART1_ROWS[0]?.code ?? ""]).toBe("");
    expect(f8997.text[FORM_8997_FIELDS.part1TotalLongTerm]).toBe("40,000");
    expect(f8997.text[FORM_8997_PART2_ROWS[0]?.ein ?? ""]).toBe("84-1234567");
    expect(f8997.text[FORM_8997_PART2_ROWS[0]?.date ?? ""]).toBe("06/01/2025");
    expect(f8997.text[FORM_8997_PART2_ROWS[0]?.code ?? ""]).toBe("");
    expect(f8997.text[FORM_8997_FIELDS.part2TotalLongTerm]).toBe("100,000");
    expect(f8997.text[FORM_8997_PART4_ROWS[0]?.ein ?? ""]).toBe("84-7654321");
    expect(f8997.text[FORM_8997_PART4_ROWS[0]?.date ?? ""]).toBe("02/01/2023");
    expect(f8997.text[FORM_8997_PART4_ROWS[0]?.code ?? ""]).toBe("");
    expect(f8997.text[FORM_8997_PART4_ROWS[1]?.date ?? ""]).toBe("06/01/2025");
    expect(f8997.text[FORM_8997_PART4_ROWS[1]?.code ?? ""]).toBe("");
    expect(f8997.text[FORM_8997_FIELDS.part4TotalLongTerm]).toBe("140,000");
  });

  it("preserves valid Form 8997 Special Gain Codes A-H and strips invalid codes with a warning", () => {
    const { input, result } = parseAndCalc({
      opportunityZones: {
        beginningHoldings: [
          {
            qofEin: "84-1000001",
            dateAcquired: "2022-03-15",
            description: "Valid Code B QOF",
            code: "b",
            shortTermDeferredGainCents: 1_000_00,
            longTermDeferredGainCents: 2_000_00,
          },
          {
            qofEin: "84-1000002",
            dateAcquired: "2023-07-04",
            description: "Invalid Code Z QOF",
            code: "Z",
            shortTermDeferredGainCents: 3_000_00,
            longTermDeferredGainCents: 4_000_00,
          },
        ],
        currentYearDeferrals: [],
        inclusionEvents: [],
        endingHoldings: [],
      },
    });
    expect(result.invariants).toEqual([]);
    expect(result.warnings.map((w) => w.code)).toContain("QOF_INVALID_SPECIAL_GAIN_CODE");
    const f8997 = mapForm8997Fields(input, result);
    expect(f8997.text[FORM_8997_PART1_ROWS[0]?.code ?? ""]).toBe("B");
    expect(f8997.text[FORM_8997_PART1_ROWS[0]?.date ?? ""]).toBe("03/15/2022");
    expect(f8997.text[FORM_8997_PART1_ROWS[1]?.code ?? ""]).toBe("");
    expect(f8997.text[FORM_8997_PART1_ROWS[1]?.date ?? ""]).toBe("07/04/2023");
  });

  it("populates Rows 1-5, Line 1 continuation totals, and reconciles 6-row Form 8997 overflow across Parts I-IV", async () => {
    const codes = ["", "A", "B", "C", "D", "E"] as const;
    const makeRows = (part: number) =>
      [1, 2, 3, 4, 5, 6].map((idx) => ({
        qofEin: `8${part}-000000${idx}`,
        dateAcquired: `2025-0${part}-1${idx}`,
        description: `Part ${part} QOF ${idx}`,
        ...(codes[idx - 1] ? { code: codes[idx - 1] } : {}),
        shortTermDeferredGainCents: idx * 100_00 + part * 10_00,
        longTermDeferredGainCents: idx * 200_00 + part * 20_00,
      }));
    const { input, result } = parseAndCalc({
      opportunityZones: {
        beginningHoldings: makeRows(1),
        currentYearDeferrals: makeRows(2),
        inclusionEvents: makeRows(3),
        endingHoldings: makeRows(4),
      },
    });
    expect(result.invariants).toEqual([]);
    const f8997 = mapForm8997Fields(input, result);
    expect(f8997.continuations).toHaveLength(4);

    const parts = [
      {
        part: 1,
        rows: FORM_8997_PART1_ROWS,
        contShort: FORM_8997_FIELDS.part1ContinuationShortTerm,
        contLong: FORM_8997_FIELDS.part1ContinuationLongTerm,
        totShort: FORM_8997_FIELDS.part1TotalShortTerm,
        totLong: FORM_8997_FIELDS.part1TotalLongTerm,
      },
      {
        part: 2,
        rows: FORM_8997_PART2_ROWS,
        contShort: FORM_8997_FIELDS.part2ContinuationShortTerm,
        contLong: FORM_8997_FIELDS.part2ContinuationLongTerm,
        totShort: FORM_8997_FIELDS.part2TotalShortTerm,
        totLong: FORM_8997_FIELDS.part2TotalLongTerm,
      },
      {
        part: 3,
        rows: FORM_8997_PART3_ROWS,
        contShort: FORM_8997_FIELDS.part3ContinuationShortTerm,
        contLong: FORM_8997_FIELDS.part3ContinuationLongTerm,
        totShort: FORM_8997_FIELDS.part3TotalShortTerm,
        totLong: FORM_8997_FIELDS.part3TotalLongTerm,
      },
      {
        part: 4,
        rows: FORM_8997_PART4_ROWS,
        contShort: FORM_8997_FIELDS.part4ContinuationShortTerm,
        contLong: FORM_8997_FIELDS.part4ContinuationLongTerm,
        totShort: FORM_8997_FIELDS.part4TotalShortTerm,
        totLong: FORM_8997_FIELDS.part4TotalLongTerm,
      },
    ] as const;

    for (const [partIdx, spec] of parts.entries()) {
      for (let i = 0; i < 5; i++) {
        const rowFields = spec.rows[i];
        expect(f8997.text[rowFields?.ein ?? ""]).toBe(`8${spec.part}-000000${i + 1}`);
        expect(f8997.text[rowFields?.date ?? ""]).toBe(`0${spec.part}/1${i + 1}/2025`);
        expect(f8997.text[rowFields?.description ?? ""]).toBe(`Part ${spec.part} QOF ${i + 1}`);
        expect(f8997.text[rowFields?.code ?? ""]).toBe(codes[i]);
      }
      const cont = f8997.continuations?.[partIdx];
      expect(cont?.rows).toHaveLength(1);
      expect(cont?.rows[0]?.[0]).toBe(`8${spec.part}-0000006`);
      expect(cont?.rows[0]?.[1]).toBe(`0${spec.part}/16/2025`);
      expect(cont?.rows[0]?.[3]).toBe("E");
      expect(f8997.text[spec.contShort]).toBe(formatIrsDollarString((600 + spec.part * 10) * 100, "wholeDollar"));
      expect(f8997.text[spec.contLong]).toBe(formatIrsDollarString((1200 + spec.part * 20) * 100, "wholeDollar"));
      expect(f8997.text[spec.totShort]).toBe(formatIrsDollarString((2100 + spec.part * 60) * 100, "wholeDollar"));
      expect(f8997.text[spec.totLong]).toBe(formatIrsDollarString((4200 + spec.part * 120) * 100, "wholeDollar"));
    }

    const contIssues: ExportReconciliationIssue[] = [];
    reconcileFormContinuations("supporting", f8997, contIssues);
    expect(contIssues).toEqual([]);

    const overflowIssues: ExportReconciliationIssue[] = [];
    reconcileOverflowAndMultiCopyForms(result, { f8997 }, overflowIssues);
    expect(overflowIssues).toEqual([]);

    const unbackedIssues: ExportReconciliationIssue[] = [];
    reconcileOverflowAndMultiCopyForms(result, { f8997: { ...f8997, continuations: [] } }, unbackedIssues);
    expect(unbackedIssues.some((issue) => issue.code === "continuation_missing")).toBe(true);

    const f8997Path = locatePdf("f8997.pdf");
    if (f8997Path) {
      const filled = await fillTemplateDocument(readFileSync(f8997Path), "Form 8997", f8997, false, true);
      const readback = { ...filled.readback, continuations: f8997.continuations };
      const pdfContIssues: ExportReconciliationIssue[] = [];
      reconcileFormContinuations("supporting", readback, pdfContIssues);
      expect(pdfContIssues).toEqual([]);
      const pdfOverflowIssues: ExportReconciliationIssue[] = [];
      reconcileOverflowAndMultiCopyForms(result, { f8997: readback }, pdfOverflowIssues);
      expect(pdfOverflowIssues).toEqual([]);
      for (const spec of parts) {
        expect(readback.text[spec.rows[4]?.ein ?? ""]).toBe(`8${spec.part}-0000005`);
        expect(readback.text[spec.rows[4]?.date ?? ""]).toBe(`0${spec.part}/15/2025`);
        expect(readback.text[spec.contShort]).toBe(f8997.text[spec.contShort]);
        expect(readback.text[spec.contLong]).toBe(f8997.text[spec.contLong]);
      }
    }
  });

  it("triggers Form 4797 Part II for Trader MTM with overflow continuation and Schedule 1 line 4 parity", () => {
    const lots = [1, 2, 3, 4, 5].map((n) => ({
      id: `mtm-${n}`,
      source: "1099-b" as const,
      description: `SYM${n}`,
      broker: "IBKR",
      dateAcquired: "2025-01-10",
      dateSold: "2025-02-15",
      proceedsCents: 10_000_00,
      costBasisCents: 12_000_00,
      term: "short" as const,
      covered: true,
      isMarkToMarket: true,
    }));
    const { input, result } = parseAndCalc({
      capitalLots: lots,
      traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
    });
    expect(result.invariants).toEqual([]);
    expect(triggeredSupportingForms(input, result).includes("f4797")).toBe(true);

    const f4797 = mapForm4797Fields(input, result);
    expect(f4797.divergence).toBeUndefined();
    expect(f4797.text[FORM_4797_PART2_LINE10_ROWS[0]?.description ?? ""]).toBe("SYM1");
    expect(f4797.text[FORM_4797_FIELDS.line17]).toBe("-10,000");
    expect(f4797.text[FORM_4797_FIELDS.line18b]).toBe("-10,000");
    expect(f4797.continuations).toHaveLength(1);

    const s1 = mapSchedule1Fields(input, result);
    expect(s1.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("-10,000");
    expect(s1.manualSteps.map((step) => step.code)).not.toContain("FORM_4797_REQUIRED");
  });

  it("triggers Form 4797 for standalone Section 1244 loss, suppresses Schedule 1 FORM_4797_REQUIRED, and falls back when template is missing", () => {
    const { input, result } = parseAndCalc({
      section1244: { losses: [{ description: "Seed Startup Inc", costBasisCents: 30_000_00, proceedsCents: 0, term: "long" }] },
    });
    expect(result.invariants).toEqual([]);
    expect(triggeredSupportingForms(input, result)).toContain("f4797");

    const f4797 = mapForm4797Fields(input, result);
    expect(f4797.divergence).toBeUndefined();
    expect(f4797.text[FORM_4797_PART2_LINE10_ROWS[0]?.description ?? ""]).toBe("Section 1244 small business stock ordinary loss");
    expect(f4797.text[FORM_4797_PART2_LINE10_ROWS[0]?.basis ?? ""]).toBe("30,000");
    expect(f4797.text[FORM_4797_PART2_LINE10_ROWS[0]?.gainLoss ?? ""]).toBe("-30,000");
    expect(f4797.text[FORM_4797_FIELDS.line17]).toBe("-30,000");
    expect(f4797.text[FORM_4797_FIELDS.line18b]).toBe("-30,000");

    const s1 = mapSchedule1Fields(input, result);
    expect(s1.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("-30,000");
    expect(s1.manualSteps.map((step) => step.code)).not.toContain("FORM_4797_REQUIRED");

    const missingTemplatePlan = planSupportingForms(input, result, { f1040s1: new Uint8Array([1]) });
    expect(missingTemplatePlan.attached.has("f4797")).toBe(false);
    expect(missingTemplatePlan.manualSteps.map((step) => step.code)).toContain("FORM_4797_REQUIRED");
  });

  it("populates Form 4797 Part II lines 15 and 16 for Form 6252 and Form 8824 recapture and reconciles line 17", () => {
    const { input, result } = parseAndCalc({
      capitalLots: [
        {
          id: "mtm-1",
          source: "1099-b",
          description: "AAPL",
          broker: "IBKR",
          dateAcquired: "2025-01-10",
          dateSold: "2025-02-15",
          proceedsCents: 10_000_00,
          costBasisCents: 15_000_00,
          term: "short",
          covered: true,
          isMarkToMarket: true,
        },
      ],
      traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
      form6252: {
        description: "Installment equipment",
        sellingPriceCents: 100_000_00,
        mortgagesAssumedCents: 0,
        adjustedBasisCents: 30_000_00,
        sellingExpensesCents: 0,
        depreciationRecaptureCents: 5_000_00,
        paymentsReceivedCurrentYearCents: 10_000_00,
        isYearOfSale: true,
        term: "long",
      },
      form8824: {
        relinquishedBasisCents: 50_000_00,
        likeKindFmvReceivedCents: 80_000_00,
        cashBootReceivedCents: 10_000_00,
        bootPaidCents: 0,
        liabilitiesRelievedCents: 0,
        liabilitiesAssumedCents: 0,
        exchangeExpensesCents: 0,
        depreciationRecaptureCents: 3_000_00,
        unrecapturedSection1250GainCents: 0,
        isRealProperty: true,
      },
    });
    expect(result.invariants).toEqual([]);
    const f4797 = mapForm4797Fields(input, result);
    expect(f4797.divergence).toBeUndefined();
    expect(f4797.text[FORM_4797_PART2_LINE10_ROWS[0]?.gainLoss ?? ""]).toBe("-5,000");
    expect(f4797.text[FORM_4797_FIELDS.line15]).toBe("5,000");
    expect(f4797.text[FORM_4797_FIELDS.line16]).toBe("3,000");
    expect(f4797.text[FORM_4797_FIELDS.line17]).toBe("3,000");
    expect(f4797.text[FORM_4797_FIELDS.line18b]).toBe("3,000");

    const s1 = mapSchedule1Fields(input, result);
    expect(s1.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("3,000");
    expect(s1.manualSteps.map((step) => step.code)).not.toContain("FORM_4797_REQUIRED");
  });

  it("diverges with FORM_4797_PART_II_MISMATCH when combined with Section 1231 loss and retains FORM_4797_REQUIRED for standalone Section 1231 loss", () => {
    const combined = parseAndCalc({
      section1244: { losses: [{ description: "Startup Co", costBasisCents: 20_000_00, proceedsCents: 0, term: "long" }] },
      form4797Section1231GainCents: -4_000_00,
    });
    expect(combined.result.invariants).toEqual([]);
    const combined4797 = mapForm4797Fields(combined.input, combined.result);
    expect(combined4797.divergence?.code).toBe("FORM_4797_PART_II_MISMATCH");

    const combinedPlan = planSupportingForms(combined.input, combined.result, { f1040s1: new Uint8Array([1]), f4797: new Uint8Array([1]) });
    expect(combinedPlan.attached.has("f4797")).toBe(false);
    expect(combinedPlan.manualSteps.map((step) => step.code)).toContain("FORM_4797_PART_II_MISMATCH");
    expect(combinedPlan.manualSteps.map((step) => step.code)).not.toContain("FORM_4797_REQUIRED");

    const standalone1231 = parseAndCalc({ form4797Section1231GainCents: -4_000_00 });
    expect(standalone1231.result.invariants).toEqual([]);
    expect(triggeredSupportingForms(standalone1231.input, standalone1231.result)).not.toContain("f4797");
    const standaloneS1 = mapSchedule1Fields(standalone1231.input, standalone1231.result);
    expect(standaloneS1.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("-4,000");
    expect(standaloneS1.manualSteps.map((step) => step.code)).toContain("FORM_4797_REQUIRED");
  });

  it("uses a general Part II continuation label when Section 1244 appears in row 4 overflow", () => {
    const lots = [1, 2, 3, 4].map((n) => ({
      id: `mtm-ov-${n}`,
      source: "1099-b" as const,
      description: `SYM${n}`,
      broker: "IBKR",
      dateAcquired: "2025-01-10",
      dateSold: "2025-02-15",
      proceedsCents: 10_000_00,
      costBasisCents: 11_000_00,
      term: "short" as const,
      covered: true,
      isMarkToMarket: true,
    }));
    const { input, result } = parseAndCalc({
      capitalLots: lots,
      traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
      section1244: { losses: [{ description: "Seed Startup Inc", costBasisCents: 10_000_00, proceedsCents: 0, term: "long" }] },
    });
    expect(result.invariants).toEqual([]);
    const f4797 = mapForm4797Fields(input, result);
    expect(f4797.divergence).toBeUndefined();
    const row4 = FORM_4797_PART2_LINE10_ROWS[3];
    expect(f4797.text[row4?.description ?? ""]).not.toContain("MTM");
    expect(f4797.continuations?.[0]?.subtitle).not.toContain("mark-to-market");
    expect(f4797.text[FORM_4797_FIELDS.line17]).toBe("-14,000");
    expect(f4797.text[FORM_4797_FIELDS.line18b]).toBe("-14,000");
  });

  it("populates Form 6251 Line 2d (Depletion) and Line 2t (IDC) with zero AMTI divergence", () => {
    const { input, result } = parseAndCalc({
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Permian Well #1",
            isWorkingInterest: true,
            limitedLiability: false,
            grossIncomeCents: 200_000_00,
            operatingExpensesCents: 20_000_00,
            intangibleDrillingCostsCents: 150_000_00,
            electIdcAmortization60Months: false,
            costDepletionCents: 0,
            adjustedBasisBeforeDepletionCents: 5_000_00,
            isIndependentProducer: false,
            percentageDepletionRatePercent: 15,
            priorDepletionCarryforwardCents: 0,
          },
        ],
        taxableIncomeBeforeDepletionOverrideCents: 250_000_00,
      },
      amtPreferences: { depletionPreferenceCents: 25_000_00 },
    });
    expect(result.invariants).toEqual([]);
    const f6251 = mapForm6251Fields(input, result);
    expect(f6251.divergence).toBeUndefined();
    expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBeGreaterThan(0);
    expect(f6251.text[FORM_6251_FIELDS.line2dDepletion]).toBe("25,000");
    expect(f6251.text[FORM_6251_FIELDS.line2tIntangibleDrillingCosts]).toBe(
      formatIrsDollarString(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents ?? 0, "wholeDollar"),
    );
  });

  it("validates every mapped field name exists in official IRS f4797.pdf and f8997.pdf when templates are present", async () => {
    const f4797Path = locatePdf("f4797.pdf");
    const f8997Path = locatePdf("f8997.pdf");
    if (f4797Path) {
      const doc = await PDFDocument.load(readFileSync(f4797Path), { parseSpeed: ParseSpeeds.Fastest });
      const form = doc.getForm();
      for (const row of FORM_4797_PART2_LINE10_ROWS) {
        for (const name of Object.values(row)) {
          expect(form.getField(name) instanceof PDFTextField).toBe(true);
        }
      }
      for (const name of Object.values(FORM_4797_FIELDS)) {
        expect(form.getField(name) instanceof PDFTextField).toBe(true);
      }
    }
    if (f8997Path) {
      const doc = await PDFDocument.load(readFileSync(f8997Path), { parseSpeed: ParseSpeeds.Fastest });
      const form = doc.getForm();
      for (const row of [...FORM_8997_PART1_ROWS, ...FORM_8997_PART2_ROWS, ...FORM_8997_PART3_ROWS, ...FORM_8997_PART4_ROWS]) {
        for (const name of Object.values(row)) {
          expect(form.getField(name) instanceof PDFTextField).toBe(true);
        }
      }
      for (const name of Object.values(FORM_8997_FIELDS)) {
        expect(form.getField(name) instanceof PDFTextField).toBe(true);
      }
    }
  });
});
