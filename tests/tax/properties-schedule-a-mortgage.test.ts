import { describe, expect, it } from "vitest";
import { FILING_STATUSES, TAX_YEARS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const dollars = (amount: number) => amount * 100;
const reviewWarning = "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW";

describe.each(TAX_YEARS)("Schedule A mortgage interest in %i", (taxYear) => {
  describe.each(FILING_STATUSES)("%s", (filingStatus) => {
    const scale = filingStatus === "mfs" ? 0.5 : 1;
    const post2017Limit = dollars(750_000 * scale);
    const pre2017Limit = dollars(1_000_000 * scale);

    describe.each(ROUNDING_MODES)("%s rounding", (roundingMode) => {
      const calculate = (scheduleA: TaxReturnInputDraft["scheduleA"]) =>
        calculateReturn({ taxYear, filingStatus, roundingMode, state: "none", scheduleA });

      it.each([
        { pre2017: 600_000, post2017: 300_000, qualified: 750_000, deductible: 97_461 },
        { pre2017: 800_000, post2017: 200_000, qualified: 800_000, deductible: 93_600 },
        { pre2017: 1_100_000, post2017: 200_000, qualified: 1_000_000, deductible: 89_973 },
        { pre2017: 100_000, post2017: 200_000, qualified: 300_000, deductible: 117_000 },
        { pre2017: 750_000, post2017: 250_000, qualified: 750_000, deductible: 87_750 },
      ])(
        "qualifies the expected balance for $$pre2017 pre-2017 and $$post2017 post-2017",
        ({ pre2017, post2017, qualified, deductible }) => {
          const result = calculate({
            mortgagePreDec2017Grandfathered: true,
            mortgageAverageBalanceCents: dollars(pre2017 * scale),
            mortgagePostDec2017AverageBalanceCents: dollars(post2017 * scale),
            mortgageInterestCents: dollars(117_000),
          });

          expect(result.federal.scheduleA).toMatchObject({
            mortgageDebtLimitCents: dollars(qualified * scale),
            mortgageInterestCents: dollars(deductible),
            mortgageInterestDisallowedCents: dollars(117_000 - deductible),
          });
          expect(result.invariants).toEqual([]);
        },
      );

      it("conserves interest across both debt tiers and cannot increase the deduction with excess debt", () => {
        runProperty({
          name: "mixed mortgage interest conservation and excess debt monotonicity",
          runs: 72,
          baseSeed: 0x0936_0001,
          generate: (rng) => ({
            pre2017: rng.int(1, pre2017Limit * 2),
            post2017: rng.int(1, post2017Limit * 2),
            extra: rng.int(1, post2017Limit),
            interest: rng.pick([0, rng.int(1, dollars(150_000))]),
          }),
          check: ({ pre2017, post2017, extra, interest }) => {
            const scheduleA = {
              mortgagePreDec2017Grandfathered: true,
              mortgageAverageBalanceCents: pre2017,
              mortgageInterestCents: interest,
            };
            const worksheet = (balance: number) =>
              calculate({ ...scheduleA, mortgagePostDec2017AverageBalanceCents: balance }).federal.scheduleA!;
            const baseline = worksheet(post2017);
            const aboveLimit = worksheet(Math.max(post2017, post2017Limit) + extra);
            const moreDebt = worksheet(Math.max(post2017, post2017Limit) + extra + 100);
            const enteredInterest = roundingMode === "wholeDollar" ? dollars(Math.round(interest / 100)) : interest;

            for (const result of [baseline, aboveLimit, moreDebt]) {
              expect(result.mortgageInterestCents + result.mortgageInterestDisallowedCents).toBe(enteredInterest);
              expect(result.mortgageInterestCents).toBeGreaterThanOrEqual(0);
              expect(result.mortgageInterestDisallowedCents).toBeGreaterThanOrEqual(0);
            }
            expect(aboveLimit.mortgageInterestCents).toBeLessThanOrEqual(baseline.mortgageInterestCents);
            expect(moreDebt.mortgageDebtLimitCents).toBe(aboveLimit.mortgageDebtLimitCents);
            expect(moreDebt.mortgageInterestCents).toBeLessThanOrEqual(aboveLimit.mortgageInterestCents);
          },
        });
      });

      it("warns only when older debt exceeds the newer limit and the breakdown is omitted", () => {
        runProperty({
          name: "mixed mortgage review warning and single-tier compatibility",
          runs: 36,
          baseSeed: 0x0936_0002,
          generate: (rng) => ({
            excess: dollars(rng.int(1, 500_000)),
            newerDebt: dollars(rng.int(1, 500_000)),
            interest: dollars(rng.int(1, 150_000)),
          }),
          check: ({ excess, newerDebt, interest }) => {
            const scheduleA = {
              mortgagePreDec2017Grandfathered: true,
              mortgageAverageBalanceCents: post2017Limit + excess,
              mortgageInterestCents: interest,
            };
            const warnings = (result: ReturnType<typeof calculate>) => result.warnings.map(({ code }) => code);
            const omitted = calculate(scheduleA);
            const explicitZero = calculate({ ...scheduleA, mortgagePostDec2017AverageBalanceCents: 0 });
            const mixed = calculate({ ...scheduleA, mortgagePostDec2017AverageBalanceCents: newerDebt });
            const atLimit = calculate({ ...scheduleA, mortgageAverageBalanceCents: post2017Limit });
            const newerOnly = calculate({ ...scheduleA, mortgagePreDec2017Grandfathered: false });

            expect(warnings(omitted)).toContain(reviewWarning);
            for (const result of [explicitZero, mixed, atLimit, newerOnly]) {
              expect(warnings(result)).not.toContain(reviewWarning);
            }
            expect(omitted.federal.scheduleA?.mortgageDebtLimitCents).toBe(pre2017Limit);
            expect(explicitZero.federal.scheduleA).toEqual(omitted.federal.scheduleA);
            expect(newerOnly.federal.scheduleA?.mortgageDebtLimitCents).toBe(post2017Limit);

            const nonGrandfatheredSplit = calculate({
              mortgagePreDec2017Grandfathered: false,
              mortgageAverageBalanceCents: Math.floor(post2017Limit * 0.8),
              mortgagePostDec2017AverageBalanceCents: Math.floor(post2017Limit * 0.4),
              mortgageInterestCents: interest,
            });
            const nonGrandfatheredCombined = calculate({
              mortgagePreDec2017Grandfathered: false,
              mortgageAverageBalanceCents: Math.floor(post2017Limit * 0.8) + Math.floor(post2017Limit * 0.4),
              mortgageInterestCents: interest,
            });
            expect(nonGrandfatheredSplit.federal.scheduleA?.mortgageDebtLimitCents).toBe(post2017Limit);
            expect(nonGrandfatheredSplit.federal.scheduleA?.mortgageInterestCents).toBe(
              nonGrandfatheredCombined.federal.scheduleA?.mortgageInterestCents,
            );
          },
        });
      });
    });
  });
});
