import { describe, expect, it } from "vitest";
import { FORM_8949_TOTAL_FIELDS, form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/irs-field-maps.js";
import { ExportReconciliationError, reconcileOfficialPdfFields, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("Export reconciliation reporting groups and TXF exact codes", () => {
  it("rejects equal-and-opposite Form 8949 shifts across reporting groups and a missing checked box", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      capitalLots: [
        {
          id: "lot-a",
          broker: "Brokerage",
          description: "BOX A CORP",
          source: "1099-b",
          term: "short",
          covered: true,
          proceedsCents: 300_000,
          costBasisCents: 200_000,
        },
        {
          id: "lot-b",
          broker: "Brokerage",
          description: "BOX B CORP",
          source: "1099-b",
          term: "short",
          covered: false,
          proceedsCents: 400_000,
          costBasisCents: 250_000,
        },
      ],
    };
    const result = calculateReturn(input);
    const sheets = mapForm8949Sheets(input, result).sheets;
    expect(sheets.map((sheet) => sheet.part1?.box).sort()).toEqual(["A", "B"]);
    expect(() => reconcileOfficialPdfFields(input, result, { form8949Sheets: sheets })).not.toThrow();

    const bump = (section: (typeof sheets)[number]["part1"], delta: number) => {
      if (!section) throw new Error("missing 8949 section");
      const rf = form8949RowFields(1, 0);
      const shift = (field: string) => {
        const current = Number((section.fields.text[field] ?? "0").replace(/,/g, ""));
        section.fields.text[field] = (current + delta).toFixed(2);
      };
      shift(rf.proceeds);
      shift(rf.gainLoss);
      shift(FORM_8949_TOTAL_FIELDS.part1Proceeds);
      shift(FORM_8949_TOTAL_FIELDS.part1GainLoss);
    };
    for (const sheet of sheets) {
      if (sheet.part1?.box === "A") bump(sheet.part1, 1);
      if (sheet.part1?.box === "B") bump(sheet.part1, -1);
    }
    expect(() => reconcileOfficialPdfFields(input, result, { form8949Sheets: sheets })).toThrow(ExportReconciliationError);

    const unboxed = mapForm8949Sheets(input, result).sheets;
    const sectionA = unboxed.find((sheet) => sheet.part1?.box === "A")?.part1;
    if (!sectionA) throw new Error("missing box A section");
    for (const key of Object.keys(sectionA.fields.checkboxes)) sectionA.fields.checkboxes[key] = false;
    expect(() => reconcileOfficialPdfFields(input, result, { form8949Sheets: unboxed })).toThrow(ExportReconciliationError);
  });

  it("rejects 1-cent tampers of TXF codes 265/615/616/649 and exact interest/dividend cents in wholeDollar mode", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      form1099Ints: [
        { id: "i1", payer: "Bank", box1InterestCents: 100_00, box2EarlyWithdrawalPenaltyCents: 500, box4FedWithheldCents: 700 },
      ],
      form1099Divs: [
        { id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 200_00, box4FedWithheldCents: 900, box7ForeignTaxPaidCents: 1100 },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(input);
    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const tampers: Array<[string, string]> = [
      ["$-5.00", "$-5.01"],
      ["$-7.00", "$-7.01"],
      ["$-9.00", "$-9.01"],
      ["$-11.00", "$-11.01"],
      ["$100.00", "$100.01"],
      ["$200.00", "$200.01"],
    ];
    for (const [from, to] of tampers) {
      const tampered = txf.replace(from, to);
      expect(tampered).not.toBe(txf);
      expect(() => reconcileTxfExport(parsed, result, tampered)).toThrow(ExportReconciliationError);
    }
    const dropped = txf.replace("$-11.00\r\n", "");
    expect(dropped).not.toBe(txf);
    expect(() => reconcileTxfExport(parsed, result, dropped)).toThrow(ExportReconciliationError);
  });
});
