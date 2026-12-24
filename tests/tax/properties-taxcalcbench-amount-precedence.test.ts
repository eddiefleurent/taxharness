import { describe, expect, it } from "vitest";
import { mapHousehold } from "../../scripts/eval/taxcalcbench/mapper.js";
import { runProperty } from "../helpers/property-harness.js";

const flag = (value: unknown) => ({ value });
const fixture = (data: Record<string, unknown>, filingStatus = "single") => ({
  input: { return_data: { irs1040: { filing_status: flag(filingStatus) }, ...data } },
});

describe("TaxCalcBench amount-over-boolean precedence", () => {
  it("uses explicit federal adjustment, contribution, and marketplace amounts despite No flags", () => {
    const mapped = mapHousehold(
      fixture({
        irs1040_schedule1: {
          paid_student_loan_interest: flag("No"),
          student_interest: flag(98.12),
          qualified_educator: flag(false),
          tp_educator_exp_amount: flag(250),
        },
        ira_contributions_credits_screen: flag(false),
        ira: { IRAcontributionTP: flag(2_000), IRAcontributionSP: flag(3_000), rothIRAcontributionTP: flag(500) },
        hsa_credits_screen: flag(false),
        hsa: { hsaContribCurYrTP: flag(2_500), hsaLastMonthRuleStatusTP: flag("FAMILY"), hsaStatusChangeDurYrTP: flag(false) },
        hsa_addtl: { hsaMonthsCoverSelfTP: flag(6) },
        irs8962: {
          received_1095a: flag(false),
          full_year_coverage_1095a: flag(false),
          annual_premium: flag(500),
          annual_premium_slcsp: flag(600),
          annual_advanced_ptc: flag(300),
        },
      }),
      "us",
    );
    expect(mapped.input.studentLoanInterest?.interestPaidCents).toBe(9_812);
    expect(mapped.input.iraDeduction).toMatchObject({
      primary: { traditionalContributionCents: 200_000, rothContributionCents: 50_000 },
      spouse: { traditionalContributionCents: 300_000 },
    });
    expect(mapped.input.hsa).toMatchObject({ directContributionsCents: 250_000 });
    expect(mapped.input.educatorExpenses?.primaryExpensesCents).toBe(25_000);
    expect(mapped.input.form8962?.annual).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 30_000 });
    expect(mapped.warnings.filter((warning) => warning.includes("used stated amount")).length).toBeGreaterThanOrEqual(6);
  });

  it("keeps explicit HSA months over a No coverage-change answer", () => {
    const mapped = mapHousehold(
      fixture({
        hsa: { hsaContribCurYrTP: flag(2_500), hsaLastMonthRuleStatusTP: flag("SELF"), hsaStatusChangeDurYrTP: flag(false) },
        hsa_addtl: { hsaMonthsCoverSelfTP: flag(6), hsaMonthsOver55NoMedSelfTP: flag(0) },
      }),
      "us",
    );
    expect(mapped.input.hsa).toMatchObject({ coverage: "self", eligibleMonths: 6, directContributionsCents: 250_000 });
    const fullYear = mapHousehold(
      fixture({ hsa: { hsaContribCurYrTP: flag(2_500), hsaLastMonthRuleStatusTP: flag("SELF"), hsaStatusChangeDurYrTP: flag(false) } }),
      "us",
    );
    expect(fullYear.input.hsa).toMatchObject({ coverage: "self", eligibleMonths: 12 });
  });

  it("uses New York and Illinois use-tax, STAR, and property-tax amounts despite No flags", () => {
    const ny = mapHousehold(
      {
        input: {
          return_data: { irs1040: { filing_status: flag("single") } },
          ny_tax_return: {
            ny_return_data: {
              ny_process_bo: {
                ny_composition: {
                  ny_composition_forms: {
                    form_IT201: { subject_to_use_tax: flag("No"), use_tax: flag(75) },
                    ny_IT119: { received_star_notice: flag(false), underpayment_amount1: flag(20), underpayment_amount2: flag(5) },
                  },
                },
              },
            },
          },
        },
      },
      "ny",
    );
    expect(ny.input.nyLocalResidency?.useTaxCents).toBe(7_500);
    expect(ny.input.nyStarCreditCents).toBe(2_500);
    const il = mapHousehold(
      {
        input: {
          return_data: { irs1040: { filing_status: flag("single") } },
          il_tax_return: {
            il_return_data: {
              il_formIL1040: { paid_use_tax: flag(false), use_tax: flag(40) },
              il_sch_ilicr: {
                paid_property_tax: flag(false),
                step2_property_tax: flag(1_000),
                step2_business_prop_tax_deduction_amt: flag(200),
              },
              il_sch_il1299_c: { il_step2: {} },
            },
          },
        },
      },
      "il",
    );
    expect(il.input.ilCredits).toMatchObject({ propertyTaxCents: 80_000, useTaxCents: 4_000 });
  });

  it("honors followStatedNo for marketplace premiums, Illinois property/use tax, and New York STAR underpayments", () => {
    runProperty({
      name: "taxcalcbench-follow-stated-no-consistency",
      runs: 80,
      baseSeed: 0x70ce_4e01,
      generate: (rng) => ({
        noValue: rng.pick([false, "No", "no"] as const),
        premium: rng.int(1, 2_000),
        slcsp: rng.int(1, 3_000),
        aptc: rng.int(1, 1_500),
        ilUse: rng.int(1, 500),
        ilProp: rng.int(1_000, 5_000),
        ilBiz: rng.int(1, 400),
        nyUse: rng.int(1, 500),
        star1: rng.int(1, 300),
        star2: rng.int(1, 200),
      }),
      check: (g) => {
        const usData = {
          irs8962: {
            received_1095a: flag(g.noValue),
            full_year_coverage_1095a: flag(true),
            annual_premium: flag(g.premium),
            annual_premium_slcsp: flag(g.slcsp),
            annual_advanced_ptc: flag(g.aptc),
          },
        };
        const usDefault = mapHousehold(fixture(usData), "us");
        expect(usDefault.input.form8962?.annual).toEqual({
          enrollmentPremiumsCents: g.premium * 100,
          slcspCents: g.slcsp * 100,
          aptcCents: g.aptc * 100,
        });
        const usNoWins = mapHousehold(fixture(usData), "us", { followStatedNo: true });
        expect(usNoWins.input.form8962).toBeUndefined();
        expect(usNoWins.warnings.filter((warning) => warning.includes("followed No")).length).toBeGreaterThanOrEqual(3);
        expect(usDefault.warnings.filter((warning) => warning.includes("used stated amount")).length).toBeGreaterThanOrEqual(3);

        const ilFixture = {
          input: {
            return_data: { irs1040: { filing_status: flag("single") } },
            il_tax_return: {
              il_return_data: {
                il_formIL1040: { paid_use_tax: flag(g.noValue), use_tax: flag(g.ilUse) },
                il_sch_ilicr: {
                  paid_property_tax: flag(g.noValue),
                  step2_property_tax: flag(g.ilProp),
                  step2_business_prop_tax_deduction_amt: flag(g.ilBiz),
                },
                il_sch_il1299_c: { il_step2: {} },
              },
            },
          },
        };
        const ilDefault = mapHousehold(ilFixture, "il");
        expect(ilDefault.input.ilCredits).toMatchObject({ propertyTaxCents: (g.ilProp - g.ilBiz) * 100, useTaxCents: g.ilUse * 100 });
        const ilNoWins = mapHousehold(ilFixture, "il", { followStatedNo: true });
        expect(ilNoWins.input.ilCredits).toMatchObject({ propertyTaxCents: 0, useTaxCents: 0 });
        expect(ilNoWins.warnings.filter((warning) => warning.includes("followed No")).length).toBeGreaterThanOrEqual(3);

        const nyFixture = {
          input: {
            return_data: { irs1040: { filing_status: flag("single") } },
            ny_tax_return: {
              ny_return_data: {
                ny_process_bo: {
                  ny_composition: {
                    ny_composition_forms: {
                      form_IT201: { subject_to_use_tax: flag(g.noValue), use_tax: flag(g.nyUse) },
                      ny_IT119: {
                        received_star_notice: flag(g.noValue),
                        underpayment_amount1: flag(g.star1),
                        underpayment_amount2: flag(g.star2),
                      },
                    },
                  },
                },
              },
            },
          },
        };
        const nyDefault = mapHousehold(nyFixture, "ny");
        expect(nyDefault.input.nyLocalResidency?.useTaxCents).toBe(g.nyUse * 100);
        expect(nyDefault.input.nyStarCreditCents).toBe((g.star1 + g.star2) * 100);
        const nyNoWins = mapHousehold(nyFixture, "ny", { followStatedNo: true });
        expect(nyNoWins.input.nyLocalResidency?.useTaxCents ?? 0).toBe(0);
        expect(nyNoWins.input.nyStarCreditCents).toBe(0);
        expect(nyNoWins.warnings.filter((warning) => warning.includes("followed No")).length).toBeGreaterThanOrEqual(3);
      },
    });
  });
});
