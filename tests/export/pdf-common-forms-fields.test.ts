import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  FORM_7206_FIELDS,
  FORM_8880_FIELDS,
  FORM_8995_FIELDS,
  FORM_8995A_FIELDS,
  fillOfficialIrsForms,
  form8995TradeRowFields,
  formatIrsDollarString,
  mapForm7206Fields,
  mapForm8880Fields,
  mapForm8995AFields,
  mapForm8995Fields,
  mapScheduleCFields,
  mapScheduleEFields,
  mapScheduleSeFields,
  type OfficialIrsTemplates,
  SCHEDULE_C_FIELDS,
  SCHEDULE_E_FIELDS,
  SCHEDULE_SE_FIELDS,
} from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type AttachedIrsForm, familyFilingReadiness } from "../../src/tax/index.js";

const FORM_DIR = resolve("assets/forms/2025");
const HAS_TEMPLATES = existsSync(resolve(FORM_DIR, "f1040.pdf"));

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

describe("2025 common supporting form PDF field mappers", () => {
  it("maps Schedule C with home office and creates a spouse copy on joint returns", () => {
    const { input, result } = parseAndCalc({
      filingStatus: "mfj",
      scheduleCNetProfitCents: 60_000_00,
      spouseScheduleCNetProfitCents: 25_000_00,
      homeOffice: { squareFeet: 200, owner: "primary" },
    });
    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_FIELDS.line1GrossReceipts]).toBe("60,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line30bBusinessSqFt]).toBe("200");
    expect(mapped.text[SCHEDULE_C_FIELDS.line30HomeOffice]).toBe("1,000");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("59,000");
    expect(mapped.checkboxes[SCHEDULE_C_FIELDS.accountingCash]).toBe(true);
    expect(mapped.extraCopies).toHaveLength(1);
    expect(mapped.extraCopies?.[0]?.values.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("25,000");
  });

  it("maps Schedule SE with OASDI wage cap and emits a spouse copy when both spouses owe SE tax", () => {
    const { input, result } = parseAndCalc({
      filingStatus: "mfj",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Job A",
          box1WagesCents: 150_000_00,
          box2FedWithheldCents: 20_000_00,
          box3SsWagesCents: 150_000_00,
        },
      ],
      scheduleCNetProfitCents: 50_000_00,
      spouseScheduleCNetProfitCents: 20_000_00,
    });
    const mapped = mapScheduleSeFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBeUndefined();
    expect(mapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe("50,000");
    expect(mapped.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe("50,000");
    expect(mapped.text[SCHEDULE_SE_FIELDS.line8aSsWages]).toBe("150,000");
    expect(mapped.text[SCHEDULE_SE_FIELDS.line9RemainingOasdiBase]).toBe("26,100");
    expect(mapped.extraCopies).toHaveLength(1);
    expect(mapped.extraCopies?.[0]?.values.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBeUndefined();
    expect(mapped.extraCopies?.[0]?.values.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe("20,000");
  });

  it("maps Schedule SE Line 1a, Line 2, and Line 3 for farm-only, combined, and farm-loss returns", () => {
    const farmOnly = parseAndCalc({ scheduleF: { raisedProductsSalesCents: 50_000_00 } });
    const farmOnlyMapped = mapScheduleSeFields(farmOnly.input, farmOnly.result);
    expect(farmOnlyMapped.divergence).toBeUndefined();
    expect(farmOnlyMapped.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBe("50,000");
    expect(farmOnlyMapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBeUndefined();
    expect(farmOnlyMapped.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe("50,000");

    const combined = parseAndCalc({ scheduleF: { raisedProductsSalesCents: 30_000_00 }, scheduleCNetProfitCents: 20_000_00 });
    const combinedMapped = mapScheduleSeFields(combined.input, combined.result);
    expect(combinedMapped.divergence).toBeUndefined();
    expect(combinedMapped.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBe("30,000");
    expect(combinedMapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe("20,000");
    expect(combinedMapped.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe("50,000");

    const farmLoss = parseAndCalc({
      scheduleF: { raisedProductsSalesCents: 10_000_00, otherFarmExpensesCents: 22_000_00 },
      scheduleCNetProfitCents: 50_000_00,
    });
    const farmLossMapped = mapScheduleSeFields(farmLoss.input, farmLoss.result);
    expect(farmLossMapped.divergence).toBeUndefined();
    expect(farmLossMapped.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBe("-12,000");
    expect(farmLossMapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe("50,000");
    expect(farmLossMapped.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe("38,000");
  });

  it("maps Schedule E rentals, royalties, and passive-loss-limited activities", () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 180_000_00, box2FedWithheldCents: 30_000_00 }],
      passiveActivities: [
        { name: "Oak St Duplex", currentIncomeOrLossCents: 14_000_00, activeRentalParticipation: true },
        { name: "Pine St Condo", currentIncomeOrLossCents: -10_000_00, activeRentalParticipation: true },
      ],
      form1099Miscs: [{ id: "m1", payer: "Publisher", box2RoyaltiesCents: 3_000_00 }],
    });
    const mapped = mapScheduleEFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_E_FIELDS.line23aTotalRents]).toBe("14,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line23bTotalRoyalties]).toBe("3,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line26PartOneTotal]).toBe("7,000");
    expect(mapped.text[SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss]).toBe("7,000");
  });

  it("maps Form 8995 QBI lines below threshold and delegates above-threshold returns to Form 8995-A", () => {
    const below = parseAndCalc({ scheduleCNetProfitCents: 80_000_00 });
    const mappedBelow = mapForm8995Fields(below.input, below.result);
    expect(mappedBelow.divergence).toBeUndefined();
    expect(mappedBelow.text[form8995TradeRowFields(0).name]).toBe("Schedule C business");
    expect(mappedBelow.text[FORM_8995_FIELDS.line15QbiDeduction]).toBe(
      formatIrsDollarString(below.result.federal.qbiDeductionCents, "wholeDollar"),
    );

    const above = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 220_000_00, box2FedWithheldCents: 40_000_00 }],
      scheduleCNetProfitCents: 50_000_00,
      qbiW2WagesCents: 40_000_00,
    });
    const mappedAbove = mapForm8995Fields(above.input, above.result);
    expect(mappedAbove.divergence).toBeUndefined();
    expect(mappedAbove.text).toEqual({});
    expect(mappedAbove.checkboxes).toEqual({});

    const mappedAboveA = mapForm8995AFields(above.input, above.result);
    expect(mappedAboveA.divergence).toBeUndefined();
    expect(mappedAboveA.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe(
      formatIrsDollarString(above.result.federal.qbiDeductionCents, "wholeDollar"),
    );
  });

  it("maps Form 8880 with single-digit line 9 decimal rate after preprinted x0.", () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 22_000_00, box2FedWithheldCents: 1_500_00 }],
      saversCredit: { primary: { contributionsCents: 2_000_00, distributionsCents: 0 } },
    });
    const mapped = mapForm8880Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8880_FIELDS.line6Primary]).toBe("2,000");
    expect(mapped.text[FORM_8880_FIELDS.line7CombinedBase]).toBe("2,000");
    expect(mapped.text[FORM_8880_FIELDS.line9DecimalRate]).toBe("5");
    expect(mapped.text[FORM_8880_FIELDS.line10TentativeCredit]).toBe("1,000");
    expect(mapped.text[FORM_8880_FIELDS.line12Credit]).toBe(
      String(Math.round((result.federal.individualBreaks?.saversCredit?.creditCents ?? 0) / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ","),
    );
  });

  it("maps Form 7206 self-employed health insurance deduction accounting for half SE tax and SE retirement", () => {
    const { input, result } = parseAndCalc({
      scheduleCNetProfitCents: 50_000_00,
      seRetirement: { planType: "sep_ira", employerContributionCents: 5_000_00, employeeDeferralCents: 0 },
      seHealthInsurance: { premiumsPaidCents: 6_000_00 },
    });
    const mapped = mapForm7206Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_7206_FIELDS.line1HealthInsurancePaid]).toBe("6,000");
    expect(mapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe("50,000");
    expect(mapped.text[FORM_7206_FIELDS.line6Ratio]).toBe("1.0000");
    expect(mapped.text[FORM_7206_FIELDS.line9SeRetirement]).toBe("5,000");
    expect(mapped.text[FORM_7206_FIELDS.line14Deduction]).toBe("6,000");
  });

  it("maps Form 7206 from engine SE profit snapshot for K-1, Schedule F, spouse-owned, combined, and negative-profit returns", () => {
    const k1Case = parseAndCalc({
      k1s: [
        {
          id: "k1-1",
          entityName: "Alpha Partners LLP",
          entityType: "P",
          owner: "primary",
          nonpassiveIncomeCents: 80_000_00,
          selfEmploymentEarningsCents: 80_000_00,
        },
      ],
      seHealthInsurance: { premiumsPaidCents: 12_000_00 },
    });
    const k1Mapped = mapForm7206Fields(k1Case.input, k1Case.result);
    const k1Health = k1Case.result.federal.individualBreaks?.seHealthInsurance;
    expect(k1Mapped.divergence).toBeUndefined();
    expect(k1Health?.ownerSeProfitCents).toBe(80_000_00);
    expect(k1Mapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe("80,000");
    expect(k1Mapped.text[FORM_7206_FIELDS.line10ProfitLimit]).toBe(
      formatIrsDollarString(k1Health?.earnedIncomeLimitCents ?? 0, "wholeDollar"),
    );
    expect(k1Mapped.text[FORM_7206_FIELDS.line14Deduction]).toBe("12,000");

    const farmCase = parseAndCalc({
      scheduleF: { raisedProductsSalesCents: 60_000_00, otherFarmExpensesCents: 0 },
      seHealthInsurance: { premiumsPaidCents: 12_000_00 },
    });
    const farmMapped = mapForm7206Fields(farmCase.input, farmCase.result);
    const farmHealth = farmCase.result.federal.individualBreaks?.seHealthInsurance;
    expect(farmMapped.divergence).toBeUndefined();
    expect(farmHealth?.ownerSeProfitCents).toBe(60_000_00);
    expect(farmMapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe("60,000");
    expect(farmMapped.text[FORM_7206_FIELDS.line10ProfitLimit]).toBe(
      formatIrsDollarString(farmHealth?.earnedIncomeLimitCents ?? 0, "wholeDollar"),
    );
    expect(farmMapped.text[FORM_7206_FIELDS.line14Deduction]).toBe("12,000");

    const spouseMfj = parseAndCalc({
      filingStatus: "mfj",
      scheduleCNetProfitCents: 50_000_00,
      k1s: [
        {
          id: "k1-sp",
          entityName: "Spouse Partners LLP",
          entityType: "P",
          owner: "spouse",
          nonpassiveIncomeCents: 70_000_00,
          selfEmploymentEarningsCents: 70_000_00,
        },
      ],
      seHealthInsurance: { owner: "spouse", premiumsPaidCents: 10_000_00 },
    });
    const spouseMfjMapped = mapForm7206Fields(spouseMfj.input, spouseMfj.result);
    const spouseMfjHealth = spouseMfj.result.federal.individualBreaks?.seHealthInsurance;
    expect(spouseMfjMapped.divergence).toBeUndefined();
    expect(spouseMfjHealth?.ownerSeProfitCents).toBe(70_000_00);
    expect(spouseMfjMapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe("70,000");
    expect(spouseMfjMapped.text[FORM_7206_FIELDS.line7HalfSeTax]).toBe(
      formatIrsDollarString(spouseMfjHealth?.ownerHalfSeTaxCents ?? 0, "wholeDollar"),
    );
    expect(spouseMfjMapped.text[FORM_7206_FIELDS.line10ProfitLimit]).toBe(
      formatIrsDollarString(spouseMfjHealth?.earnedIncomeLimitCents ?? 0, "wholeDollar"),
    );
    expect(spouseMfjMapped.text[FORM_7206_FIELDS.line14Deduction]).toBe("10,000");

    const spouseSingle = parseAndCalc({
      filingStatus: "single",
      scheduleCNetProfitCents: 50_000_00,
      seHealthInsurance: { owner: "spouse", premiumsPaidCents: 10_000_00 },
    });
    const spouseSingleHealth = spouseSingle.result.federal.individualBreaks?.seHealthInsurance;
    expect(spouseSingleHealth?.ownerSeProfitCents).toBe(0);
    expect(spouseSingleHealth?.ownerHalfSeTaxCents).toBe(0);
    expect(spouseSingleHealth?.deductionCents).toBe(0);
    const spouseSingleMapped = mapForm7206Fields(spouseSingle.input, spouseSingle.result);
    expect(spouseSingleMapped.divergence).toBeUndefined();
    expect(spouseSingleMapped.text).toEqual({});

    const combined = parseAndCalc({
      scheduleCNetProfitCents: 30_000_00,
      k1s: [
        {
          id: "k1-comb",
          entityName: "Combined LLP",
          entityType: "P",
          owner: "primary",
          nonpassiveIncomeCents: 50_000_00,
          selfEmploymentEarningsCents: 50_000_00,
        },
      ],
      seHealthInsurance: { premiumsPaidCents: 12_000_00 },
    });
    const combinedMapped = mapForm7206Fields(combined.input, combined.result);
    const combinedHealth = combined.result.federal.individualBreaks?.seHealthInsurance;
    expect(combinedMapped.divergence).toBeUndefined();
    expect(combinedHealth?.ownerSeProfitCents).toBe(80_000_00);
    expect(combinedMapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe("80,000");
    expect(combinedMapped.text[FORM_7206_FIELDS.line10ProfitLimit]).toBe(
      formatIrsDollarString(combinedHealth?.earnedIncomeLimitCents ?? 0, "wholeDollar"),
    );
    expect(combinedMapped.text[FORM_7206_FIELDS.line14Deduction]).toBe("12,000");

    const negativeCombined = parseAndCalc({
      scheduleCNetProfitCents: -20_000_00,
      k1s: [
        {
          id: "k1-neg",
          entityName: "Offset LLP",
          entityType: "P",
          owner: "primary",
          nonpassiveIncomeCents: 10_000_00,
          selfEmploymentEarningsCents: 10_000_00,
        },
      ],
      seHealthInsurance: { premiumsPaidCents: 6_000_00 },
    });
    const negBreaks = negativeCombined.result.federal.individualBreaks;
    const negHealth = negBreaks?.seHealthInsurance;
    if (!negBreaks || !negHealth) throw new Error("expected seHealthInsurance result");
    expect(negHealth.ownerSeProfitCents).toBe(-10_000_00);
    expect(negHealth.deductionCents).toBe(0);
    const clampedResult = {
      ...negativeCombined.result,
      federal: {
        ...negativeCombined.result.federal,
        individualBreaks: { ...negBreaks, seHealthInsurance: { ...negHealth, deductionCents: 100 } },
      },
    };
    const clampedMapped = mapForm7206Fields(negativeCombined.input, clampedResult);
    expect(clampedMapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe("0");
    expect(clampedMapped.text[FORM_7206_FIELDS.line6Ratio]).toBe("0.0000");
    expect(clampedMapped.text[FORM_7206_FIELDS.line8ProfitAfterHalfSe]).toBe("0");
    expect(clampedMapped.text[FORM_7206_FIELDS.line10ProfitLimit]).toBe("0");
    expect(clampedMapped.divergence?.code).toBe("FORM_7206_MISMATCH");
  });

  it("suppresses redundant manual attachment steps when the 6 forms are attached", () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 15_000_00, box2FedWithheldCents: 1_000_00 }],
      scheduleCNetProfitCents: 12_000_00,
      scheduleEOrdinaryIncomeCents: 3_000_00,
      seHealthInsurance: { premiumsPaidCents: 2_000_00 },
      saversCredit: { primary: { contributionsCents: 2_000_00, distributionsCents: 0 } },
    });
    const unattachedCodes = familyFilingReadiness(input, result).manualSteps.map((s) => s.code);
    expect(unattachedCodes).toContain("SCHEDULE_C_REQUIRED");
    expect(unattachedCodes).toContain("SCHEDULE_E_REQUIRED");
    expect(unattachedCodes).toContain("FORM_8995_REQUIRED");
    expect(unattachedCodes).toContain("FORM_7206_SE_HEALTH_INSURANCE");
    expect(unattachedCodes).toContain("SCHEDULE_2_LINE_23");
    expect(unattachedCodes).toContain("SCHEDULE_3_LINE_20");

    const attached = new Set<AttachedIrsForm>([
      "f1040s1",
      "f1040s2",
      "f1040s3",
      "f1040sc",
      "f1040se",
      "f1040sse",
      "f8995",
      "f8880",
      "f7206",
    ]);
    const attachedCodes = familyFilingReadiness(input, result, attached).manualSteps.map((s) => s.code);
    expect(attachedCodes).not.toContain("SCHEDULE_C_REQUIRED");
    expect(attachedCodes).not.toContain("SCHEDULE_E_REQUIRED");
    expect(attachedCodes).not.toContain("FORM_8995_REQUIRED");
    expect(attachedCodes).not.toContain("FORM_7206_SE_HEALTH_INSURANCE");
    expect(attachedCodes).not.toContain("SCHEDULE_2_LINE_23");
    expect(attachedCodes).not.toContain("SCHEDULE_3_LINE_20");
  });

  it.skipIf(!HAS_TEMPLATES)("fills and round-trips all 6 real 2025 IRS AcroForm templates in strict mode", async () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 15_000_00, box2FedWithheldCents: 1_000_00 }],
      scheduleCNetProfitCents: 12_000_00,
      scheduleEOrdinaryIncomeCents: 3_000_00,
      seHealthInsurance: { premiumsPaidCents: 2_000_00 },
      saversCredit: { primary: { contributionsCents: 2_000_00, distributionsCents: 0 } },
    });
    const templates: OfficialIrsTemplates = {
      f1040: loadTemplate("f1040"),
      f1040sb: loadTemplate("f1040sb"),
      f1040sd: loadTemplate("f1040sd"),
      f8949: loadTemplate("f8949"),
      f1040s1: loadTemplate("f1040s1"),
      f1040s2: loadTemplate("f1040s2"),
      f1040s3: loadTemplate("f1040s3"),
      f1040sc: loadTemplate("f1040sc"),
      f1040se: loadTemplate("f1040se"),
      f1040sse: loadTemplate("f1040sse"),
      f8995: loadTemplate("f8995"),
      f8880: loadTemplate("f8880"),
      f7206: loadTemplate("f7206"),
    };
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toEqual(expect.arrayContaining(["f1040sc", "f1040se", "f1040sse", "f8995", "f8880", "f7206"]));

    const scDoc = await PDFDocument.load(filled.forms.f1040sc!, { parseSpeed: ParseSpeeds.Fastest });
    expect(scDoc.getForm().getTextField(SCHEDULE_C_FIELDS.line31NetProfit).getText()).toBe("12,000");

    const sseDoc = await PDFDocument.load(filled.forms.f1040sse!, { parseSpeed: ParseSpeeds.Fastest });
    expect(sseDoc.getForm().getTextField(SCHEDULE_SE_FIELDS.line2NetProfit).getText()).toBe("12,000");

    const seDoc = await PDFDocument.load(filled.forms.f1040se!, { parseSpeed: ParseSpeeds.Fastest });
    expect(seDoc.getForm().getTextField(SCHEDULE_E_FIELDS.line26PartOneTotal).getText()).toBe("3,000");

    const f8995Doc = await PDFDocument.load(filled.forms.f8995!, { parseSpeed: ParseSpeeds.Fastest });
    expect(f8995Doc.getForm().getTextField(FORM_8995_FIELDS.line15QbiDeduction).getText()).toBe(
      formatIrsDollarString(result.federal.qbiDeductionCents, "wholeDollar"),
    );

    const f8880Doc = await PDFDocument.load(filled.forms.f8880!, { parseSpeed: ParseSpeeds.Fastest });
    expect(f8880Doc.getForm().getTextField(FORM_8880_FIELDS.line9DecimalRate).getText()).toBe("1");

    const f7206Doc = await PDFDocument.load(filled.forms.f7206!, { parseSpeed: ParseSpeeds.Fastest });
    expect(f7206Doc.getForm().getTextField(FORM_7206_FIELDS.line14Deduction).getText()).toBe("2,000");
  });
});
