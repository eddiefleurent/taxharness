import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateReceipt } from "../../src/tax/state-receipt.js";
import fixtureData from "../fixtures/holdout/states/ty2026-al-ar-ca-ct-il-in-ky-la.json";

const states = ["AR", "CA", "CT", "IN"] as const;
const fixtures = z
  .array(
    z.object({
      id: z.string(),
      sourceCitation: z.string(),
      taxYear: z.literal(2026),
      frozenAt: z.literal("2027-01-02"),
      input: TaxReturnInputSchema,
      expected: z.record(z.string(), z.number().int().safe()),
    }),
  )
  .length(16)
  .parse(fixtureData);

function wages(wageCents: bigint, fields: Pick<TaxReturnInputDraft, "state"> & Partial<TaxReturnInputDraft>) {
  const result = calculateReturn({
    taxYear: 2026,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Example Services", box1WagesCents: Number(wageCents), box2FedWithheldCents: 0 }],
    ...fields,
  });
  expect(result.invariants).toEqual([]);
  return result.state;
}

const ctStatuses = ["single", "mfj", "mfs", "hoh"] as const;
const ctPublishedRows = [
  [12_000n, [0n, 0n, 0n, 0n]],
  [15_000n, [0n, 0n, 18n, 0n]],
  [18_800n, [23n, 0n, 89n, 0n]],
  [29_950n, [360n, 30n, 746n, 143n]],
  [30_000n, [400n, 36n, 789n, 143n]],
  [39_950n, [1_191n, 208n, 1_394n, 539n]],
  [40_000n, [1_234n, 224n, 1_396n, 579n]],
  [49_450n, [1_779n, 626n, 1_838n, 1_360n]],
  [49_500n, [1_781n, 628n, 1_860n, 1_362n]],
  [59_950n, [2_316n, 1_493n, 2_649n, 2_069n]],
  [60_000n, [2_345n, 1_536n, 2_651n, 2_071n]],
  [61_950n, [2_546n, 1_655n, 2_784n, 2_150n]],
  [62_000n, [2_576n, 1_698n, 2_786n, 2_152n]],
  [64_950n, [2_874n, 1_898n, 2_974n, 2_271n]],
  [65_000n, [2_876n, 1_941n, 2_976n, 2_274n]],
  [78_450n, [3_691n, 2_728n, 3_816n, 3_100n]],
  [78_500n, [3_694n, 2_730n, 3_819n, 3_174n]],
  [100_450n, [5_004n, 3_986n, 5_029n, 4_566n]],
  [100_500n, [5_007n, 4_079n, 5_032n, 4_569n]],
  [101_850n, [5_113n, 4_153n, 5_113n, 4_643n]],
  [101_900n, [5_116n, 4_156n, 5_116n, 4_646n]],
  [101_950n, [5_119n, 4_159n, 5_119n, 4_649n]],
] as const;

const arPublishedTax = [630n, 633n, 637n, 641n, 644n, 648n, 652n, 656n, 659n, 663n, 667n, 670n, 674n] as const;
const arPublishedAdditionalCredit = [60n, 55n, 50n, 45n, 40n, 35n, 30n, 25n, 20n, 15n, 10n, 5n, 0n] as const;

function roundRateCents(base: bigint, numerator: bigint, denominator: bigint): bigint {
  return (base * numerator + denominator / 2n) / denominator;
}

describe("TY2026 official AR, CA, CT and IN holdout returns", () => {
  it("covers each supported state with one return per required filing status and a fourth case", () => {
    for (const state of states) {
      const cases = fixtures.filter((fixture) => fixture.input.state === state);
      expect(cases).toHaveLength(4);
      expect(new Set(cases.map((fixture) => fixture.input.filingStatus))).toEqual(new Set(["single", "mfj", "hoh"]));
    }
  });

  it.each(fixtures)("$id matches frozen publication amounts in integer cents", (fixture) => {
    const result = calculateReturn(fixture.input);
    expect(result.invariants).toEqual([]);
    expect(fixture.input.taxYear).toBe(fixture.taxYear);
    expect(result.state.code).toBe(fixture.input.state);
    expect(fixture.sourceCitation).toMatch(/https:\/\/[^ /]+\.gov\//);
    for (const [path, expected] of Object.entries(fixture.expected)) {
      const [state, field] = path.split(".");
      expect(state).toBe(result.state.code.toLowerCase());
      const actual = Reflect.get(result.state, field!);
      expect(Number.isSafeInteger(actual), path).toBe(true);
      expect(actual, path).toBe(expected);
    }
  });
});

describe("TY2026 state publication boundaries", () => {
  it("uses the CT AGI row inclusive at the upper edge for every status, including personal credits", () => {
    for (const [lower, publishedTaxes] of ctPublishedRows) {
      for (const [column, filingStatus] of ctStatuses.entries()) {
        const expected = Number(publishedTaxes[column]! * 100n);
        expect(wages(lower * 100n + 1n, { state: "CT", filingStatus }).totalTaxCents).toBe(expected);
        expect(wages((lower + 50n) * 100n, { state: "CT", filingStatus, roundingMode: "wholeDollar" }).totalTaxCents).toBe(expected);
      }
    }
    fc.assert(
      fc.property(
        fc.constantFrom(...ctPublishedRows),
        fc.constantFrom(...ctStatuses),
        fc.bigInt({ min: 1n, max: 5_000n }),
        (row, filingStatus, withinRow) => {
          const [lower, publishedTaxes] = row;
          const column = ctStatuses.indexOf(filingStatus);
          const expected = publishedTaxes[column]! * 100n;
          expect(BigInt(wages(lower * 100n + withinRow, { state: "CT", filingStatus }).totalTaxCents)).toBe(expected);
        },
      ),
    );
  });

  it("includes the CT ceiling, then uses the calculation schedule rather than a table midpoint", () => {
    expect(wages(10_200_000n, { state: "CT" }).totalTaxCents).toBe(511_900);
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10_000n }), (aboveCeiling) => {
        const income = 10_200_000n + aboveCeiling;
        const expected = 475_000n + roundRateCents(income - 10_000_000n, 6n, 100n) + 25_000n;
        expect(BigInt(wages(income, { state: "CT" }).totalTaxCents)).toBe(expected);
      }),
    );
  });

  it("rounds substituted CT-source AGI before choosing a whole-dollar table row", () => {
    const tableTax = (sourceCents: bigint, roundingMode: "wholeDollar" | "cents") =>
      wages(sourceCents, {
        state: "CT",
        roundingMode,
        capitalLots: [
          { id: "l", source: "1099-b", broker: "B", description: "Loss", term: "long", proceedsCents: 100_000, costBasisCents: 500_000 },
        ],
        partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: Number(sourceCents) }],
      }).totalTaxCents;
    expect(tableTax(3_000_049n, "wholeDollar")).toBe(36_000);
    expect(tableTax(9_000_049n, "wholeDollar")).toBe(437_400);
    expect(tableTax(9_000_050n, "wholeDollar")).toBe(437_600);
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 99n }), (fractionalCents) => {
        const sourceCents = 3_000_000n + fractionalCents;
        expect(tableTax(sourceCents, "wholeDollar")).toBe(fractionalCents < 50n ? 36_000 : 40_000);
        expect(tableTax(sourceCents, "cents")).toBe(40_000);
      }),
    );
  });

  it("has no CT table tax below the first taxable row and cites the TY2026 table", () => {
    const input = { taxYear: 2026, state: "CT", filingStatus: "single" } as const;
    expect(stateReceipt(wages(0n, input), input).citation).toContain("2026-income-tax-tables.pdf");
    expect(stateReceipt(wages(0n, { ...input, taxYear: 2025 }), { ...input, taxYear: 2025 }).citation).not.toContain(
      "2026-income-tax-tables.pdf",
    );
    fc.assert(
      fc.property(fc.constantFrom(...ctStatuses), fc.bigInt({ min: 0n, max: 1_200_000n }), (filingStatus, income) => {
        expect(wages(income, { state: "CT", filingStatus }).totalTaxCents).toBe(0);
      }),
    );
  });

  it("applies the AR printed tax bands and additional-credit phaseout at their different endpoints", () => {
    const check = (taxableDollars: bigint) => {
      const gross = arPublishedTax[Number((taxableDollars - 27_200n) / 100n)]!;
      const creditBand = taxableDollars <= 27_300n ? 0 : Number((taxableDollars - 27_301n) / 100n) + 1;
      const credit = arPublishedAdditionalCredit[creditBand]!;
      const result = wages((taxableDollars + 2_540n) * 100n, { state: "AR", roundingMode: "wholeDollar" });
      expect(BigInt(result.taxableIncomeCents)).toBe(taxableDollars * 100n);
      expect(BigInt(result.totalTaxCents)).toBe((gross - 29n - credit) * 100n);
    };
    for (const amount of [27_299n, 27_300n, 27_301n, 28_399n, 28_400n, 28_401n]) check(amount);
    fc.assert(fc.property(fc.bigInt({ min: 27_200n, max: 28_499n }), check));
  });

  it("applies the CA renter credit through the inclusive AGI limit and from six months of rent", () => {
    const check = (income: bigint, months: number) => {
      const expected = 132_100n - (income <= 55_830n && months >= 6 ? 6_000n : 0n);
      const result = wages(income * 100n, { state: "CA", roundingMode: "wholeDollar", caRentersCredit: { fullMonthsRented: months } });
      expect(BigInt(result.totalTaxCents)).toBe(expected);
    };
    check(55_830n, 5);
    check(55_830n, 6);
    check(55_831n, 6);
    fc.assert(fc.property(fc.bigInt({ min: 55_751n, max: 55_850n }), fc.integer({ min: 0, max: 12 }), check));
  });

  it("uses the strict IN senior AGI cutoff and separately computes state and county tax", () => {
    const check = (income: bigint, age: number) => {
      const senior = age >= 65 ? (income < 4_000_000n ? 150_000n : 100_000n) : 0n;
      const taxable = income - 100_000n - senior;
      const local = roundRateCents(taxable, 235n, 10_000n);
      const state = roundRateCents(taxable, 295n, 10_000n);
      const result = wages(income, { state: "IN", inCounty: "Howard", primaryAge: age });
      expect(BigInt(result.taxableIncomeCents)).toBe(taxable);
      expect(result.localTaxCents).toBe(Number(local));
      expect(BigInt(result.totalTaxCents)).toBe(state + local);
    };
    for (const amount of [3_999_999n, 4_000_000n, 4_000_001n]) check(amount, 65);
    fc.assert(fc.property(fc.bigInt({ min: 3_990_000n, max: 4_010_000n }), fc.integer({ min: 64, max: 66 }), check));
  });
});
