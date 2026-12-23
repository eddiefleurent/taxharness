import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  FORM_982_FIELDS,
  FORM_4562_FIELDS,
  FORM_6781_FIELDS,
  fillOfficialIrsForms,
  formatIrsDollarString,
  mapForm982Fields,
  mapForm4562Fields,
  mapForm6781Fields,
  mapSchedule1Fields,
  mapScheduleAFields,
  mapScheduleCFields,
  mapScheduleDFields,
  type OfficialIrsTemplates,
  SCHEDULE_1_FIELDS,
  SCHEDULE_A_FIELDS,
  SCHEDULE_C_FIELDS,
  SCHEDULE_D_FIELDS,
} from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const REQUIRED_TEMPLATES = [
  "f1040",
  "f1040s1",
  "f1040s2",
  "f1040sa",
  "f1040sb",
  "f1040sc",
  "f1040sd",
  "f1040sse",
  "f4562",
  "f6781",
  "f8949",
  "f8995",
  "f982",
] as const;
const HAS_TEMPLATES = REQUIRED_TEMPLATES.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`)));

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 150_000_00, box2FedWithheldCents: 20_000_00 }],
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

describe("AcroForm parity for 8 business and investor tax breaks", () => {
  it("maps Schedule C mileage/meals/startup, Form 4562 Part VI, Schedule A line 8d, Schedule D 4/11, Schedule 1 4/8a/8z, Form 6781, and Form 982", () => {
    const { input, result } = parseAndCalc({
      scheduleCBusinesses: [
        {
          businessName: "Acme Design Studio",
          grossReceiptsCents: 80_000_00,
          vehicleMethod: "standard_mileage",
          businessMiles: 4_000,
          grossMealsCents: 1_840_00,
          applyMealsFiftyPercentCap: true,
          startupCosts: { totalCostCents: 12_000_00, placedInServiceDate: "2025-01-01", priorAmortizationCents: 0 },
        },
      ],
      nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: 10_000_00 },
      form6781: { netSection1256GainLossCents: 25_000_00, mixedStraddleElection: true },
      section1244: { losses: [{ description: "Startup Inc", costBasisCents: 60_000_00, proceedsCents: 0, term: "long" }] },
      form982: {
        canceledDebtCents: 25_000_00,
        liabilitiesBeforeDischargeCents: 100_000_00,
        assetsFmvBeforeDischargeCents: 85_000_00,
        insolvency: true,
        nolReductionCents: 15_000_00,
      },
    });
    expect(result.invariants).toEqual([]);

    const sc = mapScheduleCFields(input, result);
    expect(sc.text[SCHEDULE_C_FIELDS.line9CarAndTruck]).toBe(formatIrsDollarString(2_800_00, "wholeDollar"));
    expect(sc.text[SCHEDULE_C_FIELDS.line24bDeductibleMeals]).toBe(formatIrsDollarString(920_00, "wholeDollar"));

    const f4562 = mapForm4562Fields(input, result);
    expect(f4562.text[FORM_4562_FIELDS.line44TotalAmortization]).toBe(formatIrsDollarString(467_00, "wholeDollar"));

    const f6781 = mapForm6781Fields(input, result);
    expect(f6781.checkboxes[FORM_6781_FIELDS.boxAMixedStraddle]).toBe(true);
    expect(f6781.text[FORM_6781_FIELDS.line7NetGainLoss]).toBe(formatIrsDollarString(25_000_00, "wholeDollar"));
    expect(f6781.text[FORM_6781_FIELDS.line8ShortTerm]).toBe(formatIrsDollarString(10_000_00, "wholeDollar"));
    expect(f6781.text[FORM_6781_FIELDS.line9LongTerm]).toBe(formatIrsDollarString(15_000_00, "wholeDollar"));

    const sd = mapScheduleDFields(input, result);
    expect(sd.text[SCHEDULE_D_FIELDS.line4Form6252And8824ShortTerm]).toBe(formatIrsDollarString(10_000_00, "wholeDollar"));
    expect(sd.text[SCHEDULE_D_FIELDS.line11Form4797]).toBe(formatIrsDollarString(5_000_00, "wholeDollar"));

    const f982 = mapForm982Fields(input, result);
    expect(f982.checkboxes[FORM_982_FIELDS.line1bInsolvency]).toBe(true);
    expect(f982.text[FORM_982_FIELDS.line2TotalExcluded]).toBe(formatIrsDollarString(15_000_00, "wholeDollar"));
    expect(f982.text[FORM_982_FIELDS.line6NolReduction]).toBe(formatIrsDollarString(15_000_00, "wholeDollar"));

    const s1 = mapSchedule1Fields(input, result);
    expect(s1.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe(formatIrsDollarString(-50_000_00, "wholeDollar"));
    expect(s1.text[SCHEDULE_1_FIELDS.line8aNetOperatingLoss]).toBe(formatIrsDollarString(10_000_00, "wholeDollar"));
    expect(s1.text[SCHEDULE_1_FIELDS.line8zOtherIncome]).toBe(formatIrsDollarString(10_000_00, "wholeDollar"));

    const pmi2026 = parseAndCalc({
      taxYear: 2026,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 102_500_00, box2FedWithheldCents: 15_000_00 }],
      scheduleA: {
        stateAndLocalTaxesCents: 10_000_00,
        mortgageInterestCents: 15_000_00,
        mortgageInsurancePremiumsCents: 2_400_00,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    });
    const sa = mapScheduleAFields(pmi2026.input, pmi2026.result);
    expect(sa.text[SCHEDULE_A_FIELDS.line8dMortgageInsurance]).toBe(formatIrsDollarString(1_680_00, "wholeDollar"));
  });

  it.skipIf(!HAS_TEMPLATES)(
    "fills official 2025 IRS PDFs for Schedule C, Form 4562, Schedule D, Schedule 1, Form 6781, and Form 982 with zero reconciliation issues",
    async () => {
      const { input, result } = parseAndCalc({
        scheduleCBusinesses: [
          {
            businessName: "Acme Design Studio",
            grossReceiptsCents: 80_000_00,
            vehicleMethod: "standard_mileage",
            businessMiles: 4_000,
            grossMealsCents: 1_840_00,
            applyMealsFiftyPercentCap: true,
            startupCosts: { totalCostCents: 12_000_00, placedInServiceDate: "2025-01-01", priorAmortizationCents: 0 },
          },
        ],
        nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: 10_000_00 },
        form6781: { netSection1256GainLossCents: 25_000_00, mixedStraddleElection: true },
        form982: {
          canceledDebtCents: 25_000_00,
          liabilitiesBeforeDischargeCents: 100_000_00,
          assetsFmvBeforeDischargeCents: 85_000_00,
          insolvency: true,
          nolReductionCents: 15_000_00,
        },
      });
      const templates: OfficialIrsTemplates = {};
      for (const key of REQUIRED_TEMPLATES) {
        templates[key] = loadTemplate(key);
      }

      const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
      expect(filled.attachedForms.includes("f1040sc")).toBe(true);
      expect(filled.attachedForms.includes("f4562")).toBe(true);
      expect(filled.attachedForms.includes("f1040s1")).toBe(true);
      expect(filled.attachedForms.includes("f6781")).toBe(true);
      expect(filled.attachedForms.includes("f982")).toBe(true);

      const readText = async (formKey: keyof NonNullable<typeof filled.forms>, fieldName: string) => {
        const bytes = filled.forms?.[formKey];
        if (!bytes) throw new Error(`Missing filled ${formKey}`);
        const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
        const field = doc.getForm().getField(fieldName);
        if (!(field instanceof PDFTextField)) throw new Error(`Expected text field ${fieldName}`);
        return field.getText() ?? "";
      };

      const readChecked = async (formKey: keyof NonNullable<typeof filled.forms>, fieldName: string) => {
        const bytes = filled.forms?.[formKey];
        if (!bytes) throw new Error(`Missing filled ${formKey}`);
        const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
        const field = doc.getForm().getField(fieldName);
        if (!(field instanceof PDFCheckBox)) throw new Error(`Expected checkbox ${fieldName}`);
        return field.isChecked();
      };

      expect(await readText("f1040sc", SCHEDULE_C_FIELDS.line9CarAndTruck)).toBe("2,800");
      expect(await readText("f1040sc", SCHEDULE_C_FIELDS.line24bDeductibleMeals)).toBe("920");
      expect(await readText("f4562", FORM_4562_FIELDS.line44TotalAmortization)).toBe("467");
      expect(await readChecked("f6781", FORM_6781_FIELDS.boxAMixedStraddle)).toBe(true);
      expect(await readText("f6781", FORM_6781_FIELDS.line8ShortTerm)).toBe("10,000");
      expect(await readText("f6781", FORM_6781_FIELDS.line9LongTerm)).toBe("15,000");
      expect(await readText("f1040sd", SCHEDULE_D_FIELDS.line4Form6252And8824ShortTerm)).toBe("10,000");
      expect(await readText("f1040sd", SCHEDULE_D_FIELDS.line11Form4797)).toBe("15,000");
      expect(await readChecked("f982", FORM_982_FIELDS.line1bInsolvency)).toBe(true);
      expect(await readText("f982", FORM_982_FIELDS.line2TotalExcluded)).toBe("15,000");
      expect(await readText("f1040s1", SCHEDULE_1_FIELDS.line8aNetOperatingLoss)).toBe("10,000");
    },
  );
});
