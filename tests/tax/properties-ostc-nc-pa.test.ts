import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const WHOLE_DOLLAR = "wholeDollar" as const;

function oraclePaFlatTax(incomeCents: number, mode: "cents" | "wholeDollar"): number {
  if (incomeCents <= 0) return 0;
  const num = BigInt(incomeCents) * 307n;
  const den = 10_000n;
  if (mode === "wholeDollar") return Number(((num + (den * 100n) / 2n) / (den * 100n)) * 100n);
  return Number((num + den / 2n) / den);
}

function ncWithSc(opts: {
  wagesCents: number;
  scWagesCents: number;
  treasuryCents: number;
  scTaxCents: number;
  doubleTaxedCents?: number;
}) {
  const input: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: WHOLE_DOLLAR,
    state: "NC",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NC", box1WagesCents: opts.wagesCents, box2FedWithheldCents: 0 }],
    ...(opts.treasuryCents > 0
      ? {
          form1099Ints: [
            { id: "i", owner: "primary", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: opts.treasuryCents },
          ],
        }
      : {}),
    partYearStates: [
      { state: "NC", residency: "full_year" },
      {
        state: "SC",
        residency: "nonresident",
        stateSourceIncomeCents: opts.scWagesCents,
        doubleTaxedIncomeCents: opts.doubleTaxedCents ?? opts.scWagesCents,
        actualOtherStateTaxPaidCents: opts.scTaxCents,
      },
    ],
  } as TaxReturnInputDraft;
  const result = calculateReturn(input);
  return result.stateReturns!.find((row) => row.code === "NC")!;
}

describe("NC D-400TC credit denominator", () => {
  it("excludes exempt U.S. Treasury interest from the resident-income denominator (P1-12)", () => {
    const nc = ncWithSc({ wagesCents: 10_000_000, scWagesCents: 5_000_000, treasuryCents: 10_000_000, scTaxCents: 250_000 });
    expect(nc.otherStateTaxCreditCents).toBe(185_400);
  });

  it("credits the full NC tax when every adjusted dollar is double-taxed, whatever the Treasury interest", () => {
    runProperty({
      name: "NC credit denominator ignores exempt Treasury interest",
      runs: 25,
      baseSeed: 0x4e43_0001,
      generate: (rng) => ({ wagesCents: rng.int(8, 40) * 1_000_000, treasuryCents: rng.int(1, 30) * 100_000 }),
      check: ({ wagesCents, treasuryCents }) => {
        const nc = ncWithSc({ wagesCents, scWagesCents: wagesCents, treasuryCents, scTaxCents: 100_000_000 });
        expect(nc.otherStateTaxCreditCents).toBe(nc.apportionedTaxBeforeCreditsCents);
        expect(nc.totalTaxCents).toBe(0);
      },
    });
  });
});

describe("NC D-400 lines 15-17 around the other-state credit (P1-18 engine side)", () => {
  it("keeps pre-credit tax on line 15, the credit on line 16 and net tax on line 17", () => {
    const nc = ncWithSc({ wagesCents: 10_000_000, scWagesCents: 5_000_000, treasuryCents: 0, scTaxCents: 150_000 });
    const amount = (line: string) => nc.lines.find((row) => row.line === line)?.amountCents;
    expect(amount("15")).toBe(370_800);
    expect(amount("16")).toBe(150_000);
    expect(amount("17")).toBe(220_800);
    expect(nc.apportionedTaxBeforeCreditsCents).toBe(370_800);
    expect(nc.totalTaxCents).toBe(220_800);
  });
});

function paWithTwoStates(amounts: readonly [number, number], taxCents: number) {
  const wages = 10_000_000;
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: WHOLE_DOLLAR,
    state: "PA",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "PA", box1WagesCents: wages, box2FedWithheldCents: 0 }],
    partYearStates: [
      { state: "PA", residency: "full_year" },
      {
        state: "MA",
        residency: "nonresident",
        stateSourceIncomeCents: amounts[0],
        doubleTaxedIncomeCents: amounts[0],
        actualOtherStateTaxPaidCents: taxCents,
      },
      {
        state: "NY",
        residency: "nonresident",
        stateSourceIncomeCents: amounts[1],
        doubleTaxedIncomeCents: amounts[1],
        actualOtherStateTaxPaidCents: taxCents,
      },
    ],
  } as TaxReturnInputDraft);
  return result.stateReturns!.find((row) => row.code === "PA")!;
}

describe("PA Schedule G-L distinct-source ledger", () => {
  it("credits equal-dollar income from two different states separately (P1-13)", () => {
    const pa = paWithTwoStates([2_000_000, 2_000_000], 70_000);
    expect(pa.otherStateTaxCreditCents).toBe(122_800);
  });

  it("never credits more than the flat 3.07% rate on total qualifying income", () => {
    runProperty({
      name: "PA credit bounded by flat rate on taxable income",
      runs: 25,
      baseSeed: 0x5041_0001,
      generate: (rng) => ({ amount: rng.int(5, 40) * 100_000 }),
      check: ({ amount }) => {
        const pa = paWithTwoStates([amount, amount], 1_000_000);
        const bound = Math.round((10_000_000 * 307) / 10_000 / 100) * 100;
        expect(pa.otherStateTaxCreditCents).toBeLessThanOrEqual(bound);
        expect(pa.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("matches explicit doubleTaxedIncomeCents in the default multi-state path across rounding modes", () => {
    runProperty({
      name: "PA default-path flat-rate OSTC matches explicit path",
      runs: 40,
      baseSeed: 0x5041_4446,
      generate: (rng) => {
        const wagesCents = rng.cents(60_000, 200_000);
        const maSource = rng.int(1_000_000, Math.floor(wagesCents / 2));
        return {
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wagesCents,
          maSource,
          nySource: rng.int(1_000_000, wagesCents - maSource),
        };
      },
      check: ({ roundingMode, wagesCents, maSource, nySource }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: "PA",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "PA", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const nr = [
          { state: "MA" as const, residency: "nonresident" as const, stateSourceIncomeCents: maSource },
          { state: "NY" as const, residency: "nonresident" as const, stateSourceIncomeCents: nySource },
        ];
        const defRes = calculateReturn({ ...base, partYearStates: [{ state: "PA", residency: "full_year" }, ...nr] });
        const expRes = calculateReturn({
          ...base,
          partYearStates: [
            { state: "PA", residency: "full_year" },
            ...nr.map((s) => ({ ...s, doubleTaxedIncomeCents: s.stateSourceIncomeCents })),
          ],
        });
        const paDef = defRes.stateReturns!.find((r) => r.code === "PA")!;
        const paExp = expRes.stateReturns!.find((r) => r.code === "PA")!;
        const totalFlatCap = oraclePaFlatTax(paDef.taxableIncomeCents, roundingMode);
        let [remTax, remFlat, expected] = [paDef.apportionedTaxBeforeCreditsCents, totalFlatCap, 0];
        for (const s of nr) {
          const otherTax = defRes.stateReturns!.find((r) => r.code === s.state)!.apportionedTaxBeforeCreditsCents;
          const cap = oraclePaFlatTax(Math.min(s.stateSourceIncomeCents, paDef.taxableIncomeCents), roundingMode);
          const credit = Math.min(cap, otherTax, remTax, remFlat);
          remTax -= credit;
          remFlat -= credit;
          expected += credit;
        }
        expect(paDef.otherStateTaxCreditCents).toBe(expected);
        expect(paDef.otherStateTaxCreditCents).toBe(paExp.otherStateTaxCreditCents);
        expect(paDef.otherStateTaxCreditCents).toBeLessThanOrEqual(totalFlatCap);
        expect(defRes.invariants).toEqual([]);
      },
    });
  });
});
