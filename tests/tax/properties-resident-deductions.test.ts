import { expect, it } from "vitest";
import { gradeHousehold, score } from "../../scripts/eval/taxcalcbench/compare.js";
import { mapHousehold } from "../../scripts/eval/taxcalcbench/mapper.js";
import { mapNyIt201Fields, NY_IT201_FIELDS } from "../../src/export/states/state-field-maps.js";
import { d } from "../../src/tax/core/params-years.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

function resident(state: "IL" | "CA" | "NY", wages: number, extra: Partial<TaxReturnInputDraft> = {}) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state, box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
    ...extra,
  });
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return { input, result, line: (id: string) => result.state.lines.find((row) => row.line === id)?.amountCents };
}

it("subtracts qualified traditional IRA distributions on IL-1040 line 5 so base, net and tax are zero", () => {
  runProperty({
    name: "IL retirement subtraction zeroes base income",
    runs: 25,
    baseSeed: 0x1120_0005,
    generate: (rng) => rng.int(0, 100000),
    check: (dollars) => {
      for (const amount of [dollars, 40000]) {
        const { result, line } = resident("IL", 0, {
          w2s: [],
          form1099Rs: [{ id: "r", payer: "Plan", box1GrossDistributionCents: d(amount), box2aTaxableAmountCents: d(amount) }],
        });
        expect(result.federal.taxableIraAndPensionCents).toBe(d(amount));
        expect(line("5")).toBe(d(amount));
        expect(line("9")).toBe(0);
        expect(line("11")).toBe(0);
        expect(line("12")).toBe(0);
      }
    },
  });
});

it("keeps income and sales taxes off Schedule CA while allowing property, mortgage, medical and gifts", () => {
  runProperty({
    name: "CA itemization is independent of line 5a",
    runs: 20,
    baseSeed: 7249,
    generate: (rng) => rng.int(0, 100000),
    check: (tax) => {
      const { line } = resident("CA", 100000, {
        scheduleA: {
          stateAndLocalTaxesCents: d(tax),
          stateAndLocalGeneralSalesTaxCents: d(22000),
          realEstateTaxesCents: d(13000),
          personalPropertyTaxesCents: d(400),
          medicalExpensesCents: d(10000),
          charitableCashCents: d(2000),
          mortgageInterestCents: d(10000),
          mortgageAverageBalanceCents: d(1250000),
        },
      });
      expect(line("18")).toBe(d(25900));
      expect(line("19")).toBe(d(74100));
    },
  });
  expect(resident("CA", 20000, { scheduleA: { charitableCashCents: d(15000) } }).line("18")).toBe(d(10000));
  expect(
    resident("CA", 30000, {
      filingStatus: "mfs",
      spouseItemizes: true,
      scheduleA: { mortgageInterestCents: d(3000), mortgageAverageBalanceCents: d(750000) },
    }).line("18"),
  ).toBe(d(2000));
  expect(resident("CA", 30000, { scheduleA: { stateAndLocalTaxesCents: d(27000) } }).line("18")).toBe(d(5706));
});

it("applies the Schedule CA worksheet and reduces blind, senior and dependent credits separately", () => {
  const facts = {
    primaryAge: 68,
    primaryBlind: true,
    federalDependentCredits: { dependents: [{ age: 22 }] },
    scheduleA: { realEstateTaxesCents: d(20000) },
  };
  const start = resident("CA", 252203, facts);
  expect(start.line("32")).toBe(d(934));
  const next = resident("CA", 254703, facts);
  expect(next.line("18")).toBe(d(19850));
  expect(next.line("32")).toBe(d(910));
  expect(resident("CA", 1000000, { ...facts, electItemized: true }).line("18")).toBe(d(5706));
  expect(resident("CA", 50000, { filingStatus: "mfj", primaryClaimable: true, primaryBlind: true, spouseBlind: true }).line("32")).toBe(
    d(306),
  );
});

it("keeps the FTB 3514 child tier separate from the exemption count", () => {
  const facts = {
    federalDependentCredits: {
      dependents: [
        { age: 3, qualifyingChildUnder17: true },
        { age: 65, qualifyingChildUnder17: false },
      ],
    },
  };
  const { line } = resident("CA", 12025, facts);
  expect(line("75")).toBe(d(628));
  expect(line("76")).toBe(d(1189));
  expect(line("11")).toBe(d(1103));
  expect(line("31")).toBe(d(63));
  expect(line("32")).toBe(d(1103));
  expect(line("64")).toBe(0);
  expect(resident("CA", 32899, facts).line("76")).toBe(d(1));
  expect(resident("CA", 12025, { primaryAge: 17 }).line("75")).toBeUndefined();
});

it("uses IL base income for claimable filers and federal AGI for exemption and property credit limits", () => {
  expect(resident("IL", 2850, { primaryClaimable: true }).line("10")).toBe(d(2850));
  expect(resident("IL", 2851, { primaryClaimable: true }).line("10")).toBe(0);
  for (const [filingStatus, limit, allowance] of [
    ["single", 250000, 7700],
    ["mfj", 500000, 10550],
  ] as const) {
    const facts = {
      filingStatus,
      primaryBlind: true,
      primaryAge: 66,
      federalDependentCredits: { dependents: [{ age: 9 }] },
      ilCredits: { propertyTaxCents: d(3000), primaryEducatorCents: d(600), useTaxCents: d(5) },
    };
    const at = resident("IL", limit, facts);
    expect(at.line("10")).toBe(d(allowance));
    expect(at.line("18")).toBe(d(650));
    const over = resident("IL", limit + 1, facts);
    expect(over.line("10")).toBe(0);
    expect(over.line("18")).toBe(d(500));
  }
  expect(resident("IL", 25000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true }).line("10")).toBe(d(2850));
});

it("maps a child to Schedule 8812 and IL-E/EIC with the age-12 cutoff and reports all IL lines", () => {
  for (const [year, credit] of [
    [2014, 327],
    [2013, 0],
  ] as const) {
    const { input } = mapHousehold(
      {
        input: {
          return_data: {
            has_ssn: true,
            irs1040: {
              filing_status: "head_of_household",
              tp_date_of_birth: "1980-10-20",
              dependent_detail: [
                {
                  dependent_date_of_birth: `${year}-04-15`,
                  dependent_us_citizen_national_or_resident_alien: true,
                  dependent_months_lived_in_us: 12,
                },
              ],
            },
          },
        },
      },
      "il",
      { documents: { w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: d(12000), box2FedWithheldCents: 0 }] } },
    );
    const result = calculateReturn(input);
    const cells = gradeHousehold("synthetic", "il", "<ReturnState/>", input, result, new Map());
    expect(score(cells, "corrected").unavailable).toBe(0);
    expect(result.federal.additionalChildTaxCreditCents).toBe(d(1425));
    expect(cells.find((c) => c.label.endsWith("line 30"))?.actual).toBe(credit);
    expect(result.state.lines.find((row) => row.line === "29")?.amountCents).toBe(d(818));
  }
});

it("extends IL eligibility without paying a federal childless credit", () => {
  const { result, line } = resident("IL", 11428, {
    primaryAge: 24,
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    ilCredits: { childlessAgeException: true },
  });
  expect(result.federal.earnedIncomeCreditCents).toBe(0);
  expect(line("29")).toBe(d(117));
  expect(line("31")).toBe(d(117));
  expect(result.state.amountOwedCents).toBe(d(308));
});

it("reports NY subtractions and keeps local withholding out of the exported payment total and fields", () => {
  const { input, result, line } = resident("NY", 0, {
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic",
        state: "NY",
        box1WagesCents: d(5000),
        box2FedWithheldCents: 0,
        box17StateWithheldCents: d(60),
        box19NycWithheldCents: d(27),
        box19YonkersWithheldCents: d(48),
      },
    ],
    form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(300) }],
  });
  expect(line("24")).toBe(d(5300));
  expect(line("32")).toBe(d(300));
  expect(line("73")).toBe(d(27));
  expect(line("74")).toBe(d(48));
  expect(result.state.refundCents).toBe(d(60));
  expect(result.warnings.some((warning) => warning.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED")).toBe(true);
  const readiness = filingReadiness(input, result);
  expect(readiness.status).toBe("draft");
  expect(readiness.reasons.map((reason) => reason.code)).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
  const cells = gradeHousehold("synthetic", "ny", "<ReturnState/>", input, result, new Map());
  expect(score(cells, "corrected").unavailable).toBe(0);
  expect(cells.find((c) => c.label.endsWith("line 76"))?.actual).toBe(60);
  const mapped = mapNyIt201Fields(input, result.state, result);
  expect(mapped.text[NY_IT201_FIELDS.totalPayments]).toBe("60");
  expect(mapped.text[NY_IT201_FIELDS.nycWithholding]).toBeUndefined();
  expect(mapped.text[NY_IT201_FIELDS.yonkersWithholding]).toBeUndefined();
  expect(mapped.warnings.some((warning) => warning.includes("NY_LOCAL_WITHHOLDING_UNSUPPORTED"))).toBe(true);
});

it("carries IT-225 modifications to both IT-201 subtotals without changing federal AGI", () => {
  const form_IT225 = {
    ny_part1_ind_additions: { health_ins_welfare_surcharge_addback: 45, sch_c_tax_addback: 150 },
    ny_part1_ind_subtractions: { ny_help_interest_subtraction: 300 },
  };
  const { input } = mapHousehold(
    {
      input: {
        return_data: { irs1040: { filing_status: "single" } },
        ny_tax_return: { ny_return_data: { ny_process_bo: { ny_composition: { ny_composition_forms: { form_IT225 } } } } },
      },
    },
    "ny",
    { documents: { w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: d(40000), box2FedWithheldCents: 0 }] } },
  );
  const result = calculateReturn(input);
  expect(result.federal.agiCents).toBe(d(40000));
  const cells = gradeHousehold("synthetic", "ny", "<ReturnState/>", input, result, new Map());
  expect(cells.find((c) => c.label.endsWith("line 24"))?.actual).toBe(40195);
  expect(cells.find((c) => c.label.endsWith("line 32"))?.actual).toBe(300);
  expect(cells.find((c) => c.label.endsWith("line 33"))?.actual).toBe(39895);
});

it("applies the IT-201 dependent standard deduction to a claimable single filer", () => {
  runProperty({
    name: "NY claimable single standard deduction",
    runs: 8,
    baseSeed: 7351,
    generate: (rng) => rng.int(3100, 60000),
    check: (wages) => {
      const { line } = resident("NY", wages, { primaryClaimable: true });
      expect(line("34")).toBe(d(3100));
    },
  });
  expect(resident("NY", 10000, { primaryClaimable: true }).line("34")).toBe(d(3100));
  expect(resident("NY", 10000).line("34")).toBe(d(8000));
});

it("deducts CA gambling losses capped at winnings without the itemized phaseout", () => {
  runProperty({
    name: "CA gambling losses excluded from phaseout",
    runs: 8,
    baseSeed: 7451,
    generate: (rng) => rng.int(260000, 400000),
    check: (wages) => {
      const { line } = resident("CA", wages, { gamblingWinningsCents: d(10000), scheduleA: { gamblingLossesCents: d(10000) } });
      expect(line("18")).toBe(d(10000));
    },
  });
});
