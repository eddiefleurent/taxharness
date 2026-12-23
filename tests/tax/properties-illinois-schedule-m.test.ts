import { describe, expect, it } from "vitest";
import { Fields } from "../../scripts/eval/taxcalcbench/fields.js";
import { k1TaxExemptInterest } from "../../scripts/eval/taxcalcbench/income.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function ilInput(wagesDollars: number, additionsCents: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "IL",
    roundingMode: "cents",
    ilScheduleMOtherAdditionsCents: additionsCents,
    w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
  };
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? -1;
}

describe("Illinois Schedule M other additions", () => {
  it("adds Schedule M additions on Line 3 into Line 4 total income and the base income", () => {
    const result = calculateReturn(ilInput(60_000, d(10_000)));
    expect(lineCents(result, "1")).toBe(d(60_000));
    expect(lineCents(result, "3")).toBe(d(10_000));
    expect(lineCents(result, "4")).toBe(d(70_000));
    expect(lineCents(result, "9")).toBe(d(70_000));
    expect(lineCents(result, "11")).toBe(d(67_150));
    expect(lineCents(result, "12")).toBe(332_393);
    expect(result.invariants).toEqual([]);
  });

  it("leaves the return unchanged when no Schedule M additions are entered", () => {
    const withZero = calculateReturn(ilInput(60_000, 0));
    const without = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "IL",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(60_000), box2FedWithheldCents: 0 }],
    });
    expect(lineCents(withZero, "4")).toBe(lineCents(without, "4"));
    expect(lineCents(withZero, "12")).toBe(lineCents(without, "12"));
    expect(lineCents(withZero, "3")).toBe(0);
  });

  it("increases base income and tax monotonically with Schedule M additions", () => {
    runProperty({
      name: "IL Schedule M additions monotonicity",
      runs: 50,
      baseSeed: 0x494c_0003,
      generate: (rng) => ({ wages: rng.int(20_000, 150_000), additions: rng.int(0, 30_000), extra: rng.int(0, 10_000) }),
      check: ({ wages, additions, extra }) => {
        const base = calculateReturn(ilInput(wages, d(additions)));
        const more = calculateReturn(ilInput(wages, sumSafeCents([d(additions), d(extra)])));
        expect(lineCents(base, "4")).toBe(sumSafeCents([d(wages), d(additions)]));
        expect(lineCents(more, "9")).toBeGreaterThanOrEqual(lineCents(base, "9"));
        expect(lineCents(more, "12")).toBeGreaterThanOrEqual(lineCents(base, "12"));
        expect(more.invariants).toEqual([]);
      },
    });
  });

  it("gates the Illinois Child Tax Credit on an EIC-qualifying child under 12", () => {
    const build = (dependents: TaxReturnInputDraft["federalDependentCredits"]): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "IL",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(20_000), box2FedWithheldCents: 0 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: dependents?.dependents ?? [] },
    });
    const nonQualifying = calculateReturn(
      build({
        primaryTin: "work_ssn",
        dependents: [
          { age: 18, qualifyingChildUnder17: false, eicDetails: { qualifyingForEic: true, birthYear: 2007 } },
          { age: 11, qualifyingChildUnder17: true, eicDetails: { qualifyingForEic: false, birthYear: 2014 } },
        ],
      }),
    );
    expect(nonQualifying.invariants).toEqual([]);
    expect(lineCents(nonQualifying, "29")).toBeGreaterThan(0);
    expect(lineCents(nonQualifying, "30")).toBe(0);
    const qualifying = calculateReturn(
      build({
        primaryTin: "work_ssn",
        dependents: [{ age: 11, qualifyingChildUnder17: true, eicDetails: { qualifyingForEic: true, birthYear: 2014 } }],
      }),
    );
    expect(lineCents(qualifying, "29")).toBeGreaterThan(0);
    expect(Math.abs(lineCents(qualifying, "30") * 100 - lineCents(qualifying, "29") * 40)).toBeLessThanOrEqual(100);
    runProperty({
      name: "IL CTC requires an EIC-qualifying child under 12",
      runs: 40,
      baseSeed: 0x494c_0004,
      generate: (rng) => ({ wages: rng.int(15_000, 24_000) }),
      check: ({ wages }) => {
        const base: TaxReturnInputDraft = {
          ...build({ primaryTin: "work_ssn", dependents: [] }),
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
        };
        const blocked = calculateReturn({
          ...base,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [
              { age: 18, qualifyingChildUnder17: false, eicDetails: { qualifyingForEic: true } },
              { age: 11, qualifyingChildUnder17: true, eicDetails: { qualifyingForEic: false } },
            ],
          },
        });
        expect(lineCents(blocked, "29")).toBeGreaterThan(0);
        expect(lineCents(blocked, "30")).toBe(0);
        expect(blocked.invariants).toEqual([]);
      },
    });
  });

  it("reads K-1 tax-exempt interest from schk1 rows for the TCB mapper", () => {
    const warnings: string[] = [];
    const data = new Fields(
      {
        schk1: [
          { nonPassiveOBI: "100.00", taxExemptInterest: "250.00" },
          { nonPassiveOBI: "50.00", otherExemptInterestIncome: "75.50" },
        ],
      },
      "remaining_data",
      warnings,
    );
    expect(k1TaxExemptInterest(data)).toBe(sumSafeCents([d(250), 7_550]));
  });
});
