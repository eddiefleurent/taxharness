import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function vaLine11Cents(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return {
    line11: result.state.lines.find((row) => row.line === "11")?.amountCents ?? -1,
    used: result.federal.deductionUsed,
    invariants: result.invariants,
  };
}

function statutorySaltCapDollars(taxYear: TaxYear, filingStatus: FilingStatus): number {
  if (taxYear <= 2024) return filingStatus === "mfs" ? 5_000 : 10_000;
  if (taxYear === 2025) return filingStatus === "mfs" ? 20_000 : 40_000;
  return filingStatus === "mfs" ? 20_200 : 40_400;
}

describe("Virginia Schedule A combined SALT cap and 7.5% medical floor properties", () => {
  it("keeps net Virginia SALT equal to min(property taxes, cap) under income-tax election across 2022-2026", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs"];
    runProperty({
      name: "VA Schedule A property-taxes-first SALT cap invariant",
      runs: 60,
      baseSeed: 0x5641_5a17,
      generate: (rng) => ({
        taxYear: years[rng.int(0, years.length - 1)]!,
        filingStatus: statuses[rng.int(0, statuses.length - 1)]!,
        stateTax: rng.int(0, 25_000),
        realEstate: rng.int(0, 45_000),
        personalProp: rng.int(0, 10_000),
      }),
      check: ({ taxYear, filingStatus, stateTax, realEstate, personalProp }) => {
        const cap = statutorySaltCapDollars(taxYear, filingStatus);
        const mortgage = 35_000;
        const { line11, used, invariants } = vaLine11Cents({
          taxYear,
          filingStatus,
          state: "VA",
          roundingMode: "wholeDollar",
          ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}),
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(120_000), box2FedWithheldCents: 0 }],
          scheduleA: {
            stateAndLocalTaxesCents: d(stateTax),
            realEstateTaxesCents: d(realEstate),
            personalPropertyTaxesCents: d(personalProp),
            mortgageInterestCents: d(mortgage),
          },
        });
        expect(used).toBe("itemized");
        expect(line11).toBe(d(mortgage + Math.min(realEstate + personalProp, cap)));
        expect(invariants).toEqual([]);
      },
    });
  });

  it("caps combined elected sales and property taxes at the federal SALT cap with zero Line 18 subtraction", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    const statuses: readonly FilingStatus[] = ["single", "mfs"];
    runProperty({
      name: "VA Schedule A elected sales tax combined SALT cap",
      runs: 50,
      baseSeed: 0x5641_5a18,
      generate: (rng) => {
        const stateTax = rng.int(0, 8_000);
        return {
          taxYear: years[rng.int(0, years.length - 1)]!,
          filingStatus: statuses[rng.int(0, statuses.length - 1)]!,
          stateTax,
          salesTax: stateTax + rng.int(1, 20_000),
          realEstate: rng.int(0, 45_000),
          personalProp: rng.int(0, 8_000),
        };
      },
      check: ({ taxYear, filingStatus, stateTax, salesTax, realEstate, personalProp }) => {
        const cap = statutorySaltCapDollars(taxYear, filingStatus);
        const mortgage = 35_000;
        const { line11, used, invariants } = vaLine11Cents({
          taxYear,
          filingStatus,
          state: "VA",
          roundingMode: "wholeDollar",
          ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}),
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(120_000), box2FedWithheldCents: 0 }],
          scheduleA: {
            stateAndLocalTaxesCents: d(stateTax),
            stateAndLocalGeneralSalesTaxCents: d(salesTax),
            realEstateTaxesCents: d(realEstate),
            personalPropertyTaxesCents: d(personalProp),
            mortgageInterestCents: d(mortgage),
          },
        });
        expect(used).toBe("itemized");
        expect(line11).toBe(d(mortgage + Math.min(salesTax + realEstate + personalProp, cap)));
        expect(invariants).toEqual([]);
      },
    });
  });

  it("applies the 7.5% federal AGI medical floor and keeps deductible medical expenses exempt from Pease limitation", () => {
    runProperty({
      name: "VA Schedule A 7.5% medical floor and Pease exemption",
      runs: 50,
      baseSeed: 0x5641_5a19,
      generate: (rng) => ({
        wages: rng.int(80, 120) * 1_000,
        medical: rng.int(5_000, 25_000),
        highWages: rng.int(360, 460) * 1_000,
        extraMedical: rng.int(1_000, 15_000),
      }),
      check: ({ wages, medical, highWages, extraMedical }) => {
        const mortgage = 25_000;
        const floor = Math.floor((wages * 3 + 20) / 40);
        const expectedMedical = Math.max(0, medical - floor);
        const base = vaLine11Cents({
          taxYear: 2024,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
          scheduleA: { medicalExpensesCents: d(medical), mortgageInterestCents: d(mortgage) },
        });
        expect(base.used).toBe("itemized");
        expect(base.line11).toBe(d(mortgage + expectedMedical));
        expect(base.invariants).toEqual([]);

        const highFloor = Math.floor((highWages * 3 + 20) / 40);
        const withoutMedical = vaLine11Cents({
          taxYear: 2024,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(highWages), box2FedWithheldCents: 0 }],
          scheduleA: { mortgageInterestCents: d(40_000) },
        });
        const withMedical = vaLine11Cents({
          taxYear: 2024,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(highWages), box2FedWithheldCents: 0 }],
          scheduleA: { medicalExpensesCents: d(highFloor + extraMedical), mortgageInterestCents: d(40_000) },
        });
        expect(withMedical.line11 - withoutMedical.line11).toBe(d(extraMedical));
        expect(withMedical.invariants).toEqual([]);
      },
    });
  });
});
