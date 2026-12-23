import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  FORM_4952_FIELDS,
  FORM_8829_FIELDS,
  FORM_8863_FIELDS,
  fillOfficialIrsForms,
  formatIrsDollarString,
  mapForm4952Fields,
  mapForm8829Fields,
  mapForm8863Fields,
  mapScheduleCFields,
  type OfficialIrsTemplates,
  SCHEDULE_C_FIELDS,
} from "../../src/export/index.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { FORM_8829_SIMPLIFIED_RATE_CENTS } from "../../src/tax/form-8829.js";
import { claimedForm8863Students, isForm8863Complete, SUPPORTING_FORMS } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const FORM_DIR = resolve("assets/forms/2025");
const HAS_TEMPLATES =
  existsSync(resolve(FORM_DIR, "f1040.pdf")) && existsSync(resolve(FORM_DIR, "f4952.pdf")) && existsSync(resolve(FORM_DIR, "f8829.pdf"));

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

const form8829Entry = SUPPORTING_FORMS.find((entry) => entry.formCode === "8829")!;
const form4952Entry = SUPPORTING_FORMS.find((entry) => entry.formCode === "4952")!;

describe("Form 8829 explicit method and regular vs simplified resolution", () => {
  it("distinguishes explicit method: regular at $5.00/sqft from method: simplified", () => {
    const regularAtFive = parseAndCalc({
      scheduleCNetProfitCents: 100_000_00,
      homeOffice: { method: "regular", squareFeet: 200, totalHomeSquareFeet: 2000, indirectUtilitiesCents: 10_000_00 },
    });
    const f8829Reg = regularAtFive.result.federal.individualBreaks?.form8829;
    expect(f8829Reg?.method).toBe("regular");
    expect(f8829Reg?.deductionCents).toBe(1_000_00);
    expect(f8829Reg?.ratePerSquareFootCents).toBe(FORM_8829_SIMPLIFIED_RATE_CENTS);
    expect(form8829Entry.isRequired(regularAtFive.result.federal)).toBe(true);

    const simplified = parseAndCalc({
      scheduleCNetProfitCents: 100_000_00,
      homeOffice: { method: "simplified", squareFeet: 200, totalHomeSquareFeet: 2000, indirectUtilitiesCents: 10_000_00 },
    });
    const f8829Simp = simplified.result.federal.individualBreaks?.form8829;
    expect(f8829Simp?.method).toBe("simplified");
    expect(f8829Simp?.deductionCents).toBe(1_000_00);
    expect(form8829Entry.isRequired(simplified.result.federal)).toBe(false);
    expect(mapForm8829Fields(simplified.input, simplified.result).text).toEqual({});
  });

  it("property: omitted method infers simplified iff no actual expenses are provided", () => {
    runProperty({
      name: "form8829-method-inference",
      runs: 30,
      baseSeed: 0x8829_0001,
      generate: (rng) => ({
        squareFeet: rng.int(50, 300),
        totalHomeSquareFeet: rng.int(1000, 4000),
        indirectUtilitiesCents: rng.bool(0.5) ? rng.int(100, 20_000) * 100 : 0,
      }),
      check: ({ squareFeet, totalHomeSquareFeet, indirectUtilitiesCents }) => {
        const { input, result } = parseAndCalc({
          scheduleCNetProfitCents: 80_000_00,
          homeOffice: { squareFeet, totalHomeSquareFeet, ...(indirectUtilitiesCents > 0 ? { indirectUtilitiesCents } : {}) },
        });
        const f8829 = result.federal.individualBreaks?.form8829;
        const expectedMethod = indirectUtilitiesCents > 0 ? "regular" : "simplified";
        expect(f8829?.method).toBe(expectedMethod);
        expect(form8829Entry.isRequired(result.federal)).toBe(
          expectedMethod === "regular" && ((f8829?.deductionCents ?? 0) > 0 || (f8829?.totalCarryoverOutCents ?? 0) > 0),
        );
        const mapped = mapForm8829Fields(input, result);
        if (expectedMethod === "simplified") {
          expect(mapped.text).toEqual({});
        } else {
          expect(mapped.divergence).toBeUndefined();
          expect(mapped.text[FORM_8829_FIELDS.line36AllowableDeduction]).toBe(
            formatIrsDollarString(f8829?.deductionCents ?? 0, "wholeDollar"),
          );
        }
      },
    });
  });
});

describe("Form 8863 AOTC eligibility alignment", () => {
  const completeStudentDetails = {
    name: "Avery Learner",
    ssn: "900-11-2233",
    institution: "State College",
    address: "100 Campus Way",
    ein: "12-3456789",
    noSecondInstitution: true,
    received1098T: true,
    prior1098TBox7: false,
    fourPriorYears: false,
    halfTime: true,
    completedFourYears: false,
    felony: false,
  };

  it("treats omitted meetsAotcEligibility as eligible and false as ineligible consistently with credit-readiness", () => {
    const omittedDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 5_000_00 }],
      form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 4_000_00, details: completeStudentDetails }] },
    };
    const omittedParsed = parseAndCalc(omittedDraft);
    expect(claimedForm8863Students(omittedDraft)).toHaveLength(1);
    expect(isForm8863Complete(omittedDraft)).toBe(true);
    const omittedMapped = mapForm8863Fields(omittedParsed.input, omittedParsed.result);
    expect(omittedMapped.text[FORM_8863_FIELDS.line30]).toBe("2,500");
    expect(omittedMapped.text["topmostSubform[0].Page2[0].f2-5[0]"]).toBe("Avery Learner");

    const ineligibleDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 5_000_00 }],
      form8863: {
        students: [
          { id: "s1", creditType: "aotc", qualifiedExpensesCents: 4_000_00, meetsAotcEligibility: false, details: completeStudentDetails },
        ],
      },
    };
    const ineligibleParsed = parseAndCalc(ineligibleDraft);
    expect(claimedForm8863Students(ineligibleDraft)).toHaveLength(0);
    const ineligibleMapped = mapForm8863Fields(ineligibleParsed.input, ineligibleParsed.result);
    expect(ineligibleMapped.text[FORM_8863_FIELDS.line30]).toBeUndefined();
    expect(ineligibleMapped.text["topmostSubform[0].Page2[0].f2-5[0]"]).toBeUndefined();
  });
});

describe("2025 Form 4952 and Form 8829 PDF field mappers and reconciliation", () => {
  it("maps Form 4952 Parts I, II, III and reconciles cleanly against engine outputs", () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 120_000_00, box2FedWithheldCents: 20_000_00 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 3_000_00 }],
      form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 2_500_00, box1bQualifiedDividendsCents: 1_500_00 }],
      capitalLots: [
        {
          id: "st1",
          broker: "Broker",
          description: "ST LOT",
          source: "1099-b",
          term: "short",
          covered: true,
          proceedsCents: 5_000_00,
          costBasisCents: 4_000_00,
        },
        {
          id: "lt1",
          broker: "Broker",
          description: "LT LOT",
          source: "1099-b",
          term: "long",
          covered: true,
          proceedsCents: 8_000_00,
          costBasisCents: 5_000_00,
        },
      ],
      scheduleA: {
        investmentInterest: {
          expensesCents: 7_000_00,
          carryforwardCents: 2_000_00,
          electionCents: 1_000_00,
          investmentExpensesCents: 500_00,
        },
      },
    });
    expect(form4952Entry.isRequired(result.federal)).toBe(true);
    const mapped = mapForm4952Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_4952_FIELDS.line1InvestmentInterestPaid]).toBe("7,000");
    expect(mapped.text[FORM_4952_FIELDS.line2PriorYearDisallowed]).toBe("2,000");
    expect(mapped.text[FORM_4952_FIELDS.line3TotalInvestmentInterest]).toBe("9,000");
    expect(mapped.text[FORM_4952_FIELDS.line4aGrossInvestmentIncome]).toBe("5,500");
    expect(mapped.text[FORM_4952_FIELDS.line4bQualifiedDividends]).toBe("1,500");
    expect(mapped.text[FORM_4952_FIELDS.line4cNonQualifiedInvestmentIncome]).toBe("4,000");
    expect(mapped.text[FORM_4952_FIELDS.line4dNetGainFromDisposition]).toBe("4,000");
    expect(mapped.text[FORM_4952_FIELDS.line4eNetCapitalGainFromDisposition]).toBe("3,000");
    expect(mapped.text[FORM_4952_FIELDS.line4fNonPreferentialCapGain]).toBe("1,000");
    expect(mapped.text[FORM_4952_FIELDS.line4gElectedQualifiedDivAndLtcg]).toBe("1,000");
    expect(mapped.text[FORM_4952_FIELDS.line4hInvestmentIncome]).toBe("6,000");
    expect(mapped.text[FORM_4952_FIELDS.line5InvestmentExpenses]).toBe("500");
    expect(mapped.text[FORM_4952_FIELDS.line6NetInvestmentIncome]).toBe("5,500");
    expect(mapped.text[FORM_4952_FIELDS.line7DisallowedCarryforward]).toBe("3,500");
    expect(mapped.text[FORM_4952_FIELDS.line8InvestmentInterestDeduction]).toBe("5,500");

    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f4952: mapped }, issues);
    expect(issues).toEqual([]);
  });

  it("maps Form 8829 Parts I, II, III, IV including carryovers and reconciles cleanly", () => {
    const { input, result } = parseAndCalc({
      scheduleCNetProfitCents: 3_000_00,
      homeOffice: {
        method: "regular",
        squareFeet: 250,
        totalHomeSquareFeet: 2000,
        indirectMortgageInterestCents: 8_000_00,
        indirectRealEstateTaxesCents: 4_000_00,
        directRepairsCents: 500_00,
        indirectUtilitiesCents: 4_000_00,
        priorYearOperatingCarryoverCents: 1_200_00,
        homeBasisOrFmvCents: 400_000_00,
        landValueCents: 80_000_00,
        depreciationPercent: 2.564,
      },
    });
    const f8829 = result.federal.individualBreaks?.form8829;
    expect(f8829?.method).toBe("regular");
    expect(f8829?.operatingCarryoverOutCents).toBeGreaterThan(0);
    expect(f8829?.depreciationCarryoverOutCents).toBeGreaterThan(0);

    const mapped = mapForm8829Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8829_FIELDS.line1BusinessArea]).toBe("250");
    expect(mapped.text[FORM_8829_FIELDS.line2TotalArea]).toBe("2000");
    expect(mapped.text[FORM_8829_FIELDS.line3AreaPercent]).toBe("12.5");
    expect(mapped.text[FORM_8829_FIELDS.line7BusinessPercent]).toBe("12.5");
    expect(mapped.text[FORM_8829_FIELDS.line8TentativeProfit]).toBe("3,000");
    expect(mapped.text[FORM_8829_FIELDS.line14Subtotal]).toBe("1,500");
    expect(mapped.text[FORM_8829_FIELDS.line15LimitAfterTier1]).toBe("1,500");
    expect(mapped.text[FORM_8829_FIELDS.line26TotalOperating]).toBe("2,200");
    expect(mapped.text[FORM_8829_FIELDS.line27AllowableOperating]).toBe("1,500");
    expect(mapped.text[FORM_8829_FIELDS.line36AllowableDeduction]).toBe("3,000");
    expect(mapped.text[FORM_8829_FIELDS.line39BuildingBasis]).toBe("320,000");
    expect(mapped.text[FORM_8829_FIELDS.line40BusinessBuildingBasis]).toBe("40,000");
    expect(mapped.text[FORM_8829_FIELDS.line43OperatingCarryoverOut]).toBe("700");
    expect(mapped.text[FORM_8829_FIELDS.line44DepreciationCarryoverOut]).toBe(
      formatIrsDollarString(f8829?.depreciationCarryoverOutCents ?? 0, "wholeDollar"),
    );

    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f8829: mapped, f1040sc: [mapScheduleCFields(input, result)] }, issues);
    expect(issues).toEqual([]);
  });

  it.skipIf(!HAS_TEMPLATES)("fills and round-trips real 2025 f4952.pdf and f8829.pdf in strict mode", async () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 110_000_00, box2FedWithheldCents: 18_000_00 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 4_000_00 }],
      scheduleA: { mortgageInterestCents: 14_000_00, investmentInterest: { expensesCents: 5_000_00, carryforwardCents: 1_000_00 } },
      scheduleCNetProfitCents: 20_000_00,
      homeOffice: {
        method: "regular",
        squareFeet: 200,
        totalHomeSquareFeet: 2000,
        indirectMortgageInterestCents: 10_000_00,
        indirectUtilitiesCents: 4_000_00,
        homeBasisOrFmvCents: 300_000_00,
        landValueCents: 60_000_00,
        depreciationPercent: 2.564,
      },
    });
    const templates: OfficialIrsTemplates = {
      f1040: loadTemplate("f1040"),
      f1040sb: loadTemplate("f1040sb"),
      f1040sd: loadTemplate("f1040sd"),
      f8949: loadTemplate("f8949"),
      f1040s1: loadTemplate("f1040s1"),
      f1040s2: loadTemplate("f1040s2"),
      f1040sa: loadTemplate("f1040sa"),
      f1040sc: loadTemplate("f1040sc"),
      f1040sse: loadTemplate("f1040sse"),
      f4952: loadTemplate("f4952"),
      f8829: loadTemplate("f8829"),
      f8995: loadTemplate("f8995"),
    };
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toEqual(expect.arrayContaining(["f4952", "f8829", "f1040sc"]));

    const f4952Doc = await PDFDocument.load(filled.forms.f4952!, { parseSpeed: ParseSpeeds.Fastest });
    expect(f4952Doc.getForm().getTextField(FORM_4952_FIELDS.line3TotalInvestmentInterest).getText()).toBe("6,000");
    expect(f4952Doc.getForm().getTextField(FORM_4952_FIELDS.line6NetInvestmentIncome).getText()).toBe("4,000");
    expect(f4952Doc.getForm().getTextField(FORM_4952_FIELDS.line7DisallowedCarryforward).getText()).toBe("2,000");
    expect(f4952Doc.getForm().getTextField(FORM_4952_FIELDS.line8InvestmentInterestDeduction).getText()).toBe("4,000");

    const f8829Doc = await PDFDocument.load(filled.forms.f8829!, { parseSpeed: ParseSpeeds.Fastest });
    expect(f8829Doc.getForm().getTextField(FORM_8829_FIELDS.line7BusinessPercent).getText()).toBe("10");
    expect(f8829Doc.getForm().getTextField(FORM_8829_FIELDS.line36AllowableDeduction).getText()).toBe(
      formatIrsDollarString(result.federal.individualBreaks?.form8829?.deductionCents ?? 0, "wholeDollar"),
    );

    const scDoc = await PDFDocument.load(filled.forms.f1040sc!, { parseSpeed: ParseSpeeds.Fastest });
    expect(scDoc.getForm().getTextField(SCHEDULE_C_FIELDS.line30HomeOffice).getText()).toBe(
      formatIrsDollarString(result.federal.individualBreaks?.form8829?.deductionCents ?? 0, "wholeDollar"),
    );
    expect(scDoc.getForm().getTextField(SCHEDULE_C_FIELDS.line30bBusinessSqFt).getText() ?? "").toBe("");
  });
});
