import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapSchedule1Fields } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule3Fields } from "../../src/export/federal/f1040s3-fields.js";
import { mapScheduleAFields } from "../../src/export/federal/f1040sa-fields.js";
import { mapScheduleSeFields } from "../../src/export/federal/f1040sse-fields.js";
import { FORM_2106_FIELDS, mapForm2106Fields } from "../../src/export/federal/f2106-fields.js";
import { planSupportingForms, SUPPORTING_FORMS } from "../../src/export/federal/supporting-forms.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type W2Draft = Omit<NonNullable<TaxReturnInputDraft["w2s"]>[number], "box2FedWithheldCents"> & { box2FedWithheldCents?: number };
type TestDraft = Partial<Omit<TaxReturnInputDraft, "w2s">> & { w2s?: W2Draft[] };

function evalReturn(draft: TestDraft) {
  const w2s = draft.w2s?.map((w) => ({ box2FedWithheldCents: 0, ...w }));
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    ...draft,
    ...(w2s ? { w2s } : {}),
  });
  return { input, result: calculateReturn(input) };
}

describe("Form 2106: reservists, performing artists, and impairment-related work expenses", () => {
  it("routes reservist expenses (>100 miles) to Schedule 1 line 12 with 50% meals and zero Schedule 1 divergence", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 101, max: 3_000 }),
        fc.integer({ min: 100_00, max: 5_000_00 }),
        fc.integer({ min: 0, max: 1_000_00 }),
        fc.integer({ min: 0, max: 500_00 }),
        (miles, travelCents, mealsCents, reimbCents) => {
          const { input, result } = evalReturn({
            w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 65_000_00 }],
            form2106: {
              category: "reservist",
              travelExpensesCents: travelCents,
              mealsExpensesCents: mealsCents,
              employerReimbursementsCents: reimbCents,
              reservistMilesFromHome: miles,
            },
          });
          const f = result.federal.form2106;
          expect(f !== undefined).toBe(true);
          if (!f) return;
          const expectedColA = Math.max(0, travelCents - reimbCents);
          const expectedColB = Math.round(mealsCents / 2);
          expect(f.eligible).toBe(true);
          expect(f.schedule1Line12Cents).toBe(expectedColA + expectedColB);
          expect(f.scheduleALine16Cents).toBe(0);
          expect(result.invariants).toEqual([]);
          const s1 = mapSchedule1Fields(input, result);
          expect(s1.divergence).toBeUndefined();
          expect(SUPPORTING_FORMS.f2106.triggered(input, result)).toBe(f.line10TotalCents > 0);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("denies reservist Form 2106 when travel distance is 100 miles or less", () => {
    const { result } = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 50_000_00 }],
      form2106: { category: "reservist", travelExpensesCents: 1_500_00, reservistMilesFromHome: 100 },
    });
    expect(result.federal.form2106?.eligible).toBe(false);
    expect(result.federal.form2106?.schedule1Line12Cents).toBe(0);
    expect(result.warnings.some((w) => w.code === "FORM_2106_INELIGIBLE")).toBe(true);
  });

  it("enforces IRC 62(b) performing artist tests (2+ employers, >=$200 each, >10% gross, <=$16,000 AGI)", () => {
    const ok = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Theater", box1WagesCents: 14_000_00 }],
      form2106: {
        category: "performing_artist",
        otherBusinessExpensesCents: 2_000_00,
        performingArtistEmployerCount: 2,
        performingArtistMinEmployerWagesCents: 250_00,
        performingArtistGrossIncomeCents: 14_000_00,
      },
    });
    expect(ok.result.federal.form2106?.eligible).toBe(true);
    expect(ok.result.federal.form2106?.schedule1Line12Cents).toBe(2_000_00);

    const overAgi = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Theater", box1WagesCents: 18_000_00 }],
      form2106: {
        category: "performing_artist",
        otherBusinessExpensesCents: 2_500_00,
        performingArtistEmployerCount: 3,
        performingArtistMinEmployerWagesCents: 500_00,
        performingArtistGrossIncomeCents: 18_000_00,
      },
    });
    expect(overAgi.result.federal.form2106?.eligible).toBe(false);
    expect(overAgi.result.warnings.some((w) => w.code === "FORM_2106_INELIGIBLE")).toBe(true);
  });

  it("qualifies a performing artist exactly when whole-dollar expenses exceed one tenth of gross income", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 1_500 }), fc.integer({ min: -9, max: 9 }), (expenseDollars, dollarsPastTenfold) => {
        const grossCents = (expenseDollars * 10 + dollarsPastTenfold) * 100;
        const { result } = evalReturn({
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "Theater", box1WagesCents: grossCents }],
          form2106: {
            category: "performing_artist",
            otherBusinessExpensesCents: expenseDollars * 100,
            performingArtistEmployerCount: 2,
            performingArtistMinEmployerWagesCents: 200_00,
            performingArtistGrossIncomeCents: grossCents,
          },
        });
        const qualifies = dollarsPastTenfold < 0;
        expect(result.federal.form2106?.eligible).toBe(qualifies);
        expect(result.federal.form2106?.schedule1Line12Cents).toBe(qualifies ? expenseDollars * 100 : 0);
      }),
    );
  });

  it("routes impairment-related work expenses to Schedule A line 16 with zero Schedule A divergence", () => {
    const { input, result } = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00 }],
      scheduleA: { mortgageInterestCents: 12_000_00, stateAndLocalTaxesCents: 6_000_00 },
      form2106: { category: "impairment_related", otherBusinessExpensesCents: 3_200_00 },
    });
    expect(result.federal.form2106?.eligible).toBe(true);
    expect(result.federal.form2106?.schedule1Line12Cents).toBe(0);
    expect(result.federal.form2106?.scheduleALine16Cents).toBe(3_200_00);
    expect(result.federal.scheduleA?.impairmentRelatedWorkExpensesCents).toBe(3_200_00);
    expect(mapScheduleAFields(input, result).divergence).toBeUndefined();
    const f2106Fields = mapForm2106Fields(input, result);
    expect(f2106Fields.divergence).toBeUndefined();
    expect(f2106Fields.text[FORM_2106_FIELDS.occupation]).toBe("Impairment-Related Work Expenses");
  });

  it("computes Form 2106 Part II standard mileage from versioned tax-year rates and reconciles Line 22 to Line 1", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025 as const, 2026 as const),
        fc.integer({ min: 500, max: 15_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        (taxYear, bizMiles, personalMiles) => {
          const totalMiles = bizMiles + personalMiles;
          const { input, result } = evalReturn({
            taxYear,
            w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 60_000_00 }],
            form2106: {
              category: "reservist",
              occupation: "Navy Reserve Pilot",
              reservistMilesFromHome: 180,
              vehicleExpenses: {
                availableForPersonalUseOffDuty: true,
                anotherVehicleAvailableForPersonalUse: true,
                hasEvidenceToSupportDeduction: true,
                evidenceIsWritten: true,
                vehicles: [
                  {
                    datePlacedInService: "2024-05-01",
                    method: "standard_mileage",
                    totalMiles,
                    businessMiles: bizMiles,
                    averageDailyCommutingMiles: 10,
                    commutingMiles: Math.min(personalMiles, 1_000),
                  },
                ],
              },
            },
          });
          const rateTenths = taxYear === 2026 ? 725 : 700;
          const expectedCents = Math.round((bizMiles * rateTenths) / 10);
          const f = result.federal.form2106;
          expect(f !== undefined).toBe(true);
          if (!f) return;
          expect(f.line1VehicleCents).toBe(expectedCents);
          expect(f.partII?.line22StandardMileageCents).toBe(expectedCents);

          const mapped = mapForm2106Fields(input, result);
          expect(mapped.divergence).toBeUndefined();
          expect(mapped.text[FORM_2106_FIELDS.occupation]).toBe("Navy Reserve Pilot");
          expect(mapped.text[FORM_2106_FIELDS.line1VehicleColA]).toBe(mapped.text[FORM_2106_FIELDS.line22StandardMileage]);
          expect(mapped.checkboxes[FORM_2106_FIELDS.line20HasEvidenceYes]).toBe(true);
          expect(mapped.checkboxes[FORM_2106_FIELDS.line21WrittenEvidenceYes]).toBe(true);

          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f2106: mapped }, issues, input);
          expect(issues).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("computes Form 2106 Part II Section C actual expenses for two vehicles and reconciles to Line 1", () => {
    const { input, result } = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 65_000_00 }],
      form2106: {
        category: "reservist",
        occupation: "Air National Guard Officer",
        reservistMilesFromHome: 250,
        vehicleExpenses: {
          availableForPersonalUseOffDuty: false,
          anotherVehicleAvailableForPersonalUse: true,
          hasEvidenceToSupportDeduction: true,
          evidenceIsWritten: true,
          vehicles: [
            {
              datePlacedInService: "2023-02-10",
              method: "actual",
              totalMiles: 10_000,
              businessMiles: 6_000,
              averageDailyCommutingMiles: 8,
              commutingMiles: 1_500,
              gasOilRepairsInsuranceCents: 4_000_00,
              vehicleRentalsCents: 1_200_00,
              inclusionAmountCents: 200_00,
            },
            {
              datePlacedInService: "2024-09-20",
              method: "actual",
              totalMiles: 8_000,
              businessMiles: 2_000,
              averageDailyCommutingMiles: 0,
              commutingMiles: 0,
              gasOilRepairsInsuranceCents: 2_000_00,
              employerProvidedVehicleValueCents: 400_00,
            },
          ],
        },
      },
    });
    const f = result.federal.form2106;
    expect(f !== undefined).toBe(true);
    if (!f) return;
    expect(f.line1VehicleCents).toBe(3_600_00);
    const mapped = mapForm2106Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_2106_FIELDS.line29TotalActualColA]).toBe("3,000.00");
    expect(mapped.text[FORM_2106_FIELDS.line29TotalActualColB]).toBe("600.00");
    expect(mapped.text[FORM_2106_FIELDS.line1VehicleColA]).toBe("3,600.00");
    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f2106: mapped }, issues, input);
    expect(issues).toEqual([]);
  });

  it("emits divergence for lump-sum vehicle expenses without Part II substantiation or with Section D depreciation", () => {
    const lumpSum = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 55_000_00 }],
      form2106: { category: "reservist", vehicleExpensesCents: 1_500_00, reservistMilesFromHome: 150 },
    });
    const lumpPlan = planSupportingForms(lumpSum.input, lumpSum.result, { f2106: new Uint8Array([1]) });
    expect(lumpPlan.attached.has("f2106")).toBe(false);
    expect(lumpPlan.reasons.some((r) => r.code === "FORM_2106_PART_II_MISSING")).toBe(true);

    const dep = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 55_000_00 }],
      form2106: {
        category: "reservist",
        reservistMilesFromHome: 150,
        vehicleExpenses: {
          availableForPersonalUseOffDuty: true,
          anotherVehicleAvailableForPersonalUse: true,
          hasEvidenceToSupportDeduction: true,
          evidenceIsWritten: true,
          vehicles: [
            {
              datePlacedInService: "2024-01-15",
              method: "actual",
              totalMiles: 10_000,
              businessMiles: 5_000,
              gasOilRepairsInsuranceCents: 2_000_00,
              depreciationCents: 1_000_00,
            },
          ],
        },
      },
    });
    const depPlan = planSupportingForms(dep.input, dep.result, { f2106: new Uint8Array([1]) });
    expect(depPlan.attached.has("f2106")).toBe(false);
    expect(depPlan.reasons.some((r) => r.code === "FORM_2106_SECTION_D_DEPRECIATION")).toBe(true);
  });
});

describe("Form 3903 military moving expenses (IRC 217(g))", () => {
  it("deducts unreimbursed moving expenses on Schedule 1 line 14 only for active-duty PCS orders", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_00 }),
        fc.integer({ min: 0, max: 5_000_00 }),
        fc.integer({ min: 0, max: 8_000_00 }),
        (goods, travel, reimb) => {
          const { input, result } = evalReturn({
            w2s: [{ id: "w1", owner: "primary", employer: "USAF", box1WagesCents: 70_000_00 }],
            form3903: {
              activeDutyMilitaryOrder: true,
              householdGoodsCents: goods,
              travelAndLodgingCents: travel,
              employerReimbursementsCents: reimb,
            },
          });
          const expected = Math.max(0, goods + travel - reimb);
          expect(result.federal.form3903?.schedule1Line14Cents).toBe(expected);
          expect(mapSchedule1Fields(input, result).divergence).toBeUndefined();
          expect(SUPPORTING_FORMS.f3903.triggered(input, result)).toBe(expected > 0);
        },
      ),
      { numRuns: 30 },
    );

    const civilian = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 70_000_00 }],
      form3903: { activeDutyMilitaryOrder: false, householdGoodsCents: 4_000_00 },
    });
    expect(civilian.result.federal.form3903?.schedule1Line14Cents).toBe(0);
    expect(civilian.result.warnings.some((w) => w.code === "FORM_3903_NON_MILITARY_INELIGIBLE")).toBe(true);
  });
});

describe("Legal fee adjustments (IRC 62(a)(20)/(21)) and 2026 excess educator expenses", () => {
  it("caps Schedule 1 lines 24h and 24i at the respective taxable awards", () => {
    const { input, result } = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 100_000_00 }],
      legalFeeAdjustments: {
        discriminationLegalFeesCents: 15_000_00,
        discriminationTaxableAwardCents: 12_000_00,
        whistleblowerLegalFeesCents: 4_000_00,
        whistleblowerTaxableAwardCents: 20_000_00,
      },
    });
    expect(result.federal.legalFeeAdjustments?.schedule1Line24hCents).toBe(12_000_00);
    expect(result.federal.legalFeeAdjustments?.schedule1Line24iCents).toBe(4_000_00);
    expect(mapSchedule1Fields(input, result).divergence).toBeUndefined();
  });

  it("routes 2026 educator expenses above $350 to Schedule A line 16 but does not in 2025", () => {
    const y2026 = evalReturn({
      taxYear: 2026,
      w2s: [{ id: "w1", owner: "primary", employer: "School", box1WagesCents: 75_000_00 }],
      educatorExpenses: { primaryEligibleEducator: true, primaryExpensesCents: 1_100_00 },
      scheduleA: { mortgageInterestCents: 14_000_00, stateAndLocalTaxesCents: 5_000_00 },
    });
    expect(y2026.result.federal.scheduleA?.excessEducatorExpensesCents).toBe(750_00);
    expect(mapScheduleAFields(y2026.input, y2026.result).divergence).toBeUndefined();

    const y2025 = evalReturn({
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "School", box1WagesCents: 75_000_00 }],
      educatorExpenses: { primaryEligibleEducator: true, primaryExpensesCents: 1_100_00 },
      scheduleA: { mortgageInterestCents: 14_000_00, stateAndLocalTaxesCents: 5_000_00 },
    });
    expect(y2025.result.federal.scheduleA?.excessEducatorExpensesCents).toBe(0);
  });
});

describe("IRC 1341 claim of right repayment (> $3,000)", () => {
  it("automatically selects whichever of Schedule A deduction or Schedule 3 line 13b credit yields lower net tax", () => {
    const creditWins = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 90_000_00 }],
      irc1341Repayment: { repaidAmountCents: 10_000_00, priorYearTaxReductionCents: 3_700_00 },
    });
    expect(creditWins.result.federal.irc1341?.method).toBe("credit");
    expect(creditWins.result.federal.irc1341?.schedule3Line13zCreditCents).toBe(3_700_00);
    expect(creditWins.result.federal.irc1341?.scheduleALine16DeductionCents).toBe(0);
    expect(SUPPORTING_FORMS.f1040s3.triggered(creditWins.input, creditWins.result)).toBe(true);
    expect(mapSchedule3Fields(creditWins.input, creditWins.result).text["topmostSubform[0].Page1[0].f1_31[0]"]).toBe("3,700.00");

    const deductionWins = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 300_000_00 }],
      scheduleA: { mortgageInterestCents: 20_000_00, stateAndLocalTaxesCents: 10_000_00 },
      irc1341Repayment: { repaidAmountCents: 20_000_00, priorYearTaxReductionCents: 2_000_00 },
    });
    expect(deductionWins.result.federal.irc1341?.method).toBe("deduction");
    expect(deductionWins.result.federal.irc1341?.scheduleALine16DeductionCents).toBe(20_000_00);
    expect(deductionWins.result.federal.irc1341?.schedule3Line13zCreditCents).toBe(0);
    expect(mapScheduleAFields(deductionWins.input, deductionWins.result).divergence).toBeUndefined();

    const belowThreshold = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 90_000_00 }],
      irc1341Repayment: { repaidAmountCents: 3_000_00, priorYearTaxReductionCents: 720_00 },
    });
    expect(belowThreshold.result.federal.irc1341?.method).toBe("none");
    expect(belowThreshold.result.warnings.some((w) => w.code === "IRC_1341_BELOW_THRESHOLD")).toBe(true);
  });
});

describe("Occupation rules, Form 982 student loan discharge, Schedule C breaks, and statutory guardrails", () => {
  it("excludes up to $3,000 per retired public safety officer under IRC 402(l) separately from Form 5329 code 01", () => {
    const { result } = evalReturn({
      form1099Rs: [
        {
          id: "pso-1",
          payer: "Fire Pension",
          box1GrossDistributionCents: 45_000_00,
          box2aTaxableAmountCents: 45_000_00,
          box7DistributionCode: "7",
          retiredPublicSafetyOfficer: true,
          publicSafetyHealthInsurancePremiumsCents: 4_800_00,
        },
      ],
    });
    expect(result.federal.publicSafety402l?.totalExcludedCents).toBe(3_000_00);
    expect(result.federal.agiCents).toBe(42_000_00);
  });

  it("includes IRC 107 clergy housing allowance in Schedule SE but not income tax, and honors Form 4361 SE opt-out", () => {
    const withSe = evalReturn({
      w2s: [{ id: "m1", owner: "primary", employer: "Parish", box1WagesCents: 50_000_00 }],
      clergyTax: { housingAllowanceCents: 24_000_00, housingExpensesCents: 22_000_00, fairRentalValueCents: 25_000_00 },
    });
    expect(withSe.result.federal.clergyTax?.incomeTaxExcludedHousingCents).toBe(22_000_00);
    expect(withSe.result.federal.clergyTax?.seHousingAllowanceIncludedCents).toBe(24_000_00);
    expect(withSe.result.federal.seTaxCents).toBeGreaterThan(0);
    expect(mapScheduleSeFields(withSe.input, withSe.result).divergence).toBeUndefined();

    const optedOut = evalReturn({
      w2s: [{ id: "m1", owner: "primary", employer: "Parish", box1WagesCents: 50_000_00 }],
      clergyTax: { housingAllowanceCents: 24_000_00, form4361Approved: true },
    });
    expect(optedOut.result.federal.seTaxCents).toBe(0);
    expect(optedOut.result.warnings.some((w) => w.code === "CLERGY_FORM_4361_SE_EXEMPT")).toBe(true);

    const partialExempt = evalReturn({
      scheduleCBusinesses: [{ owner: "primary", principalBusiness: "Ministry & Consulting", grossReceiptsCents: 60_000_00 }],
      clergyTax: { owner: "primary", housingAllowanceCents: 12_000_00, form4361Approved: true, ministerialScheduleCProfitCents: 40_000_00 },
    });
    expect(partialExempt.result.federal.seTaxCents).toBeGreaterThan(0);
    expect(mapScheduleSeFields(partialExempt.input, partialExempt.result).divergence).toBeUndefined();
  });

  it("excludes student loans discharged due to death or total disability under IRC 108(f)(5) with zero attribute reduction", () => {
    const { result } = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 40_000_00 }],
      form982: { canceledDebtCents: 35_000_00, studentLoanDeathOrDisability: true, insolvency: false },
    });
    expect(result.federal.form982?.appliedExclusion).toBe("student_loan_death_disability");
    expect(result.federal.form982?.excludedCanceledDebtCents).toBe(35_000_00);
    expect(result.federal.form982?.taxableCanceledDebtCents).toBe(0);
    expect(result.federal.form982?.requiredAttributeReductionCents).toBe(0);
  });

  it("applies 80% DOT hours-of-service meals rate and IRC 263A(h) creative-cost expensing on Schedule C", () => {
    const { result } = evalReturn({
      scheduleCBusinesses: [
        {
          owner: "primary",
          principalBusiness: "Long-haul trucking & photography",
          grossReceiptsCents: 100_000_00,
          applyMealsFiftyPercentCap: true,
          dotHoursOfServiceMeals: true,
          grossMealsCents: 5_000_00,
          creativeExpenses263AhCents: 7_500_00,
        },
      ],
    });
    expect(result.federal.scheduleCNetProfitCents).toBe(100_000_00 - 4_000_00 - 7_500_00);
  });

  it("subtracts statutory tax-free receipts via Schedule 1 when reportedInTaxableIncome is true and leaves AGI unchanged when false", () => {
    const base = evalReturn({ w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 100_000_00 }] });
    const sharedReceipts = {
      personalInjurySettlementCents: 50_000_00,
      personalInjuryPunitiveOrInterestCents: 2_000_00,
      vaDisabilityPayCents: 18_000_00,
      fosterCarePaymentsCents: 12_000_00,
      accountablePlanTravelStipendsCents: 6_000_00,
      cardRewardsAndMilesCents: 1_500_00,
      nonPurchaseBankOrReferralBonusCents: 300_00,
    };
    const notReported = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 100_000_00 }],
      statutoryExclusions: { ...sharedReceipts, reportedInTaxableIncome: false },
    });
    expect(notReported.result.federal.agiCents).toBe(base.result.federal.agiCents);
    expect(notReported.result.federal.statutoryExclusions?.schedule1ExclusionAdjustmentCents).toBe(0);

    const withExcl = evalReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: 100_000_00 }],
      statutoryExclusions: { ...sharedReceipts, reportedInTaxableIncome: true },
    });
    expect(withExcl.result.federal.agiCents).toBe(base.result.federal.agiCents - 87_500_00);
    expect(withExcl.result.federal.statutoryExclusions?.totalExcludedReceiptsCents).toBe(87_500_00);
    expect(withExcl.result.federal.statutoryExclusions?.schedule1ExclusionAdjustmentCents).toBe(-87_500_00);
    expect(withExcl.result.invariants).toEqual([]);
    const codes = new Set(withExcl.result.warnings.map((w) => w.code));
    expect(codes.has("STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE")).toBe(true);
    expect(codes.has("STATUTORY_EXCLUSION_TAXABLE_COMPONENT")).toBe(true);
  });
});
