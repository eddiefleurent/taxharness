import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function oracleHalfUpCents(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

function oracleBracketTax(taxableCents: number, taxYear: 2025 | 2026): number {
  const rateNum = taxYear === 2025 ? 44n : 40n;
  const overThreshold = Math.max(0, taxableCents - 1_000_000);
  return oracleHalfUpCents(BigInt(overThreshold) * rateNum, 1000n);
}

function oracleMs80205MfjTax(
  taxYear: 2025 | 2026,
  worldwideCents: number,
  msSourceCents: number,
  primaryMsEarnedCents: number,
  spouseMsEarnedCents: number,
): { taxableCents: number; taxCents: number } {
  const proratedDedEx =
    worldwideCents > 0
      ? msSourceCents >= worldwideCents
        ? 1_660_000
        : oracleHalfUpCents(1_660_000n * BigInt(msSourceCents), BigInt(worldwideCents))
      : 0;
  const taxableCents = Math.max(0, msSourceCents - proratedDedEx);
  const secondShare = Math.min(primaryMsEarnedCents, spouseMsEarnedCents, Math.floor(taxableCents / 2));
  const taxCents = oracleBracketTax(taxableCents - secondShare, taxYear) + oracleBracketTax(secondShare, taxYear);
  return { taxableCents, taxCents };
}

function requireMsReturn(result: ReturnType<typeof calculateReturn>) {
  const ms = result.stateReturns?.find((row) => row.code === "MS");
  if (!ms) throw new Error("Expected MS state return");
  return ms;
}

describe("Mississippi Form 80-205 spouse bracket attribution", () => {
  it("taxes single-MS-earner border commuters using one $10,000 bracket with zero warnings in TY2025 and TY2026", () => {
    const expectedByYear: readonly (readonly [2025 | 2026, number])[] = [
      [2025, 183_480],
      [2026, 166_800],
    ];
    for (const [taxYear, expectedTaxCents] of expectedByYear) {
      const result = calculateReturn({
        state: "TN",
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          {
            id: "w-p",
            owner: "primary",
            employer: "MS Employer",
            state: "MS",
            box1WagesCents: 6_000_000,
            box16StateWagesCents: 6_000_000,
            box2FedWithheldCents: 0,
          },
          {
            id: "w-s",
            owner: "spouse",
            employer: "TN Employer",
            state: "TN",
            box1WagesCents: 6_000_000,
            box16StateWagesCents: 6_000_000,
            box2FedWithheldCents: 0,
          },
        ],
        partYearStates: [
          { state: "TN", residency: "full_year" },
          { state: "MS", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
        ],
      });
      const ms = requireMsReturn(result);
      expect(ms.taxableIncomeCents).toBe(5_170_000);
      expect(ms.totalTaxCents).toBe(expectedTaxCents);
      expect(ms.warnings).toEqual([]);
      expect(result.invariants).toEqual([]);
    }
  });

  it("property: splits Form 80-205 married nonresident and part-year brackets by MS-source earned income", () => {
    runProperty({
      name: "MS Form 80-205 single-MS-earner and dual-MS-earner married couples",
      runs: 40,
      baseSeed: 0x4d53_8020,
      generate: (rng) => {
        const years: readonly (2025 | 2026)[] = [2025, 2026];
        const residencies: readonly ("nonresident" | "part_year")[] = ["nonresident", "part_year"];
        return {
          taxYear: years[rng.int(0, 1)] ?? 2025,
          residency: residencies[rng.int(0, 1)] ?? "nonresident",
          primaryMsDollars: rng.int(25_000, 90_000),
          spouseTnDollars: rng.int(25_000, 90_000),
          spouseMsDollars: rng.int(15_000, 60_000),
        };
      },
      check: ({ taxYear, residency, primaryMsDollars, spouseTnDollars, spouseMsDollars }) => {
        const primaryMsCents = primaryMsDollars * 100;
        const spouseTnCents = spouseTnDollars * 100;
        const spouseMsCents = spouseMsDollars * 100;
        const otherResidency = residency === "part_year" ? "part_year" : "full_year";

        const singleMsEarner = calculateReturn({
          state: "TN",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            {
              id: "w-p-ms",
              owner: "primary",
              employer: "MS Co",
              state: "MS",
              box1WagesCents: primaryMsCents,
              box16StateWagesCents: primaryMsCents,
              box2FedWithheldCents: 0,
            },
            {
              id: "w-s-tn",
              owner: "spouse",
              employer: "TN Co",
              state: "TN",
              box1WagesCents: spouseTnCents,
              box16StateWagesCents: spouseTnCents,
              box2FedWithheldCents: 0,
            },
          ],
          partYearStates: [
            { state: "TN", residency: otherResidency, stateSourceIncomeCents: spouseTnCents },
            { state: "MS", residency, stateSourceIncomeCents: primaryMsCents },
          ],
        });
        const singleMs = requireMsReturn(singleMsEarner);
        const expectedSingle = oracleMs80205MfjTax(taxYear, primaryMsCents + spouseTnCents, primaryMsCents, primaryMsCents, 0);
        expect(singleMs.taxableIncomeCents).toBe(expectedSingle.taxableCents);
        expect(singleMs.totalTaxCents).toBe(expectedSingle.taxCents);
        expect(singleMs.warnings).toEqual([]);
        expect(singleMsEarner.invariants).toEqual([]);

        const dualMsTotalCents = primaryMsCents + spouseMsCents;
        const dualWorldCents = dualMsTotalCents + spouseTnCents;
        const dualMsEarner = calculateReturn({
          state: "TN",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            {
              id: "w-p-ms",
              owner: "primary",
              employer: "MS Co",
              state: "MS",
              box1WagesCents: primaryMsCents,
              box16StateWagesCents: primaryMsCents,
              box2FedWithheldCents: 0,
            },
            {
              id: "w-s-ms",
              owner: "spouse",
              employer: "MS Branch",
              state: "MS",
              box1WagesCents: spouseMsCents,
              box16StateWagesCents: spouseMsCents,
              box2FedWithheldCents: 0,
            },
            {
              id: "w-s-tn",
              owner: "spouse",
              employer: "TN Co",
              state: "TN",
              box1WagesCents: spouseTnCents,
              box16StateWagesCents: spouseTnCents,
              box2FedWithheldCents: 0,
            },
          ],
          partYearStates: [
            { state: "TN", residency: otherResidency, stateSourceIncomeCents: spouseTnCents },
            { state: "MS", residency, stateSourceIncomeCents: dualMsTotalCents },
          ],
        });
        const dualMs = requireMsReturn(dualMsEarner);
        const expectedDual = oracleMs80205MfjTax(taxYear, dualWorldCents, dualMsTotalCents, primaryMsCents, spouseMsCents);
        expect(dualMs.taxableIncomeCents).toBe(expectedDual.taxableCents);
        expect(dualMs.totalTaxCents).toBe(expectedDual.taxCents);
        expect(dualMs.warnings).toEqual([]);
        expect(dualMsEarner.invariants).toEqual([]);
      },
    });
  });

  it("caps duplicated additionalStates MS wages at box1WagesCents", () => {
    const result = calculateReturn({
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p",
          owner: "primary",
          employer: "MS Co",
          state: "MS",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s",
          owner: "spouse",
          employer: "Multi-State Co",
          state: "TN",
          box1WagesCents: 500_000,
          box16StateWagesCents: 500_000,
          box2FedWithheldCents: 0,
          additionalStates: [
            { state: "MS", incomeCents: 500_000, withheldCents: 0 },
            { state: "MS", incomeCents: 500_000, withheldCents: 0 },
          ],
        },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 6_500_000 },
      ],
    });
    const ms = requireMsReturn(result);
    const expected = oracleMs80205MfjTax(2025, 6_500_000, 6_500_000, 6_000_000, 500_000);
    expect(ms.taxableIncomeCents).toBe(expected.taxableCents);
    expect(ms.totalTaxCents).toBe(expected.taxCents);
    expect(ms.warnings).toEqual([]);
    expect(result.invariants).toEqual([]);
  });

  it("emits advisory MS_SPOUSE_INCOME_ALLOCATION_REVIEW for unlabeled W-2s, SE profit, and non-wage MS-source income without duplicates", () => {
    const unlabeled = calculateReturn({
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        { id: "w-p", owner: "primary", employer: "Co A", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 },
        { id: "w-s", owner: "spouse", employer: "Co B", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
      ],
    });
    const unlabeledMs = requireMsReturn(unlabeled);
    const unlabeledExpected = oracleMs80205MfjTax(2025, 12_000_000, 6_000_000, 3_000_000, 3_000_000);
    expect(unlabeledMs.totalTaxCents).toBe(unlabeledExpected.taxCents);
    expect(unlabeledMs.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
    expect(unlabeled.invariants).toEqual([]);

    const nonWageMs = calculateReturn({
      state: "TN",
      taxYear: 2026,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p",
          owner: "primary",
          employer: "TN Co A",
          state: "TN",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s",
          owner: "spouse",
          employer: "TN Co B",
          state: "TN",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "lot-ms",
          source: "1099-b",
          broker: "Broker",
          description: "MS Land",
          term: "long",
          proceedsCents: 8_000_000,
          costBasisCents: 4_000_000,
        },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
      ],
    });
    const nonWageReturn = requireMsReturn(nonWageMs);
    const nonWageExpected = oracleMs80205MfjTax(2026, 16_000_000, 4_000_000, 0, 0);
    expect(nonWageReturn.taxableIncomeCents).toBe(nonWageExpected.taxableCents);
    expect(nonWageReturn.totalTaxCents).toBe(nonWageExpected.taxCents);
    expect(nonWageReturn.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
    expect(nonWageMs.invariants).toEqual([]);

    const withSe = calculateReturn({
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      scheduleCNetProfitCents: 6_000_000,
      scheduleCOwner: "primary",
      w2s: [
        {
          id: "w-s",
          owner: "spouse",
          employer: "TN Co",
          state: "TN",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
      ],
    });
    const seMs = requireMsReturn(withSe);
    expect(seMs.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
    expect(withSe.invariants).toEqual([]);
  });

  it("property: prorates unlabeled W-2s per slip so a spouse keeps the zero-rate bracket", () => {
    const labeledW2 = (owner: "primary" | "spouse", wagesCents: number) => ({
      id: "w-labeled",
      owner,
      employer: "MS Co",
      state: "MS",
      box1WagesCents: wagesCents,
      box16StateWagesCents: wagesCents,
      box2FedWithheldCents: 0,
    });
    const unlabeledW2 = (owner: "primary" | "spouse", wagesCents: number) => ({
      id: "w-unlabeled",
      owner,
      employer: "Unlabeled Co",
      box1WagesCents: wagesCents,
      box2FedWithheldCents: 0,
    });
    const runCase = (taxYear: 2025 | 2026, labeledOwner: "primary" | "spouse", labeledCents: number, unlabeledCents: number) => {
      const otherOwner = labeledOwner === "primary" ? "spouse" : "primary";
      const totalCents = labeledCents + unlabeledCents;
      const result = calculateReturn({
        state: "TN",
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [labeledW2(labeledOwner, labeledCents), unlabeledW2(otherOwner, unlabeledCents)],
        partYearStates: [
          { state: "TN", residency: "full_year" },
          { state: "MS", residency: "nonresident", stateSourceIncomeCents: totalCents },
        ],
      });
      return {
        result,
        ms: requireMsReturn(result),
        expected: oracleMs80205MfjTax(taxYear, totalCents, totalCents, labeledCents, unlabeledCents),
      };
    };
    const exact = runCase(2025, "primary", 6_000_000, 6_000_000);
    expect(exact.ms.taxableIncomeCents).toBe(10_340_000);
    expect(exact.ms.totalTaxCents).toBe(366_960);
    expect(exact.ms.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
    expect(exact.result.invariants).toEqual([]);
    runProperty({
      name: "MS Form 80-205 mixed labeled and unlabeled W-2s",
      runs: 30,
      baseSeed: 0x4d53_8021,
      generate: (rng) => ({
        taxYear: ([2025, 2026] as const)[rng.int(0, 1)] ?? 2025,
        labeledOwner: (["primary", "spouse"] as const)[rng.int(0, 1)] ?? "primary",
        labeledDollars: rng.int(25_000, 90_000),
        unlabeledDollars: rng.int(25_000, 90_000),
      }),
      check: ({ taxYear, labeledOwner, labeledDollars, unlabeledDollars }) => {
        const { result, ms, expected } = runCase(taxYear, labeledOwner, labeledDollars * 100, unlabeledDollars * 100);
        expect(ms.taxableIncomeCents).toBe(expected.taxableCents);
        expect(ms.totalTaxCents).toBe(expected.taxCents);
        expect(ms.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: prorates withholding-only additionalStates MS rows instead of dropping spouse wages", () => {
    const runWithRows = (
      taxYear: 2025 | 2026,
      primaryCents: number,
      spouseCents: number,
      sourceCents: number,
      additionalStates: { state: string; withheldCents: number; incomeCents?: number }[],
    ) =>
      calculateReturn({
        state: "TN",
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          {
            id: "w-p",
            owner: "primary",
            employer: "MS Co",
            state: "MS",
            box1WagesCents: primaryCents,
            box16StateWagesCents: primaryCents,
            box2FedWithheldCents: 0,
          },
          {
            id: "w-s",
            owner: "spouse",
            employer: "TN Co",
            state: "TN",
            box1WagesCents: spouseCents,
            box16StateWagesCents: spouseCents,
            box2FedWithheldCents: 0,
            additionalStates,
          },
        ],
        partYearStates: [
          { state: "TN", residency: "full_year" },
          { state: "MS", residency: "nonresident", stateSourceIncomeCents: sourceCents },
        ],
      });
    runProperty({
      name: "MS Form 80-205 withholding-only MS additionalStates row",
      runs: 30,
      baseSeed: 0x4d53_8022,
      generate: (rng) => ({
        taxYear: ([2025, 2026] as const)[rng.int(0, 1)] ?? 2025,
        primaryDollars: rng.int(25_000, 90_000),
        spouseDollars: rng.int(15_000, 60_000),
        withheldDollars: rng.int(100, 2_000),
        partialExplicitDollars: rng.int(0, 10_000),
      }),
      check: ({ taxYear, primaryDollars, spouseDollars, withheldDollars, partialExplicitDollars }) => {
        const [primaryCents, spouseCents, withheldCents] = [primaryDollars * 100, spouseDollars * 100, withheldDollars * 100];
        const totalCents = primaryCents + spouseCents;
        const expected = oracleMs80205MfjTax(taxYear, totalCents, totalCents, primaryCents, spouseCents);
        const result = runWithRows(taxYear, primaryCents, spouseCents, totalCents, [{ state: "MS", withheldCents }]);
        const ms = requireMsReturn(result);
        expect(ms.taxableIncomeCents).toBe(expected.taxableCents);
        expect(ms.totalTaxCents).toBe(expected.taxCents);
        expect(ms.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
        expect(result.invariants).toEqual([]);
        const partialResult = runWithRows(taxYear, primaryCents, spouseCents, totalCents, [
          { state: "MS", incomeCents: partialExplicitDollars * 100, withheldCents: 0 },
          { state: "MS", withheldCents },
        ]);
        const partialMs = requireMsReturn(partialResult);
        expect(partialMs.totalTaxCents).toBe(expected.taxCents);
        expect(partialMs.warnings.filter((w) => w.code === "MS_SPOUSE_INCOME_ALLOCATION_REVIEW")).toHaveLength(1);
        expect(partialResult.invariants).toEqual([]);
      },
    });
    const explicitZero = runWithRows(2025, 6_000_000, 2_000_000, 6_000_000, [{ state: "MS", incomeCents: 0, withheldCents: 10_000 }]);
    const explicitZeroMs = requireMsReturn(explicitZero);
    expect(explicitZeroMs.totalTaxCents).toBe(oracleMs80205MfjTax(2025, 8_000_000, 6_000_000, 6_000_000, 0).taxCents);
    expect(explicitZeroMs.warnings).toEqual([]);
    expect(explicitZero.invariants).toEqual([]);
  });

  it("property: omits spouse allocation warning for sole-earner joint part-year returns with apportionmentRatio", () => {
    runProperty({
      name: "MS Form 80-205 sole-earner joint part-year ratio",
      runs: 30,
      baseSeed: 0x4d53_8023,
      generate: (rng) => ({
        taxYear: ([2025, 2026] as const)[rng.int(0, 1)] ?? 2025,
        owner: (["primary", "spouse"] as const)[rng.int(0, 1)] ?? "primary",
        wagesDollars: rng.int(25_000, 120_000),
        ratio: ([0.25, 0.5, 0.75] as const)[rng.int(0, 2)] ?? 0.5,
      }),
      check: ({ taxYear, owner, wagesDollars, ratio }) => {
        const wagesCents = wagesDollars * 100;
        const msSourceCents = oracleHalfUpCents(BigInt(wagesCents) * BigInt(Math.round(ratio * 100)), 100n);
        const result = calculateReturn({
          state: "TN",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            {
              id: "w-sole",
              owner,
              employer: "MS Co",
              state: "MS",
              box1WagesCents: wagesCents,
              box16StateWagesCents: wagesCents,
              box2FedWithheldCents: 0,
            },
          ],
          partYearStates: [
            { state: "TN", residency: "part_year", apportionmentRatio: 1 - ratio },
            { state: "MS", residency: "part_year", apportionmentRatio: ratio },
          ],
        });
        const ms = requireMsReturn(result);
        const expected = oracleMs80205MfjTax(
          taxYear,
          wagesCents,
          msSourceCents,
          owner === "primary" ? wagesCents : 0,
          owner === "spouse" ? wagesCents : 0,
        );
        expect(ms.taxableIncomeCents).toBe(expected.taxableCents);
        expect(ms.totalTaxCents).toBe(expected.taxCents);
        expect(ms.warnings).toEqual([]);
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
