import { describe, expect, it } from "vitest";
import type { StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const IL_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 242_500, 2023: 242_500, 2024: 277_500, 2025: 285_000, 2026: 292_500 };

const share = (cents: number, numerator: number, denominator: number): number =>
  Number((BigInt(cents) * BigInt(numerator) * 2n + BigInt(denominator)) / (2n * BigInt(denominator)));
const ilTax = (cents: number): number => share(Math.max(0, cents), 495, 10_000);
const paTax = (cents: number): number => share(Math.max(0, cents), 307, 10_000);

const wage = (state: string, dollars: number, owner: "primary" | "spouse" = "primary", id: string = owner) => ({
  id: `w-${id}`,
  owner,
  employer: "Synthetic Employer",
  state,
  box1WagesCents: dollars * 100,
  box2FedWithheldCents: 0,
});

const refund = (id: string, state: string, dollars: number) => ({ id, state, box2StateLocalRefundCents: dollars * 100 });

function draft(state: "IL" | "PA", taxYear: TaxYear, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return { taxYear, filingStatus: "single", state, roundingMode: "cents", ...extra };
}

function stateOf(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return {
    result,
    row: result.stateReturns?.[0] ?? result.state,
    residentCreditCents: result.stateReturns?.[0]?.otherStateTaxCreditCents ?? 0,
  };
}

const refundWorksheet = {
  itemizedDeductions: true,
  saltPaidCents: 900_000,
  saltCapCents: 1_000_000,
  itemizedExcessOverStandardCents: 800_000,
};

describe("Illinois statutory audit", () => {
  it("IL-1040 Line 6 subtracts the $2,000 Illinois refund taxed on federal Schedule 1", () => {
    const { result, row } = stateOf(
      draft("IL", 2025, {
        w2s: [wage("IL", 80_000)],
        form1099Gs: [refund("il", "IL", 2_000)],
        priorYearStateRefundWorksheet: refundWorksheet,
      }),
    );
    expect(result.federal.agiCents).toBe(8_200_000);
    expect(row.lines.find((l) => l.line === "6")?.amountCents).toBe(200_000);
    expect(row.taxableIncomeCents).toBe(7_715_000);
    expect(row.totalTaxCents).toBe(381_893);
  });

  it("property: only the Illinois share of taxable refunds leaves base income", () => {
    runProperty({
      name: "IL_LINE6_OWN_REFUND_ONLY",
      runs: 40,
      baseSeed: 0x494c_0601,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(20_000, 200_000), own: rng.int(0, 3_000), other: rng.int(0, 3_000) }),
      check: ({ year, wages, own, other }) => {
        const { row } = stateOf(
          draft("IL", year, {
            w2s: [wage("IL", wages)],
            form1099Gs: [refund("il", "IL", own), refund("ny", "NY", other)],
            priorYearStateRefundWorksheet: refundWorksheet,
          }),
        );
        expect(row.totalTaxCents).toBe(ilTax((wages + other) * 100 - IL_EXEMPTION_CENTS[year]));
      },
    });
  });

  it("property: K-12 instructional materials credit is capped at $250 for 2022 and $500 from 2023 per educator", () => {
    runProperty({
      name: "IL_EDUCATOR_CAP_BY_YEAR",
      runs: 30,
      baseSeed: 0x494c_0602,
      generate: (rng) => ({ year: rng.pick(YEARS), primary: rng.int(0, 900), spouse: rng.int(0, 900) }),
      check: ({ year, primary, spouse }) => {
        const cap = year === 2022 ? 250 : 500;
        const { row } = stateOf(
          draft("IL", year, {
            filingStatus: "mfj",
            w2s: [wage("IL", 80_000), wage("IL", 40_000, "spouse")],
            ilCredits: { primaryEducatorCents: primary * 100, spouseEducatorCents: spouse * 100 },
          }),
        );
        const credit = (Math.min(cap, primary) + Math.min(cap, spouse)) * 100;
        expect(row.totalTaxCents).toBe(ilTax(12_000_000 - 2 * IL_EXEMPTION_CENTS[year]) - credit);
      },
    });
  });

  it("property: a claimable nonresident loses the exemption only when Schedule NR Line 46 exceeds it", () => {
    runProperty({
      name: "IL_CLAIMABLE_NR_LINE46_TEST",
      runs: 40,
      baseSeed: 0x494c_0603,
      generate: (rng) => ({ year: rng.pick(YEARS), illinois: rng.int(500, 6_000), elsewhere: rng.int(3_000, 30_000) }),
      check: ({ year, illinois, elsewhere }) => {
        const total = illinois + elsewhere;
        const { row } = stateOf(
          draft("IL", year, {
            primaryClaimable: true,
            w2s: [wage("IL", illinois), wage("IN", elsewhere, "primary", "elsewhere")],
            partYearStates: [{ state: "IL", residency: "nonresident", stateSourceIncomeCents: illinois * 100 }],
          }),
        );
        const exemption = illinois * 100 <= IL_EXEMPTION_CENTS[year] ? IL_EXEMPTION_CENTS[year] : 0;
        const thousandths = share(illinois, 1_000, total);
        expect(row.totalTaxCents).toBe(ilTax(illinois * 100 - share(exemption, thousandths, 1_000)));
      },
    });
  });

  it("Schedule CR Line 43 carries the credit percentage to three decimals", () => {
    const residency: StateResidency[] = [
      { state: "IL", residency: "full_year" },
      {
        state: "CA",
        residency: "nonresident",
        stateSourceIncomeCents: 3_333_300,
        doubleTaxedIncomeCents: 3_333_300,
        actualOtherStateTaxPaidCents: 900_000,
      },
    ];
    const { residentCreditCents } = stateOf(
      draft("IL", 2025, {
        w2s: [wage("IL", 46_667), { ...wage("CA", 33_333, "primary", "ca"), box16StateWagesCents: 3_333_300 }],
        partYearStates: residency,
      }),
    );
    const beforeCredit = ilTax(8_000_000 - 285_000);
    expect(residentCreditCents).toBe(share(beforeCredit, 417, 1_000));
  });
});

const PA_WPTC_BASE: Partial<TaxReturnInputDraft> = {
  filingStatus: "hoh",
  w2s: [wage("PA", 25_000)],
  earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
};

const capitalLoss = (dollars: number) => ({
  id: "lot",
  source: "1099-b" as const,
  broker: "Synthetic Broker",
  description: "Synthetic Fund",
  proceedsCents: 100_000,
  costBasisCents: 100_000 + dollars * 100,
  dateAcquired: "2020-01-02",
  dateSold: "2025-03-03",
  term: "long" as const,
});

describe("Pennsylvania statutory audit", () => {
  it("property: child and dependent care credit is 30% for 2022 and 100% later, on the 2022 federal percentages", () => {
    runProperty({
      name: "PA_CARE_CREDIT_FROZEN_2022_PERCENT",
      runs: 40,
      baseSeed: 0x5041_0601,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(45_000, 160_000), expenses: rng.int(100, 5_000), two: rng.bool() }),
      check: ({ year, wages, expenses, two }) => {
        const { row } = stateOf(
          draft("PA", year, {
            w2s: [wage("PA", wages)],
            dependentCareExpensesCents: expenses * 100,
            dependentCareQualifyingPersons: two ? 2 : 1,
          }),
        );
        const percent = Math.max(20, 35 - Math.ceil((wages - 15_000) / 2_000));
        const federalStyleCredit = share(Math.min(expenses, two ? 6_000 : 3_000) * 100, percent, 100);
        const credit = year === 2022 ? share(federalStyleCredit, 30, 100) : federalStyleCredit;
        expect(row.totalTaxCents - (row.refundableCreditsCents ?? 0)).toBe(paTax(wages * 100) - credit);
      },
    });
  });

  it("PA-40 Line 3 taxes capital gain distributions even when Line 5 is a loss", () => {
    const { row } = stateOf(
      draft("PA", 2025, {
        w2s: [wage("PA", 60_000)],
        form1099Divs: [{ id: "d", payer: "Synthetic Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 300_000 }],
        capitalLots: [capitalLoss(5_000)],
      }),
    );
    expect(row.lines.find((l) => l.line === "3")?.amountCents).toBe(300_000);
    expect(row.lines.find((l) => l.line === "5")?.amountCents).toBe(0);
    expect(row.totalTaxCents).toBe(193_410);
  });

  it("property: each spouse's business loss stays with that spouse and gambling is net of wager costs", () => {
    runProperty({
      name: "PA_OWNER_LOSS_AND_GAMBLING_CLASSES",
      runs: 40,
      baseSeed: 0x5041_0602,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        primary: rng.int(-40_000, 90_000),
        spouse: rng.int(-40_000, 90_000),
        winnings: rng.int(0, 20_000),
        wagers: rng.int(0, 25_000),
      }),
      check: ({ year, primary, spouse, winnings, wagers }) => {
        const { row } = stateOf(
          draft("PA", year, {
            filingStatus: "mfj",
            w2s: [wage("PA", 50_000)],
            scheduleCNetProfitCents: primary * 100,
            spouseScheduleCNetProfitCents: spouse * 100,
            formW2Gs: [{ id: "g", box1GrossWinningsCents: winnings * 100 }],
            scheduleA: { gamblingLossesCents: wagers * 100 },
          }),
        );
        const taxable = 50_000 + Math.max(0, primary) + Math.max(0, spouse) + Math.max(0, winnings - wagers);
        expect(row.taxableIncomeCents).toBe(taxable * 100);
        expect(row.totalTaxCents).toBe(paTax(taxable * 100));
      },
    });
  });

  it("property: PA-40 Line 4 includes farm profit", () => {
    runProperty({
      name: "PA_LINE4_FARM_PROFIT",
      runs: 20,
      baseSeed: 0x5041_0603,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(30_000, 90_000), sales: rng.int(1_000, 90_000) }),
      check: ({ year, wages, sales }) => {
        const { row } = stateOf(draft("PA", year, { w2s: [wage("PA", wages)], scheduleF: { raisedProductsSalesCents: sales * 100 } }));
        expect(row.totalTaxCents).toBe(paTax((wages + sales) * 100));
      },
    });
  });

  it("property: student loan interest is deductible from 2025 up to the federal deduction and never by nonresidents", () => {
    runProperty({
      name: "PA_STUDENT_LOAN_INTEREST_2025",
      runs: 30,
      baseSeed: 0x5041_0604,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        wages: rng.int(30_000, 70_000),
        interest: rng.int(100, 4_000),
        nonresident: rng.bool(),
      }),
      check: ({ year, wages, interest, nonresident }) => {
        const { row } = stateOf(
          draft("PA", year, {
            w2s: [wage("PA", wages)],
            studentLoanInterest: { interestPaidCents: interest * 100 },
            ...(nonresident ? { partYearStates: [{ state: "PA", residency: "nonresident", stateSourceIncomeCents: wages * 100 }] } : {}),
          }),
        );
        const deduction = year >= 2025 && !nonresident ? Math.min(2_500, interest) : 0;
        expect(row.totalTaxCents).toBe(paTax((wages - deduction) * 100));
      },
    });
  });

  it("property: Schedule SP forgiveness applies to tax left after the resident credit", () => {
    runProperty({
      name: "PA_SP_AFTER_RESIDENT_CREDIT",
      runs: 24,
      baseSeed: 0x5041_0605,
      generate: (rng) => ({ year: rng.pick(YEARS), step: rng.int(1, 9), elsewhere: rng.int(1_000, 6_000) }),
      check: ({ year, step, elsewhere }) => {
        const total = 6_500 + step * 250;
        const { row, residentCreditCents } = stateOf(
          draft("PA", year, {
            w2s: [wage("PA", total - elsewhere), { ...wage("CA", elsewhere, "primary", "ca"), box16StateWagesCents: elsewhere * 100 }],
            partYearStates: [
              { state: "PA", residency: "full_year" },
              {
                state: "CA",
                residency: "nonresident",
                stateSourceIncomeCents: elsewhere * 100,
                doubleTaxedIncomeCents: elsewhere * 100,
                actualOtherStateTaxPaidCents: 90_000,
              },
            ],
          }),
        );
        const gross = paTax(total * 100);
        const credit = paTax(elsewhere * 100);
        expect(residentCreditCents).toBe(credit);
        expect(row.totalTaxCents).toBe(gross - credit - share(gross - credit, 100 - 10 * step, 100));
      },
    });
  });

  it("Schedule SP gives no forgiveness to a filer who can be claimed as a dependent", () => {
    const base = draft("PA", 2025, { w2s: [wage("PA", 6_000)] });
    const independent = stateOf(base).row;
    const dependent = stateOf({ ...base, primaryClaimable: true }).row;
    expect(independent.totalTaxCents).toBe(0);
    expect(dependent.totalTaxCents).toBe(18_420);
    expect(dependent.warnings.some((w) => w.code === "PA_SP_DEPENDENT_CLAIMANT_REVIEW")).toBe(true);
  });

  it("Working Pennsylvanians Tax Credit reaches a nonresident with Pennsylvania wages", () => {
    const { result, row } = stateOf(
      draft("PA", 2025, {
        ...PA_WPTC_BASE,
        partYearStates: [{ state: "PA", residency: "nonresident", stateSourceIncomeCents: 2_500_000 }],
      }),
    );
    const credit = share(result.federal.earnedIncomeCreditCents ?? 0, 10, 100);
    expect(credit).toBe(40_643);
    expect(row.totalTaxCents).toBe(paTax(2_500_000) - credit);
    const noPennsylvaniaIncome = stateOf(
      draft("PA", 2025, { ...PA_WPTC_BASE, partYearStates: [{ state: "PA", residency: "nonresident", stateSourceIncomeCents: 0 }] }),
    ).row;
    expect(noPennsylvaniaIncome.refundableCreditsCents ?? 0).toBe(0);
  });
});
