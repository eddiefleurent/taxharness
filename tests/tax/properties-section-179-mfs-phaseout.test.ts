import { describe, expect, it } from "vitest";
import { FORM_4562_FIELDS, mapForm4562Fields } from "../../src/export/federal/f4562-fields.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const formatWholeDollars = (cents: number): string => Math.round(cents / 100).toLocaleString("en-US");

const STATUTORY_179: Record<TaxYear, { fullDollarLimitCents: number; thresholdCents: number }> = {
  2022: { fullDollarLimitCents: d(1_080_000), thresholdCents: d(2_700_000) },
  2023: { fullDollarLimitCents: d(1_160_000), thresholdCents: d(2_890_000) },
  2024: { fullDollarLimitCents: d(1_220_000), thresholdCents: d(3_050_000) },
  2025: { fullDollarLimitCents: d(2_500_000), thresholdCents: d(4_000_000) },
  2026: { fullDollarLimitCents: d(2_560_000), thresholdCents: d(4_090_000) },
};

function roundHalfUpCents(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (den * 2n));
}

function roundHalfUpWholeDollarCents(num: bigint, den: bigint): number {
  const scaledDen = den * 100n;
  return Number((num * 2n + scaledDen) / (scaledDen * 2n)) * 100;
}

function statutoryOracle(args: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  propertyCostCents: number;
  roundingMode: "cents" | "wholeDollar";
}) {
  const { fullDollarLimitCents, thresholdCents } = STATUTORY_179[args.taxYear];
  const linedCost =
    args.roundingMode === "wholeDollar" ? roundHalfUpWholeDollarCents(BigInt(args.propertyCostCents), 1n) : args.propertyCostCents;
  const phaseoutReductionCents = Math.max(0, linedCost - thresholdCents);
  const preSplitLimitCents = Math.max(0, fullDollarLimitCents - phaseoutReductionCents);
  const reducedDollarLimitCents =
    args.filingStatus === "mfs"
      ? args.roundingMode === "wholeDollar"
        ? roundHalfUpWholeDollarCents(BigInt(preSplitLimitCents), 2n)
        : roundHalfUpCents(BigInt(preSplitLimitCents), 2n)
      : preSplitLimitCents;
  return { fullDollarLimitCents, thresholdCents, linedCost, phaseoutReductionCents, reducedDollarLimitCents };
}

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfs",
    roundingMode: "cents",
    state: "none",
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
    ...overrides,
  };
}

describe("IRC § 179(b)(4) MFS phaseout before 50% split properties", () => {
  it("reproduces statutory MFS upper-half phaseout limits across 2022-2026 and reconciles Form 4562 Lines 1-5 PDF fields", () => {
    const cases: ReadonlyArray<{ taxYear: TaxYear; costCents: number; expectedReducedCents: number }> = [
      { taxYear: 2022, costCents: d(3_500_000), expectedReducedCents: d(140_000) },
      { taxYear: 2023, costCents: d(3_700_000), expectedReducedCents: d(175_000) },
      { taxYear: 2024, costCents: d(3_900_000), expectedReducedCents: d(185_000) },
      { taxYear: 2025, costCents: d(5_500_000), expectedReducedCents: d(500_000) },
      { taxYear: 2026, costCents: d(5_600_000), expectedReducedCents: d(525_000) },
    ];
    for (const { taxYear, costCents, expectedReducedCents } of cases) {
      const input = TaxReturnInputSchema.parse(
        baseReturn({
          taxYear,
          filingStatus: "mfs",
          roundingMode: "wholeDollar",
          scheduleCNetProfitCents: d(5_000_000),
          form4562: {
            assets: [
              {
                description: "Production Equipment",
                activity: "scheduleC",
                costBasisCents: costCents,
                placedInServiceDate: `${taxYear}-06-15`,
                recoveryPeriodYears: 7,
                section179ElectedCents: costCents,
                bonusEligible: false,
              },
            ],
          },
        }),
      );
      const res = calculateReturn(input);
      const f4562 = res.federal.form4562!;
      const oracle = statutoryOracle({ taxYear, filingStatus: "mfs", propertyCostCents: costCents, roundingMode: "wholeDollar" });

      expect(res.invariants).toEqual([]);
      expect(f4562.section179DollarLimitCents).toBe(oracle.fullDollarLimitCents);
      expect(f4562.section179TotalPropertyCostCents).toBe(costCents);
      expect(f4562.section179PhaseoutThresholdCents).toBe(oracle.thresholdCents);
      expect(f4562.section179PhaseoutReductionCents).toBe(oracle.phaseoutReductionCents);
      expect(f4562.section179ReducedDollarLimitCents).toBe(expectedReducedCents);
      expect(f4562.section179AllowedCents).toBe(expectedReducedCents);
      expect(res.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT")).toBe(true);

      const mapped = mapForm4562Fields(input, res);
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[FORM_4562_FIELDS.line1MaxAmount]).toBe(formatWholeDollars(oracle.fullDollarLimitCents));
      expect(mapped.text[FORM_4562_FIELDS.line2TotalCost]).toBe(formatWholeDollars(costCents));
      expect(mapped.text[FORM_4562_FIELDS.line3ThresholdCost]).toBe(formatWholeDollars(oracle.thresholdCents));
      expect(mapped.text[FORM_4562_FIELDS.line4Reduction]).toBe(formatWholeDollars(oracle.phaseoutReductionCents));
      expect(mapped.text[FORM_4562_FIELDS.line5DollarLimit]).toBe(formatWholeDollars(expectedReducedCents));
      expect(mapped.text[FORM_4562_FIELDS.line12Section179Deduction]).toBe(formatWholeDollars(expectedReducedCents));
    }
  });

  it("matches independent IRC § 179(b)(4) oracle across 2022-2026, all filing statuses, phaseout bands, and rounding modes", () => {
    runProperty({
      name: "section-179-mfs-phaseout-before-split-oracle",
      runs: 120,
      baseSeed: 1790401,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(["single", "hoh", "mfj", "mfs"] as const);
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        const { fullDollarLimitCents, thresholdCents } = STATUTORY_179[taxYear];
        const band = rng.pick(["below", "lowerHalf", "upperHalf", "oddRemainder", "fullPhaseout"] as const);
        const propertyCostCents =
          band === "below"
            ? thresholdCents - rng.int(0, d(500_000))
            : band === "lowerHalf"
              ? thresholdCents + rng.int(1, Math.floor(fullDollarLimitCents / 2) - 1)
              : band === "upperHalf"
                ? thresholdCents + Math.floor(fullDollarLimitCents / 2) + rng.int(1, Math.floor(fullDollarLimitCents / 2) - 1)
                : band === "oddRemainder"
                  ? thresholdCents + rng.pick([1, 101, 501, d(100_001) + 1, d(600_001) + 3])
                  : thresholdCents + fullDollarLimitCents + rng.int(0, d(500_000));
        return { taxYear, filingStatus, roundingMode, propertyCostCents };
      },
      check: ({ taxYear, filingStatus, roundingMode, propertyCostCents }) => {
        const res = calculateReturn(
          baseReturn({
            taxYear,
            filingStatus,
            roundingMode,
            scheduleCNetProfitCents: d(6_000_000),
            form4562: {
              assets: [
                {
                  activity: "scheduleC",
                  costBasisCents: propertyCostCents,
                  placedInServiceDate: `${taxYear}-05-01`,
                  recoveryPeriodYears: 7,
                  section179ElectedCents: propertyCostCents,
                  bonusEligible: false,
                },
              ],
            },
          }),
        );
        const oracle = statutoryOracle({ taxYear, filingStatus, propertyCostCents, roundingMode });
        const f4562 = res.federal.form4562!;
        expect(res.invariants).toEqual([]);
        expect(f4562.section179DollarLimitCents).toBe(oracle.fullDollarLimitCents);
        expect(f4562.section179PhaseoutThresholdCents).toBe(oracle.thresholdCents);
        expect(f4562.section179PhaseoutReductionCents).toBe(oracle.phaseoutReductionCents);
        expect(f4562.section179ReducedDollarLimitCents).toBe(oracle.reducedDollarLimitCents);
        expect(f4562.section179AllowedCents).toBe(oracle.reducedDollarLimitCents);
        expect(res.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT")).toBe(filingStatus === "mfs");
      },
    });
  });

  it("emits MFS default-split advisory warning only when an MFS return claims Section 179", () => {
    const mfsNo179 = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfs",
        scheduleCNetProfitCents: d(200_000),
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: d(50_000),
              placedInServiceDate: "2025-04-01",
              recoveryPeriodYears: 5,
              section179ElectedCents: 0,
              bonusEligible: false,
            },
          ],
        },
      }),
    );
    expect(mfsNo179.invariants).toEqual([]);
    expect(mfsNo179.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT")).toBe(false);

    const mfsPriorCarryforward = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfs",
        scheduleCNetProfitCents: d(200_000),
        form4562: { priorYearSection179CarryforwardCents: d(25_000), assets: [] },
      }),
    );
    expect(mfsPriorCarryforward.invariants).toEqual([]);
    expect(mfsPriorCarryforward.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT")).toBe(true);
  });
});
