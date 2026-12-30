import { describe, expect, it } from "vitest";
import { mapHousehold, mergeExtractedInput } from "../../scripts/eval/taxcalcbench/mapper.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const flag = (value: unknown) => ({ value });
const wageW2 = (cents: number, owner: "primary" | "spouse" = "primary") => ({
  id: `w2-${owner}`,
  employer: "Synthetic",
  owner,
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});
const fixture = (data: Record<string, unknown>, filingStatus = "single", irs1040: Record<string, unknown> = {}) => ({
  input: { return_data: { irs1040: { filing_status: flag(filingStatus), ...irs1040 }, ...data } },
});
const base = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" } as const;
const ira = (id: string, owner: "primary" | "spouse", cents: number, code: string) => ({
  id,
  payer: "Custodian",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: code,
  iraSepSimple: true,
});

describe("Form 1099-R, Form 8606 and disability hints", () => {
  const row = (owner: string, supplemental: Record<string, unknown> = {}) => ({
    OWNER: flag(owner),
    supplemental_inputs: { notRetirementAge: flag(false), ...supplemental },
  });

  it("splits a spouse Roth conversion from the distribution and treats a distribution with no 8606 amount as rolled over", () => {
    const q = fixture(
      {
        f1099r: [row("taxpayer"), row("spouse", { rothConvAmount: flag(7000) })],
        f8606_ui: {
          tradValueTP: flag(44444),
          sepSimpleValueTP: flag(5555),
          tradiIRAbasisTP: flag(4444),
          tradValueSP: flag(54444),
          sepSimpleValueSP: flag(4555),
          tradiIRAbasisSP: flag(5444),
        },
        f8606_di: { grossIRADistLessRolloverOverTP: flag(0), grossIRADistLessRolloverOverSP: flag(1000) },
      },
      "married_jointly",
      { tp_date_of_birth: flag("1961-05-10"), sp_date_of_birth: flag("1960-02-02") },
    );
    const { input, retirement } = mapHousehold(q, "us");
    const extracted = TaxReturnInputSchema.parse({
      ...base,
      filingStatus: "mfj",
      form1099Rs: [ira("a", "primary", 700000, "1"), ira("b", "primary", 800000, "7")],
    });
    const result = calculateReturn(mergeExtractedInput(input, extracted, retirement));
    expect(result.federal.taxableIraAndPensionCents).toBe(735000);
    expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
  });

  it("marks a disability pension before retirement age as earned income and requests Schedule R", () => {
    const q = fixture({ f1099r: [row("taxpayer", { notRetirementAge: flag(true) })], check_sch_r_calc: flag(true) });
    const { input, retirement } = mapHousehold(q, "us");
    const extracted = TaxReturnInputSchema.parse({
      ...base,
      form1099Rs: [{ id: "d", payer: "Plan", box1GrossDistributionCents: 1500000, box7DistributionCode: "3" }],
    });
    const merged = mergeExtractedInput(input, extracted, retirement);
    expect(merged.form1099Rs[0]?.disabilityBeforeMinimumRetirementAge).toBe(true);
    expect(merged.scheduleR).toEqual({
      primaryDisabled: false,
      spouseDisabled: false,
      nontaxablePensionAndDisabilityCents: 0,
      livedApartAllYear: false,
    });
  });
});

describe("Form 8962 excess advance premium tax credit", () => {
  it("repays the whole advance credit above 400% of the poverty line", () => {
    const marketplace = { received_1095a: flag(true), full_year_coverage_1095a: flag(true), annual_advanced_ptc: flag(6000) };
    const documents = { w2s: [wageW2(30_000_000)] };
    const withForm = calculateReturn(mapHousehold(fixture({ irs8962: marketplace }), "us", { documents }).input);
    const without = calculateReturn(mapHousehold(fixture({ irs8962: { received_1095a: flag(false) } }), "us", { documents }).input);
    expect(withForm.federal.totalTaxCents - without.federal.totalTaxCents).toBe(600000);
  });
});

describe("multiple Schedule C businesses and expenses", () => {
  const business = (who: string, extra: Record<string, unknown>) => ({
    who_applies_to: flag(who),
    schc_at_risk: flag(true),
    material_participate: flag(true),
    qualified_business: flag(true),
    ...extra,
  });

  it("keeps the full Consulting contribution when Accounting loses money", () => {
    const { input } = mapHousehold(
      fixture({
        irs1040_schedulec: [
          business("taxpayer", { supplies: flag(4233) }),
          business("taxpayer", { gross_receipts_cash: flag(7580), keogh_contributions: flag(1270) }),
        ],
      }),
      "us",
    );
    const result = calculateReturn(input);
    expect(result.federal.scheduleCNetProfitCents).toBe(334700);
    expect(result.federal.individualBreaks?.seRetirement).toMatchObject({ sponsoringBusinessId: "schedule-c-2", deductionCents: 127000 });
  });

  it("sums rows per owner and deducts the full expense list, 50% of meals and vehicle parking", () => {
    const q = fixture(
      {
        irs1040_schedulec: [
          business("taxpayer", {
            gross_receipts_cash: flag(10000),
            pension_psp: flag(100),
            depletion: flag(50),
            meal_entertainment: flag(200),
            entertainment: flag(25),
            vehicle_info_group: [
              { vehicle_standard_mileage: flag(true), vehicle_business_miles: flag(100), car_truck_expense_parking: flag(4) },
            ],
            se_health_insurance: flag(300),
            keogh_contributions: flag(400),
          }),
          business("taxpayer", { gross_receipts_cash: flag(2000), supplies: flag(500) }),
          business("spouse", { gross_receipts_cash: flag(3000), noFormDepreciation: flag(1000) }),
        ],
      },
      "married_jointly",
    );
    const { input } = mapHousehold(q, "us");
    const primaryDollars = 10000 - 100 - 50 - 100 - 70 - 4 + (2000 - 500);
    expect(input.scheduleCOwner).toBe("primary");
    expect(calculateReturn(input).federal.scheduleCNetProfitCents).toBe(primaryDollars * 100 + 200000);
    expect(input.scheduleCBusinesses?.[2]?.owner).toBe("spouse");
    expect(input.seHealthInsurance).toMatchObject({ owner: "primary", premiumsPaidCents: 30000 });
    expect(input.scheduleCBusinesses?.[0]?.keoghContributionsCents).toBe(40000);
  });
});

describe("partial-year HSA coverage", () => {
  it("prorates the limit by covered months and keeps the catch-up for months at age 55", () => {
    const q = fixture(
      {
        hsa: { hsaContribCurYrTP: flag(2500), hsaLastMonthRuleStatusTP: flag("SELF"), hsaStatusChangeDurYrTP: flag(true) },
        hsa_addtl: { hsaMonthsCoverSelfTP: flag(6), hsaMonthsCoverFamilyTP: flag(0), hsaMonthsOver55NoMedSelfTP: flag(6) },
      },
      "single",
      { tp_date_of_birth: flag("1958-07-07") },
    );
    const documents = { w2s: [wageW2(10_000_000)] };
    const { input } = mapHousehold(q, "us", { documents });
    expect(input.hsa).toMatchObject({ coverage: "self", eligibleMonths: 6 });
    expect(calculateReturn(input).federal.agiCents).toBe(10_000_000 - 250_000);
  });
});

describe("Schedule 1 income, adjustments, OID, K-1 and Schedule A other items", () => {
  it("includes pre-2019 alimony and other income, deducts adjustments and keeps other deductions out of gambling losses", () => {
    const q = fixture(
      {
        addtl_income: {
          alimonyReceivedTP: flag(666),
          alimonyRecDate: flag("2016-08-08"),
          juryPayTP: flag(26),
          prizesAwardsTP: flag(36),
          otherIncomeAmount1: flag(86),
        },
        adjustments: { alimonyPaidAmount: flag(555), alimonyPaidDate: flag("2017-08-08"), attorneyFees: flag(37) },
        oth_adjustments: { JURY_PAYAdjustmentTP: flag(7) },
        irs1040_scheduleb: { irs1099_oid: [{ irs1099oid_who_applies_to: flag("taxpayer"), irs1099oid_oid: flag(100) }] },
        schk1: [{ nonPassiveOBI: flag(2000) }],
        scha_tax: { taxAmt1: flag(500) },
        scha_oth: { miscNot2Type1: flag("IMPAIRMENT-RELATED WORK EXPENSES"), miscNot2Amt1: flag(100) },
        deduction_override: flag("force_itemized"),
      },
      "single",
    );
    const { input } = mapHousehold(q, "us");
    expect(input.additionalIncomeCents).toBe((666 + 26 + 36 + 86) * 100);
    expect(input.adjustmentsToIncomeCents).toBe((555 + 37 + 7) * 100);
    expect(input.form1099Ints[0]?.box1InterestCents).toBe(10000);
    expect(input.scheduleEOrdinaryIncomeCents).toBe(200000);
    expect(input.scheduleA?.otherItemizedCents).toBe(60000);
    expect(input.scheduleA?.gamblingLossesCents).toBeUndefined();
  });

  it("excludes alimony under agreements made after 2018", () => {
    const q = fixture({
      addtl_income: { alimonyReceivedTP: flag(900), alimonyRecDate: flag("2020-01-01") },
      adjustments: { alimonyPaidAmount: flag(800), alimonyPaidDate: flag("2019-12-31") },
    });
    const { input } = mapHousehold(q, "us");
    expect(input.additionalIncomeCents).toBe(0);
    expect(input.adjustmentsToIncomeCents).toBe(0);
  });
});

describe("1098-E student loan interest reconciliation", () => {
  it("does not stack a duplicate manual amount on 1098-E interest in mergeExtractedInput", () => {
    const baseInput = TaxReturnInputSchema.parse({
      ...base,
      w2s: [wageW2(5_000_000)],
      studentLoanInterest: { interestPaidCents: 100_000, form1098EReceived: true },
    });
    const extracted = TaxReturnInputSchema.parse({
      ...base,
      w2s: [],
      form1098Es: [{ id: "e1", lenderName: "Lender", box1StudentLoanInterestCents: 120_000 }],
    });
    const merged = mergeExtractedInput(baseInput, extracted);
    expect(merged.studentLoanInterest).toBeUndefined();
    expect(calculateReturn(merged).federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(120_000);
    const excessBase = TaxReturnInputSchema.parse({
      ...base,
      w2s: [wageW2(5_000_000)],
      studentLoanInterest: { interestPaidCents: 200_000, form1098EReceived: true },
    });
    const mergedExcess = mergeExtractedInput(excessBase, extracted);
    expect(mergedExcess.studentLoanInterest?.interestPaidCents).toBe(80_000);
  });
});

it("keeps the HSA penalty unchanged when a larger distribution precedes the exempt one", () => {
  const q = fixture({ hsa_dist: { qualMedExpDispTP: flag(100) } });
  for (const amounts of [
    [20000, 10000],
    [10000, 20000],
  ]) {
    const documents = { form1099SAs: amounts.map((box1GrossDistributionCents) => ({ distributionCode: "1", box1GrossDistributionCents })) };
    const { input } = mapHousehold(q, "us", { documents });
    expect(calculateReturn(input).federal.hsa?.primary.distributionAdditionalTaxCents).toBe(4000);
    expect(input.form1099SAs.map((form) => form.qualifiedMedicalExpensesCents)).toEqual([0, 0]);
  }
});

it("counts each owner's qualified HSA expenses once across replayed distributions", () => {
  const q = fixture(
    { hsa_dist: { unreimbQualMedExpORTP: flag(120), unreimbQualMedExpORSP: flag(50), qualMedExpDispSP: flag(100) } },
    "married_jointly",
  );
  const mapped = mapHousehold(q, "us");
  const form = { distributionCode: "1", box1GrossDistributionCents: 10000 };
  const form1099SAs = [{ ...form, qualifiedMedicalExpensesCents: 3000 }, form, { ...form, owner: "spouse" }];
  const input = mergeExtractedInput(mapped.input, TaxReturnInputSchema.parse({ ...mapped.input, form1099SAs }), mapped.retirement);
  const hsa = calculateReturn(input).federal.hsa;
  expect(hsa?.primary.taxableDistributionCents).toBe(8000);
  expect(hsa?.spouse?.taxableDistributionCents).toBe(5000);
  expect(hsa?.spouse?.distributionAdditionalTaxCents).toBe(0);
});
