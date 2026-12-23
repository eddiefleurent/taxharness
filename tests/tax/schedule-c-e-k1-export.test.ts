import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import {
  FORM_8801_FIELDS,
  fillOfficialIrsForms,
  formatIrsDollarString,
  mapForm8801Fields,
  mapScheduleCFields,
  mapScheduleEFields,
  mapScheduleRFields,
  type OfficialIrsTemplates,
  SCHEDULE_C_FIELDS,
  SCHEDULE_C_PART_V_ROWS,
  SCHEDULE_E_FIELDS,
  SCHEDULE_E_PART_II_ROWS,
  SCHEDULE_E_PROPERTY_COLUMNS,
  SCHEDULE_R_FIELDS,
} from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type AttachedIrsForm, familyFilingReadiness } from "../../src/tax/index.js";

const FORM_DIR = resolve("assets/forms/2025");
const HAS_TEMPLATES =
  existsSync(resolve(FORM_DIR, "f1040sc.pdf")) &&
  existsSync(resolve(FORM_DIR, "f1040se.pdf")) &&
  existsSync(resolve(FORM_DIR, "f8801.pdf")) &&
  existsSync(resolve(FORM_DIR, "f1040sr.pdf"));

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

function baseTemplates(extra: Partial<OfficialIrsTemplates> = {}): OfficialIrsTemplates {
  return {
    f1040: loadTemplate("f1040"),
    f1040sb: loadTemplate("f1040sb"),
    f1040sd: loadTemplate("f1040sd"),
    f8949: loadTemplate("f8949"),
    f1040s1: loadTemplate("f1040s1"),
    f1040s2: loadTemplate("f1040s2"),
    f1040s3: loadTemplate("f1040s3"),
    ...extra,
  };
}

describe("Schedule C itemized lines, Part V, and multiple businesses", () => {
  it("computes identical AGI and SE tax as aggregate net profit and fills every itemized PDF line", async () => {
    const itemized = parseAndCalc({
      scheduleCBusinesses: [
        {
          owner: "primary",
          principalBusiness: "Software Consulting",
          businessCode: "541511",
          businessName: "Northwind Advisory LLC",
          ein: "12-3456789",
          businessAddress: "100 Main St",
          businessCityStateZip: "Raleigh, NC 27601",
          accountingMethod: "accrual",
          materialParticipation: true,
          startedOrAcquiredInYear: true,
          requiredToFile1099: true,
          filed1099: true,
          grossReceiptsCents: 150_000_00,
          returnsAndAllowancesCents: 5_000_00,
          costOfGoodsSoldCents: 10_000_00,
          otherIncomeCents: 2_000_00,
          advertisingCents: 1_200_00,
          carAndTruckCents: 2_400_00,
          commissionsAndFeesCents: 800_00,
          contractLaborCents: 12_000_00,
          depletionCents: 100_00,
          depreciationCents: 3_000_00,
          employeeBenefitProgramsCents: 500_00,
          insuranceCents: 1_500_00,
          interestMortgageCents: 600_00,
          interestOtherCents: 400_00,
          legalAndProfessionalCents: 2_500_00,
          officeExpenseCents: 900_00,
          pensionAndProfitSharingCents: 1_000_00,
          rentVehiclesMachineryCents: 700_00,
          rentOtherPropertyCents: 6_000_00,
          repairsAndMaintenanceCents: 450_00,
          suppliesCents: 650_00,
          taxesAndLicensesCents: 1_100_00,
          travelCents: 1_800_00,
          deductibleMealsCents: 750_00,
          utilitiesCents: 1_300_00,
          wagesCents: 4_000_00,
          energyEfficientBuildingsCents: 250_00,
          otherExpenses: [
            { description: "Cloud hosting", amountCents: 2_200_00 },
            { description: "Software subscriptions", amountCents: 1_400_00 },
            { description: "Domain renewals", amountCents: 400_00 },
          ],
          homeOfficeCents: 1_500_00,
          homeTotalSquareFeet: 2000,
          homeBusinessSquareFeet: 300,
        },
        {
          owner: "primary",
          principalBusiness: "Technical Writing",
          businessName: "Second Pen Press",
          grossReceiptsCents: 25_000_00,
          suppliesCents: 1_000_00,
          otherExpenses: [{ description: "Editing software", amountCents: 500_00 }],
        },
      ],
    });

    const expectedBiz1Net = 87_600_00;
    const expectedBiz2Net = 23_500_00;
    const expectedTotalNet = expectedBiz1Net + expectedBiz2Net;
    const aggregate = parseAndCalc({ scheduleCNetProfitCents: expectedTotalNet });

    expect(itemized.result.federal.scheduleCNetProfitCents).toBe(expectedTotalNet);
    expect(itemized.result.federal.seTaxCents).toBe(aggregate.result.federal.seTaxCents);
    expect(itemized.result.federal.agiCents).toBe(aggregate.result.federal.agiCents);
    expect(itemized.result.federal.totalTaxCents).toBe(aggregate.result.federal.totalTaxCents);

    const mapped = mapScheduleCFields(itemized.input, itemized.result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.extraCopies).toHaveLength(1);
    expect(mapped.text[SCHEDULE_C_FIELDS.lineAPrincipalBusiness]).toBe("Software Consulting");
    expect(mapped.text[SCHEDULE_C_FIELDS.lineBBusinessCode]).toBe("541511");
    expect(mapped.text[SCHEDULE_C_FIELDS.lineCBusinessName]).toBe("Northwind Advisory LLC");
    expect(mapped.text[SCHEDULE_C_FIELDS.lineDEin]).toBe("123456789");
    expect(mapped.checkboxes[SCHEDULE_C_FIELDS.accountingAccrual]).toBe(true);
    expect(mapped.text[SCHEDULE_C_FIELDS.line1GrossReceipts]).toBe("150,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line2ReturnsAllowances]).toBe("5,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line4CostOfGoodsSold]).toBe("10,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line6OtherIncome]).toBe("2,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line7GrossIncome]).toBe("137,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line8Advertising]).toBe("1,200");
    expect(mapped.text[SCHEDULE_C_FIELDS.line11ContractLabor]).toBe("12,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line17LegalProfessional]).toBe("2,500");
    expect(mapped.text[SCHEDULE_C_FIELDS.line24bDeductibleMeals]).toBe("750");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27aEnergyEfficient]).toBe("250");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27bOtherExpenses]).toBe("4,000");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[0].desc]).toBe("Cloud hosting");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[2].amount]).toBe("400");
    expect(mapped.text[SCHEDULE_C_FIELDS.line48TotalOtherExpenses]).toBe("4,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line28TotalExpenses]).toBe("47,900");
    expect(mapped.text[SCHEDULE_C_FIELDS.line30HomeOffice]).toBe("1,500");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("87,600");
    expect(mapped.extraCopies?.[0]?.values.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("23,500");

    if (!HAS_TEMPLATES) return;
    const filled = await fillOfficialIrsForms(
      itemized.input,
      itemized.result,
      baseTemplates({ f1040sc: loadTemplate("f1040sc"), f1040sse: loadTemplate("f1040sse"), f8995: loadTemplate("f8995") }),
      { strict: true },
    );
    expect(filled.diagnostics).toEqual([]);
    const scDoc = await PDFDocument.load(filled.forms.f1040sc!, { parseSpeed: ParseSpeeds.Fastest });
    expect(scDoc.getPageCount()).toBe(4);
    const scForm = scDoc.getForm();
    expect(scForm.getTextField(`f1040sc.${SCHEDULE_C_FIELDS.line8Advertising}`).getText()).toBe("1,200");
    expect(scForm.getTextField(`f1040sc.${SCHEDULE_C_FIELDS.line27aEnergyEfficient}`).getText()).toBe("250");
    expect(scForm.getTextField(`f1040sc.${SCHEDULE_C_FIELDS.line48TotalOtherExpenses}`).getText()).toBe("4,000");
    expect(scForm.getTextField(`f1040sc.${SCHEDULE_C_FIELDS.line31NetProfit}`).getText()).toBe("87,600");
    expect(scForm.getTextField(`f1040sc_primary_biz2.${SCHEDULE_C_FIELDS.lineCBusinessName}`).getText()).toBe("Second Pen Press");
    expect(scForm.getTextField(`f1040sc_primary_biz2.${SCHEDULE_C_FIELDS.line31NetProfit}`).getText()).toBe("23,500");
  });
});

describe("Schedule E itemized rental expenses and Part II K-1 placement", () => {
  it("places K-1 partnership and S-corp income in Page 2 Part II and never in Part I Row A", async () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Tech Corp", box1WagesCents: 180_000_00, box2FedWithheldCents: 30_000_00 }],
      k1s: [
        { entityName: "Summit Ventures LP", entityType: "P", ein: "98-7654321", passiveIncomeCents: 15_000_00, passiveLossCents: 0 },
        {
          entityName: "Apex Advisory S-Corp",
          entityType: "S",
          ein: "45-6789012",
          nonpassiveIncomeCents: 40_000_00,
          section179Cents: 5_000_00,
          basisComputationRequired: true,
        },
      ],
    });

    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(50_000_00);
    const mapped = mapScheduleEFields(input, result);
    expect(mapped.divergence).toBeUndefined();

    expect(mapped.text[SCHEDULE_E_PROPERTY_COLUMNS[0].address]).toBeUndefined();
    expect(mapped.text[SCHEDULE_E_FIELDS.line26PartOneTotal]).toBeUndefined();

    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[0].name]).toBe("Summit Ventures LP");
    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[0].code]).toBe("P");
    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[0].ein]).toBe("98-7654321");
    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[0].passiveIncome]).toBe("15,000");

    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[1].name]).toBe("Apex Advisory S-Corp");
    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[1].code]).toBe("S");
    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[1].nonpassiveIncome]).toBe("40,000");
    expect(mapped.text[SCHEDULE_E_PART_II_ROWS[1].section179]).toBe("5,000");
    expect(mapped.checkboxes[SCHEDULE_E_PART_II_ROWS[1].basisRequired]).toBe(true);

    expect(mapped.text[SCHEDULE_E_FIELDS.line29aPassiveIncomeTotal]).toBe("15,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line29aNonpassiveIncomeTotal]).toBe("40,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line29bSection179Total]).toBe("5,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line30TotalK1Income]).toBe("55,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line31TotalK1Losses]).toBe("5,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line32PartTwoTotal]).toBe("50,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss]).toBe("50,000");

    if (!HAS_TEMPLATES) return;
    const filled = await fillOfficialIrsForms(
      input,
      result,
      baseTemplates({ f1040se: loadTemplate("f1040se"), f8960: loadTemplate("f8960"), f8995a: loadTemplate("f8995a") }),
      { strict: true },
    );
    expect(filled.diagnostics).toEqual([]);
    const seDoc = await PDFDocument.load(filled.forms.f1040se!, { parseSpeed: ParseSpeeds.Fastest });
    const seForm = seDoc.getForm();
    expect(seForm.getTextField(SCHEDULE_E_PROPERTY_COLUMNS[0].address).getText() ?? "").toBe("");
    expect(seForm.getTextField(SCHEDULE_E_PART_II_ROWS[0].name).getText()).toBe("Summit Ventures LP");
    expect(seForm.getTextField(SCHEDULE_E_FIELDS.line32PartTwoTotal).getText()).toBe("50,000");
    expect(seForm.getTextField(SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss).getText()).toBe("50,000");
  });

  it("fills itemized Schedule E rental lines 5-19 together with Part II K-1s and reconciles Line 41", async () => {
    const { input, result } = parseAndCalc({
      scheduleEProperties: [
        {
          address: "42 Oak St, Raleigh, NC 27601",
          propertyType: "1",
          fairRentalDays: 365,
          personalUseDays: 0,
          rentsReceivedCents: 36_000_00,
          advertisingCents: 300_00,
          autoAndTravelCents: 400_00,
          cleaningAndMaintenanceCents: 900_00,
          commissionsCents: 500_00,
          insuranceCents: 1_800_00,
          legalAndProfessionalCents: 600_00,
          managementFeesCents: 2_400_00,
          mortgageInterestCents: 8_000_00,
          otherInterestCents: 200_00,
          repairsCents: 1_500_00,
          suppliesCents: 350_00,
          taxesCents: 3_200_00,
          utilitiesCents: 1_100_00,
          depreciationCents: 4_500_00,
          otherExpenseDescription: "HOA dues",
          otherExpensesCents: 1_250_00,
        },
      ],
      k1s: [
        {
          entityName: "Harbor Partners LP",
          entityType: "P",
          ein: "11-2233445",
          nonpassiveIncomeCents: 12_000_00,
          nonpassiveLossCents: 2_000_00,
        },
      ],
    });

    const expectedRentalNet = 9_000_00;
    const expectedK1Net = 10_000_00;
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(expectedRentalNet + expectedK1Net);

    const mapped = mapScheduleEFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    const colA = SCHEDULE_E_PROPERTY_COLUMNS[0];
    expect(mapped.text[colA.address]).toBe("42 Oak St, Raleigh, NC 27601");
    expect(mapped.text[colA.fairRentalDays]).toBe("365");
    expect(mapped.text[colA.line5Advertising]).toBe("300");
    expect(mapped.text[colA.line12MortgageInterest]).toBe("8,000");
    expect(mapped.text[colA.line18Depreciation]).toBe("4,500");
    expect(mapped.text[SCHEDULE_E_FIELDS.line19OtherDescription]).toBe("HOA dues");
    expect(mapped.text[colA.line19OtherExpenses]).toBe("1,250");
    expect(mapped.text[colA.line20TotalExpenses]).toBe("27,000");
    expect(mapped.text[colA.line21Net]).toBe("9,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line23cTotalMortgageInterest]).toBe("8,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line23dTotalDepreciation]).toBe("4,500");
    expect(mapped.text[SCHEDULE_E_FIELDS.line26PartOneTotal]).toBe("9,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line32PartTwoTotal]).toBe("10,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss]).toBe("19,000");

    if (!HAS_TEMPLATES) return;
    const filled = await fillOfficialIrsForms(
      input,
      result,
      baseTemplates({ f1040se: loadTemplate("f1040se"), f8995: loadTemplate("f8995") }),
      { strict: true },
    );
    expect(filled.diagnostics).toEqual([]);
    const seDoc = await PDFDocument.load(filled.forms.f1040se!, { parseSpeed: ParseSpeeds.Fastest });
    const seForm = seDoc.getForm();
    expect(seForm.getTextField(colA.line12MortgageInterest).getText()).toBe("8,000");
    expect(seForm.getTextField(colA.line18Depreciation).getText()).toBe("4,500");
    expect(seForm.getTextField(SCHEDULE_E_FIELDS.line26PartOneTotal).getText()).toBe("9,000");
    expect(seForm.getTextField(SCHEDULE_E_FIELDS.line32PartTwoTotal).getText()).toBe("10,000");
    expect(seForm.getTextField(SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss).getText()).toBe("19,000");
  });
});

describe("Form 8801 and Schedule R official PDF maps", () => {
  it("fills Form 8801 Part II lines 19-26 and suppresses manual Form 8801 step when attached", async () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 200_000_00, box2FedWithheldCents: 35_000_00 }],
      priorYearAmtCreditCents: 8_000_00,
    });

    expect(result.federal.priorYearAmtCreditUsedCents).toBeGreaterThan(0);
    const mapped = mapForm8801Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8801_FIELDS.line19PriorCarryforward]).toBe("8,000");
    expect(mapped.text[FORM_8801_FIELDS.line21AvailableCredit]).toBe("8,000");
    expect(mapped.text[FORM_8801_FIELDS.line25MinimumTaxCredit]).toBe(
      formatIrsDollarString(result.federal.priorYearAmtCreditUsedCents, "wholeDollar"),
    );

    const attached = new Set<AttachedIrsForm>(["f1040s3", "f6251", "f8801"]);
    const stepsWithAttached = familyFilingReadiness(input, result, attached).manualSteps.map((s) => s.code);
    expect(stepsWithAttached).not.toContain("SCHEDULE_3_LINE_20");

    if (!HAS_TEMPLATES) return;
    const filled = await fillOfficialIrsForms(
      input,
      result,
      baseTemplates({ f6251: loadTemplate("f6251"), f8801: loadTemplate("f8801") }),
      { strict: true },
    );
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f8801");
    const doc = await PDFDocument.load(filled.forms.f8801!, { parseSpeed: ParseSpeeds.Fastest });
    const form = doc.getForm();
    expect(form.getTextField(FORM_8801_FIELDS.line19PriorCarryforward).getText()).toBe("8,000");
    expect(form.getTextField(FORM_8801_FIELDS.line25MinimumTaxCredit).getText()).toBe(mapped.text[FORM_8801_FIELDS.line25MinimumTaxCredit]);
  });

  it("fills Schedule R Part I checkbox and Part III lines 10-22 and suppresses manual Schedule R step when attached", async () => {
    const { input, result } = parseAndCalc({
      filingStatus: "single",
      primaryAge: 60,
      form1099Rs: [
        {
          id: "r-dis",
          payer: "Disability Trust",
          box1GrossDistributionCents: 16_500_00,
          box2aTaxableAmountCents: 16_500_00,
          box7DistributionCode: "3",
          disabilityBeforeMinimumRetirementAge: true,
        },
      ],
      scheduleR: { primaryDisabled: true, nontaxablePensionAndDisabilityCents: 100_00 },
    });

    expect(result.federal.scheduleRCreditCents ?? 0).toBeGreaterThan(0);
    const mapped = mapScheduleRFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.checkboxes[SCHEDULE_R_FIELDS.box2SingleDisabled]).toBe(true);
    expect(mapped.text[SCHEDULE_R_FIELDS.line10InitialAmount]).toBe("5,000");
    expect(mapped.text[SCHEDULE_R_FIELDS.line11TaxableDisabilityIncome]).toBe("16,500");
    expect(mapped.text[SCHEDULE_R_FIELDS.line12SmallerOf10Or11]).toBe("5,000");
    expect(mapped.text[SCHEDULE_R_FIELDS.line13bNontaxablePensions]).toBe("100");
    expect(mapped.text[SCHEDULE_R_FIELDS.line15AgiLimit]).toBe("7,500");
    expect(mapped.text[SCHEDULE_R_FIELDS.line22Credit]).toBe(
      formatIrsDollarString(result.federal.scheduleRCreditCents ?? 0, "wholeDollar"),
    );

    const attached = new Set<AttachedIrsForm>(["f1040s3", "f1040sr"]);
    const stepsWithAttached = familyFilingReadiness(input, result, attached).manualSteps.map((s) => s.code);
    expect(stepsWithAttached).not.toContain("SCHEDULE_3_LINE_20");

    if (!HAS_TEMPLATES) return;
    const filled = await fillOfficialIrsForms(input, result, baseTemplates({ f1040sr: loadTemplate("f1040sr") }), { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f1040sr");
    const doc = await PDFDocument.load(filled.forms.f1040sr!, { parseSpeed: ParseSpeeds.Fastest });
    const form = doc.getForm();
    expect(form.getCheckBox(SCHEDULE_R_FIELDS.box2SingleDisabled).isChecked()).toBe(true);
    expect(form.getTextField(SCHEDULE_R_FIELDS.line10InitialAmount).getText()).toBe("5,000");
    expect(form.getTextField(SCHEDULE_R_FIELDS.line22Credit).getText()).toBe(mapped.text[SCHEDULE_R_FIELDS.line22Credit]);
  });

  it("reconciles Form 8582 for structured passive rental losses and Schedule E for equal passive K-1 income/loss", () => {
    const passiveLoss = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 200_000_00, box2FedWithheldCents: 30_000_00 }],
      scheduleEProperties: [
        {
          address: "10 Elm St",
          propertyType: "1",
          fairRentalDays: 365,
          personalUseDays: 0,
          rentsReceivedCents: 10_000_00,
          mortgageInterestCents: 25_000_00,
          activeRentalParticipation: true,
        },
      ],
    });
    expect(passiveLoss.result.federal.passiveLossDisallowedCents).toBeGreaterThan(0);
    const f8582 = mapForm8582Fields(passiveLoss.input, passiveLoss.result);
    expect(f8582.divergence).toBeUndefined();

    const nettedK1 = parseAndCalc({
      k1s: [{ entityName: "Balanced Passive LP", entityType: "P", passiveIncomeCents: 5_000_00, passiveLossCents: 5_000_00 }],
    });
    expect(nettedK1.result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    const se = mapScheduleEFields(nettedK1.input, nettedK1.result);
    expect(se.divergence).toBeUndefined();
  });
});
