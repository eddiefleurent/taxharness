import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj", "mfs"];

const OK_STATUTORY_STANDARD_DEDUCTION_CENTS: Record<FilingStatus, number> = {
  single: d(6_350),
  hoh: d(9_350),
  mfj: d(12_700),
  mfs: d(6_350),
};

const FEDERAL_STANDARD_DEDUCTION_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(12_950), hoh: d(19_400), mfj: d(25_900), mfs: d(12_950) },
  2023: { single: d(13_850), hoh: d(20_800), mfj: d(27_700), mfs: d(13_850) },
  2024: { single: d(14_600), hoh: d(21_900), mfj: d(29_200), mfs: d(14_600) },
  2025: { single: d(15_750), hoh: d(23_625), mfj: d(31_500), mfs: d(15_750) },
  2026: { single: d(16_100), hoh: d(24_150), mfj: d(32_200), mfs: d(16_100) },
};

const OK_BRACKETS_ORACLE: Record<TaxYear, { single: readonly [number, number][]; joint: readonly [number, number][] }> = {
  2022: {
    single: [
      [d(1_000), 25],
      [d(2_500), 75],
      [d(3_750), 175],
      [d(4_900), 275],
      [d(7_200), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
    joint: [
      [d(2_000), 25],
      [d(5_000), 75],
      [d(7_500), 175],
      [d(9_800), 275],
      [d(12_200), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
  },
  2023: {
    single: [
      [d(1_000), 25],
      [d(2_500), 75],
      [d(3_750), 175],
      [d(4_900), 275],
      [d(7_200), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
    joint: [
      [d(2_000), 25],
      [d(5_000), 75],
      [d(7_500), 175],
      [d(9_800), 275],
      [d(12_200), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
  },
  2024: {
    single: [
      [d(1_000), 25],
      [d(2_500), 75],
      [d(3_750), 175],
      [d(4_900), 275],
      [d(7_200), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
    joint: [
      [d(2_000), 25],
      [d(5_000), 75],
      [d(7_500), 175],
      [d(9_800), 275],
      [d(14_400), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
  },
  2025: {
    single: [
      [d(1_000), 25],
      [d(2_500), 75],
      [d(3_750), 175],
      [d(4_900), 275],
      [d(7_200), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
    joint: [
      [d(2_000), 25],
      [d(5_000), 75],
      [d(7_500), 175],
      [d(9_800), 275],
      [d(14_400), 375],
      [Number.POSITIVE_INFINITY, 475],
    ],
  },
  2026: {
    single: [
      [d(3_750), 0],
      [d(4_900), 250],
      [d(7_200), 350],
      [Number.POSITIVE_INFINITY, 450],
    ],
    joint: [
      [d(7_500), 0],
      [d(9_800), 250],
      [d(14_400), 350],
      [Number.POSITIVE_INFINITY, 450],
    ],
  },
};

function okStatutoryTaxCents(taxYear: TaxYear, filingStatus: FilingStatus, taxableIncomeCents: number): number {
  const table = filingStatus === "mfj" || filingStatus === "hoh" ? OK_BRACKETS_ORACLE[taxYear].joint : OK_BRACKETS_ORACLE[taxYear].single;
  let remaining = Math.max(0, taxableIncomeCents);
  let prev = 0;
  let tax = 0;
  for (const [upper, bps] of table) {
    if (remaining <= 0) break;
    const width = upper === Number.POSITIVE_INFINITY ? remaining : Math.min(remaining, upper - prev);
    tax += Math.round((width * bps) / 10_000);
    remaining -= width;
    prev = upper;
  }
  return tax;
}

function okDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    state: "OK",
    taxYear,
    filingStatus,
    roundingMode: "cents",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state: "OK",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    ...(filingStatus === "hoh"
      ? {
          federalDependentCredits: {
            dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
        }
      : { federalDependentCredits: { dependents: [] } }),
    ...overrides,
  };
}

function okExemptionCents(filingStatus: FilingStatus): number {
  return filingStatus === "mfj" || filingStatus === "hoh" ? d(2_000) : d(1_000);
}

function line3(result: ReturnType<typeof calculateReturn>) {
  const row = result.state.lines.find((line) => line.line === "3");
  if (!row) throw new Error("Missing Oklahoma Line 3");
  return row;
}

describe("Oklahoma Form 511 Line 10 statutory standard vs itemized deduction selection", () => {
  it("falls back to Oklahoma standard deduction for SALT-heavy federal itemizers across 2022-2026 and all statuses", () => {
    runProperty({
      name: "ok-salt-heavy-fallback-to-standard",
      runs: 80,
      baseSeed: 51101,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const okStd = OK_STATUTORY_STANDARD_DEDUCTION_CENTS[filingStatus];
        const mortgageDollars = rng.int(0, Math.floor(okStd / 100) - 500);
        const wagesDollars = rng.int(120_000, 220_000);
        return { taxYear, filingStatus, mortgageCents: d(mortgageDollars), wagesCents: d(wagesDollars) };
      },
      check: ({ taxYear, filingStatus, mortgageCents, wagesCents }) => {
        const okStd = OK_STATUTORY_STANDARD_DEDUCTION_CENTS[filingStatus];
        const result = calculateReturn(
          okDraft(taxYear, filingStatus, wagesCents, {
            electItemized: true,
            scheduleA: { stateAndLocalTaxesCents: d(45_000), mortgageInterestCents: mortgageCents },
          }),
        );
        expect(result.federal.deductionUsed).toBe("itemized");
        expect(line3(result).label).toBe("Oklahoma standard deduction");
        expect(line3(result).amountCents).toBe(okStd);
        const expectedTaxable = Math.max(0, wagesCents - okStd - okExemptionCents(filingStatus));
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(okStatutoryTaxCents(taxYear, filingStatus, expectedTaxable));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("keeps Oklahoma itemized deductions when Schedule 511-D exceeds the Oklahoma standard deduction", () => {
    runProperty({
      name: "ok-larger-itemized-used",
      runs: 80,
      baseSeed: 51102,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const okStd = OK_STATUTORY_STANDARD_DEDUCTION_CENTS[filingStatus];
        const mortgageDollars = rng.int(Math.floor(okStd / 100) + 1_000, 25_000);
        const charityDollars = rng.int(10_000, 25_000);
        const wagesDollars = rng.int(140_000, 250_000);
        return { taxYear, filingStatus, mortgageCents: d(mortgageDollars), charityCents: d(charityDollars), wagesCents: d(wagesDollars) };
      },
      check: ({ taxYear, filingStatus, mortgageCents, charityCents, wagesCents }) => {
        const result = calculateReturn(
          okDraft(taxYear, filingStatus, wagesCents, {
            scheduleA: { stateAndLocalTaxesCents: d(15_000), mortgageInterestCents: mortgageCents, charitableCashCents: charityCents },
          }),
        );
        const charitableFloor = taxYear >= 2026 ? Math.round((wagesCents * 5) / 1_000) : 0;
        const deductibleCharity = Math.max(0, charityCents - charitableFloor);
        const expectedOkItemized = Math.min(d(17_000), mortgageCents) + deductibleCharity;
        expect(result.federal.deductionUsed).toBe("itemized");
        expect(line3(result).label).toBe("Oklahoma itemized deductions");
        expect(line3(result).amountCents).toBe(expectedOkItemized);
        const expectedTaxable = Math.max(0, wagesCents - expectedOkItemized - okExemptionCents(filingStatus));
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(okStatutoryTaxCents(taxYear, filingStatus, expectedTaxable));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("selects Oklahoma standard deduction at the exact tie boundary without changing taxable income or tax", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const okStd = OK_STATUTORY_STANDARD_DEDUCTION_CENTS[filingStatus];
        const wagesCents = d(150_000);
        const result = calculateReturn(
          okDraft(taxYear, filingStatus, wagesCents, {
            electItemized: true,
            scheduleA: { stateAndLocalTaxesCents: d(40_000), mortgageInterestCents: okStd },
          }),
        );
        expect(result.federal.deductionUsed).toBe("itemized");
        expect(line3(result).label).toBe("Oklahoma standard deduction");
        expect(line3(result).amountCents).toBe(okStd);
        const expectedTaxable = Math.max(0, wagesCents - okStd - okExemptionCents(filingStatus));
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(okStatutoryTaxCents(taxYear, filingStatus, expectedTaxable));
        expect(result.invariants).toEqual([]);
      }
    }
  });

  it("keeps federal standard-deduction filers on the Oklahoma standard deduction even when Schedule A exceeds OK standard", () => {
    runProperty({
      name: "ok-federal-standard-bound-to-ok-standard",
      runs: 60,
      baseSeed: 51103,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const okStd = OK_STATUTORY_STANDARD_DEDUCTION_CENTS[filingStatus];
        const fedStd = FEDERAL_STANDARD_DEDUCTION_CENTS[taxYear][filingStatus];
        const mortgageDollars = rng.int(Math.floor(okStd / 100) + 500, Math.floor(fedStd / 100) - 500);
        const wagesDollars = rng.int(120_000, 200_000);
        return { taxYear, filingStatus, mortgageCents: d(mortgageDollars), wagesCents: d(wagesDollars) };
      },
      check: ({ taxYear, filingStatus, mortgageCents, wagesCents }) => {
        const okStd = OK_STATUTORY_STANDARD_DEDUCTION_CENTS[filingStatus];
        const result = calculateReturn(okDraft(taxYear, filingStatus, wagesCents, { scheduleA: { mortgageInterestCents: mortgageCents } }));
        expect(result.federal.deductionUsed).toBe("standard");
        expect(line3(result).label).toBe("Oklahoma standard deduction");
        expect(line3(result).amountCents).toBe(okStd);
        const expectedTaxable = Math.max(0, wagesCents - okStd - okExemptionCents(filingStatus));
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(okStatutoryTaxCents(taxYear, filingStatus, expectedTaxable));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("keeps MFS returns with spouseItemizes bound to Oklahoma itemized deductions even when below $6,350 or zero", () => {
    runProperty({
      name: "ok-mfs-mandatory-itemized",
      runs: 50,
      baseSeed: 51104,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const mortgageDollars = rng.pick([0, rng.int(1, 6_349)]);
        const wagesDollars = rng.int(120_000, 200_000);
        return { taxYear, mortgageCents: d(mortgageDollars), wagesCents: d(wagesDollars) };
      },
      check: ({ taxYear, mortgageCents, wagesCents }) => {
        const result = calculateReturn(
          okDraft(taxYear, "mfs", wagesCents, {
            spouseItemizes: true,
            scheduleA: { stateAndLocalTaxesCents: d(20_000), mortgageInterestCents: mortgageCents },
          }),
        );
        expect(result.federal.deductionUsed).toBe("itemized");
        expect(line3(result).label).toBe("Oklahoma itemized deductions");
        expect(line3(result).amountCents).toBe(mortgageCents);
        const expectedTaxable = Math.max(0, wagesCents - mortgageCents - d(1_000));
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(okStatutoryTaxCents(taxYear, "mfs", expectedTaxable));
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
