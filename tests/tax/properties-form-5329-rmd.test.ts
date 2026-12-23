import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { TaxYear } from "../../src/tax/core/tax-year.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function baseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    primaryAge: 40,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 12_000_00 }],
    ...overrides,
  };
}

describe("Form 5329 Part IX missed RMD engine and independent oracles", () => {
  it("computes Part IX missed RMD excise tax across 2022-2026 rates, correction window, waiver, and RMD age review", () => {
    const rmd2022 = calculateReturn(
      baseInput({
        taxYear: 2022,
        primaryAge: 72,
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: 10_000_00,
            actualDistributionCents: 2_000_00,
            timelyCorrectedWithinTwoYears: true,
            reasonableCauseWaiverCents: 0,
          },
        },
      }),
    );
    expect(rmd2022.invariants).toEqual([]);
    expect(rmd2022.federal.form5329?.primary.partNine.appliedRatePercent).toBe(50);
    expect(rmd2022.federal.form5329?.primary.partNine.line55AdditionalTaxCents).toBe(4_000_00);
    expect(rmd2022.warnings.some((w) => w.code === "FORM_5329_RMD_REDUCED_RATE_PRE_2023")).toBe(true);
    expect(rmd2022.warnings.some((w) => w.code === "FORM_5329_RMD_AGE_REVIEW")).toBe(false);

    const rmdAgeReview = calculateReturn(
      baseInput({
        taxYear: 2025,
        primaryAge: 60,
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: 10_000_00,
            actualDistributionCents: 4_000_00,
            timelyCorrectedWithinTwoYears: false,
            reasonableCauseWaiverCents: 0,
          },
        },
      }),
    );
    expect(rmdAgeReview.warnings.some((w) => w.code === "FORM_5329_RMD_AGE_REVIEW")).toBe(true);

    const rmd2025Standard = calculateReturn(
      baseInput({
        taxYear: 2025,
        primaryAge: 75,
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: 10_000_00,
            actualDistributionCents: 4_000_00,
            timelyCorrectedWithinTwoYears: false,
            reasonableCauseWaiverCents: 0,
          },
        },
      }),
    );
    expect(rmd2025Standard.federal.form5329?.primary.partNine.line52bCents).toBe(10_000_00);
    expect(rmd2025Standard.federal.form5329?.primary.partNine.line53bCents).toBe(4_000_00);
    expect(rmd2025Standard.federal.form5329?.primary.partNine.line54bCents).toBe(1_500_00);
    expect(rmd2025Standard.federal.form5329?.primary.partNine.line55AdditionalTaxCents).toBe(1_500_00);

    const rmd2025Timely = calculateReturn(
      baseInput({
        taxYear: 2025,
        primaryAge: 75,
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: 10_000_00,
            actualDistributionCents: 4_000_00,
            timelyCorrectedWithinTwoYears: true,
            reasonableCauseWaiverCents: 0,
          },
        },
      }),
    );
    expect(rmd2025Timely.federal.form5329?.primary.partNine.line52aCents).toBe(10_000_00);
    expect(rmd2025Timely.federal.form5329?.primary.partNine.line53aCents).toBe(4_000_00);
    expect(rmd2025Timely.federal.form5329?.primary.partNine.line54aCents).toBe(600_00);
    expect(rmd2025Timely.federal.form5329?.primary.partNine.line55AdditionalTaxCents).toBe(600_00);

    const waived = calculateReturn(
      baseInput({
        taxYear: 2025,
        primaryAge: 75,
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: 10_000_00,
            actualDistributionCents: 4_000_00,
            timelyCorrectedWithinTwoYears: false,
            reasonableCauseWaiverCents: 6_000_00,
          },
        },
      }),
    );
    expect(waived.invariants).toEqual([]);
    expect(waived.federal.form5329?.primary.partNine.line55AdditionalTaxCents).toBe(0);
    expect(waived.warnings.some((w) => w.code === "FORM_5329_RMD_REASONABLE_CAUSE_WAIVER")).toBe(true);
  });

  it("matches independent integer-cent oracle across randomized Part I homebuyer and Part IX RMD cases", () => {
    runProperty({
      name: "form-5329-independent-oracle",
      runs: 120,
      baseSeed: 5329,
      generate: (rng) => ({
        taxYear: TAX_YEARS[rng.int(0, TAX_YEARS.length - 1)]!,
        roundingMode: ROUNDING_MODES[rng.int(0, ROUNDING_MODES.length - 1)]!,
        grossHomeCents: rng.int(1_000, 25_000) * 100,
        priorHomeCents: rng.int(0, 12_000) * 100,
        rmdCents: rng.int(0, 20_000) * 100,
        actualCents: rng.int(0, 20_000) * 100,
        waiverCents: rng.int(0, 5_000) * 100,
        timely: rng.bool(),
      }),
      check: ({ taxYear, roundingMode, grossHomeCents, priorHomeCents, rmdCents, actualCents, waiverCents, timely }) => {
        const math = makeLineMath(roundingMode);
        const input = TaxReturnInputSchema.parse(
          baseInput({
            taxYear,
            roundingMode,
            form1099Rs: [
              {
                id: "r-oracle",
                payer: "Oracle IRA",
                box1GrossDistributionCents: grossHomeCents,
                box2aTaxableAmountCents: grossHomeCents,
                box7DistributionCode: "1",
                iraSepSimple: true,
                earlyDistributionExceptionCode: "09",
                priorHomebuyerExclusionUsedCents: priorHomeCents,
              },
            ],
            form5329: {
              primaryRmd: {
                requiredMinimumDistributionCents: rmdCents,
                actualDistributionCents: actualCents,
                timelyCorrectedWithinTwoYears: timely,
                reasonableCauseWaiverCents: waiverCents,
              },
            },
          }),
        );
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const expectedExcluded = Math.min(math.line(grossHomeCents), Math.max(0, 10_000_00 - math.line(priorHomeCents)));
        const expectedLine3 = Math.max(0, math.line(grossHomeCents) - expectedExcluded);
        const expectedPart1Tax = math.applyRationalRate(expectedLine3, 1n, 10n);
        expect(result.federal.form5329?.primary.partOne.line4AdditionalTaxCents).toBe(expectedPart1Tax);
        expect(result.federal.earlyDistributionPenaltyCents).toBe(expectedPart1Tax);

        const expectedShortfall = Math.max(0, math.line(rmdCents) - math.line(actualCents));
        const expectedTaxableShortfall = Math.max(0, expectedShortfall - Math.min(expectedShortfall, math.line(waiverCents)));
        const rateNum = 1n;
        const rateDen = taxYear === 2022 ? 2n : timely ? 10n : 4n;
        const expectedPart9Tax = math.applyRationalRate(expectedTaxableShortfall, rateNum, rateDen);
        expect(result.federal.form5329?.primary.partNine.line55AdditionalTaxCents).toBe(expectedPart9Tax);
        expect(result.federal.form5329?.totalPartNineTaxCents).toBe(expectedPart9Tax);
      },
    });
  });
});
