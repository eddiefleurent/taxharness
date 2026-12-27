import { describe, expect, it } from "vitest";
import type { StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Draft = TaxReturnInputDraft;
type Row = { line: string; amountCents: number };

const usd = (dollars: number) => dollars * 100;
const lineAmount = (lines: readonly Row[], line: string) => lines.find((row) => row.line === line)?.amountCents ?? 0;
const twentyPercentDollars = (dollars: number) => Math.floor((dollars * 2 + 5) / 10);
const POVERTY_GUIDELINE: Record<TaxYear, readonly [first: number, eachExtra: number]> = {
  2022: [13_590, 4_720],
  2023: [14_580, 5_140],
  2024: [15_060, 5_380],
  2025: [15_650, 5_500],
  2026: [15_960, 5_680],
};

const wages = (dollars: number) => [
  { id: "w", owner: "primary" as const, employer: "Co", state: "VA", box1WagesCents: usd(dollars), box2FedWithheldCents: 0 },
];

const single = (taxYear: TaxYear, wageDollars: number, extra: Partial<Draft> = {}): Draft => ({
  taxYear,
  filingStatus: "single",
  state: "VA",
  roundingMode: "wholeDollar",
  primaryAge: 40,
  w2s: wages(wageDollars),
  ...extra,
});

const parent = (taxYear: TaxYear, wageDollars: number, children: number, extra: Partial<Draft> = {}): Draft => ({
  ...single(taxYear, wageDollars),
  filingStatus: "hoh",
  federalDependentCredits: {
    primaryTin: "work_ssn",
    specialSituations: false,
    dependents: Array.from({ length: children }, () => ({
      age: 8,
      qualifyingChildUnder17: true,
      meetsCitizenshipRequirement: true,
      tin: "work_ssn" as const,
    })),
  },
  earnedIncomeCredit: { qualifyingChildrenCount: children, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
  ...extra,
});

const residency = (entry: Omit<Partial<StateResidency>, "state">): Partial<Draft> => ({
  partYearStates: [{ state: "VA", residency: "nonresident", ...entry }],
});

const stateRow = (draft: Draft) => calculateReturn(draft).stateReturns![0]!;

describe("Virginia Form 760 line 6: state income tax refunds", () => {
  const withRefund = (refund: number): Partial<Draft> => ({
    form1099Gs: [
      { id: "g", owner: "primary", box1UnemploymentCents: 0, box2StateLocalRefundCents: usd(refund), box4FederalWithholdingCents: 0 },
    ],
    priorYearStateRefundWorksheet: {
      itemizedDeductions: true,
      itemizedExcessOverStandardCents: usd(9_000),
      saltPaidCents: usd(8_000),
      saltCapCents: usd(10_000),
    },
  });

  it("subtracts a $2,000 taxable refund: $80,000 of 2025 wages still owes $3,785", () => {
    const result = calculateReturn(single(2025, 80_000, withRefund(2_000)));
    expect(result.federal.agiCents).toBe(usd(82_000));
    expect(lineAmount(result.state.lines, "6")).toBe(usd(2_000));
    expect(lineAmount(result.state.lines, "9")).toBe(usd(80_000));
    expect(result.state.totalTaxCents).toBe(usd(3_785));
  });

  it("makes Virginia tax independent of the refund for residents and ratio-based movers (property)", () => {
    runProperty({
      name: "VA line 6 neutrality",
      runs: 40,
      baseSeed: 0x7a_0006,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wageDollars: rng.int(20_000, 200_000),
        refund: rng.int(1, 7_000),
        partYear: rng.bool(),
      }),
      check: ({ year, wageDollars, refund, partYear }) => {
        const move = partYear ? residency({ residency: "part_year", apportionmentRatio: 0.5, residentDays: 180 }) : {};
        const tax = (extra: Partial<Draft>) => {
          const result = calculateReturn(single(year, wageDollars, { ...move, ...extra }));
          return (result.stateReturns?.[0] ?? result.state).totalTaxCents;
        };
        expect(tax(withRefund(refund))).toBe(tax({}));
      },
    });
  });
});

describe("Virginia Form 760PY", () => {
  it("compares residency-period VAGI with the $11,950 line 10 threshold", () => {
    const tax = (sourceDollars: number) =>
      stateRow(single(2025, 40_000, residency({ residency: "part_year", residentDays: 90, stateSourceIncomeCents: usd(sourceDollars) })))
        .totalTaxCents;
    expect(tax(10_000)).toBe(0);
    expect(tax(11_949)).toBe(0);
    expect(tax(11_950)).toBeGreaterThan(0);
  });

  it("keeps the whole $930 exemption when all federal AGI was earned while a Virginia resident", () => {
    const exemption = (sourceDollars: number) =>
      lineAmount(
        stateRow(single(2025, 40_000, residency({ residency: "part_year", residentDays: 181, stateSourceIncomeCents: usd(sourceDollars) })))
          .lines,
        "13",
      );
    expect(exemption(40_000)).toBe(usd(930));
    expect(exemption(39_999)).toBe(usd(461));
  });

  it("allows 20% of the federal EITC in full, never prorated and never refunded", () => {
    const result = calculateReturn(
      parent(2025, 40_000, 1, residency({ residency: "part_year", residentDays: 182, stateSourceIncomeCents: usd(20_000) })),
    );
    const row = result.stateReturns![0]!;
    const credit = twentyPercentDollars(result.federal.earnedIncomeCreditCents / 100);
    expect(credit).toBeGreaterThan(300);
    expect(lineAmount(row.lines, "23")).toBe(usd(credit));
    const low = stateRow(
      parent(2025, 20_000, 1, residency({ residency: "part_year", residentDays: 182, stateSourceIncomeCents: usd(10_000) })),
    );
    expect(low.refundCents).toBe(0);
    expect(low.refundableCreditsCents ?? 0).toBe(0);
  });
});

describe("Virginia low-income credits for people who are not full-year residents (Va. Code 58.1-339.8)", () => {
  it("gives a commuter on Form 763 the $300-per-exemption credit up to the whole tax", () => {
    const row = stateRow(single(2025, 15_000, residency({ stateSourceIncomeCents: usd(15_000) })));
    expect(lineAmount(row.lines, "18")).toBeGreaterThan(usd(100));
    expect(lineAmount(row.lines, "23")).toBe(lineAmount(row.lines, "18"));
    expect(row.totalTaxCents).toBe(0);
  });

  it("gives a Form 763 parent with $40,000 of wages 20% of the federal EITC", () => {
    const result = calculateReturn(parent(2025, 40_000, 1, residency({ stateSourceIncomeCents: usd(40_000) })));
    const row = result.stateReturns![0]!;
    const credit = usd(twentyPercentDollars(result.federal.earnedIncomeCreditCents / 100));
    expect(credit).toBeGreaterThan(usd(300));
    expect(lineAmount(row.lines, "23")).toBe(credit);
    expect(row.totalTaxCents).toBe(lineAmount(row.lines, "18") - credit);
  });

  it("allows the larger credit, capped at tax, on every nonresident and part-year return (property)", () => {
    runProperty({
      name: "VA nonresident and part-year low-income credit",
      runs: 80,
      baseSeed: 0x7a_0763,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        kind: rng.pick(["nonresident", "part_year"] as const),
        children: rng.int(1, 3),
        wageDollars: rng.int(12_000, 60_000),
        sharePercent: rng.int(10, 100),
      }),
      check: ({ year, kind, children, wageDollars, sharePercent }) => {
        const source = Math.floor((wageDollars * sharePercent) / 100);
        const result = calculateReturn(
          parent(year, wageDollars, children, {
            ...residency({ residency: kind, stateSourceIncomeCents: usd(source), ...(kind === "part_year" ? { residentDays: 200 } : {}) }),
          }),
        );
        const row = result.stateReturns![0]!;
        const people = children + 1;
        const [first, extra] = POVERTY_GUIDELINE[year];
        const litc = wageDollars <= first + extra * children ? 300 * people : 0;
        const entitled = usd(Math.max(litc, twentyPercentDollars(result.federal.earnedIncomeCreditCents / 100)));
        const credit = lineAmount(row.lines, "23");
        const taxBeforeCredit = lineAmount(row.lines, "18");
        expect(credit).toBe(Math.min(entitled, taxBeforeCredit));
        expect(row.totalTaxCents).toBe(taxBeforeCredit - credit);
        expect(row.refundableCreditsCents ?? 0).toBe(0);
      },
    });
  });

  it("denies the credits to a claimable dependent and when an age exemption is used", () => {
    const row = stateRow(single(2025, 15_000, { ...residency({ stateSourceIncomeCents: usd(15_000) }), primaryClaimable: true }));
    expect(lineAmount(row.lines, "23")).toBe(0);
    const senior = stateRow(single(2025, 60_000, { ...residency({ stateSourceIncomeCents: usd(60_000) }), primaryAge: 66 }));
    expect(lineAmount(senior.lines, "23")).toBe(0);
  });
});
