import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFCheckBox, PDFDocument, PDFName, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapSchedule1Fields } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleFFields, SCHEDULE_F_FIELDS } from "../../src/export/federal/f1040sf-fields.js";
import { FORM_2106_FIELDS, mapForm2106Fields } from "../../src/export/federal/f2106-fields.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = join(process.cwd(), "assets", "forms", "2025");
const HAS_PDFS = existsSync(join(FORM_DIR, "f1040sf.pdf")) && existsSync(join(FORM_DIR, "f2106.pdf"));

function readCheckBox(field: PDFCheckBox): boolean {
  const v = field.acroField.dict.get(PDFName.of("V"));
  return v instanceof PDFName && v.decodeText() !== "Off";
}

async function fillAndReadBack(templateFile: string, values: FormFieldValues): Promise<FormFieldValues> {
  const bytes = await readFile(join(FORM_DIR, templateFile));
  const doc = await PDFDocument.load(bytes);
  const form = doc.getForm();
  for (const [name, text] of Object.entries(values.text)) {
    form.getTextField(name).setText(text);
  }
  for (const [name, checked] of Object.entries(values.checkboxes)) {
    const cb = form.getCheckBox(name);
    if (checked) cb.check();
    else cb.uncheck();
  }
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved);
  const rForm = reloaded.getForm();
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};
  for (const field of rForm.getFields()) {
    const name = field.getName();
    if (field instanceof PDFTextField) {
      const val = field.getText();
      if (val !== undefined && val !== "") text[name] = val;
    } else if (field instanceof PDFCheckBox) {
      if (readCheckBox(field)) checkboxes[name] = true;
    }
  }
  return { text, checkboxes, warnings: [] };
}

describe.skipIf(!HAS_PDFS)("Schedule F Part III and Form 2106 Part II AcroForm fill-and-readback", () => {
  it("fills and reads back all 18 Schedule F Page 2 Part III fields while leaving Cash Part I blank", async () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      scheduleF: {
        principalCropOrActivity: "Soybeans",
        activityCode: "111110",
        accountingMethod: "accrual",
        materialParticipation: true,
        accrualPartIII: {
          salesCents: 150_000_00,
          cooperativeDistributionsTotalCents: 5_000_00,
          cooperativeDistributionsTaxableCents: 4_200_00,
          agProgramPaymentsTotalCents: 8_000_00,
          agProgramPaymentsTaxableCents: 7_500_00,
          cccLoansElectionCents: 3_000_00,
          cccLoansForfeitedCents: 2_500_00,
          cccLoansForfeitedTaxableCents: 2_000_00,
          cropInsuranceProceedsCents: 4_500_00,
          customHireIncomeCents: 1_800_00,
          otherIncomeCents: 1_000_00,
          beginningInventoryCents: 30_000_00,
          costOfPurchasesCents: 22_000_00,
          endingInventoryCents: 28_000_00,
        },
        conservationExpensesCents: 12_000_00,
        otherFarmExpensesCents: 45_000_00,
      },
    });
    const result = calculateReturn(input);
    const mapped = mapScheduleFFields(input, result);
    expect(mapped.divergence).toBeUndefined();

    const readback = await fillAndReadBack("f1040sf.pdf", mapped);
    const F = SCHEDULE_F_FIELDS;
    expect(readback.checkboxes[F.accountingAccrual]).toBe(true);
    expect(readback.checkboxes[F.accountingCash]).toBeUndefined();
    expect(readback.text[F.line1aPurchasedLivestockSales]).toBeUndefined();
    expect(readback.text[F.line2RaisedSales]).toBeUndefined();
    expect(readback.text[F.line9GrossIncome]).toBeUndefined();

    expect(readback.text[F.line37Sales]).toBe("150,000");
    expect(readback.text[F.line38aCooperativeTotal]).toBe("5,000");
    expect(readback.text[F.line38bCooperativeTaxable]).toBe("4,200");
    expect(readback.text[F.line39aAgProgramsTotal]).toBe("8,000");
    expect(readback.text[F.line39bAgProgramsTaxable]).toBe("7,500");
    expect(readback.text[F.line40aCccLoansElection]).toBe("3,000");
    expect(readback.text[F.line40bCccLoansForfeited]).toBe("2,500");
    expect(readback.text[F.line40cCccLoansForfeitedTaxable]).toBe("2,000");
    expect(readback.text[F.line41CropInsurance]).toBe("4,500");
    expect(readback.text[F.line42CustomHire]).toBe("1,800");
    expect(readback.text[F.line43OtherIncome]).toBe("1,000");
    expect(readback.text[F.line44SubtotalIncome]).toBe("174,000");
    expect(readback.text[F.line45BeginningInventory]).toBe("30,000");
    expect(readback.text[F.line46CostOfPurchases]).toBe("22,000");
    expect(readback.text[F.line47TotalInventory]).toBe("52,000");
    expect(readback.text[F.line48EndingInventory]).toBe("28,000");
    expect(readback.text[F.line49CostOfProductsSold]).toBe("24,000");
    expect(readback.text[F.line50GrossIncome]).toBe("150,000");
    expect(readback.text[F.line34NetFarmProfit]).toBe("93,000");

    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f1040sf: readback, f1040s1: mapSchedule1Fields(input, result) }, issues, input);
    expect(issues).toEqual([]);

    const tampered: FormFieldValues = { ...readback, text: { ...readback.text, [F.line50GrossIncome]: "149,000" } };
    const tamperIssues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f1040sf: tampered }, tamperIssues, input);
    expect(tamperIssues.some((i) => i.field === F.line50GrossIncome)).toBe(true);
  });

  it("fills and reads back Form 2106 Occupation and Page 2 Part II Section A, B, and C fields", async () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "US Army Reserve", box1WagesCents: 72_000_00, box2FedWithheldCents: 10_000_00 }],
      form2106: {
        category: "reservist",
        occupation: "Army Reserve Logistics Officer",
        reservistMilesFromHome: 220,
        parkingAndTollsCents: 180_00,
        travelExpensesCents: 900_00,
        vehicleExpenses: {
          availableForPersonalUseOffDuty: true,
          anotherVehicleAvailableForPersonalUse: false,
          hasEvidenceToSupportDeduction: true,
          evidenceIsWritten: true,
          vehicles: [
            {
              datePlacedInService: "2022-04-12",
              method: "standard_mileage",
              totalMiles: 10_000,
              businessMiles: 3_000,
              averageDailyCommutingMiles: 14,
              commutingMiles: 2_800,
            },
            {
              datePlacedInService: "2024-08-05",
              method: "actual",
              totalMiles: 8_000,
              businessMiles: 2_000,
              averageDailyCommutingMiles: 0,
              commutingMiles: 0,
              gasOilRepairsInsuranceCents: 3_200_00,
              vehicleRentalsCents: 1_000_00,
              inclusionAmountCents: 200_00,
              employerProvidedVehicleValueCents: 400_00,
            },
          ],
        },
      },
    });
    const result = calculateReturn(input);
    const mapped = mapForm2106Fields(input, result);
    expect(mapped.divergence).toBeUndefined();

    const readback = await fillAndReadBack("f2106.pdf", mapped);
    const F = FORM_2106_FIELDS;
    expect(readback.text[F.occupation]).toBe("Army Reserve Logistics Officer");
    expect(readback.text[F.line11DateMonthColA]).toBe("04");
    expect(readback.text[F.line11DateDayColA]).toBe("12");
    expect(readback.text[F.line11DateYearColA]).toBe("2022");
    expect(readback.text[F.line11DateMonthColB]).toBe("08");
    expect(readback.text[F.line11DateDayColB]).toBe("05");
    expect(readback.text[F.line11DateYearColB]).toBe("2024");
    expect(readback.text[F.line12TotalMilesColA]).toBe("10000");
    expect(readback.text[F.line13BusinessMilesColA]).toBe("3000");
    expect(readback.text[F.line14BusinessPercentColA]).toBe("30.00");
    expect(readback.text[F.line17OtherMilesColA]).toBe("4200");
    expect(readback.checkboxes[F.line18PersonalOffDutyYes]).toBe(true);
    expect(readback.checkboxes[F.line19AnotherVehicleNo]).toBe(true);
    expect(readback.checkboxes[F.line20HasEvidenceYes]).toBe(true);
    expect(readback.checkboxes[F.line21WrittenEvidenceYes]).toBe(true);
    expect(readback.text[F.line22StandardMileage]).toBe("2,100");
    expect(readback.text[F.line26SubtotalColB]).toBe("4,400");
    expect(readback.text[F.line27BusinessPortionColB]).toBe("1,100");
    expect(readback.text[F.line29TotalActualColB]).toBe("1,100");
    expect(readback.text[F.line1VehicleColA]).toBe("3,200");

    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f2106: readback }, issues, input);
    expect(issues).toEqual([]);

    const tampered: FormFieldValues = { ...readback, text: { ...readback.text, [F.line1VehicleColA]: "3,100" } };
    const tamperIssues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f2106: tampered }, tamperIssues, input);
    expect(tamperIssues.some((i) => i.field === F.line1VehicleColA)).toBe(true);
  });
});
