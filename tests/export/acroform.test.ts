import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { applyFieldValuesToDocument, fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  FORM_1040_FIELDS,
  FORM_8949_PART1_BOX_FIELDS,
  FORM_8949_PART2_BOX_FIELDS,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_TOTAL_FIELDS,
  form8949RowFields,
  formatIrsDollarString,
  mapForm1040Fields,
  mapForm8949Sheets,
  mapScheduleBFields,
  mapScheduleDFields,
  SCHEDULE_B_FIELDS,
  SCHEDULE_D_FIELDS,
  scheduleBDividendRowFields,
  scheduleBInterestRowFields,
} from "../../src/export/federal/irs-field-maps.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const TEMPLATES_REQUIRED = process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";
const REQUIRED_REAL_IRS_FORMS = ["f1040.pdf", "f1040sb.pdf", "f1040sd.pdf", "f8949.pdf"] as const;
const MISSING_REAL_IRS_FORMS = REQUIRED_REAL_IRS_FORMS.filter((name) => !existsSync(resolve(FORMS_DIR, name)));
const HAS_REAL_IRS_FORMS = MISSING_REAL_IRS_FORMS.length === 0;

function requireRealTemplatesDir(): string {
  if (!HAS_REAL_IRS_FORMS) {
    throw new Error(
      `TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES=1 requires 2025 IRS form templates in ${FORMS_DIR}, missing: ${MISSING_REAL_IRS_FORMS.join(", ")}. Run \`make fetch-forms\`.`,
    );
  }
  return FORMS_DIR;
}

const RICH_CORE_ONLY_STEPS = [
  "Complete and attach Schedule C for the business income or loss already included on Schedule 1, line 3.",
  "Complete and attach Form 8995 or Form 8995-A for the qualified business income deduction already included on Form 1040, line 13a.",
  "Complete and attach Schedule 2, Part II and Schedule SE, Form 8959, Form 8960 for the other taxes already included on Form 1040, line 23.",
  "Complete and attach Schedule 3 for the foreign tax credit already included on Form 1040, line 20.",
  "Complete and attach Schedule 1 for the amounts already included on Form 1040, lines 8 and 10.",
];
const NC_WORKSHEET_STEP = "Official NC D-400 PDF template is unavailable; included structured NC filing worksheet instead.";

function loadRealTemplates(): OfficialIrsTemplates {
  const formsDir = requireRealTemplatesDir();
  return {
    f1040: readFileSync(resolve(formsDir, "f1040.pdf")),
    f1040sb: readFileSync(resolve(formsDir, "f1040sb.pdf")),
    f1040sd: readFileSync(resolve(formsDir, "f1040sd.pdf")),
    f8949: readFileSync(resolve(formsDir, "f8949.pdf")),
  };
}

function makeRich2025Input(roundingMode: "cents" | "wholeDollar" = "wholeDollar"): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    roundingMode,
    state: "NC",
    w2s: [
      {
        id: "w2-primary",
        owner: "primary",
        employer: "Acme Robotics",
        box1WagesCents: 185_000_40,
        box2FedWithheldCents: 31_200_00,
        box3SsWagesCents: 176_100_00,
        box5MedicareWagesCents: 185_000_40,
        box6MedicareWithheldCents: 2_682_50,
        state: "NC",
        box16StateWagesCents: 185_000_40,
        box17StateWithheldCents: 7_500_00,
      },
      {
        id: "w2-spouse",
        owner: "spouse",
        employer: "Blue Ridge Design",
        box1WagesCents: 95_000_00,
        box2FedWithheldCents: 14_500_00,
        box3SsWagesCents: 95_000_00,
        box5MedicareWagesCents: 95_000_00,
        box6MedicareWithheldCents: 1_377_50,
        state: "NC",
        box16StateWagesCents: 95_000_00,
        box17StateWithheldCents: 3_900_00,
      },
    ],
    form1099Ints: [
      {
        id: "int-1",
        payer: "TreasuryDirect",
        box1InterestCents: 0,
        box3UsTreasuryInterestCents: 3_400_60,
        box4FedWithheldCents: 100_00,
        box8TaxExemptInterestCents: 250_00,
      },
      {
        id: "int-2",
        payer: "Ally Bank",
        box1InterestCents: 1_250_00,
        box3UsTreasuryInterestCents: 0,
        box4FedWithheldCents: 0,
        box8TaxExemptInterestCents: 0,
      },
    ],
    form1099Divs: [
      {
        id: "div-1",
        payer: "Vanguard Brokerage",
        box1aOrdinaryDividendsCents: 8_200_00,
        box1bQualifiedDividendsCents: 6_800_00,
        box2aCapitalGainDistCents: 400_00,
        box4FedWithheldCents: 200_00,
        section199aDividendsCents: 500_00,
        box7ForeignTaxPaidCents: 120_00,
        usTreasuryDividendCents: 1_000_00,
      },
    ],
    capitalLots: [
      {
        id: "lot-st-wash",
        source: "1099-b",
        broker: "Fidelity",
        description: "100 sh AAPL",
        term: "short",
        covered: true,
        dateAcquired: "01/15/2025",
        dateSold: "06/10/2025",
        proceedsCents: 18_000_00,
        costBasisCents: 20_500_00,
        washSaleDisallowedCents: 1_500_00,
      },
      {
        id: "lot-lt-cov",
        source: "1099-b",
        broker: "Vanguard",
        description: "200 sh VTI",
        term: "long",
        covered: true,
        dateAcquired: "03/01/2021",
        dateSold: "11/12/2025",
        proceedsCents: 55_000_00,
        costBasisCents: 40_000_00,
        washSaleDisallowedCents: 0,
      },
      {
        id: "lot-st-crypto",
        source: "crypto",
        broker: "Coinbase",
        description: "0.25 BTC",
        term: "short",
        covered: false,
        dateAcquired: "02/01/2025",
        dateSold: "09/20/2025",
        proceedsCents: 16_000_00,
        costBasisCents: 13_500_00,
        washSaleDisallowedCents: 0,
      },
    ],
    scheduleCNetProfitCents: 10_000_00,
    scheduleCOwner: "spouse",
    adjustmentsToIncomeCents: 2_000_00,
    fedEstimatedPaymentsCents: 5_000_00,
    ncEstimatedPaymentsCents: 1_000_00,
  };
}

describe("IRS AcroForm Field Mapping (Deterministic)", () => {
  it("formats dollar strings consistently in wholeDollar and cents modes", () => {
    expect(formatIrsDollarString(150_000_49, "wholeDollar")).toBe("150,000");
    expect(formatIrsDollarString(150_000_50, "wholeDollar")).toBe("150,001");
    expect(formatIrsDollarString(-3_000_00, "wholeDollar")).toBe("-3,000");
    expect(formatIrsDollarString(-3_000_00, "wholeDollar", { unsignedMagnitude: true })).toBe("3,000");

    expect(formatIrsDollarString(150_000_49, "cents")).toBe("150,000.49");
    expect(formatIrsDollarString(-3_000_25, "cents")).toBe("-3,000.25");
    expect(formatIrsDollarString(-3_000_25, "cents", { unsignedMagnitude: true })).toBe("3,000.25");
  });

  it("maps Form 1040, Schedule B, Schedule D, and Form 8949 fields accurately", () => {
    const input = makeRich2025Input("wholeDollar");
    const result = calculateReturn(input);

    const f1040 = mapForm1040Fields(input, result);
    expect(f1040.checkboxes[FORM_1040_FIELDS.filingStatusMfj]).toBe(true);
    expect(f1040.checkboxes[FORM_1040_FIELDS.digitalAssetsYes]).toBe(true);
    expect(f1040.checkboxes[FORM_1040_FIELDS.digitalAssetsNo]).toBe(false);
    expect(f1040.text[FORM_1040_FIELDS.line1aWages]).toBe("280,000");
    expect(f1040.text[FORM_1040_FIELDS.line2bTaxableInterest]).toBe("4,651");
    expect(f1040.text[FORM_1040_FIELDS.line3aQualifiedDividends]).toBe("6,800");
    expect(f1040.text[FORM_1040_FIELDS.line3bOrdinaryDividends]).toBe("8,200");
    expect(f1040.text[FORM_1040_FIELDS.line7aCapitalGainLoss]).toBe(
      formatIrsDollarString(result.federal.scheduleD.allowableCapitalGainLossCents, "wholeDollar"),
    );
    expect(f1040.text[FORM_1040_FIELDS.line11aAgi]).toBe(formatIrsDollarString(result.federal.agiCents, "wholeDollar"));
    expect(f1040.text[FORM_1040_FIELDS.line11bAgiPage2]).toBe(formatIrsDollarString(result.federal.agiCents, "wholeDollar"));
    expect(f1040.text[FORM_1040_FIELDS.line15TaxableIncome]).toBe(formatIrsDollarString(result.federal.taxableIncomeCents, "wholeDollar"));
    expect(f1040.text[FORM_1040_FIELDS.line24TotalTax]).toBe(formatIrsDollarString(result.federal.totalTaxCents, "wholeDollar"));

    const sb = mapScheduleBFields(input, result);
    expect(sb.text[scheduleBInterestRowFields(0).payer]).toBe("TreasuryDirect");
    expect(sb.text[scheduleBInterestRowFields(0).amount]).toBe("3,401");
    expect(sb.text[scheduleBInterestRowFields(1).payer]).toBe("Ally Bank");
    expect(sb.text[scheduleBInterestRowFields(1).amount]).toBe("1,250");
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe("4,651");
    expect(sb.text[scheduleBDividendRowFields(0).payer]).toBe("Vanguard Brokerage");
    expect(sb.text[SCHEDULE_B_FIELDS.part2Line6TotalDividends]).toBe("8,200");

    const sd = mapScheduleDFields(input, result);
    expect(sd.text[SCHEDULE_D_FIELDS.line1bProceeds]).toBe("18,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line1bBasis]).toBe("20,500");
    expect(sd.text[SCHEDULE_D_FIELDS.line1bAdjustments]).toBe("1,500");
    expect(sd.text[SCHEDULE_D_FIELDS.line1bGainLoss]).toBe("-1,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line2Proceeds]).toBe("16,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line2GainLoss]).toBe("2,500");
    expect(sd.text[SCHEDULE_D_FIELDS.line7NetShortTerm]).toBe("1,500");
    expect(sd.text[SCHEDULE_D_FIELDS.line8bProceeds]).toBe("55,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line8bGainLoss]).toBe("15,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line13CapGainDistributions]).toBe("400");
    expect(sd.text[SCHEDULE_D_FIELDS.line15NetLongTerm]).toBe("15,400");
    expect(sd.text[SCHEDULE_D_FIELDS.line16CombinedGainLoss]).toBe("16,900");
    expect(sd.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsYes]).toBe(true);

    const f8949 = mapForm8949Sheets(input, result);
    expect(f8949.warnings).toEqual([]);
    expect(f8949.sheets).toHaveLength(2);
    expect(f8949.sheets[0]?.part1?.box).toBe("A");
    expect(f8949.sheets[0]?.part1?.fields.text[form8949RowFields(1, 0).code]).toBe("W");
    expect(f8949.sheets[0]?.part1?.fields.text[form8949RowFields(1, 0).adjustment]).toBe("1,500");
    expect(f8949.sheets[0]?.part1?.fields.text[form8949RowFields(1, 0).gainLoss]).toBe("-1,000");
    expect(f8949.sheets[0]?.part2?.box).toBe("D");
    expect(f8949.sheets[1]?.part1?.box).toBe("H");
  });

  it("emits pagination overflow warnings when Form 8949 exceeds 11 rows per box", () => {
    const manyLots = Array.from({ length: FORM_8949_ROWS_PER_PAGE + 3 }, (_, idx) => ({
      id: `lot-${idx}`,
      source: "1099-b" as const,
      broker: "Fidelity",
      description: `LOT ${idx + 1}`,
      term: "short" as const,
      covered: true,
      proceedsCents: 1_000_00,
      costBasisCents: 800_00,
      washSaleDisallowedCents: 0,
    }));

    const input: TaxReturnInputDraft = { taxYear: 2025, roundingMode: "wholeDollar", capitalLots: manyLots };
    const result = calculateReturn(input);
    const plan = mapForm8949Sheets(input, result);

    expect(plan.sheets).toHaveLength(2);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain("14 rows");
    expect(plan.sheets[0]?.part1?.fields.text[FORM_8949_TOTAL_FIELDS.part1Proceeds]).toBe("11,000");
    expect(plan.sheets[1]?.part1?.fields.text[FORM_8949_TOTAL_FIELDS.part1Proceeds]).toBe("3,000");
  });

  it("reconciles 149+149 Schedule B payer rows to Lines 2, 4, and 6 in wholeDollar mode", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      roundingMode: "wholeDollar",
      form1099Ints: [
        { id: "i1", payer: "Bank A", box1InterestCents: 149 },
        { id: "i2", payer: "Bank B", box1InterestCents: 149 },
        { id: "i3", payer: "Bank Zero", box1InterestCents: 0 },
      ],
      form1099Divs: [
        { id: "d1", payer: "Fund A", box1aOrdinaryDividendsCents: 149, box1bQualifiedDividendsCents: 0 },
        { id: "d2", payer: "Fund B", box1aOrdinaryDividendsCents: 149, box1bQualifiedDividendsCents: 0 },
        { id: "d3", payer: "Fund Zero", box1aOrdinaryDividendsCents: 0, box1bQualifiedDividendsCents: 0 },
      ],
    };
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    expect(sb.text[scheduleBInterestRowFields(0).amount]).toBe("2");
    expect(sb.text[scheduleBInterestRowFields(1).amount]).toBe("1");
    expect(sb.text[scheduleBInterestRowFields(2).amount]).toBe("0");
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]).toBe("3");
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe("3");
    expect(sb.text[scheduleBDividendRowFields(0).amount]).toBe("2");
    expect(sb.text[scheduleBDividendRowFields(1).amount]).toBe("1");
    expect(sb.text[scheduleBDividendRowFields(2).amount]).toBe("0");
    expect(sb.text[SCHEDULE_B_FIELDS.part2Line6TotalDividends]).toBe("3");
  });

  it("records missing/unmatched field names cleanly in warnings instead of throwing", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const form = doc.getForm();
    const tf = form.createTextField("existing_field");
    tf.addToPage(doc.getPage(0), { x: 50, y: 700, width: 100, height: 20 });

    const { appliedCount, warnings } = applyFieldValuesToDocument(doc, "TestForm", {
      text: { existing_field: "123", missing_text_field: "456" },
      checkboxes: { missing_checkbox: true, existing_field: true },
      warnings: [],
    });

    expect(appliedCount).toBe(1);
    expect(form.getTextField("existing_field").getText()).toBe("123");
    expect(warnings).toHaveLength(3);
    expect(warnings.some((w) => w.includes('missing AcroForm text field "missing_text_field"'))).toBe(true);
    expect(warnings.some((w) => w.includes('missing AcroForm checkbox field "missing_checkbox"'))).toBe(true);
    expect(warnings.some((w) => w.includes("expected PDFCheckBox"))).toBe(true);
  });

  it("handles capital loss > $3,000 carryforward and amount owed (Line 37)", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 200_000_00, box2FedWithheldCents: 10_000_00 }],
      capitalLots: [
        {
          id: "loss-1",
          source: "1099-b",
          broker: "Schwab",
          description: "500 sh XYZ",
          term: "long",
          covered: false,
          proceedsCents: 10_000_00,
          costBasisCents: 25_000_00,
        },
      ],
    };
    const result = calculateReturn(input);
    const f1040 = mapForm1040Fields(input, result);
    const sd = mapScheduleDFields(input, result);

    expect(f1040.text[FORM_1040_FIELDS.line7aCapitalGainLoss]).toBe("-3,000");
    expect(f1040.text[FORM_1040_FIELDS.line34Overpayment]).toBeUndefined();
    expect(f1040.text[FORM_1040_FIELDS.line37AmountOwed]).toBe(
      formatIrsDollarString(
        Math.max(0, (result.federal.form2210?.estimatedPenaltyCents ?? 0) - result.federal.refundOrOwedCents),
        "wholeDollar",
      ),
    );

    expect(sd.text[SCHEDULE_D_FIELDS.line9GainLoss]).toBe("-15,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line16CombinedGainLoss]).toBe("-15,000");
    expect(sd.text[SCHEDULE_D_FIELDS.line21AllowableLoss]).toBe("3,000");
    expect(sd.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsNo]).toBe(true);
  });
});

describe.skipIf(!HAS_REAL_IRS_FORMS && !TEMPLATES_REQUIRED)("Official 2025 IRS AcroForm PDF Filling (Real PDFs)", () => {
  it("writes the separate filer's W-2 and Additional Medicare withholding to Form 1040", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "primary-w2",
          owner: "primary",
          employer: "Primary employer",
          box1WagesCents: 220_000_00,
          box2FedWithheldCents: 40_000_00,
          box5MedicareWagesCents: 220_000_00,
          box6MedicareWithheldCents: 3_370_00,
        },
        {
          id: "spouse-w2",
          owner: "spouse",
          employer: "Spouse employer",
          box1WagesCents: 240_000_00,
          box2FedWithheldCents: 45_000_00,
          box5MedicareWagesCents: 240_000_00,
          box6MedicareWithheldCents: 3_840_00,
        },
      ],
    };
    const doc = await PDFDocument.load(readFileSync(resolve(requireRealTemplatesDir(), "f1040.pdf")), { parseSpeed: ParseSpeeds.Fastest });
    const fields = mapForm1040Fields(input, calculateReturn(input));
    expect(applyFieldValuesToDocument(doc, "Form 1040", fields).warnings).toEqual([
      "Complete and attach Schedule 2, Part II and Form 8959 for the other taxes already included on Form 1040, line 23.",
    ]);
    expect(mapForm1040Fields(input, calculateReturn(input), new Set(["f1040s2", "f8959"])).warnings).toEqual([]);
    const saved = await PDFDocument.load(await doc.save(), { parseSpeed: ParseSpeeds.Fastest });
    const form = saved.getForm();
    expect(form.getTextField(FORM_1040_FIELDS.line1aWages).getText()).toBe("220,000");
    expect(form.getTextField(FORM_1040_FIELDS.line23OtherTaxes).getText()).toBe("855");
    expect(form.getTextField(FORM_1040_FIELDS.line25aW2Withholding).getText()).toBe("40,000");
    expect(form.getTextField(FORM_1040_FIELDS.line25cOtherWithholding).getText()).toBe("180");
    expect(form.getTextField(FORM_1040_FIELDS.line25dTotalWithholding).getText()).toBe("40,180");
  });

  it("fills real 2025 Form 1040, Schedule B, Schedule D, and Form 8949 and reads back exact values", async () => {
    const templates = loadRealTemplates();
    const input = makeRich2025Input("wholeDollar");
    const result = calculateReturn(input);

    const filled = await fillOfficialIrsForms(input, result, templates);

    expect(filled.warnings).toEqual([...RICH_CORE_ONLY_STEPS, NC_WORKSHEET_STEP]);
    expect(filled.fieldCounts.f1040).toBeGreaterThanOrEqual(30);
    expect(filled.fieldCounts.f1040sb).toBe(9);
    expect(filled.fieldCounts.f1040sd).toBe(19);
    expect(filled.fieldCounts.f8949).toBeGreaterThanOrEqual(30);

    const doc1040 = await PDFDocument.load(filled.forms.f1040!, { parseSpeed: ParseSpeeds.Fastest });
    const form1040 = doc1040.getForm();
    expect(form1040.getCheckBox(FORM_1040_FIELDS.filingStatusMfj).isChecked()).toBe(true);
    expect(form1040.getCheckBox(FORM_1040_FIELDS.digitalAssetsYes).isChecked()).toBe(true);
    expect(form1040.getTextField(FORM_1040_FIELDS.line1aWages).getText()).toBe("280,000");
    expect(form1040.getTextField(FORM_1040_FIELDS.line1zTotalWages).getText()).toBe("280,000");
    expect(form1040.getTextField(FORM_1040_FIELDS.line2aTaxExemptInterest).getText()).toBe("250");
    expect(form1040.getTextField(FORM_1040_FIELDS.line2bTaxableInterest).getText()).toBe("4,651");
    expect(form1040.getTextField(FORM_1040_FIELDS.line3aQualifiedDividends).getText()).toBe("6,800");
    expect(form1040.getTextField(FORM_1040_FIELDS.line3bOrdinaryDividends).getText()).toBe("8,200");
    expect(form1040.getTextField(FORM_1040_FIELDS.line7aCapitalGainLoss).getText()).toBe("16,900");
    expect(form1040.getTextField(FORM_1040_FIELDS.line8OtherIncome).getText()).toBe("10,000");
    expect(form1040.getTextField(FORM_1040_FIELDS.line9TotalIncome).getText()).toBe(
      formatIrsDollarString(result.federal.totalIncomeCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line10Adjustments).getText()).toBe(
      formatIrsDollarString(result.federal.adjustmentsCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line11aAgi).getText()).toBe(
      formatIrsDollarString(result.federal.agiCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line11bAgiPage2).getText()).toBe(
      formatIrsDollarString(result.federal.agiCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line12eDeduction).getText()).toBe(
      formatIrsDollarString(result.federal.deductionCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line13aQbiDeduction).getText()).toBe(
      formatIrsDollarString(result.federal.qbiDeductionCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line15TaxableIncome).getText()).toBe(
      formatIrsDollarString(result.federal.taxableIncomeCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line16Tax).getText()).toBe(
      formatIrsDollarString(result.federal.incomeTaxCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line20Schedule3Credits).getText()).toBe("120");
    expect(form1040.getTextField(FORM_1040_FIELDS.line24TotalTax).getText()).toBe(
      formatIrsDollarString(result.federal.totalTaxCents, "wholeDollar"),
    );
    expect(form1040.getTextField(FORM_1040_FIELDS.line25aW2Withholding).getText()).toBe("45,700");
    expect(form1040.getTextField(FORM_1040_FIELDS.line25bForm1099Withholding).getText()).toBe("300");
    expect(form1040.getTextField(FORM_1040_FIELDS.line25dTotalWithholding).getText()).toBe("46,000");
    expect(form1040.getTextField(FORM_1040_FIELDS.line26EstimatedPayments).getText()).toBe("5,000");
    expect(form1040.getTextField(FORM_1040_FIELDS.line33TotalPayments).getText()).toBe("51,000");

    const docSb = await PDFDocument.load(filled.forms.f1040sb!, { parseSpeed: ParseSpeeds.Fastest });
    const formSb = docSb.getForm();
    expect(formSb.getTextField(scheduleBInterestRowFields(0).payer).getText()).toBe("TreasuryDirect");
    expect(formSb.getTextField(scheduleBInterestRowFields(0).amount).getText()).toBe("3,401");
    expect(formSb.getTextField(scheduleBInterestRowFields(1).payer).getText()).toBe("Ally Bank");
    expect(formSb.getTextField(scheduleBInterestRowFields(1).amount).getText()).toBe("1,250");
    expect(formSb.getTextField(SCHEDULE_B_FIELDS.part1Line2TotalInterest).getText()).toBe("4,651");
    expect(formSb.getTextField(SCHEDULE_B_FIELDS.part1Line4TaxableInterest).getText()).toBe("4,651");
    expect(formSb.getTextField(scheduleBDividendRowFields(0).payer).getText()).toBe("Vanguard Brokerage");
    expect(formSb.getTextField(scheduleBDividendRowFields(0).amount).getText()).toBe("8,200");
    expect(formSb.getTextField(SCHEDULE_B_FIELDS.part2Line6TotalDividends).getText()).toBe("8,200");

    const docSd = await PDFDocument.load(filled.forms.f1040sd!, { parseSpeed: ParseSpeeds.Fastest });
    const formSd = docSd.getForm();
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line1bProceeds).getText()).toBe("18,000");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line1bBasis).getText()).toBe("20,500");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line1bAdjustments).getText()).toBe("1,500");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line1bGainLoss).getText()).toBe("-1,000");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line2Proceeds).getText()).toBe("16,000");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line2GainLoss).getText()).toBe("2,500");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line7NetShortTerm).getText()).toBe("1,500");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line8bProceeds).getText()).toBe("55,000");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line8bGainLoss).getText()).toBe("15,000");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line13CapGainDistributions).getText()).toBe("400");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line15NetLongTerm).getText()).toBe("15,400");
    expect(formSd.getTextField(SCHEDULE_D_FIELDS.line16CombinedGainLoss).getText()).toBe("16,900");
    expect(formSd.getCheckBox(SCHEDULE_D_FIELDS.line17BothGainsYes).isChecked()).toBe(true);

    const doc8949 = await PDFDocument.load(filled.forms.f8949!, { parseSpeed: ParseSpeeds.Fastest });
    expect(doc8949.getPageCount()).toBe(3);
    const form8949 = doc8949.getForm();
    expect(form8949.getCheckBox(`f8949.${FORM_8949_PART1_BOX_FIELDS.A}`).isChecked()).toBe(true);
    expect(form8949.getTextField(`f8949.${form8949RowFields(1, 0).description}`).getText()).toBe("100 sh AAPL");
    expect(form8949.getTextField(`f8949.${form8949RowFields(1, 0).code}`).getText()).toBe("W");
    expect(form8949.getTextField(`f8949.${form8949RowFields(1, 0).adjustment}`).getText()).toBe("1,500");
    expect(form8949.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1GainLoss}`).getText()).toBe("-1,000");
    expect(form8949.getCheckBox(`f8949.${FORM_8949_PART2_BOX_FIELDS.D}`).isChecked()).toBe(true);
    expect(form8949.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part2GainLoss}`).getText()).toBe("15,000");
    expect(form8949.getCheckBox(`f8949_2.${FORM_8949_PART1_BOX_FIELDS.H}`).isChecked()).toBe(true);
    expect(form8949.getTextField(`f8949_2.${form8949RowFields(1, 0).description}`).getText()).toBe("0.25 BTC");
    expect(form8949.getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1GainLoss}`).getText()).toBe("2,500");

    const mergedDoc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(mergedDoc.getPageCount()).toBe(9);
    const mergedForm = mergedDoc.getForm();
    expect(mergedForm.getTextField(`f1040.${FORM_1040_FIELDS.line1aWages}`).getText()).toBe("280,000");
    expect(mergedForm.getTextField(`f1040sb.${SCHEDULE_B_FIELDS.part1Line4TaxableInterest}`).getText()).toBe("4,651");
    expect(mergedForm.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line16CombinedGainLoss}`).getText()).toBe("16,900");
    expect(mergedForm.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part2GainLoss}`).getText()).toBe("15,000");
  });

  it("supports flatten=true and integrates cleanly into generateValidatedFilingPacket", async () => {
    const templates = loadRealTemplates();
    const input = makeRich2025Input("cents");
    const result = calculateReturn(input);

    const flat = await fillOfficialIrsForms(input, result, templates, { flatten: true });
    const flatDoc = await PDFDocument.load(flat.pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(flatDoc.getPageCount()).toBe(9);
    expect(flatDoc.getForm().getFields()).toHaveLength(0);

    const packet = await generateValidatedFilingPacket(result, { input, officialTemplates: templates });
    const packetDoc = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(packetDoc.getPageCount()).toBe(12);
    expect(packetDoc.getForm().getTextField(`f1040.${FORM_1040_FIELDS.line1aWages}`).getText()).toBe("280,000.40");
    expect(packet.warnings).toEqual([...RICH_CORE_ONLY_STEPS, NC_WORKSHEET_STEP]);
  }, 30000);

  it("handles Form 8949 overflow (> 11 rows) on the real f8949.pdf template", async () => {
    const templates = loadRealTemplates();
    const lots = Array.from({ length: 13 }, (_, idx) => ({
      id: `lot-${idx}`,
      source: "1099-b" as const,
      broker: "Fidelity",
      description: `10 sh ETF-${idx + 1}`,
      term: "short" as const,
      covered: true,
      proceedsCents: 2_000_00,
      costBasisCents: 1_500_00,
    }));

    const input: TaxReturnInputDraft = { taxYear: 2025, roundingMode: "wholeDollar", capitalLots: lots };
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, { f8949: templates.f8949 });

    expect(filled.warnings.some((w) => w.includes("13 rows"))).toBe(true);
    const doc = await PDFDocument.load(filled.forms.f8949!, { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getPageCount()).toBe(2);
    const form = doc.getForm();
    expect(form.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).toBe("22,000");
    expect(form.getTextField(`f8949_2.${FORM_8949_TOTAL_FIELDS.part1Proceeds}`).getText()).toBe("4,000");
  });

  it("writes Form 8815 exclusion to Schedule B Line 3 and gross interest to Lines 1 and 2 on real f1040sb.pdf", async () => {
    const templates = loadRealTemplates();
    const f8815Bytes = new Uint8Array(readFileSync(resolve(FORMS_DIR, "f8815.pdf")));
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
      form1099Ints: [
        { id: "i1", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_00 },
        { id: "i2", payer: "Ally Bank", box1InterestCents: 500_00 },
      ],
      form8815: {
        totalProceedsCents: 5_000_00,
        interestRedeemedCents: 2_000_00,
        qualifiedHigherEducationExpensesCents: 5_000_00,
        ownerAge24BeforeIssue: true,
      },
    };
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(
      input,
      result,
      { f1040: templates.f1040, f1040sb: templates.f1040sb, f8815: f8815Bytes },
      { strict: true },
    );
    const docSb = await PDFDocument.load(filled.forms.f1040sb!, { parseSpeed: ParseSpeeds.Fastest });
    const formSb = docSb.getForm();
    expect(formSb.getTextField(scheduleBInterestRowFields(0).amount).getText()).toBe("2,000");
    expect(formSb.getTextField(scheduleBInterestRowFields(1).amount).getText()).toBe("500");
    expect(formSb.getTextField(SCHEDULE_B_FIELDS.part1Line2TotalInterest).getText()).toBe("2,500");
    expect(formSb.getTextField(SCHEDULE_B_FIELDS.part1Line3ExcludableInterest).getText()).toBe("2,000");
    expect(formSb.getTextField(SCHEDULE_B_FIELDS.part1Line4TaxableInterest).getText()).toBe("500");
  });
});
