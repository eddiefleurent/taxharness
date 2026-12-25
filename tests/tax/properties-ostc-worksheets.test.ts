import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import type { RoundingMode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/index.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

interface Share {
  num: bigint;
  den: bigint;
}
function applyShare(cents: number, share: Share, mode: RoundingMode): number {
  return makeLineMath(mode).applyRationalRate(cents, share.num, share.den);
}

const PA_RATE: Share = { num: 307n, den: 10_000n };

interface WiCase {
  wagesCents: number;
  otherSourceCents: number;
  doubleTaxedCents: number;
  paidCents: number;
  mode: RoundingMode;
}

function wisconsinCredit(work: FilingStateCode, input: WiCase) {
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: input.mode,
    state: "WI",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "WI", box1WagesCents: input.wagesCents, box2FedWithheldCents: 0 }],
    partYearStates: [
      { state: "WI", residency: "full_year" },
      {
        state: work,
        residency: "nonresident",
        stateSourceIncomeCents: input.otherSourceCents,
        doubleTaxedIncomeCents: input.doubleTaxedCents,
        actualOtherStateTaxPaidCents: input.paidCents,
      },
    ],
  });
  return {
    wi: result.stateReturns!.find((row) => row.code === "WI")!,
    other: result.stateReturns!.find((row) => row.code === work)!,
    federalAgiCents: result.federal.agiCents,
  };
}

describe("Wisconsin Schedule OS adjusted-income worksheet", () => {
  it("caps non-border credits at the Wisconsin Form 1 line 7 income share", () => {
    let cappedRuns = 0;
    runProperty({
      name: "WI Schedule OS lines 30-38 for non-border states",
      runs: 60,
      baseSeed: 0x5749_4f53,
      generate: (rng) => {
        const wagesCents = rng.int(8_000_000, 20_000_000);
        const otherSourceCents = rng.int(2_000_000, 6_000_000);
        const capped = rng.bool(0.35);
        return {
          wagesCents,
          otherSourceCents,
          doubleTaxedCents: capped ? wagesCents + rng.int(100_000, 1_000_000) : rng.int(1, Math.ceil(otherSourceCents * 1.5)),
          paidCents: rng.int(10_000, 500_000),
          mode: rng.pick(["cents", "wholeDollar"] as const),
        };
      },
      check: ({ wagesCents, otherSourceCents, doubleTaxedCents, paidCents, mode }) => {
        const { wi, other, federalAgiCents } = wisconsinCredit("NY", { wagesCents, otherSourceCents, doubleTaxedCents, paidCents, mode });
        const taxCents = wi.apportionedTaxBeforeCreditsCents;
        const paid = makeLineMath(mode).line(paidCents);
        const line31IncomeCents = makeLineMath(mode).line(wagesCents);
        const wisconsinShare = Math.min(1, doubleTaxedCents / line31IncomeCents);
        const otherShare = Math.min(1, doubleTaxedCents / otherSourceCents);
        const ideal = Math.min(taxCents * wisconsinShare, paid * otherShare);
        const tolerance = mode === "wholeDollar" ? Math.ceil((taxCents + paid) / 20_000) + 60 : Math.ceil((taxCents + paid) / 20_000) + 2;

        expect(federalAgiCents).toBe(line31IncomeCents);
        expect(wi.taxableIncomeCents).toBeLessThan(wagesCents);
        expect(wi.otherStateTaxCreditCents).toBeLessThanOrEqual(Math.min(taxCents, paid));
        expect(wi.otherStateTaxCreditCents).toBeGreaterThanOrEqual(Math.floor(ideal - tolerance));
        expect(wi.otherStateTaxCreditCents).toBeLessThanOrEqual(Math.ceil(ideal) + tolerance);
        expect(other.otherStateTaxCreditCents).toBe(0);
        expect(wi.totalTaxCents).toBe(taxCents - wi.otherStateTaxCreditCents);
        if (doubleTaxedCents >= otherSourceCents && doubleTaxedCents >= line31IncomeCents) {
          cappedRuns++;
          expect(wi.otherStateTaxCreditCents).toBe(Math.min(taxCents, paid));
          expect(wi.otherStateTaxCredits[0]!.overlapRatio).toBe(1);
        } else if (wi.otherStateTaxCredits.length > 0) {
          expect(wi.otherStateTaxCredits[0]!.otherState).toBe("NY");
          expect(wi.otherStateTaxCredits[0]!.overlapRatio).toBeCloseTo(wisconsinShare, 12);
          expect(wi.otherStateTaxCredits[0]!.creditCents).toBe(wi.otherStateTaxCreditCents);
        } else {
          expect(taxCents * wisconsinShare).toBeLessThan(1);
        }
      },
    });
    expect(cappedRuns).toBeGreaterThan(0);
  });

  it("divides by Wisconsin income before the standard deduction and exemptions", () => {
    const { wi } = wisconsinCredit("NY", {
      wagesCents: 10_000_000,
      otherSourceCents: 2_000_000,
      doubleTaxedCents: 2_000_000,
      paidCents: 300_000,
      mode: "cents",
    });
    const taxCents = wi.apportionedTaxBeforeCreditsCents;
    const item = wi.otherStateTaxCredits[0]!;

    expect(wi.taxableIncomeCents).toBeLessThan(10_000_000);
    expect(item.overlapRatio).toBeCloseTo(0.2, 12);
    expect(wi.otherStateTaxCreditCents).toBe(Math.round(taxCents * 0.2));
    expect(wi.otherStateTaxCreditCents).toBeLessThan(Math.round(taxCents * (2_000_000 / wi.taxableIncomeCents)));
    const capped = wisconsinCredit("NY", {
      wagesCents: 10_000_000,
      otherSourceCents: 2_000_000,
      doubleTaxedCents: 3_000_000,
      paidCents: 100_000,
      mode: "cents",
    });
    expect(capped.wi.otherStateTaxCredits[0]!.overlapRatio).toBe(Math.min(1, 3_000_000 / 10_000_000));
    expect(capped.wi.otherStateTaxCreditCents).toBe(100_000);
  });

  it("uses Wisconsin adjusted income rather than federal AGI for the Wisconsin ratio", () => {
    const base = {
      wagesCents: 10_000_000,
      otherSourceCents: 4_000_000,
      doubleTaxedCents: 2_000_000,
      paidCents: 300_000,
      mode: "cents" as const,
    };
    const plain = wisconsinCredit("NY", base);
    const withTreasury = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "WI",
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "WI", box1WagesCents: base.wagesCents, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i", payer: "Synthetic", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_000 }],
      partYearStates: [
        { state: "WI", residency: "full_year" },
        {
          state: "NY",
          residency: "nonresident",
          stateSourceIncomeCents: base.otherSourceCents,
          doubleTaxedIncomeCents: base.doubleTaxedCents,
          actualOtherStateTaxPaidCents: base.paidCents,
        },
      ],
    });
    const wiWithTreasury = withTreasury.stateReturns!.find((row) => row.code === "WI")!;

    expect(withTreasury.federal.agiCents).toBeGreaterThan(plain.federalAgiCents);
    expect(wiWithTreasury.taxableIncomeCents).toBe(plain.wi.taxableIncomeCents);
    expect(wiWithTreasury.otherStateTaxCreditCents).toBe(plain.wi.otherStateTaxCreditCents);
    expect(wiWithTreasury.otherStateTaxCredits[0]!.overlapRatio).toBeCloseTo(0.2, 12);
  });

  it("applies the IA/IL/MI/MN exception to the net tax actually paid", () => {
    runProperty({
      name: "WI Schedule OS line 38 four-state net-tax exception",
      runs: 60,
      baseSeed: 0x5749_3453,
      generate: (rng) => {
        const otherSourceCents = rng.int(2_000_000, 6_000_000);
        return {
          work: rng.pick(["IA", "IL", "MI", "MN"] as const),
          wagesCents: rng.int(8_000_000, 20_000_000),
          otherSourceCents,
          doubleTaxedCents: rng.int(Math.ceil(otherSourceCents / 100), otherSourceCents),
          paidCents: rng.int(10_000, 400_000),
          mode: rng.pick(["cents", "wholeDollar"] as const),
        };
      },
      check: ({ work, wagesCents, otherSourceCents, doubleTaxedCents, paidCents, mode }) => {
        const { wi } = wisconsinCredit(work, { wagesCents, otherSourceCents, doubleTaxedCents, paidCents, mode });
        const taxCents = wi.apportionedTaxBeforeCreditsCents;
        const paid = makeLineMath(mode).line(paidCents);
        const ideal = Math.min(taxCents, paid * Math.min(1, doubleTaxedCents / otherSourceCents));
        const tolerance = mode === "wholeDollar" ? Math.ceil((taxCents + paid) / 20_000) + 60 : Math.ceil((taxCents + paid) / 20_000) + 2;

        expect(wi.otherStateTaxCreditCents).toBeLessThanOrEqual(Math.min(taxCents, paid));
        expect(wi.otherStateTaxCreditCents).toBeGreaterThanOrEqual(Math.floor(ideal - tolerance));
        expect(wi.otherStateTaxCreditCents).toBeLessThanOrEqual(Math.ceil(ideal) + tolerance);
        if (doubleTaxedCents === otherSourceCents) {
          expect(wi.otherStateTaxCreditCents).toBe(Math.min(paid, taxCents));
        }
        if (wi.otherStateTaxCredits.length > 0) {
          expect(wi.otherStateTaxCredits[0]!.residentTaxOnOverlapCents).toBe(taxCents);
        }
      },
    });
  });
});

interface VaCase {
  work: FilingStateCode;
  wagesCents: number;
  sourceCents: number;
  doubleTaxedCents: number;
  paidCents: number;
  mode: RoundingMode;
}

function virginiaCredit(input: VaCase) {
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: input.mode,
    state: "VA",
    w2s: [
      { id: "w", owner: "primary", employer: "Synthetic", state: input.work, box1WagesCents: input.wagesCents, box2FedWithheldCents: 0 },
    ],
    partYearStates: [
      { state: "VA", residency: "full_year" },
      {
        state: input.work,
        residency: "nonresident",
        stateSourceIncomeCents: input.sourceCents,
        doubleTaxedIncomeCents: input.doubleTaxedCents,
        actualOtherStateTaxPaidCents: input.paidCents,
      },
    ],
  });
  return {
    va: result.stateReturns!.find((row) => row.code === "VA")!,
    other: result.stateReturns!.find((row) => row.code === input.work)!,
  };
}

describe("Virginia Schedule OSC border-state and reverse-credit worksheet", () => {
  it("uses the 100% border-state computation for KY/MD/NC/WV wages", () => {
    runProperty({
      name: "VA Schedule OSC border-state 100.0 percent",
      runs: 48,
      baseSeed: 0x5641_424f,
      generate: (rng) => {
        const wagesCents = rng.int(6_000_000, 20_000_000);
        const sourceCents = rng.int(1_000_000, 3_000_000);
        return {
          work: rng.pick(["KY", "MD", "NC", "WV"] as const),
          wagesCents,
          sourceCents,
          doubleTaxedCents: rng.int(1, sourceCents),
          paidCents: rng.int(20_000, 600_000),
          mode: rng.pick(["cents", "wholeDollar"] as const),
        };
      },
      check: ({ work, wagesCents, sourceCents, doubleTaxedCents, paidCents, mode }) => {
        const { va, other } = virginiaCredit({ work, wagesCents, sourceCents, doubleTaxedCents, paidCents, mode });
        const paid = makeLineMath(mode).line(paidCents);
        expect(va.otherStateTaxCreditCents).toBe(Math.min(paid, va.apportionedTaxBeforeCreditsCents));
        expect(va.otherStateTaxCredits).toHaveLength(1);
        expect(va.otherStateTaxCredits[0]!.overlapRatio).toBe(1);
        expect(other.otherStateTaxCreditCents).toBe(0);
      },
    });
  });

  it("separates border, non-border, and DC Schedule OSC treatment", () => {
    const scenario = (work: FilingStateCode) =>
      virginiaCredit({
        work,
        wagesCents: 10_000_000,
        sourceCents: 4_000_000,
        doubleTaxedCents: 3_000_000,
        paidCents: 500_000,
        mode: "cents",
      });
    const border = scenario("NC");
    const nonBorder = scenario("NY");
    const district = scenario("DC");
    const nonBorderTax = nonBorder.va.apportionedTaxBeforeCreditsCents;
    const exact = (nonBorderTax * 3_000_000) / nonBorder.va.taxableIncomeCents;
    const floor = applyShare(nonBorderTax, { num: 1n, den: 1_000n }, "cents");
    const tolerance = Math.ceil(nonBorderTax / 1_000) + 1;

    expect(border.va.otherStateTaxCreditCents).toBe(border.va.apportionedTaxBeforeCreditsCents);
    expect(nonBorder.va.otherStateTaxCreditCents).toBeGreaterThanOrEqual(Math.max(floor, Math.floor(exact) - tolerance));
    expect(nonBorder.va.otherStateTaxCreditCents).toBeLessThanOrEqual(Math.ceil(exact) + tolerance);
    expect(nonBorder.va.otherStateTaxCreditCents).toBeLessThan(border.va.otherStateTaxCreditCents);
    expect(district.va.otherStateTaxCreditCents).toBe(0);
    expect(district.va.otherStateTaxCredits).toHaveLength(0);
    expect(district.other.otherStateTaxCreditCents).toBe(0);
  });

  it("requires wage or border-sourced Schedule C income for the border-state computation", () => {
    const run = (extra: Partial<TaxReturnInputDraft>, stateSourceIncomeCents = 4_000_000) =>
      calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "VA",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        ...extra,
        partYearStates: [
          { state: "VA", residency: "full_year" },
          {
            state: "NC",
            residency: "nonresident",
            stateSourceIncomeCents,
            doubleTaxedIncomeCents: 3_000_000,
            actualOtherStateTaxPaidCents: 500_000,
          },
        ],
      }).stateReturns!.find((row) => row.code === "VA")!;
    const business = run({ scheduleCNetProfitCents: 2_000_000 }, 12_000_000);
    const vaBusiness = run({ scheduleCNetProfitCents: 2_000_000 }, 10_000_000);
    const investment = run({ form1099Divs: [{ id: "div", payer: "Synthetic", box1aOrdinaryDividendsCents: 2_000_000 }] });

    expect(business.otherStateTaxCreditCents).toBe(Math.min(500_000, business.apportionedTaxBeforeCreditsCents));
    expect(vaBusiness.otherStateTaxCreditCents).toBeLessThan(Math.min(500_000, vaBusiness.apportionedTaxBeforeCreditsCents));
    expect(investment.otherStateTaxCreditCents).toBeLessThan(Math.min(500_000, investment.apportionedTaxBeforeCreditsCents));
  });

  it("uses the proportional share when no W-2 identifies the border state", () => {
    const run = (w2State: string) =>
      calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "VA",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: w2State, box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        partYearStates: [
          { state: "VA", residency: "full_year" },
          {
            state: "NC",
            residency: "nonresident",
            stateSourceIncomeCents: 4_000_000,
            doubleTaxedIncomeCents: 3_000_000,
            actualOtherStateTaxPaidCents: 500_000,
          },
        ],
      }).stateReturns!.find((row) => row.code === "VA")!;
    const matched = run("NC");
    const unmatched = run("");

    expect(matched.otherStateTaxCreditCents).toBe(matched.apportionedTaxBeforeCreditsCents);
    expect(unmatched.otherStateTaxCreditCents).toBeLessThan(matched.otherStateTaxCreditCents);
    expect(unmatched.otherStateTaxCredits[0]!.overlapRatio).toBeCloseTo(3_000_000 / unmatched.taxableIncomeCents, 3);
    expect([" nc ", "nc"].map((alias) => run(alias).otherStateTaxCreditCents)).toEqual([
      matched.apportionedTaxBeforeCreditsCents,
      matched.apportionedTaxBeforeCreditsCents,
    ]);
  });

  it("floors the Virginia income percentage at 0.1 percent", () => {
    const { va } = virginiaCredit({
      work: "NY",
      wagesCents: 10_000_000,
      sourceCents: 4_000_000,
      doubleTaxedCents: 1,
      paidCents: 1_000_000,
      mode: "cents",
    });
    expect(va.otherStateTaxCreditCents).toBe(applyShare(va.apportionedTaxBeforeCreditsCents, { num: 1n, den: 1_000n }, "cents"));
    expect(va.otherStateTaxCreditCents).toBeGreaterThan(0);
  });

  it("orders AZ/CA/OR reverse credits onto the nonresident return", () => {
    for (const work of ["AZ", "CA", "OR"] as const) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "VA",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "VA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: work, residency: "nonresident", apportionmentRatio: 0.3 },
        ],
      });
      const va = result.stateReturns!.find((row) => row.code === "VA")!;
      const other = result.stateReturns!.find((row) => row.code === work)!;
      expect(va.otherStateTaxCreditCents, `VA resident credit against ${work}`).toBe(0);
      expect(va.otherStateTaxCredits).toHaveLength(0);
      expect(other.otherStateTaxCredits, `reverse credit on ${work}`).toHaveLength(1);
      expect(other.otherStateTaxCredits[0]!.reverseCredit).toBe(true);
      expect(other.otherStateTaxCreditCents).toBeGreaterThan(0);
      expect(other.otherStateTaxCreditCents).toBeLessThanOrEqual(va.apportionedTaxBeforeCreditsCents);
      expect(other.otherStateTaxCreditCents).toBeLessThanOrEqual(other.apportionedTaxBeforeCreditsCents);
    }
  });
});

describe("Pennsylvania Schedule G-L overlap aggregation", () => {
  const build = (others: readonly (readonly [FilingStateCode, number, number])[]) =>
    calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "PA",
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        ...others.map(([state, doubleTaxedIncomeCents, actualOtherStateTaxPaidCents]) => ({
          state,
          residency: "nonresident" as const,
          stateSourceIncomeCents: doubleTaxedIncomeCents,
          doubleTaxedIncomeCents,
          actualOtherStateTaxPaidCents,
        })),
      ],
    }).stateReturns!.find((row) => row.code === "PA")!;

  it("credits equal-dollar income from distinct other states separately, within the aggregate cap", () => {
    const equalAmounts = build([
      ["NY", 2_000_000, 300_000],
      ["CA", 2_000_000, 300_000],
    ]);
    const perStateCap = applyShare(2_000_000, PA_RATE, "cents");

    expect(equalAmounts.otherStateTaxCreditCents).toBe(2 * perStateCap);
    expect(equalAmounts.otherStateTaxCreditCents).toBeLessThanOrEqual(equalAmounts.apportionedTaxBeforeCreditsCents);
    expect(equalAmounts.otherStateTaxCredits).toHaveLength(2);
  });

  it("sums distinct qualifying income across non-overlapping other states", () => {
    const disjoint = build([
      ["NY", 2_000_000, 300_000],
      ["CA", 1_000_000, 300_000],
    ]);
    expect(disjoint.otherStateTaxCreditCents).toBe(applyShare(2_000_000, PA_RATE, "cents") + applyShare(1_000_000, PA_RATE, "cents"));
    expect(disjoint.otherStateTaxCredits).toHaveLength(2);
  });

  it("caps aggregate credit at 3.07 percent of Pennsylvania taxable income", () => {
    const saturated = build([
      ["NY", 8_000_000, 900_000],
      ["CA", 6_000_000, 900_000],
    ]);
    const incomeCap = applyShare(saturated.taxableIncomeCents, PA_RATE, "cents");
    expect(saturated.otherStateTaxCreditCents).toBe(incomeCap);
    expect(saturated.otherStateTaxCreditCents).toBe(saturated.apportionedTaxBeforeCreditsCents);
  });
});

describe("other-state credit ordering, monotonicity, and non-negativity", () => {
  it("produces identical credits regardless of part-year entry order", () => {
    const nc = { state: "NC" as const, residency: "full_year" as const };
    const sc = {
      state: "SC" as const,
      residency: "nonresident" as const,
      stateSourceIncomeCents: 3_000_000,
      doubleTaxedIncomeCents: 2_000_000,
      actualOtherStateTaxPaidCents: 120_000,
    };
    const ga = {
      state: "GA" as const,
      residency: "nonresident" as const,
      stateSourceIncomeCents: 2_500_000,
      doubleTaxedIncomeCents: 1_500_000,
      actualOtherStateTaxPaidCents: 80_000,
    };
    const ma = {
      state: "MA" as const,
      residency: "nonresident" as const,
      stateSourceIncomeCents: 2_000_000,
      doubleTaxedIncomeCents: 1_000_000,
      actualOtherStateTaxPaidCents: 60_000,
    };
    const orders = [
      [nc, sc, ga, ma],
      [ma, ga, sc, nc],
      [ga, nc, ma, sc],
    ] as const;
    const summaries = orders.map((partYearStates) => {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "NC",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "GA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        partYearStates: [...partYearStates],
      });
      const ncRow = result.stateReturns!.find((row) => row.code === "NC")!;
      const byState = new Map(result.stateReturns!.map((row) => [row.code, row]));
      return {
        nc: ncRow,
        sc: byState.get("SC")!,
        ga: byState.get("GA")!,
        ma: byState.get("MA")!,
        total: summarizeMultiStateReturns(result.stateReturns!).totalOtherStateTaxCreditCents,
      };
    });
    for (const summary of summaries) {
      expect(summary.nc.otherStateTaxCreditCents).toBe(summaries[0]!.nc.otherStateTaxCreditCents);
      for (const row of [summary.sc, summary.ga, summary.ma]) {
        expect(row.otherStateTaxCreditCents).toBe(0);
      }
      const itemStates = summary.nc.otherStateTaxCredits.map((item) => item.otherState);
      expect(itemStates).toEqual([...itemStates].sort());
      const itemSum = summary.nc.otherStateTaxCredits.reduce((total, item) => total + item.creditCents, 0);
      expect(itemSum).toBe(summary.nc.otherStateTaxCreditCents);
      expect(summary.nc.otherStateTaxCreditCents).toBeLessThanOrEqual(summary.nc.apportionedTaxBeforeCreditsCents);
      expect(summary.nc.totalTaxCents).toBe(summary.nc.apportionedTaxBeforeCreditsCents - summary.nc.otherStateTaxCreditCents);
      expect(summary.total).toBe(summary.nc.otherStateTaxCreditCents);
    }
  });

  it("never decreases the credit when tax paid to the other state rises", () => {
    runProperty({
      name: "OSTC monotonicity in other-state tax paid",
      runs: 60,
      baseSeed: 0x4f53_5443,
      generate: (rng) => ({
        wagesCents: rng.int(6_000_000, 16_000_000),
        lowPaidCents: rng.int(1_000, 200_000),
        bumpCents: rng.int(1, 100_000),
        mode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ wagesCents, lowPaidCents, bumpCents, mode }) => {
        const creditAt = (paidCents: number) =>
          calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: mode,
            state: "NC",
            w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NC", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            partYearStates: [
              { state: "NC", residency: "full_year" },
              {
                state: "SC",
                residency: "nonresident",
                stateSourceIncomeCents: 4_000_000,
                doubleTaxedIncomeCents: 3_000_000,
                actualOtherStateTaxPaidCents: paidCents,
              },
            ],
          }).stateReturns!.find((row) => row.code === "NC")!;
        const low = creditAt(lowPaidCents);
        const high = creditAt(lowPaidCents + bumpCents);
        expect(high.otherStateTaxCreditCents).toBeGreaterThanOrEqual(low.otherStateTaxCreditCents);
        expect(high.otherStateTaxCreditCents).toBeLessThanOrEqual(makeLineMath(mode).line(lowPaidCents + bumpCents));
        expect(high.otherStateTaxCreditCents).toBeLessThanOrEqual(high.apportionedTaxBeforeCreditsCents);
        expect(high.totalTaxCents).toBe(high.apportionedTaxBeforeCreditsCents - high.otherStateTaxCreditCents);
        expect(high.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("keeps every credit non-negative and within both states' tax", () => {
    runProperty({
      name: "OSTC non-negativity and per-state bounds",
      runs: 60,
      baseSeed: 0x4e4f_4e4e,
      generate: (rng) => ({
        resident: rng.pick(["NC", "GA", "MO", "UT"] as const),
        work: rng.pick(["SC", "AL", "KS", "CO"] as const),
        wagesCents: rng.int(4_000_000, 18_000_000),
        sourceCents: rng.int(500_000, 3_000_000),
        paidCents: rng.int(0, 400_000),
        mode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ resident, work, wagesCents, sourceCents, paidCents, mode }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: mode,
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: work, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: resident, residency: "full_year" },
            {
              state: work,
              residency: "nonresident",
              stateSourceIncomeCents: sourceCents,
              doubleTaxedIncomeCents: sourceCents,
              actualOtherStateTaxPaidCents: paidCents,
            },
          ],
        });
        for (const row of result.stateReturns!) {
          expect(row.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
          expect(row.otherStateTaxCreditCents).toBeLessThanOrEqual(row.apportionedTaxBeforeCreditsCents);
          expect(row.totalTaxCents).toBe(row.apportionedTaxBeforeCreditsCents - row.otherStateTaxCreditCents);
          for (const item of row.otherStateTaxCredits) {
            expect(item.creditCents).toBeGreaterThanOrEqual(0);
            expect(item.creditCents).toBeLessThanOrEqual(item.residentTaxOnOverlapCents);
            expect(item.creditCents).toBeLessThanOrEqual(item.nonresidentTaxPaidOnOverlapCents);
          }
        }
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
