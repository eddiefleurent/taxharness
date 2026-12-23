import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type RoundingMode, TAX_YEARS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

const lineRound = (cents: number, mode: RoundingMode): number => (mode === "wholeDollar" ? Math.round(cents / 100) * 100 : cents);

function roundHalfUpQuotient(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return 2n * remainder >= denominator ? quotient + 1n : quotient;
}

function pub936Table1Oracle(args: {
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  grandfathered: boolean;
  pre2017Cents: number;
  post2017Cents: number;
  interestCents: number;
}) {
  const { filingStatus, roundingMode, grandfathered, pre2017Cents, post2017Cents, interestCents } = args;
  const line2Pre2017Balance = lineRound(pre2017Cents, roundingMode);
  const line3Pre2017Cap = filingStatus === "mfs" ? d(500_000) : d(1_000_000);
  const line6Post2017Cap = filingStatus === "mfs" ? d(375_000) : d(750_000);
  const line8Post2017Balance = post2017Cents > 0 ? lineRound(post2017Cents, roundingMode) : 0;
  const line12EnteredInterest = lineRound(interestCents, roundingMode);

  let line10QualifiedLoanLimit: number;
  let line11TotalAverageBalance: number;
  if (post2017Cents > 0) {
    if (grandfathered) {
      const line4Pre2017Qualified = Math.min(line2Pre2017Balance, line3Pre2017Cap);
      const line7RemainingPost2017Cap = Math.max(0, line6Post2017Cap - line4Pre2017Qualified);
      const line9Post2017Qualified = Math.min(line8Post2017Balance, line7RemainingPost2017Cap);
      line10QualifiedLoanLimit = line4Pre2017Qualified + line9Post2017Qualified;
    } else {
      line10QualifiedLoanLimit = line6Post2017Cap;
    }
    line11TotalAverageBalance = line2Pre2017Balance + line8Post2017Balance;
  } else {
    line10QualifiedLoanLimit = grandfathered ? line3Pre2017Cap : line6Post2017Cap;
    line11TotalAverageBalance = line2Pre2017Balance;
  }

  let line14DeductibleInterest = line12EnteredInterest;
  if (line11TotalAverageBalance > line10QualifiedLoanLimit && line12EnteredInterest > 0) {
    const line13RatioThousandths = roundHalfUpQuotient(BigInt(line10QualifiedLoanLimit) * 1_000n, BigInt(line11TotalAverageBalance));
    const scaledInterest = BigInt(line12EnteredInterest) * line13RatioThousandths;
    const proratedCents =
      roundingMode === "wholeDollar"
        ? Number(roundHalfUpQuotient(scaledInterest, 100_000n)) * 100
        : Number(roundHalfUpQuotient(scaledInterest, 1_000n));
    line14DeductibleInterest = Math.min(line12EnteredInterest, proratedCents);
  }

  return {
    totalAllowedDebt: line10QualifiedLoanLimit,
    totalDebt: line11TotalAverageBalance,
    deductible: line14DeductibleInterest,
    disallowed: line12EnteredInterest - line14DeductibleInterest,
  };
}

describe("Schedule A mixed pre/post-2017 mortgage debt split (IRC 163(h)(3) / IRS Pub. 936)", () => {
  it("matches IRS Pub. 936 Table 1 worked examples across all years, statuses, and MFS half-caps", () => {
    const workedExamples = [
      { pre: 400_000, post: 500_000, allowed: 750_000, interest: 36_000, deductible: 29_988 },
      { pre: 600_000, post: 300_000, allowed: 750_000, interest: 54_000, deductible: 44_982 },
      { pre: 750_000, post: 250_000, allowed: 750_000, interest: 40_000, deductible: 30_000 },
      { pre: 850_000, post: 150_000, allowed: 850_000, interest: 50_000, deductible: 42_500 },
      { pre: 900_000, post: 300_000, allowed: 900_000, interest: 60_000, deductible: 45_000 },
      { pre: 1_200_000, post: 300_000, allowed: 1_000_000, interest: 75_000, deductible: 50_025 },
      { pre: 300_000, post: 400_000, allowed: 700_000, interest: 35_000, deductible: 35_000 },
      { pre: 0, post: 900_000, allowed: 750_000, interest: 45_000, deductible: 37_485 },
    ] as const;

    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const scale = filingStatus === "mfs" ? 0.5 : 1;
        for (const roundingMode of ROUNDING_MODES) {
          for (const ex of workedExamples) {
            const result = calculateReturn({
              taxYear,
              filingStatus,
              roundingMode,
              state: "none",
              w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(250_000), box2FedWithheldCents: 0 }],
              scheduleA: {
                mortgagePreDec2017AverageBalanceCents: d(ex.pre * scale),
                mortgagePostDec2017AverageBalanceCents: d(ex.post * scale),
                mortgageInterestCents: d(ex.interest * scale),
              },
            });
            const expectedDeductible = lineRound(d(ex.deductible * scale), roundingMode);
            const enteredInterest = lineRound(d(ex.interest * scale), roundingMode);
            expect(result.invariants).toEqual([]);
            expect(result.warnings.map((w) => w.code)).not.toContain("MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW");
            expect(result.federal.scheduleA).toMatchObject({
              mortgageDebtLimitCents: d(ex.allowed * scale),
              mortgageInterestCents: expectedDeductible,
              mortgageInterestDisallowedCents: enteredInterest - expectedDeductible,
            });
          }
        }
      }
    }
  });

  it("matches the independent Pub. 936 Table 1 oracle across randomized mixed and single-tier loans", () => {
    runProperty({
      name: "Pub 936 Table 1 oracle reconciliation",
      runs: 300,
      baseSeed: 0x0936_1001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        useExplicitPre2017: rng.bool(0.5),
        legacyGrandfatheredFlag: rng.pick([undefined, true, false] as const),
        pre2017Cents: rng.pick([0, d(375_000), d(500_000), d(750_000), d(1_000_000), rng.int(1, d(1_800_000))]),
        post2017Cents: rng.pick([0, d(100_000), d(375_000), d(750_000), rng.int(1, d(1_200_000))]),
        interestCents: rng.pick([0, rng.int(1, d(180_000))]),
      }),
      check: (tc) => {
        const effectiveGrandfathered = tc.useExplicitPre2017 || Boolean(tc.legacyGrandfatheredFlag);
        const expected = pub936Table1Oracle({
          filingStatus: tc.filingStatus,
          roundingMode: tc.roundingMode,
          grandfathered: effectiveGrandfathered,
          pre2017Cents: tc.pre2017Cents,
          post2017Cents: tc.post2017Cents,
          interestCents: tc.interestCents,
        });
        const result = calculateReturn({
          taxYear: tc.taxYear,
          filingStatus: tc.filingStatus,
          roundingMode: tc.roundingMode,
          state: "none",
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
          scheduleA: {
            ...(tc.legacyGrandfatheredFlag !== undefined ? { mortgagePreDec2017Grandfathered: tc.legacyGrandfatheredFlag } : {}),
            ...(tc.useExplicitPre2017
              ? { mortgagePreDec2017AverageBalanceCents: tc.pre2017Cents }
              : { mortgageAverageBalanceCents: tc.pre2017Cents }),
            mortgagePostDec2017AverageBalanceCents: tc.post2017Cents,
            mortgageInterestCents: tc.interestCents,
          },
        });
        const schA = result.federal.scheduleA!;
        expect(result.invariants).toEqual([]);
        expect(schA.mortgageDebtLimitCents).toBe(expected.totalAllowedDebt);
        expect(schA.mortgageInterestCents).toBe(expected.deductible);
        expect(schA.mortgageInterestDisallowedCents).toBe(expected.disallowed);
        expect(schA.mortgageInterestCents + schA.mortgageInterestDisallowedCents).toBe(lineRound(tc.interestCents, tc.roundingMode));
      },
    });
  });

  it("lets explicit mortgagePreDec2017AverageBalanceCents control debt classification even when legacy mortgagePreDec2017Grandfathered is false", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
      scheduleA: {
        mortgagePreDec2017Grandfathered: false,
        mortgagePreDec2017AverageBalanceCents: d(900_000),
        mortgagePostDec2017AverageBalanceCents: d(300_000),
        mortgageInterestCents: d(60_000),
      },
    });
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleA).toMatchObject({
      mortgageDebtLimitCents: d(900_000),
      mortgageInterestCents: d(45_000),
      mortgageInterestDisallowedCents: d(15_000),
    });
  });

  it("enforces excess-debt and interest monotonicity under mixed caps", () => {
    runProperty({
      name: "mixed mortgage monotonicity",
      runs: 200,
      baseSeed: 0x0936_1002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        pre2017Cents: d(rng.int(100_000, 1_500_000)),
        post2017Cents: d(rng.int(50_000, 1_000_000)),
        extraDebtCents: d(rng.int(1_000, 400_000)),
        interestCents: d(rng.int(5_000, 120_000)),
        extraInterestCents: d(rng.int(100, 20_000)),
      }),
      check: ({ taxYear, filingStatus, roundingMode, pre2017Cents, post2017Cents, extraDebtCents, interestCents, extraInterestCents }) => {
        const preCap = filingStatus === "mfs" ? d(500_000) : d(1_000_000);
        const postCap = filingStatus === "mfs" ? d(375_000) : d(750_000);
        const run = (scheduleA: TaxReturnInputDraft["scheduleA"]) =>
          calculateReturn({ taxYear, filingStatus, roundingMode, state: "none", scheduleA }).federal.scheduleA!;

        const preAtCap = Math.max(pre2017Cents, preCap);
        const baseOverPre = run({
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: preAtCap,
          mortgagePostDec2017AverageBalanceCents: post2017Cents,
          mortgageInterestCents: interestCents,
        });
        const moreOverPre = run({
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: preAtCap + extraDebtCents,
          mortgagePostDec2017AverageBalanceCents: post2017Cents,
          mortgageInterestCents: interestCents,
        });
        expect(moreOverPre.mortgageDebtLimitCents).toBe(baseOverPre.mortgageDebtLimitCents);
        expect(moreOverPre.mortgageInterestCents).toBeLessThanOrEqual(baseOverPre.mortgageInterestCents);

        const remainingPostCap = Math.max(0, postCap - Math.min(pre2017Cents, preCap));
        const postAtCap = Math.max(post2017Cents, remainingPostCap);
        const baseOverPost = run({
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: pre2017Cents,
          mortgagePostDec2017AverageBalanceCents: postAtCap,
          mortgageInterestCents: interestCents,
        });
        const moreOverPost = run({
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: pre2017Cents,
          mortgagePostDec2017AverageBalanceCents: postAtCap + extraDebtCents,
          mortgageInterestCents: interestCents,
        });
        expect(moreOverPost.mortgageDebtLimitCents).toBe(baseOverPost.mortgageDebtLimitCents);
        expect(moreOverPost.mortgageInterestCents).toBeLessThanOrEqual(baseOverPost.mortgageInterestCents);

        const moreInterest = run({
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: pre2017Cents,
          mortgagePostDec2017AverageBalanceCents: post2017Cents,
          mortgageInterestCents: interestCents + extraInterestCents,
        });
        const baseline = run({
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: pre2017Cents,
          mortgagePostDec2017AverageBalanceCents: post2017Cents,
          mortgageInterestCents: interestCents,
        });
        expect(moreInterest.mortgageInterestCents).toBeGreaterThanOrEqual(baseline.mortgageInterestCents);
      },
    });
  });

  it("scales MFS caps and prorated interest to exactly half of Single for even-scaled loans", () => {
    runProperty({
      name: "MFS half-cap exact scaling",
      runs: 150,
      baseSeed: 0x0936_1003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        preHalfDollars: rng.int(100_000, 700_000),
        postHalfDollars: rng.int(50_000, 500_000),
        interestHalfDollars: rng.int(5_000, 60_000),
      }),
      check: ({ taxYear, preHalfDollars, postHalfDollars, interestHalfDollars }) => {
        const single = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          scheduleA: {
            mortgagePreDec2017Grandfathered: true,
            mortgageAverageBalanceCents: d(preHalfDollars * 2),
            mortgagePostDec2017AverageBalanceCents: d(postHalfDollars * 2),
            mortgageInterestCents: d(interestHalfDollars * 2),
          },
        }).federal.scheduleA!;
        const mfs = calculateReturn({
          taxYear,
          filingStatus: "mfs",
          roundingMode: "cents",
          state: "none",
          scheduleA: {
            mortgagePreDec2017Grandfathered: true,
            mortgageAverageBalanceCents: d(preHalfDollars),
            mortgagePostDec2017AverageBalanceCents: d(postHalfDollars),
            mortgageInterestCents: d(interestHalfDollars),
          },
        }).federal.scheduleA!;

        expect(mfs.mortgageDebtLimitCents * 2).toBe(single.mortgageDebtLimitCents);
        expect(Math.abs(mfs.mortgageInterestCents * 2 - single.mortgageInterestCents)).toBeLessThanOrEqual(1);
        expect(Math.abs(mfs.mortgageInterestDisallowedCents * 2 - single.mortgageInterestDisallowedCents)).toBeLessThanOrEqual(1);
      },
    });
  });

  it("preserves backward compatibility for single-tier and unsplit loans through full return calculation", () => {
    runProperty({
      name: "backward compatibility for single-tier and unsplit loans",
      runs: 150,
      baseSeed: 0x0936_1004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        loanACents: d(rng.int(100_000, 900_000)),
        loanBCents: d(rng.int(50_000, 500_000)),
        interestCents: d(rng.int(20_000, 80_000)),
        wagesCents: d(rng.int(150_000, 850_000)),
      }),
      check: ({ taxYear, filingStatus, roundingMode, loanACents, loanBCents, interestCents, wagesCents }) => {
        const base = {
          taxYear,
          filingStatus,
          roundingMode,
          state: "none" as const,
          w2s: [{ id: "w2", employer: "Synthetic", owner: "primary" as const, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const preOnlyOmitted = calculateReturn({
          ...base,
          scheduleA: {
            mortgagePreDec2017Grandfathered: true,
            mortgageAverageBalanceCents: loanACents,
            mortgageInterestCents: interestCents,
          },
        });
        const preOnlyZeroPost = calculateReturn({
          ...base,
          scheduleA: {
            mortgagePreDec2017Grandfathered: true,
            mortgageAverageBalanceCents: loanACents,
            mortgagePostDec2017AverageBalanceCents: 0,
            mortgageInterestCents: interestCents,
          },
        });
        expect(preOnlyZeroPost.federal.scheduleA).toEqual(preOnlyOmitted.federal.scheduleA);
        expect(preOnlyZeroPost.federal.refundOrOwedCents).toBe(preOnlyOmitted.federal.refundOrOwedCents);

        const postOnlyFalse = calculateReturn({
          ...base,
          scheduleA: {
            mortgagePreDec2017Grandfathered: false,
            mortgageAverageBalanceCents: loanACents + loanBCents,
            mortgageInterestCents: interestCents,
          },
        });
        const postOnlyUndefined = calculateReturn({
          ...base,
          scheduleA: { mortgageAverageBalanceCents: loanACents + loanBCents, mortgageInterestCents: interestCents },
        });
        const postSplitNonGrandfathered = calculateReturn({
          ...base,
          scheduleA: {
            mortgagePreDec2017Grandfathered: false,
            mortgageAverageBalanceCents: loanACents,
            mortgagePostDec2017AverageBalanceCents: loanBCents,
            mortgageInterestCents: interestCents,
          },
        });
        expect(postOnlyUndefined.federal.scheduleA).toEqual(postOnlyFalse.federal.scheduleA);
        expect(postSplitNonGrandfathered.federal.scheduleA).toEqual(postOnlyFalse.federal.scheduleA);
        expect(postSplitNonGrandfathered.federal.refundOrOwedCents).toBe(postOnlyFalse.federal.refundOrOwedCents);
        expect(preOnlyOmitted.warnings.map((w) => w.code)).not.toContain("MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW");
        expect(preOnlyZeroPost.warnings.map((w) => w.code)).not.toContain("MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW");
      },
    });
  });

  it("emits an advisory review warning when legacy mortgageAverageBalanceCents and post-2017 balance are both provided without explicit pre-2017 balance", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const ambiguous = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode: "cents",
          state: "none",
          scheduleA: {
            mortgagePreDec2017Grandfathered: true,
            mortgageAverageBalanceCents: d(400_000),
            mortgagePostDec2017AverageBalanceCents: d(500_000),
            mortgageInterestCents: d(36_000),
          },
        });
        const explicit = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode: "cents",
          state: "none",
          scheduleA: {
            mortgagePreDec2017AverageBalanceCents: d(400_000),
            mortgagePostDec2017AverageBalanceCents: d(500_000),
            mortgageInterestCents: d(36_000),
          },
        });
        expect(ambiguous.invariants).toEqual([]);
        expect(explicit.invariants).toEqual([]);
        expect(ambiguous.warnings.map((w) => w.code)).toContain("MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW");
        expect(explicit.warnings.map((w) => w.code)).not.toContain("MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW");
        expect(explicit.federal.scheduleA).toEqual(ambiguous.federal.scheduleA);
      }
    }
  });
});
