import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;
type Result = ReturnType<typeof calculateReturn>;

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const cents = (dollars: number) => Math.round(dollars * 100);

function nj(taxYear: TaxYear, wagesDollars: number, extra: Extra = {}): Result {
  return calculateReturn({
    taxYear,
    filingStatus: "single",
    state: "NJ",
    roundingMode: "wholeDollar",
    w2s:
      wagesDollars > 0
        ? [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wagesDollars), box2FedWithheldCents: 0 }]
        : [],
    ...extra,
  });
}

function line(state: { lines: readonly { line: string; amountCents: number }[] } | undefined, id: string): number {
  return (state?.lines.find((row) => row.line === id)?.amountCents ?? 0) / 100;
}

const refund = (dollars: number): Extra => ({
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents(dollars) }],
  priorYearItemizedDeductions: true,
  priorYearSaltPaidCents: cents(4_000),
  priorYearSaltCapCents: cents(10_000),
  priorYearItemizedExcessOverStandardCents: cents(9_000),
});

const pension = (dollars: number): Extra => ({
  primaryAge: 67,
  form1099Rs: [
    {
      id: "r",
      owner: "primary",
      payer: "Synthetic Pension Fund",
      box1GrossDistributionCents: cents(dollars),
      box2aTaxableAmountCents: cents(dollars),
      box4FedWithheldCents: 0,
    },
  ],
});

describe("NJ-1040 exempt income list: refunds, unemployment and canceled debt never reach line 29", () => {
  it("leaves a $2,000 refund, $6,000 of unemployment and $5,000 of canceled debt out of gross income", () => {
    const plain = nj(2025, 80_000);
    expect(line(plain.state, "29")).toBe(80_000);
    for (const extra of [
      refund(2_000),
      { form1099Gs: [{ id: "g", box1UnemploymentCents: cents(6_000) }] },
      { form982: { canceledDebtCents: cents(5_000) } },
    ] satisfies Extra[]) {
      const result = nj(2025, 80_000, extra);
      expect(result.federal.agiCents).toBeGreaterThan(plain.federal.agiCents);
      expect(line(result.state, "29")).toBe(80_000);
      expect(result.state.totalTaxCents).toBe(plain.state.totalTaxCents);
    }
  });

  it("keeps other income taxable while the exempt amounts change", () => {
    runProperty({
      name: "NJ_EXEMPT_OTHER_INCOME",
      runs: 30,
      baseSeed: 0x1040_0025,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(25_000, 150_000),
        taxable: rng.int(0, 4_000),
        refunded: rng.int(0, 4_000),
        unemployment: rng.int(0, 12_000),
        debt: rng.int(0, 9_000),
      }),
      check: ({ taxYear, wages, taxable, refunded, unemployment, debt }) => {
        const result = nj(taxYear, wages, {
          ...refund(refunded),
          form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents(refunded), box1UnemploymentCents: cents(unemployment) }],
          form982: { canceledDebtCents: cents(debt) },
          additionalIncomeCents: cents(taxable),
        });
        expect(result.federal.agiCents).toBe(cents(wages + taxable + refunded + unemployment + debt));
        expect(line(result.state, "25")).toBe(taxable);
        expect(line(result.state, "29")).toBe(wages + taxable);
      },
    });
  });
});

describe("NJ-1040 line 24: gambling winnings are net of losses from the same year", () => {
  it("taxes $3,000 when $8,000 of winnings met $5,000 of losses", () => {
    const result = nj(2025, 50_000, { gamblingWinningsCents: cents(8_000), scheduleA: { gamblingLossesCents: cents(5_000) } });
    expect(line(result.state, "29")).toBe(53_000);
  });

  it("uses the full losses, never more than the winnings, in every year", () => {
    runProperty({
      name: "NJ_NET_GAMBLING",
      runs: 25,
      baseSeed: 0x1040_0024,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(25_000, 90_000), won: rng.int(0, 20_000), lost: rng.int(0, 30_000) }),
      check: ({ taxYear, wages, won, lost }) => {
        const result = nj(taxYear, wages, { gamblingWinningsCents: cents(won), scheduleA: { gamblingLossesCents: cents(lost) } });
        expect(line(result.state, "29")).toBe(wages + (won > lost ? won - lost : 0));
      },
    });
  });
});

describe("NJ-1040 line 18: farm profit is part of net profits from business", () => {
  it("nets a farm against a sole proprietorship and ignores an overall loss", () => {
    const farm = (sales: number, costs: number): Extra => ({
      scheduleF: { raisedProductsSalesCents: cents(sales), otherFarmExpensesCents: cents(costs) },
    });
    const result = nj(2025, 30_000, farm(60_000, 0));
    expect(line(result.state, "18")).toBe(60_000);
    expect(line(result.state, "29")).toBe(90_000);
    runProperty({
      name: "NJ_FARM_NET_PROFIT",
      runs: 25,
      baseSeed: 0x1040_0018,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(25_000, 90_000),
        sales: rng.int(0, 60_000),
        costs: rng.int(0, 60_000),
        business: rng.int(-20_000, 40_000),
      }),
      check: ({ taxYear, wages, sales, costs, business }) => {
        const state = nj(taxYear, wages, { ...farm(sales, costs), scheduleCNetProfitCents: cents(business) }).state;
        const profits = sales - costs + business;
        expect(line(state, "29")).toBe(wages + Math.max(profits, 0));
      },
    });
  });
});

describe("NJ-1040 line 31 Worksheet F: medical expenses over 2% of line 29", () => {
  it("deducts $5,000 of $6,000 in expenses at $50,000 of gross income", () => {
    const result = nj(2025, 50_000, { scheduleA: { medicalExpensesCents: cents(6_000) } });
    expect(line(result.state, "31")).toBe(5_000);
    expect(line(result.state, "42")).toBe(44_000);
  });

  it("adds the self-employed health insurance deduction without the 2% floor", () => {
    const result = nj(2025, 0, { scheduleCNetProfitCents: cents(80_000), seHealthInsurance: { premiumsPaidCents: cents(7_000) } });
    expect(line(result.state, "31")).toBe(7_000);
    expect(line(result.state, "42")).toBe(72_000);
  });

  it("follows Worksheet F for full-year residents and nonresidents in every year", () => {
    runProperty({
      name: "NJ_WORKSHEET_F",
      runs: 40,
      baseSeed: 0x1040_0031,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(25_000, 200_000),
        medical: rng.int(0, 20_000),
        nonresident: rng.bool(),
      }),
      check: ({ taxYear, wages, medical, nonresident }) => {
        const result = nj(taxYear, wages, {
          scheduleA: { medicalExpensesCents: cents(medical) },
          ...(nonresident && { partYearStates: [{ state: "NJ", residency: "nonresident", stateSourceIncomeCents: cents(wages) }] }),
        });
        const twoPercent = Math.floor(wages * 0.02 + 0.5 + 1e-9);
        const allowed = medical > twoPercent ? medical - twoPercent : 0;
        const taxable = wages - 1_000 - allowed;
        const state = nonresident ? result.stateReturns?.[0] : result.state;
        expect(line(state, "31")).toBe(allowed);
        expect(line(state, nonresident ? "39" : "42")).toBe(taxable);
      },
    });
  });
});

describe("NJ-1040 line 29 decides the $10,000 or $20,000 filing threshold", () => {
  it("charges nothing when the pension exclusion brings line 29 to $9,000", () => {
    const result = nj(2025, 9_000, { ...pension(15_000), primaryAge: 63 });
    expect(line(result.state, "28a")).toBe(15_000);
    expect(line(result.state, "29")).toBe(9_000);
    expect(result.state.totalTaxCents).toBe(0);
    expect(nj(2025, 10_001, { ...pension(15_000), primaryAge: 63 }).state.totalTaxCents).toBeGreaterThan(0);
  });
});

describe("NJ-1040NR line 41: line 29B divided by line 29A, which may exceed 100%", () => {
  const nonresident = (source: number): Extra => ({
    partYearStates: [{ state: "NJ", residency: "nonresident", stateSourceIncomeCents: cents(source) }],
  });

  it("takes excluded pension income out of the denominator", () => {
    const row = nj(2025, 60_000, { ...pension(30_000), ...nonresident(60_000) }).stateReturns?.[0];
    expect(line(row, "29 A")).toBe(60_000);
    expect(line(row, "42")).toBe(line(row, "40"));
  });

  it("matches the booklet example of $50,000 over $40,000 as 125%", () => {
    const row = nj(2025, 40_000, nonresident(50_000)).stateReturns?.[0];
    expect(line(row, "42")).toBe(Math.floor(line(row, "40") * 1.25 + 0.5));
  });

  it("accepts the 125% entered as a ratio and charges the same tax", () => {
    const byRatio = nj(2025, 40_000, { partYearStates: [{ state: "NJ", residency: "nonresident", apportionmentRatio: 1.25 }] });
    expect(line(byRatio.stateReturns?.[0], "42")).toBe(line(nj(2025, 40_000, nonresident(50_000)).stateReturns?.[0], "42"));
  });

  it("rounds the percentage to four places for any income mix", () => {
    runProperty({
      name: "NJ_1040NR_LINE_41",
      runs: 30,
      baseSeed: 0x1040_0041,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(25_000, 60_000),
        retired: rng.int(0, 35_000),
        source: rng.int(1_000, 80_000),
      }),
      check: ({ taxYear, wages, retired, source }) => {
        const row = nj(taxYear, wages, { ...pension(retired), ...nonresident(source) }).stateReturns?.[0];
        expect(line(row, "29 A")).toBe(wages);
        const permyriad = Math.floor((source * 20_000 + wages) / (2 * wages));
        expect(line(row, "42")).toBe(Math.floor((line(row, "40") * permyriad * 2 + 10_000) / 20_000));
      },
    });
  });
});

describe("Schedule NJ-COJ: the credit share is line 1 over NJ-1040 line 29, to four places of a percent", () => {
  it("allows 91.3043% of the tax for $63,000 taxed by both states out of $69,000", () => {
    runProperty({
      name: "NJ_COJ_SHARE",
      runs: 30,
      baseSeed: 0x1040_0044,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(40_000, 69_000), retired: rng.int(0, 30_000), room: rng.next() }),
      check: ({ taxYear, wages, retired, room }) => {
        for (const [total, both] of [
          [69_000, 63_000],
          [wages, Math.floor(wages * (0.2 + 0.7 * room))],
        ] as const) {
          const result = nj(taxYear, total, {
            ...pension(retired),
            partYearStates: [
              {
                state: "NJ",
                residency: "full_year",
                otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: cents(both), actualOtherStateTaxPaidCents: cents(50_000) }],
              },
              { state: "NY", residency: "nonresident", stateSourceIncomeCents: cents(both) },
            ],
          });
          const row = result.stateReturns?.find((state) => state.code === "NJ");
          const tax = line(row, "43");
          const share = Math.floor((both * 2_000_000 + total) / (2 * total));
          expect(tax).toBeGreaterThan(0);
          expect((row?.otherStateTaxCreditCents ?? 0) / 100).toBe(Math.floor((tax * share * 2 + 1_000_000) / 2_000_000));
        }
      },
    });
  });
});
