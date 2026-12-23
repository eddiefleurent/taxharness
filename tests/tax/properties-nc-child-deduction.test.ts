import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { NC_PARAMS, ncChildDeductionPerChildCents } from "../../src/tax/states/index.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

interface OfficialBracket {
  upToCents: number | null;
  perChildCents: number;
}

const OFFICIAL_TABLE: Record<FilingStatus, readonly OfficialBracket[]> = {
  mfj: [
    { upToCents: d(40_000), perChildCents: d(3_000) },
    { upToCents: d(60_000), perChildCents: d(2_500) },
    { upToCents: d(80_000), perChildCents: d(2_000) },
    { upToCents: d(100_000), perChildCents: d(1_500) },
    { upToCents: d(120_000), perChildCents: d(1_000) },
    { upToCents: d(140_000), perChildCents: d(500) },
    { upToCents: null, perChildCents: 0 },
  ],
  hoh: [
    { upToCents: d(30_000), perChildCents: d(3_000) },
    { upToCents: d(45_000), perChildCents: d(2_500) },
    { upToCents: d(60_000), perChildCents: d(2_000) },
    { upToCents: d(75_000), perChildCents: d(1_500) },
    { upToCents: d(90_000), perChildCents: d(1_000) },
    { upToCents: d(105_000), perChildCents: d(500) },
    { upToCents: null, perChildCents: 0 },
  ],
  single: [
    { upToCents: d(20_000), perChildCents: d(3_000) },
    { upToCents: d(30_000), perChildCents: d(2_500) },
    { upToCents: d(40_000), perChildCents: d(2_000) },
    { upToCents: d(50_000), perChildCents: d(1_500) },
    { upToCents: d(60_000), perChildCents: d(1_000) },
    { upToCents: d(70_000), perChildCents: d(500) },
    { upToCents: null, perChildCents: 0 },
  ],
  mfs: [
    { upToCents: d(20_000), perChildCents: d(3_000) },
    { upToCents: d(30_000), perChildCents: d(2_500) },
    { upToCents: d(40_000), perChildCents: d(2_000) },
    { upToCents: d(50_000), perChildCents: d(1_500) },
    { upToCents: d(60_000), perChildCents: d(1_000) },
    { upToCents: d(70_000), perChildCents: d(500) },
    { upToCents: null, perChildCents: 0 },
  ],
};

function officialPerChildCents(filingStatus: FilingStatus, agiCents: number): number {
  for (const bracket of OFFICIAL_TABLE[filingStatus]) {
    if (bracket.upToCents === null || agiCents <= bracket.upToCents) return bracket.perChildCents;
  }
  return 0;
}

function wageReturn(
  taxYear: TaxReturnInputDraft["taxYear"],
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "NC",
    w2s: [
      {
        id: "w2-child-deduction",
        owner: "primary",
        employer: "Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state: "NC",
        box17StateWithheldCents: d(500),
      },
    ],
    ...extra,
  };
}

describe("NC child deduction (N.C. Gen. Stat. § 105-153.5(a1))", () => {
  it("NC-CD-1: every supported year uses the published table at every inclusive upper edge and one cent above it", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        expect(
          NC_PARAMS[taxYear].childDeductionBrackets[filingStatus].map((bracket) => ({
            upToCents: bracket.upToAgiCents,
            perChildCents: bracket.perChildCents,
          })),
        ).toEqual(OFFICIAL_TABLE[filingStatus]);
        for (const [index, bracket] of OFFICIAL_TABLE[filingStatus].entries()) {
          if (bracket.upToCents === null) {
            expect(ncChildDeductionPerChildCents(taxYear, filingStatus, d(1_000_000))).toBe(0);
            continue;
          }
          expect(ncChildDeductionPerChildCents(taxYear, filingStatus, bracket.upToCents)).toBe(bracket.perChildCents);
          expect(ncChildDeductionPerChildCents(taxYear, filingStatus, bracket.upToCents + 1)).toBe(
            OFFICIAL_TABLE[filingStatus][index + 1]!.perChildCents,
          );
        }
      }
    }
  });

  it("NC-CD-2: random AGI, status, count, year, and rounding mode match the table and D-400 line order", () => {
    runProperty<{ input: TaxReturnInputDraft; filingStatus: FilingStatus; count: number }>({
      name: "NC child deduction table and line order",
      runs: 400,
      baseSeed: 0x0cd0_0002,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const taxYear = rng.pick(TAX_YEARS);
        const edges = NC_PARAMS[taxYear].childDeductionBrackets[filingStatus]
          .map((bracket) => bracket.upToAgiCents)
          .filter((cents): cents is number => cents !== null);
        const edge = rng.pick(edges);
        const wages = rng.bool(0.7) ? rng.pick([Math.max(0, edge - 1), edge, edge + 1]) : rng.cents(0, 180_000);
        const count = rng.int(0, 6);
        return {
          filingStatus,
          count,
          input: wageReturn(taxYear, filingStatus, wages, { roundingMode: rng.pick(ROUNDING_MODES), ncQualifyingChildCount: count }),
        };
      },
      check: ({ input, filingStatus, count }) => {
        const result = calculateReturn(input);
        const perChild = officialPerChildCents(filingStatus, result.federal.agiCents);
        const line = (id: string) => result.state.lines.find((row) => row.line === id)?.amountCents ?? 0;
        const balance = result.state.refundCents - result.state.amountOwedCents;
        const payments = result.state.withholdingCents + result.state.estimatedPaymentsCents;
        expect(line("10b")).toBe(perChild * count);
        expect(line("12a")).toBe(line("9") + line("10b") + line("11"));
        expect(result.state.taxableIncomeCents).toBe(Math.max(0, line("6") - line("12a")));
        expect(balance).toBe(payments - result.state.totalTaxCents);
        expect(result.state.lines.map((row) => row.line)).toEqual([
          "6",
          "9",
          "10b",
          "11",
          "12a",
          "14",
          "15",
          "20",
          balance >= 0 ? "28" : "27",
        ]);
      },
    });
  });

  it("NC-CD-3: an absent or zero count leaves the return unchanged, and each added child is monotonic", () => {
    runProperty<{ base: TaxReturnInputDraft; withZero: TaxReturnInputDraft; count: number; perChildCents: number }>({
      name: "NC child count default and monotonicity",
      runs: 300,
      baseSeed: 0x0cd0_0003,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const taxYear = rng.pick(TAX_YEARS);
        const wages = rng.cents(0, 120_000);
        const base = wageReturn(taxYear, filingStatus, wages, { roundingMode: rng.pick(ROUNDING_MODES) });
        const withZero = { ...base, ncQualifyingChildCount: 0 };
        const count = rng.int(1, 5);
        return { base, withZero, count, perChildCents: officialPerChildCents(filingStatus, calculateReturn(base).federal.agiCents) };
      },
      check: ({ base, withZero, count, perChildCents }) => {
        const absent = calculateReturn(base);
        const zero = calculateReturn(withZero);
        expect(zero.state).toEqual(absent.state);
        expect(zero.federal).toEqual(absent.federal);

        const one = calculateReturn({ ...base, ncQualifyingChildCount: 1 });
        const many = calculateReturn({ ...base, ncQualifyingChildCount: count });
        expect(one.state.lines.find((line) => line.line === "10b")?.amountCents).toBe(perChildCents);
        expect(many.state.lines.find((line) => line.line === "10b")?.amountCents).toBe(perChildCents * count);
        expect(many.state.taxableIncomeCents).toBeLessThanOrEqual(one.state.taxableIncomeCents);
        expect(many.state.totalTaxCents).toBeLessThanOrEqual(one.state.totalTaxCents);
        expect(many.state.refundCents - many.state.amountOwedCents).toBeGreaterThanOrEqual(
          one.state.refundCents - one.state.amountOwedCents,
        );
      },
    });
  });

  it("NC-CD-4: the schema leaves the count optional, rejects out-of-range counts, and non-NC states keep the NC view empty", () => {
    expect(TaxReturnInputSchema.parse({ taxYear: 2025 }).ncQualifyingChildCount).toBeUndefined();
    expect(() => TaxReturnInputSchema.parse({ taxYear: 2025, ncQualifyingChildCount: -1 })).toThrow(/too_small/);
    expect(() => TaxReturnInputSchema.parse({ taxYear: 2025, ncQualifyingChildCount: 100 })).toThrow(/too_big/);
    expect(() => TaxReturnInputSchema.parse({ taxYear: 2025, ncQualifyingChildCount: 1.5 })).toThrow(/safeint|invalid_type/);

    for (const filingStatus of FILING_STATUSES) {
      const result = calculateReturn({ ...wageReturn(2025, filingStatus, d(50_000), { ncQualifyingChildCount: 3 }), state: "none" });
      expect(result.state).toMatchObject({ code: "none", status: "federal_only", totalTaxCents: 0 });
    }
  });

  it("NC-CD-5: wholeDollar mode preserves whole-dollar line closure when NC itemizes Schedule A", () => {
    const result = calculateReturn(
      wageReturn(2025, "single", 15_000_050, {
        roundingMode: "wholeDollar",
        scheduleA: {
          mortgageInterestCents: 2_200_050,
          realEstateTaxesCents: 900_050,
          stateAndLocalTaxesCents: 1_200_050,
          charitableCashCents: 800_050,
          medicalExpensesCents: 1_500_050,
        },
      }),
    );
    expect(result.state.taxableIncomeCents % 100).toBe(0);
    expect((result.state.lines.find((line) => line.line === "12a")?.amountCents ?? 0) % 100).toBe(0);
    expect(result.state.lines.every((line) => line.amountCents % 100 === 0)).toBe(true);
  });
});
