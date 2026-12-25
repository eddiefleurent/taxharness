import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORM_KEYS } from "../../src/export/federal/supporting-forms.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SUPPORTING_FORMS, unmappedRequiredSupportingForms } from "../../src/tax/supporting-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

function baseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(50_000),
        box3SsWagesCents: dollars(90_000),
        state: "NC",
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: dollars(4_000),
      },
    ],
    ...overrides,
  };
}

const gateFor = (input: TaxReturnInputDraft) => evaluateExportGate(input, calculateReturn(input));

const supportingCodes = (input: TaxReturnInputDraft): string[] =>
  gateFor(input)
    .readiness.reasons.map((reason) => reason.code)
    .filter((code) => code.startsWith("SUPPORTING_FORM_EXPORT_INCOMPLETE:"));

const form4562 = (costBasisCents: number): Partial<TaxReturnInputDraft> => ({
  form4562: { assets: [{ costBasisCents, recoveryPeriodYears: 5, placedInServiceYear: 2025 }] },
});

const form6252 = (sellingPriceCents: number, basisCents: number): Partial<TaxReturnInputDraft> => ({
  form6252: {
    sellingPriceCents,
    adjustedBasisCents: basisCents,
    paymentsReceivedCurrentYearCents: Math.floor(sellingPriceCents / 5),
    isYearOfSale: true,
    term: "long",
  },
});

describe("Supporting-form export gate", () => {
  it("stays ready for a plain return and for simplified home office without Form 8829", () => {
    expect(gateFor(baseInput()).ok).toBe(true);
    const simplified = baseInput({ scheduleCNetProfitCents: dollars(100_000), homeOffice: { squareFeet: 200 } });
    const result = calculateReturn(simplified);
    expect(result.federal.individualBreaks?.form8829?.ratePerSquareFootCents).toBe(500);
    expect(result.federal.individualBreaks?.form8829?.deductionCents).toBeGreaterThan(0);
    const gate = gateFor(simplified);
    expect(gate.ok).toBe(true);
    expect(supportingCodes(simplified)).toEqual([]);
  });

  it("allows every formerly unmapped supporting form (6252, 8815, 8824, 8396, 8839) through the export gate", () => {
    const cases: Array<{ code: string; input: TaxReturnInputDraft }> = [
      { code: "6252", input: baseInput(form6252(dollars(100_000), dollars(60_000))) },
      {
        code: "8815",
        input: baseInput({
          form8815: {
            totalProceedsCents: dollars(10_000),
            interestRedeemedCents: dollars(1_000),
            qualifiedHigherEducationExpensesCents: dollars(10_000),
            ownerAge24BeforeIssue: true,
          },
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(5_000) }],
        }),
      },
      {
        code: "8824",
        input: baseInput({
          form8824: {
            relinquishedBasisCents: dollars(50_000),
            likeKindFmvReceivedCents: dollars(80_000),
            cashBootReceivedCents: dollars(10_000),
            isRealProperty: true,
          },
        }),
      },
      { code: "8396", input: baseInput({ form8396: { mortgageInterestPaidCents: dollars(10_000), certificateCreditRatePercent: 20 } }) },
      { code: "8839", input: baseInput({ adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: dollars(10_000) }] } }) },
    ];
    for (const { code, input } of cases) {
      const result = calculateReturn(input);
      const entry = SUPPORTING_FORMS.find((form) => form.formCode === code);
      expect(entry?.hasPdfFieldMap, code).toBe(true);
      expect(entry?.isRequired(result.federal), code).toBe(true);
      expect(gateFor(input).ok, code).toBe(true);
      expect(supportingCodes(input), code).toEqual([]);
    }
  });

  it("property: a combined Form 4562 and Form 6252 household passes the export gate", () => {
    runProperty({
      name: "Combined mapped supporting forms pass export",
      runs: 20,
      baseSeed: 0x4562_6252,
      generate: (rng) => ({
        costBasis: dollars(rng.int(1_000, 50_000)),
        sellingPrice: dollars(rng.int(20_000, 200_000)),
        basis: dollars(rng.int(1_000, 10_000)),
      }),
      check: ({ costBasis, sellingPrice, basis }) => {
        if (basis >= sellingPrice) return;
        const input = baseInput({ ...form4562(costBasis), ...form6252(sellingPrice, basis) });
        const result = calculateReturn(input);
        expect(result.federal.form4562?.totalDepreciationCents).toBeGreaterThan(0);
        expect(result.federal.form6252?.recognizedInstallmentGainCents).toBeGreaterThan(0);
        const gate = evaluateExportGate(input, result);
        expect(gate.ok).toBe(true);
        expect(supportingCodes(input)).toEqual([]);
      },
    });
  });

  it("does not block QSBS because code Q is filled on Form 8949, and the registry agrees with the exporter", () => {
    const input = TaxReturnInputSchema.parse({
      ...baseInput(),
      capitalLots: [
        {
          id: "qsbs-1",
          source: "1099-b",
          broker: "Carta",
          description: "Acme Corp QSBS",
          symbol: "ACME",
          term: "long",
          dateAcquired: "2018-01-15",
          dateSold: "2025-06-01",
          proceedsCents: dollars(300_000),
          costBasisCents: dollars(100_000),
          isQsbs: true,
        },
      ],
    });
    const result = calculateReturn(input);
    expect(result.federal.qsbs?.totalExcludedGainCents).toBeGreaterThan(0);
    expect(gateFor(input).ok).toBe(true);
    expect(supportingCodes(input)).toEqual([]);
    const sheets = mapForm8949Sheets(input, result);
    expect(sheets.sheets[0]?.part2?.fields.text[form8949RowFields(2, 0).code]).toBe("Q");
    const qsbsEntry = SUPPORTING_FORMS.find((form) => form.formCode === "1202");
    expect(qsbsEntry?.hasPdfFieldMap).toBe(true);
    expect(qsbsEntry?.isRequired(result.federal)).toBe(true);
  });

  it("allows every mapped supporting form (4562, 461, 4952, 8829, 8880, 7206, C, SE, E, 8995, 8995-A) to pass the export gate", () => {
    const mappedCases: Array<{ code: string; input: TaxReturnInputDraft }> = [
      { code: "4562", input: baseInput(form4562(dollars(10_000))) },
      {
        code: "461",
        input: baseInput({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer 1",
              box1WagesCents: dollars(500_000),
              box2FedWithheldCents: dollars(120_000),
              state: "NC",
              box16StateWagesCents: dollars(500_000),
              box17StateWithheldCents: dollars(20_000),
            },
          ],
          scheduleCNetProfitCents: -dollars(400_000),
        }),
      },
      {
        code: "4952",
        input: baseInput({
          investmentInterestExpenseCents: dollars(1_000),
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(5_000) }],
        }),
      },
      {
        code: "8829",
        input: baseInput({
          scheduleCNetProfitCents: dollars(100_000),
          homeOffice: { method: "regular", squareFeet: 200, totalHomeSquareFeet: 2000, indirectUtilitiesCents: dollars(10_000) },
        }),
      },
      {
        code: "8880",
        input: baseInput({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer 1",
              box1WagesCents: dollars(20_000),
              box2FedWithheldCents: dollars(1_000),
              state: "NC",
              box16StateWagesCents: dollars(20_000),
              box17StateWithheldCents: dollars(500),
            },
          ],
          saversCredit: { primary: { contributionsCents: dollars(2_000), distributionsCents: 0 } },
        }),
      },
      {
        code: "7206",
        input: baseInput({ scheduleCNetProfitCents: dollars(40_000), seHealthInsurance: { premiumsPaidCents: dollars(6_000) } }),
      },
      { code: "C", input: baseInput({ scheduleCNetProfitCents: dollars(40_000) }) },
      { code: "SE", input: baseInput({ scheduleCNetProfitCents: dollars(40_000) }) },
      { code: "E", input: baseInput({ scheduleEOrdinaryIncomeCents: dollars(12_000) }) },
      { code: "8995", input: baseInput({ scheduleCNetProfitCents: dollars(40_000) }) },
      {
        code: "8995-A",
        input: baseInput({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer 1",
              box1WagesCents: dollars(220_000),
              box2FedWithheldCents: dollars(80_000),
              box3SsWagesCents: dollars(176_100),
              state: "NC",
              box16StateWagesCents: dollars(220_000),
              box17StateWithheldCents: dollars(10_000),
            },
          ],
          scheduleCNetProfitCents: dollars(50_000),
          qbiW2WagesCents: dollars(40_000),
        }),
      },
    ];
    for (const { code, input } of mappedCases) {
      const result = calculateReturn(input);
      const entry = SUPPORTING_FORMS.find((form) => form.formCode === code);
      expect(entry?.hasPdfFieldMap, code).toBe(true);
      expect(entry?.isRequired(result.federal), code).toBe(true);
      expect(gateFor(input).ok, code).toBe(true);
      expect(supportingCodes(input), code).toEqual([]);
    }
  });

  it("aligns hasPdfFieldMap false entries with the absence of exporter keys and true entries with an observable map", () => {
    const exportedKeys = new Set<string>(SUPPORTING_FORM_KEYS);
    const exporterKeyFor: Record<string, string> = {
      C: "f1040sc",
      SE: "f1040sse",
      E: "f1040se",
      "8995-A": "f8995a",
      J: "f1040sj",
      "8915-F": "f8915f",
      "8853-C": "f8853",
    };
    for (const form of SUPPORTING_FORMS) {
      const expectedKey = exporterKeyFor[form.formCode] ?? `f${form.formCode}`;
      if (!form.hasPdfFieldMap) {
        expect(exportedKeys.has(expectedKey), form.formCode).toBe(false);
      } else if (form.formCode !== "1202") {
        expect(exportedKeys.has(expectedKey), form.formCode).toBe(true);
      }
    }
    expect(SUPPORTING_FORMS.filter((form) => form.hasPdfFieldMap).map((form) => form.formCode)).toEqual([
      "4562",
      "461",
      "4684",
      "4952",
      "6252",
      "8815",
      "8824",
      "8829",
      "5695",
      "8396",
      "8880",
      "8839",
      "7206",
      "C",
      "SE",
      "E",
      "8995",
      "8995-A",
      "8958",
      "J",
      "1202",
      "8915-F",
      "8853-C",
      "8283",
    ]);
    expect(SUPPORTING_FORMS.filter((form) => !form.hasPdfFieldMap).map((form) => form.formCode)).toEqual([]);
  });

  it("removes the blocking reason when a registry entry gains a PDF field map", () => {
    const input = baseInput(form6252(dollars(100_000), dollars(60_000)));
    const result = calculateReturn(input);
    expect(unmappedRequiredSupportingForms(result.federal)).toEqual([]);
    const unmappedRegistry = SUPPORTING_FORMS.map((form) => (form.formCode === "6252" ? { ...form, hasPdfFieldMap: false } : form));
    expect(unmappedRequiredSupportingForms(result.federal, unmappedRegistry).map((form) => form.formCode)).toEqual(["6252"]);
    const mappedRegistry = SUPPORTING_FORMS.map((form) => (form.formCode === "6252" ? { ...form, hasPdfFieldMap: true } : form));
    expect(unmappedRequiredSupportingForms(result.federal, mappedRegistry)).toEqual([]);
  });

  it("does not falsely block returns when supporting-form inputs produce zero credit, deduction, or deferral", () => {
    const cases: Array<{ label: string; overrides: Partial<TaxReturnInputDraft> }> = [
      {
        label: "phased-out Saver's Credit",
        overrides: {
          w2s: [
            { id: "w2-hi", owner: "primary", employer: "HiCorp", box1WagesCents: dollars(120_000), box2FedWithheldCents: dollars(20_000) },
          ],
          saversCredit: { primary: { contributionsCents: dollars(2_000), distributionsCents: 0 } },
        },
      },
      {
        label: "MFS-disallowed Form 8815",
        overrides: {
          filingStatus: "mfs",
          spouseItemizes: false,
          form8815: {
            totalProceedsCents: dollars(5_000),
            interestRedeemedCents: dollars(1_000),
            qualifiedHigherEducationExpensesCents: dollars(5_000),
          },
        },
      },
      {
        label: "disallowed Form 7206 (employer-subsidized plan)",
        overrides: {
          scheduleCNetProfitCents: dollars(40_000),
          seHealthInsurance: { premiumsPaidCents: dollars(6_000), employerSubsidizedPlanEligible: true },
        },
      },
      { label: "empty adoptionCredit", overrides: { adoptionCredit: { children: [], carryforwards: [] } } },
      { label: "zero Form 8396", overrides: { form8396: {} } },
      { label: "zero Form 4952 investment interest", overrides: { scheduleA: { investmentInterest: {} } } },
      { label: "zero Form 4562", overrides: { form4562: { assets: [] } } },
      { label: "zero Form 6252", overrides: { form6252: {} } },
      { label: "zero Form 8824", overrides: { form8824: {} } },
    ];
    for (const { label, overrides } of cases) {
      const input = baseInput(overrides);
      const gate = gateFor(input);
      expect(gate.ok, label).toBe(true);
      expect(supportingCodes(input), label).toEqual([]);
    }
  });

  it("allows complete credit returns through the export gate and blocks only incomplete or Part IV/V cases", () => {
    const completeStudent = {
      name: "Jordan Student",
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
    const lowWageW2 = [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Employer 1",
        box1WagesCents: dollars(15_000),
        box2FedWithheldCents: 0,
        state: "NC",
        box16StateWagesCents: dollars(15_000),
        box17StateWithheldCents: 0,
      },
    ];
    const readyCases: Array<{ label: string; overrides: Partial<TaxReturnInputDraft> }> = [
      { label: "childless EIC", overrides: { w2s: lowWageW2, earnedIncomeCredit: { qualifyingChildrenCount: 0 } } },
      {
        label: "complete EIC with child",
        overrides: {
          w2s: lowWageW2,
          earnedIncomeCredit: { qualifyingChildrenCount: 1 },
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: false,
            dependents: [
              {
                tin: "work_ssn",
                qualifyingChildUnder17: true,
                meetsCitizenshipRequirement: true,
                eicDetails: {
                  qualifyingForEic: true,
                  firstName: "Avery",
                  lastName: "Student",
                  ssn: "900-11-2233",
                  birthYear: 2016,
                  relationship: "Daughter",
                  monthsInUs: 12,
                  youngerChild: true,
                },
              },
            ],
          },
        },
      },
      {
        label: "multi-student complete Form 8863",
        overrides: {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer 1",
              box1WagesCents: dollars(60_000),
              box2FedWithheldCents: dollars(8_000),
              state: "NC",
              box16StateWagesCents: dollars(60_000),
              box17StateWithheldCents: dollars(2_500),
            },
          ],
          form8863: {
            students: [
              { id: "s1", creditType: "aotc", qualifiedExpensesCents: dollars(4_000), details: completeStudent },
              {
                id: "s2",
                creditType: "llc",
                qualifiedExpensesCents: dollars(5_000),
                details: { ...completeStudent, name: "Taylor Student", ssn: "900-22-3344", fourPriorYears: true },
              },
            ],
          },
        },
      },
      {
        label: "standard single-policy Form 8962",
        overrides: {
          form8962: {
            familySize: 1,
            annual: { enrollmentPremiumsCents: dollars(6_000), slcspCents: dollars(6_000), aptcCents: dollars(2_000) },
          },
        },
      },
    ];
    for (const { label, overrides } of readyCases) {
      const gate = gateFor(baseInput(overrides));
      expect(gate.ok, label).toBe(true);
    }

    const blockedCases: Array<{ label: string; code: string; overrides: Partial<TaxReturnInputDraft> }> = [
      {
        label: "incomplete EIC child details",
        code: "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE",
        overrides: { w2s: lowWageW2, earnedIncomeCredit: { qualifyingChildrenCount: 1 } },
      },
      {
        label: "second Form 8863 student missing details",
        code: "FORM_8863_DETAILS_INCOMPLETE",
        overrides: {
          w2s: lowWageW2,
          form8863: {
            students: [
              { id: "s1", creditType: "aotc", qualifiedExpensesCents: dollars(4_000), details: completeStudent },
              { id: "s2", creditType: "llc", qualifiedExpensesCents: dollars(5_000) },
            ],
          },
        },
      },
      { label: "Form 8962 missing period", code: "FORM_8962_DETAILS_INCOMPLETE", overrides: { form8962: { familySize: 1 } } },
      {
        label: "Form 8962 Part IV allocation",
        code: "FORM_8962_PART_IV_V_UNSUPPORTED",
        overrides: {
          form8962: {
            familySize: 1,
            sharedPolicyAllocation: true,
            annual: { enrollmentPremiumsCents: dollars(6_000), slcspCents: dollars(6_000), aptcCents: dollars(2_000) },
          },
        },
      },
      {
        label: "Form 8962 Part V marriage calculation",
        code: "FORM_8962_PART_IV_V_UNSUPPORTED",
        overrides: {
          form8962: {
            familySize: 1,
            alternativeMarriageCalculation: true,
            annual: { enrollmentPremiumsCents: dollars(6_000), slcspCents: dollars(6_000), aptcCents: dollars(2_000) },
          },
        },
      },
    ];
    for (const { label, code, overrides } of blockedCases) {
      const gate = gateFor(baseInput(overrides));
      expect(gate.ok, label).toBe(false);
      expect(
        gate.readiness.reasons.map((r) => r.code),
        label,
      ).toContain(code);
    }
  });
});
