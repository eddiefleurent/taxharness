import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS as F, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { buildFilingTransferSheet, generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const F1040_PDF = resolve(process.cwd(), "assets/forms/2025/f1040.pdf");

const B_FORMS_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }],
  form1099Rs: [
    {
      id: "ira",
      payer: "Synthetic",
      box1GrossDistributionCents: 1_000_000,
      box4FedWithheldCents: 100_000,
      box7DistributionCode: "1",
      iraSepSimple: true,
    },
    {
      id: "pen",
      payer: "Synthetic",
      box1GrossDistributionCents: 2_000_000,
      box2aTaxableAmountCents: 1_500_000,
      box4FedWithheldCents: 200_000,
      box7DistributionCode: "7",
    },
  ],
  form1099Necs: [{ id: "nec", payer: "Synthetic", box1NonemployeeCompensationCents: 500_000, box4FedWithheldCents: 50_000 }],
  form1099Miscs: [{ id: "misc", payer: "Synthetic", box3OtherIncomeCents: 300_000, box4FedWithheldCents: 30_000 }],
  isoBargainElementCents: 40_000_000,
  priorYearAmtCreditCents: 0,
  dependentCareExpensesCents: 600_000,
  dependentCareQualifyingPersons: 2,
  obbbDeductions: { qualifiedTipsCents: 500_000 },
};

describe("Filing Packet Exporter (IRS 1040 + NC D-400)", () => {
  it("builds transfer sheet lines and generates a valid PDF binary via pdf-lib", async () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 150_000_00,
          box2FedWithheldCents: 24_000_00,
          box3SsWagesCents: 150_000_00,
          box5MedicareWagesCents: 150_000_00,
          box6MedicareWithheldCents: 2_175_00,
          state: "NC",
          box16StateWagesCents: 150_000_00,
          box17StateWithheldCents: 6_000_00,
        },
      ],
      form1099Ints: [],
      form1099Divs: [],
      capitalLots: [],
      priorShortTermLossCarryforwardCents: 0,
      priorLongTermLossCarryforwardCents: 0,
      adjustmentsToIncomeCents: 0,
      itemizedDeductionsCents: 0,
      fedEstimatedPaymentsCents: 0,
      ncEstimatedPaymentsCents: 0,
    });

    const lines = buildFilingTransferSheet(res);
    expect(lines.some((l) => l.form === "Form 1040" && l.line === "11a")).toBe(true);
    expect(lines.some((l) => l.form === "NC D-400" && l.line === "15")).toBe(true);
    expect(lines.some((l) => l.line === "Sch 1 L3" || l.line === "Sch 2 L4")).toBe(false);

    const seRes = calculateReturn({
      taxYear: 2023,
      w2s: [],
      scheduleCNetProfitCents: 1_000_00,
      scheduleEOrdinaryIncomeCents: 2_500_00,
      roundingMode: "wholeDollar",
    });
    const seLines = buildFilingTransferSheet(seRes);
    expect(seLines.some((l) => l.line === "Sch 1 L3" && l.amountCents === 1_000_00)).toBe(true);
    expect(seLines.some((l) => l.line === "Sch 1 L5" && l.amountCents === 2_500_00)).toBe(true);
    expect(seLines.some((l) => l.line === "Sch 1 L15" && l.amountCents > 0)).toBe(true);
    expect(seLines.some((l) => l.line === "Sch 2 L4" && l.amountCents > 0)).toBe(true);

    const { pdf: pdfBytes } = await generateValidatedFilingPacket(res);
    const header = new TextDecoder().decode(pdfBytes.slice(0, 5));
    expect(header).toBe("%PDF-");
    expect(pdfBytes.byteLength).toBeGreaterThan(1000);
  });
});

describe("Form 1040 export with AMT, retirement, 1099-NEC/MISC, Form 2441 and Schedule 1-A", () => {
  const result = calculateReturn(B_FORMS_RETURN);
  const { federal } = result;
  const mapped = mapForm1040Fields(B_FORMS_RETURN, result);
  const dollars = (name: string) => Number((mapped.text[name] ?? "0").replace(/,/g, ""));

  it("prints every active form on its Form 1040 line and keeps the totals consistent", () => {
    expect(federal.amtCents).toBeGreaterThan(0);
    expect(federal.obbbDeductionsCents).toBeGreaterThan(0);
    expect(federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(federal.earlyDistributionPenaltyCents).toBe(100_000);
    expect(mapped.text[F.line4bIraTaxable]).toBe("10,000");
    expect(mapped.text[F.line5aPensionsAnnuities]).toBe("20,000");
    expect(mapped.text[F.line5bPensionsTaxable]).toBe("15,000");
    expect(mapped.text[F.line13bScheduleOneADeductions]).toBe((federal.obbbDeductionsCents / 100).toLocaleString("en-US"));
    expect(mapped.text[F.line17Schedule2Part1]).toBe((federal.amtCents / 100).toLocaleString("en-US"));
    expect(mapped.text[F.line25aW2Withholding]).toBe("20,000");
    expect(mapped.text[F.line25bForm1099Withholding]).toBe("3,800");
    expect(dollars(F.line9TotalIncome)).toBe(
      dollars(F.line1zTotalWages) + dollars(F.line4bIraTaxable) + dollars(F.line5bPensionsTaxable) + dollars(F.line8OtherIncome),
    );
    expect(dollars(F.line14TotalDeductions)).toBe(
      dollars(F.line12eDeduction) + dollars(F.line13aQbiDeduction) + dollars(F.line13bScheduleOneADeductions),
    );
    expect(dollars(F.line15TaxableIncome)).toBe(dollars(F.line11bAgiPage2) - dollars(F.line14TotalDeductions));
    expect(dollars(F.line18TaxPlusSch2)).toBe(dollars(F.line16Tax) + dollars(F.line17Schedule2Part1));
    expect(dollars(F.line21TotalCredits)).toBe(dollars(F.line19ChildTaxCredit) + dollars(F.line20Schedule3Credits));
    expect(dollars(F.line22TaxAfterCredits)).toBe(dollars(F.line18TaxPlusSch2) - dollars(F.line21TotalCredits));
    expect(dollars(F.line24TotalTax)).toBe(dollars(F.line22TaxAfterCredits) + dollars(F.line23OtherTaxes));
    expect(dollars(F.line24TotalTax) * 100).toBe(federal.totalTaxCents);
    expect(mapped.warnings.map((warning) => warning.match(/^Complete and attach (Schedule \S+|Form 6251|Form 8995)/)?.[1])).toEqual([
      "Schedule 1-A",
      "Form 6251",
      "Schedule C",
      "Form 8995",
      "Schedule 2,",
      "Schedule 3",
    ]);
  });

  it.skipIf(!existsSync(F1040_PDF))("reads the same values back from the filled official PDF", async () => {
    const filled = await fillOfficialIrsForms(B_FORMS_RETURN, result, { f1040: readFileSync(F1040_PDF) });
    const form = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    for (const [name, value] of Object.entries(mapped.text)) {
      expect([name, form.getTextField(`f1040.${name}`).getText()]).toEqual([name, value]);
    }
  });
});
