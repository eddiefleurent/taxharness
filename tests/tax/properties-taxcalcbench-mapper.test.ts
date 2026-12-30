import { describe, expect, it } from "vitest";
import { mapHousehold, mergeExtractedInput } from "../../scripts/eval/taxcalcbench/mapper.js";
import { parsePriorReturnFacts } from "../../scripts/eval/taxcalcbench/prior-return.js";
import { applyScheduleBOwners, type ScheduleBOwners } from "../../scripts/eval/taxcalcbench/scheduleb-link.js";
import { applyScheduleCLinkage } from "../../scripts/eval/taxcalcbench/schedulec-link.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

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
const asset = (extra: Record<string, unknown> = {}) => ({
  asset_description: flag("Equipment"),
  classification: flag("5YR"),
  convention: flag("HY"),
  depreciation_method: flag("200DB"),
  actual_cost: flag(10000),
  business_use_pct: flag(100),
  not_179_property: flag(false),
  not_qualified_special_depreciation: flag(false),
  ...extra,
});
const scheduleCWith = (extra: Record<string, unknown>) =>
  fixture({ irs1040_schedulec: [business({ gross_receipts_cash: flag(20000), ...extra })] });

describe("Form 1099-SA document forwarding", () => {
  it("carries extracted form1099SAs through mergeExtractedInput", () => {
    const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" });
    const extracted = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      form1099SAs: [{ owner: "primary", box1GrossDistributionCents: 900_00, qualifiedMedicalExpensesCents: 200_00 }],
    });
    const merged = mergeExtractedInput(base, extracted);
    expect(merged.form1099SAs).toHaveLength(1);
    expect(merged.form1099SAs[0]).toMatchObject({
      owner: "primary",
      box1GrossDistributionCents: 900_00,
      qualifiedMedicalExpensesCents: 200_00,
    });
  });

  it("accepts form1099SAs in the structured documents sidecar", () => {
    const { input } = mapHousehold(fixture({}), "us", {
      documents: { form1099SAs: [{ owner: "spouse", box1GrossDistributionCents: 100_00 }] },
    });
    expect(input.form1099SAs).toHaveLength(1);
    expect(input.form1099SAs[0]?.owner).toBe("spouse");
  });
});

describe("bonus depreciation without description override", () => {
  it("uses the 40 percent rate for property placed January 1-19, 2025 regardless of a Bonus percent in the description", () => {
    const q = scheduleCWith({
      depreciable_assets_group: [asset({ asset_description: flag("CY 5YR HY 200DB 60% Bonus"), date_in_service: flag("2025-01-01") })],
    });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe((20000 - 5200) * 100);
  });

  it("uses the 100 percent rate for property placed after January 19, 2025", () => {
    const q = scheduleCWith({
      depreciable_assets_group: [asset({ asset_description: flag("CY 5YR HY 200DB 60% Bonus"), date_in_service: flag("2025-06-01") })],
    });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe((20000 - 10000) * 100);
  });

  it("prefers an explicit special depreciation deduction over the default rate", () => {
    const q = scheduleCWith({
      depreciable_assets_group: [asset({ date_in_service: flag("2025-06-01"), special_depreciation_deduction: flag(3000) })],
    });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe((20000 - 4400) * 100);
  });
});

describe("amortization detail versus summary", () => {
  const amortizableGroup = [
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
  ];

  it("sums noFormAmortization, Form 4562 line 43 previous_costs, and current-year amortizable assets", () => {
    const q = scheduleCWith({ noFormAmortization: flag(2500), amortizable_assets_group: amortizableGroup });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe((20000 - 2500) * 100 - 53_334);
  });

  it("uses the summary field when no amortizable detail is present", () => {
    const q = scheduleCWith({ noFormAmortization: flag(2500) });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe((20000 - 2500) * 100);
  });

  it("property: deducts prior-year line 43 previous_costs and noFormAmortization alongside Form 4562 line 42 assets", () => {
    runProperty({
      name: "tcb-schedule-c-amortization-additive",
      runs: 40,
      baseSeed: 456243,
      generate: (rng) => ({
        receipts: rng.int(10_000, 60_000),
        noForm: rng.int(0, 5_000),
        previousCosts: rng.int(0, 3_000),
        asset1: rng.int(0, 2_000),
        asset2: rng.int(0, 2_000),
      }),
      check: ({ receipts, noForm, previousCosts, asset1, asset2 }) => {
        const q = fixture({
          irs1040_schedulec: [
            business({
              gross_receipts_cash: flag(receipts),
              noFormAmortization: flag(noForm),
              amortizable_assets_group: [
                {
                  previous_costs: flag(previousCosts),
                  asset_description_1: flag("a1"),
                  date_in_service_1: flag("2025-03-03"),
                  amortizable_amount_1: flag(asset1),
                  code_section_1: flag("197"),
                  period_pct_1: flag(1),
                  asset_description_2: flag("a2"),
                  date_in_service_2: flag("2025-05-05"),
                  amortizable_amount_2: flag(asset2),
                  code_section_2: flag("197"),
                  period_pct_2: flag(1),
                },
              ],
            }),
          ],
        });
        const expectedProfitCents =
          (receipts - noForm - previousCosts) * 100 - Math.round((asset1 * 250) / 3) - Math.round((asset2 * 200) / 3);
        const mapped = mapHousehold(q, "us");
        expect(mapped.input.scheduleCNetProfitCents).toBe(expectedProfitCents);
        const calc = calculateReturn(mapped.input);
        expect(calc.federal.scheduleCNetProfitCents).toBe(Math.round(expectedProfitCents / 100) * 100);
        expect(calc.invariants).toEqual([]);
      },
    });
  });
});

describe("taxable state refunds under the IRC 111 tax-benefit rule", () => {
  const q = fixture({ addtl_income: { taxableRefundsTP: flag(16), taxableRefundsSP: flag(4), juryPayTP: flag(26) } });

  it("excludes refunds without prior-year itemizing evidence", () => {
    const { input, warnings } = mapHousehold(q, "us");
    expect(input.additionalIncomeCents).toBe(2600);
    expect(warnings.some((warning) => warning.includes("IRC 111"))).toBe(true);
  });

  it("includes refunds when prior-year itemizing evidence is present", () => {
    const { input, warnings } = mapHousehold(q, "us", { priorReturn: { dependentRelationships: [], priorYearItemized: true } });
    expect(input.additionalIncomeCents).toBe(2600 + 2000);
    expect(warnings.some((warning) => warning.includes("IRC 111"))).toBe(false);
  });
});

describe("dependent relationship priority", () => {
  const dependent = (extra: Record<string, unknown> = {}) => ({
    dependent_date_of_birth: flag("2016-06-15"),
    dependent_months_lived_in_us: flag(12),
    dependent_us_citizen_national_or_resident_alien: flag(true),
    dependent_supported_by_tp: flag(true),
    dependent_relative_gross_income_eq_or_above_threshold: flag(false),
    ...extra,
  });
  const q = (rows: Record<string, unknown>[]) =>
    fixture({ has_ssn: flag(true) }, "single", { tp_date_of_birth: flag("1980-05-05"), dependent_detail: rows });

  it("prefers the dependent row's own relationship over the prior return", () => {
    const cousin = mapHousehold(q([dependent({ dependent_relationship: flag("cousin") })]), "us", {
      priorReturn: { dependentRelationships: ["son"] },
    }).input;
    expect(cousin.earnedIncomeCredit?.qualifyingChildrenCount).toBe(0);
    const daughter = mapHousehold(q([dependent({ dependent_relationship: flag("daughter") })]), "us", {
      priorReturn: { dependentRelationships: ["other"] },
    }).input;
    expect(daughter.earnedIncomeCredit?.qualifyingChildrenCount).toBe(1);
  });

  it("omits a duplicated SSN from the prior-return SSN map so row order applies", () => {
    const text = [
      "Dependents (see instructions): (2) Social security (3) Relationship to you",
      "Kid One 900-45-6789 son",
      "Kid Two 900-45-6789 other",
      "Kid Three 900-45-6789 daughter",
      "Income 1a wages",
    ].join("\n");
    const prior = parsePriorReturnFacts(text);
    expect(prior.dependentRelationships).toEqual(["son", "other", "daughter"]);
    expect(prior.dependentRelationshipsBySsn?.["900456789"]).toBeUndefined();
    const unique = parsePriorReturnFacts(
      ["Dependents (see instructions): (2) Social security (3) Relationship to you", "Kid One 111-22-3333 son", "Income 1a wages"].join(
        "\n",
      ),
    );
    expect(unique.dependentRelationshipsBySsn?.["111223333"]).toBe("son");
  });
});

describe("Illinois Schedule K-1-P tax-exempt interest", () => {
  it("adds step 5 federal tax-exempt interest to other Schedule M additions", () => {
    const q = {
      input: {
        return_data: { irs1040: { filing_status: flag("single") }, schk1: [{ nonPassiveOBI: flag(0), taxExemptInterest: flag(5) }] },
        il_tax_return: {
          il_return_data: {
            il_formIL1040: {},
            il_sch_ilk1_p: [{ steps1_and2_share_percentage_input: flag(0.25), step5_fed_tax_exempt_interest_inc_input: flag(17) }],
          },
        },
      },
    };
    const { input } = mapHousehold(q, "il");
    expect(input.ilScheduleMOtherAdditionsCents).toBe(2200);
  });
});

describe("Schedule A state-tax versus sales-tax election", () => {
  const q = (election: string) =>
    fixture({ scha_tax: { stateTaxOrSalesTax: flag(election), salesTaxesPaid: flag(426), taxRE: flag(1000) } });

  it("drops state income taxes when general sales tax is elected", () => {
    const { input, saltElection } = mapHousehold(q("G"), "us");
    expect(saltElection).toBe("G");
    expect(input.scheduleA?.stateAndLocalTaxesCents).toBe(0);
    expect(input.scheduleA?.stateAndLocalGeneralSalesTaxCents).toBe(42600);
  });

  it("drops sales tax when state income tax is elected", () => {
    const { input, saltElection } = mapHousehold(q("L"), "us");
    expect(saltElection).toBe("L");
    expect(input.scheduleA?.stateAndLocalGeneralSalesTaxCents).toBe(0);
  });

  it("applies the election during mergeExtractedInput", () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      scheduleA: { stateAndLocalTaxesCents: 500000, stateAndLocalGeneralSalesTaxCents: 100000 },
    });
    const extracted = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      scheduleA: { stateAndLocalTaxesCents: 600000, stateAndLocalGeneralSalesTaxCents: 200000 },
    });
    const salesElected = mergeExtractedInput(base, extracted, undefined, "G");
    expect(salesElected.scheduleA?.stateAndLocalTaxesCents).toBe(0);
    expect(salesElected.scheduleA?.stateAndLocalGeneralSalesTaxCents).toBe(100000);
    const incomeElected = mergeExtractedInput(base, extracted, undefined, "L");
    expect(incomeElected.scheduleA?.stateAndLocalTaxesCents).toBe(600000);
    expect(incomeElected.scheduleA?.stateAndLocalGeneralSalesTaxCents).toBe(0);
  });
});

describe("Schedule C Form 1099-MISC Box 3 fallback linkage", () => {
  const base = (box1RentsCents: number, owner: "primary" | "spouse" = "spouse") =>
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      form1099Miscs: [
        { id: "native-1-0-misc-0", payer: "Payer", box1RentsCents, box3OtherIncomeCents: 500_00, subjectToSeTax: false, owner },
      ],
    });

  it("links a Box 3-only MISC to the owner of the zero-receipts Schedule C without overriding explicit owner", () => {
    const linked = applyScheduleCLinkage(base(0, "spouse"), ["1099misc_1.pdf"], {
      ownersByBusiness: ["primary", "spouse"],
      grossReceiptsCashCentsByBusiness: [500000, 0],
    });
    expect(linked.form1099Miscs[0]).toMatchObject({ subjectToSeTax: true, owner: "spouse" });
    const wrongOwner = applyScheduleCLinkage(base(0, "primary"), ["1099misc_1.pdf"], {
      ownersByBusiness: ["primary", "spouse"],
      grossReceiptsCashCentsByBusiness: [500000, 0],
    });
    expect(wrongOwner.form1099Miscs[0]).toMatchObject({ subjectToSeTax: false, owner: "primary" });
  });

  it("does not link when the zero-receipts Schedule C belongs to both owners or rents are present", () => {
    const bothZero = applyScheduleCLinkage(base(0), ["1099misc_1.pdf"], {
      ownersByBusiness: ["primary", "spouse"],
      grossReceiptsCashCentsByBusiness: [0, 0],
    });
    expect(bothZero.form1099Miscs[0]?.subjectToSeTax).toBe(false);
    const rents = applyScheduleCLinkage(base(100_00), ["1099misc_1.pdf"], {
      ownersByBusiness: ["primary", "spouse"],
      grossReceiptsCashCentsByBusiness: [500000, 0],
    });
    expect(rents.form1099Miscs[0]?.subjectToSeTax).toBe(false);
  });
});

describe("Schedule B and 1099-B owner linkage", () => {
  const lot = (id: string) => ({
    id,
    source: "1099-b" as const,
    broker: "B",
    description: "Shares",
    term: "long" as const,
    covered: true,
    proceedsCents: 100_00,
    costBasisCents: 0,
  });
  const q = () =>
    fixture(
      {
        irs1040_scheduleb: {
          foreign_accounts_input: flag(false),
          foreign_trust_input: flag(false),
          irs1099_int: [{ interest_1099int_who_applies_to: flag("joint") }],
          irs1099_div: [{ dividend_1099div_who_applies_to: flag("spouse") }],
        },
        irs8949: {
          irs1099_b_grp: [
            { who_applies_to: flag("taxpayer"), irs1099_b: [{ reporting_method_input: flag("individual_transaction") }] },
            { who_applies_to: flag("spouse"), irs1099_b: [{ reporting_method_input: flag("individual_transaction") }] },
            { who_applies_to: flag("joint"), irs1099_b: [{ reporting_method_input: flag("individual_transaction") }] },
          ],
        },
        irs1040_schedule1: { paid_student_loan_interest: flag(true), student_interest: flag(2500), student_interest_spouse: flag(1000) },
      },
      "married_jointly",
    );
  const documents = {
    form1099Ints: [{ id: "int-1", payer: "Bank", owner: "primary" as const, box1InterestCents: 100_00 }],
    form1099Divs: [{ id: "div-1", payer: "Fund", owner: "primary" as const, box1aOrdinaryDividendsCents: 100_00 }],
    capitalLots: [lot("lot-1"), lot("lot-2"), lot("lot-3")],
  };

  it("applies Schedule B INT/DIV and 1099-B owners by index to sidecar documents", () => {
    const { input } = mapHousehold(q(), "us", { documents });
    expect(input.form1099Ints[0]?.owner).toBe("joint");
    expect(input.form1099Divs[0]?.owner).toBe("spouse");
    expect(input.capitalLots.map((entry) => entry.owner)).toEqual(["primary", "spouse", "joint"]);
  });

  it("preserves separate primary and spouse student loan interest paid", () => {
    const { input } = mapHousehold(q(), "us", { documents });
    expect(input.studentLoanInterest).toMatchObject({ interestPaidCents: 2500_00, spouseInterestPaidCents: 1000_00 });
  });

  it("applies owners by extracted file ordinal when native ids encode the source file", () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      form1099Ints: [{ id: "native-6-0-int-0", payer: "Bank", box1InterestCents: 100_00 }],
      form1099Divs: [{ id: "native-5-0-div-0", payer: "Fund", box1aOrdinaryDividendsCents: 100_00 }],
      capitalLots: [lot("native-sale-2-0-0"), lot("native-sale-3-0-0"), lot("native-sale-4-0-0")],
    });
    const linked = applyScheduleBOwners(
      base,
      ["1098e_1.pdf", "1099int_1.pdf", "1099div_1.pdf", "1099b_1.pdf", "1099b_2.pdf", "1099b_3.pdf"],
      { intOwners: ["spouse"], divOwners: ["joint"], capitalLotOwners: ["primary", "spouse", "joint"] },
    );
    expect(linked.form1099Ints[0]?.owner).toBe("spouse");
    expect(linked.form1099Divs[0]?.owner).toBe("joint");
    expect(linked.capitalLots.map((entry) => entry.owner)).toEqual(["primary", "spouse", "joint"]);
  });

  it("does not overwrite OID ownership from Schedule B INT owners", () => {
    const base = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      form1099Ints: [
        { id: "oid-1", payer: "OID", owner: "primary", box1InterestCents: 100_00 },
        { id: "int-1", payer: "Bank", owner: "primary", box1InterestCents: 100_00 },
      ],
    });
    const linked = applyScheduleBOwners(base, [], { intOwners: ["spouse"], divOwners: [], capitalLotOwners: [] });
    expect(linked.form1099Ints[0]?.owner).toBe("primary");
    expect(linked.form1099Ints[1]?.owner).toBe("spouse");
  });

  it("indexes capital lots by file owner for native files and by row owner positionally", () => {
    const owners: ScheduleBOwners = {
      intOwners: [],
      divOwners: [],
      capitalLotOwners: ["primary", "primary", "spouse"],
      capitalLotFileOwners: ["primary", "spouse"],
      capitalLotRowOwners: ["primary", "primary", "spouse"],
    };
    const byFile = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      capitalLots: [lot("native-sale-1-0-0"), lot("native-sale-1-0-1"), lot("native-sale-2-0-0")],
    });
    const linkedByFile = applyScheduleBOwners(byFile, ["1099b_1.pdf", "1099b_2.pdf"], owners);
    expect(linkedByFile.capitalLots.map((entry) => entry.owner)).toEqual(["primary", "primary", "spouse"]);
    const byPosition = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      capitalLots: [lot("lot-a"), lot("lot-b"), lot("lot-c")],
    });
    const linkedByPosition = applyScheduleBOwners(byPosition, ["1099b_1.pdf", "1099b_2.pdf"], owners);
    expect(linkedByPosition.capitalLots.map((entry) => entry.owner)).toEqual(["primary", "primary", "spouse"]);
  });
});

describe("student loan interest reconciliation by owner", () => {
  const baseWithLoan = (interestPaidCents: number, spouseInterestPaidCents: number, disqualified = false) =>
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      studentLoanInterest: { interestPaidCents, spouseInterestPaidCents, disqualified },
    });
  const extractedWith1098Es = (forms: { id: string; owner: "primary" | "spouse"; box1StudentLoanInterestCents: number }[]) =>
    TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "wholeDollar", form1098Es: forms });

  it("subtracts each owner's 1098-E interest only from that owner's manual interest", () => {
    const merged = mergeExtractedInput(
      baseWithLoan(2500_00, 1000_00),
      extractedWith1098Es([
        { id: "e-p", owner: "primary", box1StudentLoanInterestCents: 1000_00 },
        { id: "e-s", owner: "spouse", box1StudentLoanInterestCents: 400_00 },
      ]),
    );
    expect(merged.studentLoanInterest).toMatchObject({ interestPaidCents: 1500_00, spouseInterestPaidCents: 600_00 });
    const spouseHeavy = mergeExtractedInput(
      baseWithLoan(2500_00, 1000_00),
      extractedWith1098Es([{ id: "e-s", owner: "spouse", box1StudentLoanInterestCents: 5000_00 }]),
    );
    expect(spouseHeavy.studentLoanInterest).toMatchObject({ interestPaidCents: 2500_00, spouseInterestPaidCents: 0 });
  });

  it("preserves the disqualified flag when manual interest is fully reconciled", () => {
    const merged = mergeExtractedInput(
      baseWithLoan(1000_00, 0, true),
      extractedWith1098Es([{ id: "e-p", owner: "primary", box1StudentLoanInterestCents: 1000_00 }]),
    );
    expect(merged.studentLoanInterest).toMatchObject({ interestPaidCents: 0, spouseInterestPaidCents: 0, disqualified: true });
  });
});

describe("MACRS default method", () => {
  const assetWithoutMethod = (extra: Record<string, unknown> = {}) => {
    const { depreciation_method: _omitted, ...row } = asset({
      date_in_service: flag("2024-01-01"),
      not_qualified_special_depreciation: flag(true),
      ...extra,
    });
    return row as Record<string, unknown>;
  };
  const profitFor = (row: Record<string, unknown>) =>
    mapHousehold(scheduleCWith({ depreciable_assets_group: [row] }), "us").input.scheduleCNetProfitCents;

  it("defaults absent-method 7-year property to 200DB", () => {
    const sevenYear = assetWithoutMethod({ classification: flag("7YR") });
    expect(profitFor(sevenYear)).toBe(profitFor(asset({ ...sevenYear, depreciation_method: flag("200DB") })));
    expect(profitFor(sevenYear)).toBe((20000 - 2448.98) * 100);
    expect(profitFor(sevenYear)).not.toBe(profitFor(asset({ ...sevenYear, depreciation_method: flag("SL") })));
  });

  it("defaults absent-method 15-year property to 150DB", () => {
    const fifteenYear = assetWithoutMethod({ classification: flag("15YR") });
    expect(profitFor(fifteenYear)).toBe(profitFor(asset({ ...fifteenYear, depreciation_method: flag("150DB") })));
    expect(profitFor(fifteenYear)).not.toBe(profitFor(asset({ ...fifteenYear, depreciation_method: flag("SL") })));
    expect(profitFor(fifteenYear)).not.toBe(profitFor(asset({ ...fifteenYear, depreciation_method: flag("200DB") })));
  });

  it("keeps absent-method real property on straight line", () => {
    const realProperty = assetWithoutMethod({ classification: flag("39YR") });
    expect(profitFor(realProperty)).toBe(profitFor(asset({ ...realProperty, depreciation_method: flag("SL") })));
    expect(profitFor(realProperty)).not.toBe(profitFor(asset({ ...realProperty, depreciation_method: flag("200DB") })));
  });
});

describe("MFS basic3.livedApartFromSpouse mapping", () => {
  it("maps basic3.livedApartFromSpouse to mfsLivedApartAllYear and scheduleEMfsLivedApartAllYear on MFS returns only", () => {
    const apart = mapHousehold(fixture({ basic3: { livedApartFromSpouse: flag(true) } }, "married_separately"), "us");
    expect(apart.input.mfsLivedApartAllYear).toBe(true);
    expect(apart.input.scheduleEMfsLivedApartAllYear).toBe(true);
    expect(apart.warnings.some((w) => w.includes("basic3"))).toBe(false);

    const together = mapHousehold(fixture({ basic3: { livedApartFromSpouse: flag(false) } }, "married_separately"), "us");
    expect(together.input.mfsLivedApartAllYear).toBe(false);
    expect(together.input.scheduleEMfsLivedApartAllYear).toBe(false);

    const nonMfs = mapHousehold(fixture({ basic3: { livedApartFromSpouse: flag(true) } }, "single"), "us");
    expect(nonMfs.input.mfsLivedApartAllYear).toBeUndefined();
    expect(nonMfs.input.scheduleEMfsLivedApartAllYear).toBe(false);

    const absent = mapHousehold(fixture({}, "married_separately"), "us");
    expect(absent.input.mfsLivedApartAllYear).toBeUndefined();
    expect(absent.input.scheduleEMfsLivedApartAllYear).toBe(false);
  });
});

describe("California Schedule CA line 24i whistleblower attorney-fee add-back", () => {
  it("property: deducts IRS whistleblower attorney fees federally and adds them back to California AGI", () => {
    runProperty({
      name: "tcb-ca-schedule-ca-24i-whistleblower-addback",
      runs: 40,
      baseSeed: 5402409,
      generate: (rng) => ({ wages: rng.int(25_000, 120_000), whistleblowerFees: rng.int(1, 5_000), discriminationFees: rng.int(0, 3_000) }),
      check: ({ wages, whistleblowerFees, discriminationFees }) => {
        const q = fixture({ adjustments: { attorneyFees: flag(discriminationFees), attorneyFeesIRSAward: flag(whistleblowerFees) } });
        const docs = {
          w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Co", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
        };
        const caMapped = mapHousehold(q, "ca", { documents: docs });
        expect(caMapped.input.adjustmentsToIncomeCents).toBe((whistleblowerFees + discriminationFees) * 100);
        expect(caMapped.input.caScheduleCaAdditionsCents).toBe(whistleblowerFees * 100);
        const caResult = calculateReturn(caMapped.input);
        expect(caResult.federal.agiCents).toBe((wages - whistleblowerFees - discriminationFees) * 100);
        expect(caResult.state?.lines.find((line) => line.line === "16")?.amountCents).toBe(whistleblowerFees * 100);
        expect(caResult.state?.lines.find((line) => line.line === "17")?.amountCents).toBe((wages - discriminationFees) * 100);
        expect(caResult.invariants).toEqual([]);

        const usMapped = mapHousehold(q, "us", { documents: docs });
        expect(usMapped.input.caScheduleCaAdditionsCents).toBe(0);
      },
    });
  });
});

it("uses the printed Form 8829 percentage before applying indirect expenses", () => {
  for (const [area, total, basisPoints] of [
    [327, 2950, 1108],
    [1, 3, 3333],
    [2, 3, 6667],
  ] as const) {
    const q = scheduleCWith({
      business_home_area: flag(area),
      total_home_area: flag(total),
      irs8829_home_expenses: [{ rent_indirect_amt_input: flag(10000) }],
    });
    expect(mapHousehold(q, "us").input.scheduleCNetProfitCents).toBe(2_000_000 - basisPoints * 100);
  }
});

it("keeps HSA rollovers with each owner and excludes death and prohibited distributions", () => {
  for (const distributionCode of ["4", "5", "6"]) {
    const q = fixture(
      {
        hsa_dist: {
          hsaRolloverTP: flag(1500),
          hsaRolloverSP: flag(250),
          qualMedExpDispTP: flag(2355),
          unreimbQualMedExpORTP: flag(0),
          hsaDistsFromDeadNonSpouseTP: flag(false),
        },
      },
      "married_jointly",
    );
    const documents = {
      form1099SAs: [
        { distributionCode, box1GrossDistributionCents: 85500 },
        { owner: "spouse", distributionCode: "1", box1GrossDistributionCents: 60000 },
        { distributionCode: "2", box1GrossDistributionCents: 100000 },
        { distributionCode: "1", box1GrossDistributionCents: 50000, rolloverCents: 50000 },
      ],
    };
    const mapped = mapHousehold(q, "us", { documents });
    const base = mapHousehold(q, "us");
    const replay = mergeExtractedInput(base.input, TaxReturnInputSchema.parse({ ...base.input, ...documents }), base.retirement);
    for (const input of [mapped.input, replay]) {
      expect(input.form1099SAs.map((form) => form.rolloverCents)).toEqual([0, 25000, 100000, 50000]);
      if (distributionCode === "4") expect(calculateReturn(input).federal.hsa?.primary.taxableDistributionCents).toBe(85500);
    }
    expect(mapped.warnings.join(" ")).not.toContain("hsa_dist");
  }
});
