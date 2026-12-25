import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const PEASE_THRESHOLDS_DOLLARS: Record<TaxYear, Record<FilingStatus | "qss", number>> = {
  2022: { single: 286_600, hoh: 315_300, mfj: 343_950, qss: 343_950, mfs: 171_975 },
  2023: { single: 307_400, hoh: 338_150, mfj: 368_900, qss: 368_900, mfs: 184_450 },
  2024: { single: 323_650, hoh: 356_000, mfj: 388_400, qss: 388_400, mfs: 194_200 },
  2025: { single: 332_700, hoh: 365_950, mfj: 399_200, qss: 399_200, mfs: 199_600 },
  2026: { single: 340_750, hoh: 374_800, mfj: 408_900, qss: 408_900, mfs: 204_450 },
};

interface VaSaltCapRule {
  readonly maxCap: number;
  readonly floorCap: number;
  readonly threshold: number;
  readonly rateNum: number;
  readonly rateDen: number;
}

const VA_SALT_CAP_PARAMS: Record<TaxYear, Record<FilingStatus, VaSaltCapRule>> = {
  2022: {
    single: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    mfj: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    hoh: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    mfs: { maxCap: 5_000, floorCap: 5_000, threshold: 0, rateNum: 0, rateDen: 1 },
  },
  2023: {
    single: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    mfj: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    hoh: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    mfs: { maxCap: 5_000, floorCap: 5_000, threshold: 0, rateNum: 0, rateDen: 1 },
  },
  2024: {
    single: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    mfj: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    hoh: { maxCap: 10_000, floorCap: 10_000, threshold: 0, rateNum: 0, rateDen: 1 },
    mfs: { maxCap: 5_000, floorCap: 5_000, threshold: 0, rateNum: 0, rateDen: 1 },
  },
  2025: {
    single: { maxCap: 40_000, floorCap: 10_000, threshold: 500_000, rateNum: 3, rateDen: 10 },
    mfj: { maxCap: 40_000, floorCap: 10_000, threshold: 500_000, rateNum: 3, rateDen: 10 },
    hoh: { maxCap: 40_000, floorCap: 10_000, threshold: 500_000, rateNum: 3, rateDen: 10 },
    mfs: { maxCap: 20_000, floorCap: 5_000, threshold: 250_000, rateNum: 3, rateDen: 20 },
  },
  2026: {
    single: { maxCap: 40_400, floorCap: 10_000, threshold: 505_000, rateNum: 3, rateDen: 10 },
    mfj: { maxCap: 40_400, floorCap: 10_000, threshold: 505_000, rateNum: 3, rateDen: 10 },
    hoh: { maxCap: 40_400, floorCap: 10_000, threshold: 505_000, rateNum: 3, rateDen: 10 },
    mfs: { maxCap: 20_200, floorCap: 5_000, threshold: 252_500, rateNum: 3, rateDen: 20 },
  },
};

function roundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((numerator * 2 + denominator) / (denominator * 2));
}

function vaSaltCapDollars(taxYear: TaxYear, filingStatus: FilingStatus, magiDollars: number): number {
  const { maxCap, floorCap, threshold, rateNum, rateDen } = VA_SALT_CAP_PARAMS[taxYear][filingStatus];
  if (rateNum === 0) return maxCap;
  const excess = Math.max(0, magiDollars - threshold);
  const reduction = roundHalfUp(excess * rateNum, rateDen);
  return Math.max(floorCap, maxCap - reduction);
}

function vaLine11Cents(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return {
    line11: result.state.lines.find((row) => row.line === "11")?.amountCents ?? -1,
    used: result.federal.deductionUsed,
    invariants: result.invariants,
  };
}

function hohDependents(filingStatus: FilingStatus, qss: boolean): Partial<TaxReturnInputDraft> {
  if (filingStatus === "hoh" || qss) {
    return {
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [{ age: 8, qualifyingChildUnder17: true }] },
    };
  }
  return {};
}

describe("Virginia Schedule A statutory properties (Va. Code 58.1-301(B)(5)-(6), 58.1-322.03(1)(a) & (16))", () => {
  it("leaves real and personal property taxes uncapped and removes state income tax on Line 18 across 2022-2026", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    runProperty({
      name: "VA Schedule A uncapped Lines 5b-5c and Line 18 income tax removal",
      runs: 80,
      baseSeed: 0x5641_6a01,
      generate: (rng) => ({
        taxYear: years[rng.int(0, years.length - 1)]!,
        filingStatus: statuses[rng.int(0, statuses.length - 1)]!,
        stateTax: rng.int(0, 60_000),
        realEstate: rng.int(12_000, 55_000),
        personalProp: rng.int(500, 12_000),
      }),
      check: ({ taxYear, filingStatus, stateTax, realEstate, personalProp }) => {
        const mortgage = 40_000;
        const base = vaLine11Cents({
          taxYear,
          filingStatus,
          state: "VA",
          roundingMode: "wholeDollar",
          ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}),
          ...hohDependents(filingStatus, false),
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(120_000), box2FedWithheldCents: 0 }],
          scheduleA: {
            stateAndLocalTaxesCents: d(stateTax),
            realEstateTaxesCents: d(realEstate),
            personalPropertyTaxesCents: d(personalProp),
            mortgageInterestCents: d(mortgage),
          },
        });
        expect(base.used).toBe("itemized");
        expect(base.line11).toBe(d(mortgage + realEstate + personalProp));
        expect(base.invariants).toEqual([]);
      },
    });
  });

  it("caps only Line 5a general sales tax at the Virginia SALT cap while keeping Lines 5b-5c uncapped across 2022-2026", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    runProperty({
      name: "VA Schedule A Line 5a sales tax cap with uncapped property taxes",
      runs: 80,
      baseSeed: 0x5641_6a02,
      generate: (rng) => {
        const stateTax = rng.int(0, 8_000);
        return {
          taxYear: years[rng.int(0, years.length - 1)]!,
          filingStatus: statuses[rng.int(0, statuses.length - 1)]!,
          stateTax,
          salesTax: stateTax + rng.int(1, 50_000),
          realEstate: rng.int(10_000, 50_000),
          personalProp: rng.int(500, 10_000),
        };
      },
      check: ({ taxYear, filingStatus, stateTax, salesTax, realEstate, personalProp }) => {
        const wages = 120_000;
        const mortgage = 40_000;
        const cap = vaSaltCapDollars(taxYear, filingStatus, wages);
        const res = vaLine11Cents({
          taxYear,
          filingStatus,
          state: "VA",
          roundingMode: "wholeDollar",
          ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}),
          ...hohDependents(filingStatus, false),
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
          scheduleA: {
            stateAndLocalTaxesCents: d(stateTax),
            stateAndLocalGeneralSalesTaxCents: d(salesTax),
            realEstateTaxesCents: d(realEstate),
            personalPropertyTaxesCents: d(personalProp),
            mortgageInterestCents: d(mortgage),
          },
        });
        expect(res.used).toBe("itemized");
        expect(res.line11).toBe(d(mortgage + Math.min(salesTax, cap) + realEstate + personalProp));
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("caps Line 5a at the MAGI-adjusted Virginia SALT cap inside the Limited Itemized Deduction Worksheet across 2022-2026", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    const cases: readonly (readonly [FilingStatus, boolean])[] = [
      ["single", false],
      ["mfj", false],
      ["mfj", true],
      ["hoh", false],
      ["mfs", false],
    ];
    runProperty({
      name: "VA Limited Itemized Deduction Worksheet Line 5a SALT cap and Part B Line 15 oracle",
      runs: 90,
      baseSeed: 0x5641_6a03,
      generate: (rng) => {
        const taxYear = years[rng.int(0, years.length - 1)]!;
        const [filingStatus, qss] = cases[rng.int(0, cases.length - 1)]!;
        const threshold = PEASE_THRESHOLDS_DOLLARS[taxYear][qss ? "qss" : filingStatus];
        const wages = (Math.floor(threshold / 100) + rng.int(200, 4_200)) * 100;
        return {
          taxYear,
          filingStatus,
          qss,
          wages,
          stateTax: rng.int(15_000, 65_000),
          realEstate: rng.int(15_000, 45_000),
          personalProp: rng.int(1_000, 8_000),
          mortgage: rng.int(35_000, 60_000),
          salesMode: rng.int(0, 1) === 1,
        };
      },
      check: ({ taxYear, filingStatus, qss, wages, stateTax, realEstate, personalProp, mortgage, salesMode }) => {
        const cap = vaSaltCapDollars(taxYear, filingStatus, wages);
        const line5a = Math.min(stateTax, cap);
        const threshold = PEASE_THRESHOLDS_DOLLARS[taxYear][qss ? "qss" : filingStatus];
        const subject = line5a + realEstate + personalProp + mortgage;
        const limit80 = roundHalfUp(subject * 4, 5);
        const limit3 = roundHalfUp((wages - threshold) * 3, 100);
        const limitation = Math.min(limit80, limit3);
        const line17 = subject - limitation;
        const ratioMilli = roundHalfUp(limitation * 1_000, subject);
        const line18 = salesMode ? 0 : line5a - roundHalfUp(line5a * ratioMilli, 1_000);
        const expectedLine11 = Math.max(0, line17 - line18);

        const res = vaLine11Cents({
          taxYear,
          filingStatus,
          ...(qss ? { qualifyingSurvivingSpouse: true } : {}),
          ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}),
          ...hohDependents(filingStatus, qss),
          state: "VA",
          roundingMode: "wholeDollar",
          electItemized: true,
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
          scheduleA: {
            stateAndLocalTaxesCents: salesMode ? 0 : d(stateTax),
            ...(salesMode ? { stateAndLocalGeneralSalesTaxCents: d(stateTax) } : {}),
            realEstateTaxesCents: d(realEstate),
            personalPropertyTaxesCents: d(personalProp),
            mortgageInterestCents: d(mortgage),
          },
        });
        expect(res.used).toBe("itemized");
        expect(res.line11).toBe(d(expectedLine11));
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("enforces the 10% FAGI medical expense floor (Va. Code 58.1-301(B)(6)) and exempts medical deductions from Pease across 2022-2026", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    runProperty({
      name: "VA Schedule A 10% medical floor and Pease exemption",
      runs: 70,
      baseSeed: 0x5641_6a04,
      generate: (rng) => ({
        taxYear: years[rng.int(0, years.length - 1)]!,
        wages: rng.int(80, 140) * 1_000,
        midMedicalDelta: rng.int(100, 1_900),
        aboveFloorMedical: rng.int(500, 18_000),
        highWages: rng.int(420, 560) * 1_000,
        extraMedical: rng.int(1_000, 15_000),
      }),
      check: ({ taxYear, wages, midMedicalDelta, aboveFloorMedical, highWages, extraMedical }) => {
        const mortgage = 35_000;
        const floor10 = roundHalfUp(wages, 10);
        const between75And10 = Math.min(floor10, roundHalfUp(wages * 3, 40) + midMedicalDelta);
        const belowVaFloor = vaLine11Cents({
          taxYear,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
          scheduleA: { medicalExpensesCents: d(between75And10), mortgageInterestCents: d(mortgage) },
        });
        expect(belowVaFloor.used).toBe("itemized");
        expect(belowVaFloor.line11).toBe(d(mortgage));
        expect(belowVaFloor.invariants).toEqual([]);

        const aboveVaFloor = vaLine11Cents({
          taxYear,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
          scheduleA: { medicalExpensesCents: d(floor10 + aboveFloorMedical), mortgageInterestCents: d(mortgage) },
        });
        expect(aboveVaFloor.used).toBe("itemized");
        expect(aboveVaFloor.line11).toBe(d(mortgage + aboveFloorMedical));
        expect(aboveVaFloor.invariants).toEqual([]);

        const highFloor10 = roundHalfUp(highWages, 10);
        const withoutMedical = vaLine11Cents({
          taxYear,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          electItemized: true,
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(highWages), box2FedWithheldCents: 0 }],
          scheduleA: { mortgageInterestCents: d(45_000) },
        });
        const withMedical = vaLine11Cents({
          taxYear,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          electItemized: true,
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(highWages), box2FedWithheldCents: 0 }],
          scheduleA: { medicalExpensesCents: d(highFloor10 + extraMedical), mortgageInterestCents: d(45_000) },
        });
        expect(withMedical.line11 - withoutMedical.line11).toBe(d(extraMedical));
        expect(withMedical.invariants).toEqual([]);
      },
    });
  });
});
