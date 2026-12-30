import { describe, expect, it } from "vitest";
import { mapHousehold } from "../../scripts/eval/taxcalcbench/mapper.js";
import { parsePriorReturnFacts } from "../../scripts/eval/taxcalcbench/prior-return.js";
import { applyScheduleCLinkage } from "../../scripts/eval/taxcalcbench/schedulec-link.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const flag = (value: unknown) => ({ value });
const fixture = (data: Record<string, unknown>, filingStatus = "single", irs1040: Record<string, unknown> = {}) => ({
  input: { return_data: { irs1040: { filing_status: flag(filingStatus), ...irs1040 }, ...data } },
});
const business = (extra: Record<string, unknown> = {}) => ({
  who_applies_to: flag("taxpayer"),
  schc_at_risk: flag(true),
  material_participate: flag(true),
  qualified_business: flag(true),
  ...extra,
});
const caZeros = () => ({
  add_gross_income: flag(0),
  add_net_loss: flag(0),
  sub_net_profit: flag(0),
  sub_setax: flag(0),
  sub_sehi: flag(0),
});
const caAsset = (extra: Record<string, unknown> = {}) => ({
  asset_description: flag("CY 5YR HY 200DB 60% Bonus"),
  date_in_service: flag("2025-01-01"),
  classification: flag("5YR"),
  convention: flag("HY"),
  depreciation_method: flag("200DB"),
  actual_cost: flag(10000),
  business_use_pct: flag(100),
  not_179_property: flag(false),
  not_qualified_special_depreciation: flag(false),
  ...extra,
});
const caFixture = (assets: Record<string, unknown>[]) => ({
  input: {
    return_data: {
      irs1040: { filing_status: flag("single") },
      irs1040_schedulec: [business({ gross_receipts_cash: flag(20000), depreciable_assets_group: assets })],
      ca_form540_schca: caZeros(),
    },
    ca_tax_return: { ca_return_data: { ca_form540: { ca_payments: {} }, ca_form540_schca: caZeros() } },
  },
});

describe("prior-year 1040 intake facts", () => {
  const text = [
    "Age/Blindness You: Were born before January 2, 1960 X Are blind Spouse: Was born before January 2, 1960 Is blind",
    "Dependents (see instructions): (2) Social security (3) Relationship to you",
    "Kid One 900-45-6789 son",
    "Kid Two 900-45-6789 foster child",
    "Kid Three 900-45-6789 other",
    "Income 1a wages",
  ].join("\n");

  it("reads blind checkboxes and dependent relationships in row order", () => {
    expect(parsePriorReturnFacts(text)).toMatchObject({
      taxpayerBlind: true,
      spouseBlind: false,
      dependentRelationships: ["son", "foster child", "other"],
    });
  });

  it("preserves dependent row alignment when a relationship is unrecognized", () => {
    const aligned = [
      "Dependents (see instructions): (2) Social security (3) Relationship to you",
      "Kid One 900-45-6789 cousin",
      "Kid Two 900-45-6789 son",
      "Income 1a wages",
    ].join("\n");
    expect(parsePriorReturnFacts(aligned).dependentRelationships).toEqual(["cousin", "son"]);
  });

  it("reads spouse blindness from a wrapped Age/Blindness line and half-sister relationships", () => {
    const wrapped = [
      "Age/Blindness You: Were born before January 2, 1960 X Are blind",
      "Spouse: Was born before January 2, 1960 X Is blind",
      "Dependents (see instructions): (2) Social security (3) Relationship to you",
      "Kid One 900-45-6789 half sister",
      "Kid Two 900-45-6789 child",
      "Income 1a wages",
    ].join("\n");
    const prior = parsePriorReturnFacts(wrapped);
    expect(prior).toMatchObject({ taxpayerBlind: true, spouseBlind: true, dependentRelationships: ["half sister", "child"] });
    const dependent = {
      dependent_date_of_birth: flag("2016-06-15"),
      dependent_months_lived_in_us: flag(12),
      dependent_us_citizen_national_or_resident_alien: flag(true),
      dependent_supported_by_tp: flag(true),
      dependent_relative_gross_income_eq_or_above_threshold: flag(false),
    };
    const q = fixture({ has_ssn: flag(true) }, "single", { tp_date_of_birth: flag("1980-05-05"), dependent_detail: [dependent] });
    const { input } = mapHousehold(q, "us", { priorReturn: prior });
    expect(input.earnedIncomeCredit?.qualifyingChildrenCount).toBe(1);
  });

  it("uses prior-year blindness only when the questionnaire omits the blind flags", () => {
    const prior = parsePriorReturnFacts(text);
    const omitted = mapHousehold(fixture({}, "married_jointly"), "us", { priorReturn: prior }).input;
    expect(omitted.primaryBlind).toBe(true);
    expect(omitted.spouseBlind).toBe(false);
    const stated = mapHousehold(fixture({}, "married_jointly", { tp_blind: flag(false), sp_blind: flag(true) }), "us", {
      priorReturn: prior,
    }).input;
    expect(stated.primaryBlind).toBe(false);
    expect(stated.spouseBlind).toBe(true);
  });

  it("fails the qualifying-child relationship test for non-qualifying relationships and fixes Jan-1 ages", () => {
    const dependent = (dob: string) => ({
      dependent_date_of_birth: flag(dob),
      dependent_months_lived_in_us: flag(12),
      dependent_us_citizen_national_or_resident_alien: flag(true),
      dependent_supported_by_tp: flag(true),
      dependent_relative_gross_income_eq_or_above_threshold: flag(false),
    });
    const q = fixture({ has_ssn: flag(true) }, "single", {
      tp_date_of_birth: flag("1980-05-05"),
      dependent_detail: [dependent("2016-06-15"), dependent("2007-01-01")],
    });
    const { input } = mapHousehold(q, "us", {
      priorReturn: { dependentRelationships: ["other", "son"] },
      documents: { w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }] },
    });
    const dependents = input.federalDependentCredits?.dependents ?? [];
    expect(dependents).toHaveLength(2);
    expect(dependents[0]).toMatchObject({ qualifyingChildUnder17: false });
    expect(dependents[1]?.age).toBe(18);
    expect(input.earnedIncomeCredit?.qualifyingChildrenCount).toBe(1);
    expect(calculateReturn(input).invariants).toEqual([]);
  });

  it("applies the Jan 1 age rule to the taxpayer but not to dependents", () => {
    const dependent = {
      dependent_date_of_birth: flag("2007-01-01"),
      dependent_months_lived_in_us: flag(12),
      dependent_us_citizen_national_or_resident_alien: flag(true),
      dependent_supported_by_tp: flag(true),
      dependent_relative_gross_income_eq_or_above_threshold: flag(false),
    };
    const q = fixture({ has_ssn: flag(true) }, "single", { tp_date_of_birth: flag("1961-01-01"), dependent_detail: [dependent] });
    const { input } = mapHousehold(q, "us", { priorReturn: { dependentRelationships: ["son"] } });
    expect(input.primaryAge).toBe(65);
    expect(input.federalDependentCredits?.dependents?.[0]?.age).toBe(18);
  });
});

describe("Schedule C vehicle, entertainment, depreciation and Form 8829", () => {
  it("deducts standard mileage plus vehicle tax, interest, parking and tolls, but not entertainment", () => {
    const q = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(1000),
          entertainment: flag(19),
          meal_entertainment: flag(18),
          vehicle_info_group: [
            {
              vehicle_standard_mileage: flag(true),
              vehicle_business_miles: flag(100),
              vehicle_commuting_miles: flag(100),
              car_truck_expense_tax: flag(2),
              car_truck_expense_interest: flag(1),
              car_truck_expense_parking: flag(4),
              car_truck_expense_tolls: flag(3),
            },
          ],
        }),
      ],
    });
    const { input } = mapHousehold(q, "us");
    expect(input.scheduleCNetProfitCents).toBe(100000 - 900 - 7000 - 100 - 50 - 400 - 300);
  });

  it("applies MACRS with bonus and section 179, and amortizable amounts", () => {
    const q = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(20000),
          depreciable_assets_group: [
            {
              asset_description: flag("CY 5YR HY 200DB 60% Bonus"),
              date_in_service: flag("2025-01-01"),
              classification: flag("5YR"),
              convention: flag("HY"),
              depreciation_method: flag("200DB"),
              actual_cost: flag(10000),
              business_use_pct: flag(100),
              not_179_property: flag(false),
              not_qualified_special_depreciation: flag(false),
            },
          ],
        }),
        business({
          gross_receipts_cash: flag(5000),
          depreciable_assets_group: [
            {
              asset_description: flag("Computer"),
              date_in_service: flag("2025-01-01"),
              classification: flag("5YR"),
              convention: flag("HY"),
              depreciation_method: flag("200DB"),
              actual_cost: flag(2000),
              business_use_pct: flag(100),
              proposed_179_deduction: flag(1000),
              not_179_property: flag(false),
              not_qualified_special_depreciation: flag(false),
            },
          ],
          amortizable_assets_group: [
            {
              previous_costs: flag(100),
              asset_description_1: flag("d1"),
              date_in_service_1: flag("2025-03-03"),
              amortizable_amount_1: flag(200),
              code_section_1: flag("12"),
              period_pct_1: flag(1),
              asset_description_2: flag("d2"),
              date_in_service_2: flag("2025-05-05"),
              amortizable_amount_2: flag(400),
              code_section_2: flag("17"),
              period_pct_2: flag(1),
            },
          ],
        }),
      ],
    });
    const { input } = mapHousehold(q, "us");
    expect(input.scheduleCNetProfitCents).toBe((20000 - 5200 + 5000 - 1520) * 100 - 53_334);
  });

  it("deducts Schedule E depreciable assets from rental income", () => {
    const q = fixture({
      scherentslist: [
        {
          atRisk: flag(true),
          propertyType: flag("Self-rental"),
          otherIncome: flag(10000),
          advertising: flag(500),
          sch_e_depreciable_assets_group: [
            {
              asset_description: flag("CY 5YR HY 200DB 60% Bonus"),
              date_in_service: flag("2025-01-01"),
              classification: flag("5YR"),
              convention: flag("HY"),
              depreciation_method: flag("200DB"),
              actual_cost: flag(10000),
              business_use_pct: flag(100),
              not_179_property: flag(false),
              not_qualified_special_depreciation: flag(false),
            },
          ],
        },
      ],
    });
    const { input } = mapHousehold(q, "us");
    expect(input.passiveActivities?.[0]?.currentIncomeOrLossCents).toBe((10000 - 500 - 5200) * 100);
  });

  it("prorates Form 8829 expenses by business-use percentage limited to tentative profit", () => {
    const home = {
      total_home_area: flag(2950),
      business_home_area: flag(327),
      need_8829: flag("F"),
      irs8829_home_expenses: [
        {
          insurance_indirect_amt_input: flag(185),
          rent_indirect_amt_input: flag(16000),
          repairs_and_maint_indirect_amt_input: flag(1427),
          utilities_indirect_amt_input: flag(4225),
        },
      ],
    };
    const q = fixture({ irs1040_schedulec: [business({ gross_receipts_cash: flag(10000), ...home })] });
    const { input, warnings } = mapHousehold(q, "us");
    expect(input.homeOffice).toBeUndefined();
    expect(input.scheduleCNetProfitCents).toBe(1_000_000 - 241_954);
    expect(warnings.some((warning) => warning.includes("need_8829"))).toBe(false);

    const limited = fixture({ irs1040_schedulec: [business({ gross_receipts_cash: flag(100), ...home })] });
    expect(mapHousehold(limited, "us").input.scheduleCNetProfitCents).toBe(0);
  });

  it("applies mid-month convention to January and December 27.5-year rental assets", () => {
    const rental = (month: string) =>
      fixture({
        scherentslist: [
          {
            atRisk: flag(true),
            propertyType: flag("Rents"),
            otherIncome: flag(10000),
            sch_e_depreciable_assets_group: [
              {
                asset_description: flag("Rental building"),
                date_in_service: flag(month),
                classification: flag("27.5YR"),
                convention: flag("MM"),
                depreciation_method: flag("SL"),
                actual_cost: flag(33000),
                business_use_pct: flag(100),
                not_179_property: flag(false),
                not_qualified_special_depreciation: flag(true),
              },
            ],
          },
        ],
      });
    expect(mapHousehold(rental("2025-01-15"), "us").input.passiveActivities?.[0]?.currentIncomeOrLossCents).toBe(885_000);
    expect(mapHousehold(rental("2025-12-15"), "us").input.passiveActivities?.[0]?.currentIncomeOrLossCents).toBe(995_000);
  });

  it("forces not-179-property to zero, prefers the 179 override, and clamps negative amounts", () => {
    const not179 = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(20000),
          depreciable_assets_group: [
            caAsset({
              asset_description: flag("Asset"),
              actual_cost: flag(10000),
              proposed_179_deduction: flag(1000),
              not_179_property: flag(true),
              not_qualified_special_depreciation: flag(true),
            }),
          ],
        }),
      ],
    });
    expect(mapHousehold(not179, "us").input.scheduleCNetProfitCents).toBe(1_800_000);

    const override = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(20000),
          depreciable_assets_group: [
            caAsset({
              asset_description: flag("Asset"),
              actual_cost: flag(10000),
              proposed_179_deduction: flag(1000),
              section_179_depreciation_override: flag(3000),
              not_qualified_special_depreciation: flag(true),
            }),
          ],
        }),
      ],
    });
    expect(mapHousehold(override, "us").input.scheduleCNetProfitCents).toBe(1_560_000);

    const negativeCost = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(20000),
          depreciable_assets_group: [
            caAsset({ actual_cost: flag(-10000), business_use_pct: flag(100), not_qualified_special_depreciation: flag(true) }),
          ],
        }),
      ],
    });
    expect(mapHousehold(negativeCost, "us").input.scheduleCNetProfitCents).toBe(2_000_000);

    const negativeSpecial = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(20000),
          depreciable_assets_group: [
            caAsset({
              asset_description: flag("Asset"),
              actual_cost: flag(10000),
              special_depreciation_deduction: flag(-500),
              business_use_pct: flag(-50),
            }),
          ],
        }),
      ],
    });
    expect(mapHousehold(negativeSpecial, "us").input.scheduleCNetProfitCents).toBe(2_000_000);

    const negativeBonusOnly = fixture({
      irs1040_schedulec: [
        business({
          gross_receipts_cash: flag(20000),
          depreciable_assets_group: [
            caAsset({
              asset_description: flag("Asset"),
              actual_cost: flag(10000),
              special_depreciation_deduction: flag(-500),
              business_use_pct: flag(100),
            }),
          ],
        }),
      ],
    });
    expect(mapHousehold(negativeBonusOnly, "us").input.scheduleCNetProfitCents).toBe(1_800_000);
  });

  it("deducts direct Form 8829 expenses at 100% and indirect expenses prorated, capped at tentative profit", () => {
    const home = {
      total_home_area: flag(2000),
      business_home_area: flag(1000),
      irs8829_home_expenses: [{ mortgage_interest_direct_amt_input: flag(1000), insurance_indirect_amt_input: flag(1000) }],
    };
    const q = fixture({ irs1040_schedulec: [business({ gross_receipts_cash: flag(10000), ...home })] });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe(850_000);
    const limited = fixture({ irs1040_schedulec: [business({ gross_receipts_cash: flag(1200), ...home })] });
    expect(mapHousehold(limited, "us").input.scheduleCNetProfitCents).toBe(0);
  });

  it("adds the California depreciation difference for federal bonus depreciation", () => {
    const q = {
      input: {
        return_data: {
          irs1040: { filing_status: flag("single") },
          irs1040_schedulec: [
            business({
              gross_receipts_cash: flag(20000),
              depreciable_assets_group: [
                {
                  asset_description: flag("CY 5YR HY 200DB 60% Bonus"),
                  date_in_service: flag("2025-01-01"),
                  classification: flag("5YR"),
                  convention: flag("HY"),
                  depreciation_method: flag("200DB"),
                  actual_cost: flag(10000),
                  business_use_pct: flag(100),
                  not_179_property: flag(false),
                  not_qualified_special_depreciation: flag(false),
                },
              ],
            }),
          ],
          ca_form540_schca: {
            add_gross_income: flag(0),
            add_net_loss: flag(0),
            sub_net_profit: flag(0),
            sub_setax: flag(0),
            sub_sehi: flag(0),
          },
        },
        ca_tax_return: {
          ca_return_data: {
            ca_form540: { ca_payments: {} },
            ca_form540_schca: {
              add_gross_income: flag(0),
              add_net_loss: flag(0),
              sub_net_profit: flag(0),
              sub_setax: flag(0),
              sub_sehi: flag(0),
            },
          },
        },
      },
    };
    const { input } = mapHousehold(q, "ca");
    expect(input.caScheduleCaAdditionsCents).toBe((5200 - 2000) * 100);
  });

  it("subtracts the California depreciation difference when prior-year federal bonus exceeds California", () => {
    const { input } = mapHousehold(caFixture([caAsset({ date_in_service: flag("2024-01-01") })]), "ca");
    expect(input.caScheduleCaAdditionsCents).toBe(0);
    expect(input.caScheduleCaSubtractionsCents).toBe(192_000);
  });

  it("caps California section 179 in aggregate across assets on the return", () => {
    const asset = () =>
      caAsset({
        asset_description: flag("Asset"),
        actual_cost: flag(20000),
        proposed_179_deduction: flag(20000),
        not_qualified_special_depreciation: flag(true),
      });
    const { input } = mapHousehold(caFixture([asset(), asset()]), "ca");
    expect(input.caScheduleCaAdditionsCents).toBe(1_200_000);
    expect(input.caScheduleCaSubtractionsCents).toBe(0);
  });
});

describe("OID state withholding and Schedule C document linking", () => {
  it("maps OID state withholding onto the synthesized Form 1099-INT", () => {
    const q = fixture({
      irs1040_scheduleb: {
        irs1099_oid: [
          {
            irs1099oid_who_applies_to: flag("taxpayer"),
            irs1099oid_payer: flag("OID Bank"),
            irs1099oid_oid: flag(100),
            irs1099oid_federal_withheld: flag(10),
            irs1099_oid_state: [{ oid_state: flag("IL"), oid_state_wh: flag(10), oid_state_info: flag("123456789") }],
          },
        ],
      },
    });
    const { input } = mapHousehold(q, "il");
    expect(input.form1099Ints[0]).toMatchObject({ box17StateWithholdingCents: 1000, state: "IL" });
  });

  it("links schedule-c MISC rents to Schedule C SE tax instead of Schedule E", () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      form1099Miscs: [
        { id: "native-1-0-misc-0", payer: "Payer", box1RentsCents: 600_000, subjectToSeTax: false, owner: "primary" },
        { id: "native-2-0-misc-0", payer: "Other", box3OtherIncomeCents: 500_00, subjectToSeTax: false, owner: "primary" },
      ],
      form1099Necs: [{ id: "native-3-0-nec-0", payer: "Nec", box1NonemployeeCompensationCents: 100_00, owner: "primary" }],
    });
    const linked = applyScheduleCLinkage(base, ["1099misc_1_schedule-c-1-abc.pdf", "1099misc_2.pdf", "1099nec_1_schedule-c-1-abc.pdf"], {
      ownersByBusiness: ["primary"],
    });
    expect(linked.form1099Miscs[0]).toMatchObject({ subjectToSeTax: true, owner: "primary" });
    expect(linked.form1099Miscs[1]?.subjectToSeTax).toBe(false);
    const result = calculateReturn(linked);
    expect(result.federal.scheduleCNetProfitCents).toBe(600_000 + 10_000);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
  });

  it("does not flip an unlinked MISC with rents to SE tax via the owner-match fallback", () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      form1099Miscs: [
        {
          id: "native-1-0-misc-0",
          payer: "Payer",
          box1RentsCents: 600_000,
          box3OtherIncomeCents: 500_00,
          box8SubstitutePaymentsCents: 100_00,
          subjectToSeTax: false,
          owner: "primary",
        },
      ],
      form1099Necs: [],
      form1099Ks: [],
    });
    const linked = applyScheduleCLinkage(base, ["1099misc_1.pdf"], { ownersByBusiness: ["primary"] });
    expect(linked.form1099Miscs[0]?.subjectToSeTax).toBe(false);
  });

  it("applies the CA $25,000 Section 179 cap per placed-in-service year", () => {
    const q = fixture({
      irs1040_schedulec: [
        business({
          depreciable_assets_group: [
            {
              asset_description: flag("2024 equipment"),
              date_in_service: flag("2024-01-01"),
              classification: flag("5YR"),
              convention: flag("HY"),
              depreciation_method: flag("200DB"),
              actual_cost: flag(20000),
              proposed_179_deduction: flag(20000),
              business_use_pct: flag(100),
              not_179_property: flag(false),
              not_qualified_special_depreciation: flag(true),
            },
            {
              asset_description: flag("2025 equipment"),
              date_in_service: flag("2025-01-01"),
              classification: flag("5YR"),
              convention: flag("HY"),
              depreciation_method: flag("200DB"),
              actual_cost: flag(20000),
              proposed_179_deduction: flag(20000),
              business_use_pct: flag(100),
              not_179_property: flag(false),
              not_qualified_special_depreciation: flag(true),
            },
          ],
        }),
      ],
    });
    const { input } = mapHousehold(q, "ca");
    expect(input.caScheduleCaAdditionsCents).toBe(0);
    expect(input.caScheduleCaSubtractionsCents).toBe(0);
  });
});

it("rounds both columns of Form 3885A separately for each asset", () => {
  const equipment = caAsset({ classification: flag("7YR"), actual_cost: flag(7500), special_depreciation_deduction: flag(3000) });
  for (const count of [1, 2, 3, 7]) {
    expect(mapHousehold(caFixture(Array(count).fill(equipment)), "ca").input.caScheduleCaAdditionsCents).toBe(count * 257_200);
  }
});
