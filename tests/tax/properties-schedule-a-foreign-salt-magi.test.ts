import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { federalSaltCapCents } from "../../src/tax/states/brackets.js";
import { runProperty } from "../helpers/property-harness.js";

type Status = FilingStatus | "qss";
type Year = 2025 | 2026;

const STATUSES: readonly Status[] = ["single", "mfj", "hoh", "mfs", "qss"];
const YEARS: readonly Year[] = [2025, 2026];

const WORKSHEET: Record<Year, { line1: number; line9Floor: number; threshold: { joint: number; separate: number } }> = {
  2025: { line1: 4_000_000, line9Floor: 1_000_000, threshold: { joint: 50_000_000, separate: 25_000_000 } },
  2026: { line1: 4_040_000, line9Floor: 1_000_000, threshold: { joint: 50_500_000, separate: 25_250_000 } },
};

function thresholdFor(year: Year, status: Status): number {
  return status === "mfs" ? WORKSHEET[year].threshold.separate : WORKSHEET[year].threshold.joint;
}

function roundHalfUp(num: bigint, den: bigint, mode: RoundingMode): number {
  const unit = mode === "wholeDollar" ? 100n : 1n;
  return Number(((num + (unit * den) / 2n) / (unit * den)) * unit);
}

function statuteLimit(year: Year, status: Status, magiCents: number, mode: RoundingMode = "cents"): number {
  const { line1, line9Floor } = WORKSHEET[year];
  const line5 = thresholdFor(year, status);
  const line7 = magiCents > line5 ? roundHalfUp(BigInt(magiCents - line5) * 3n, 10n, mode) : 0;
  const line9 = Math.max(line9Floor, line1 - line7);
  return status === "mfs" ? roundHalfUp(BigInt(line9), 2n, mode) : line9;
}

interface Exclusions {
  foreignEarnedIncomeExclusionCents?: number;
  foreignHousingExclusionCents?: number;
  foreignHousingDeductionCents?: number;
  possessionIncomeExclusionCents?: number;
}

function returnFor(
  year: Year,
  status: Status,
  wagesCents: number,
  exclusions: Exclusions,
  roundingMode: RoundingMode = "cents",
  saltPaidCents = 9_000_000,
) {
  const draft: TaxReturnInputDraft = {
    taxYear: year,
    filingStatus: status === "qss" ? "mfj" : status,
    ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
    roundingMode,
    state: "none",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    scheduleA: { stateAndLocalTaxesCents: saltPaidCents, ...exclusions },
  };
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  return result.federal;
}

function totalExcluded(exclusions: Exclusions): number {
  return (
    (exclusions.foreignEarnedIncomeExclusionCents ?? 0) +
    (exclusions.foreignHousingExclusionCents ?? 0) +
    (exclusions.foreignHousingDeductionCents ?? 0) +
    (exclusions.possessionIncomeExclusionCents ?? 0)
  );
}

describe("OBBBA SALT cap phase-down MAGI adds back IRC 911, 931 and 933 exclusions", () => {
  it("uses AGI plus excluded foreign and possession income for the 30% phase-down across every status", () => {
    runProperty({
      name: "salt-magi-foreign-exclusions",
      runs: 160,
      baseSeed: 0x5a17_0911,
      generate: (rng) => {
        const year = rng.pick(YEARS);
        const status = rng.pick(STATUSES);
        const threshold = thresholdFor(year, status);
        const exclusions: Exclusions = {
          foreignEarnedIncomeExclusionCents: rng.pick([0, rng.int(1, 13_000_000)]),
          foreignHousingExclusionCents: rng.pick([0, rng.int(1, 4_000_000)]),
          foreignHousingDeductionCents: rng.pick([0, rng.int(1, 3_000_000)]),
          possessionIncomeExclusionCents: rng.pick([0, rng.int(1, 9_000_000)]),
        };
        const wagesCents = rng.int(Math.floor(threshold / 2), threshold + 15_000_000);
        return { year, status, wagesCents, exclusions };
      },
      check: ({ year, status, wagesCents, exclusions }) => {
        const federal = returnFor(year, status, wagesCents, exclusions);
        const magi = federal.agiCents + totalExcluded(exclusions);
        expect(federal.scheduleA?.saltMagiCents).toBe(magi);
        expect(federal.scheduleA?.saltLimitCents).toBe(statuteLimit(year, status, magi));
        expect(federal.scheduleA?.saltCappedCents).toBe(Math.min(9_000_000, statuteLimit(year, status, magi)));
        const plain = returnFor(year, status, wagesCents, {});
        expect(plain.agiCents).toBe(federal.agiCents);
        expect(federal.scheduleA!.saltLimitCents).toBeLessThanOrEqual(plain.scheduleA!.saltLimitCents);
      },
    });
  });

  it("pins the exact cent transition at the threshold with and without excluded income", () => {
    for (const year of YEARS) {
      for (const status of STATUSES) {
        const threshold = thresholdFor(year, status);
        const cap = statuteLimit(year, status, threshold);
        const floor = statuteLimit(year, status, 1_000_000_000_000);
        const excluded = 2_000_000;
        const atThreshold = returnFor(year, status, threshold - excluded, { foreignEarnedIncomeExclusionCents: excluded });
        expect(atThreshold.scheduleA?.saltLimitCents).toBe(cap);
        const tenCentsOver = returnFor(year, status, threshold - excluded, {
          foreignEarnedIncomeExclusionCents: excluded - 5_000,
          possessionIncomeExclusionCents: 5_010,
        });
        expect(tenCentsOver.scheduleA?.saltLimitCents).toBe(statuteLimit(year, status, threshold + 10));
        expect(tenCentsOver.scheduleA?.saltLimitCents).toBe(status === "mfs" ? cap - 1 : cap - 3);
        const agiOnly = returnFor(year, status, threshold - excluded + 10, {});
        expect(agiOnly.scheduleA?.saltLimitCents).toBe(cap);
        const housingPushesToFloor = returnFor(year, status, threshold, { foreignHousingExclusionCents: 20_000_000 });
        expect(housingPushesToFloor.scheduleA?.saltLimitCents).toBe(floor);
        const deductionPushesToFloor = returnFor(year, status, threshold, { foreignHousingDeductionCents: 20_000_000 });
        expect(deductionPushesToFloor.scheduleA?.saltLimitCents).toBe(floor);
        expect(returnFor(year, status, threshold, {}).scheduleA?.saltLimitCents).toBe(cap);
      }
    }
  });

  it("halves worksheet line 9 for MFS only after the full $40,000 cap is phased down and floored at $10,000", () => {
    const example = returnFor(2025, "mfs", 25_000_000, { foreignEarnedIncomeExclusionCents: 2_000_000 }, "cents", 4_000_000);
    expect(example.scheduleA?.saltMagiCents).toBe(27_000_000);
    expect(example.scheduleA?.saltLimitCents).toBe(1_700_000);
    expect(example.scheduleA?.saltCappedCents).toBe(1_700_000);
    const fixtures: [Year, number, RoundingMode, number][] = [
      [2025, 25_000_000, "cents", 2_000_000],
      [2025, 30_000_000, "cents", 1_250_000],
      [2025, 33_333_333, "cents", 750_000],
      [2025, 34_999_999, "cents", 500_000],
      [2025, 35_000_000, "cents", 500_000],
      [2025, 60_000_000, "cents", 500_000],
      [2025, 25_000_001, "cents", 2_000_000],
      [2025, 25_000_011, "cents", 1_999_999],
      [2025, 25_000_014, "cents", 1_999_998],
      [2025, 25_000_500, "wholeDollar", 1_999_900],
      [2025, 25_001_000, "wholeDollar", 1_999_900],
      [2026, 25_250_000, "cents", 2_020_000],
      [2026, 26_250_000, "cents", 1_870_000],
      [2026, 35_383_333, "cents", 500_000],
      [2026, 26_250_333, "wholeDollar", 1_870_000],
    ];
    for (const [year, wagesCents, mode, expected] of fixtures) {
      const federal = returnFor(year, "mfs", wagesCents, {}, mode);
      expect(statuteLimit(year, "mfs", federal.scheduleA!.saltMagiCents, mode)).toBe(expected);
      expect(federal.scheduleA?.saltLimitCents).toBe(expected);
    }
  });

  it("adds the Form 2555 line 50 housing deduction back into SALT MAGI", () => {
    const federal = returnFor(2025, "single", 50_000_000, { foreignHousingDeductionCents: 1_000_000 });
    expect(federal.scheduleA?.saltMagiCents).toBe(51_000_000);
    expect(federal.scheduleA?.saltLimitCents).toBe(3_700_000);
    expect(federal.scheduleA?.saltCappedCents).toBe(3_700_000);
  });

  it("leaves the fixed 2024 cap untouched by excluded income", () => {
    for (const status of STATUSES) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2024,
        filingStatus: status === "qss" ? "mfj" : status,
        ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
        state: "none",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 60_000_000, box2FedWithheldCents: 0 }],
        scheduleA: { stateAndLocalTaxesCents: 9_000_000, foreignEarnedIncomeExclusionCents: 12_000_000 },
      };
      expect(calculateReturn(draft).federal.scheduleA?.saltLimitCents).toBe(status === "mfs" ? 500_000 : 1_000_000);
    }
  });

  it("rounds the phase-down to whole dollars in whole-dollar mode", () => {
    for (const year of YEARS) {
      for (const status of STATUSES) {
        const threshold = thresholdFor(year, status);
        const federal = returnFor(year, status, threshold, { possessionIncomeExclusionCents: 1_000_050 }, "wholeDollar");
        expect(federal.scheduleA?.saltLimitCents).toBe(statuteLimit(year, status, threshold + 1_000_100, "wholeDollar"));
        expect(federal.scheduleA!.saltLimitCents % 100).toBe(0);
      }
    }
  });

  it("matches the shared state federalSaltCapCents helper to federal Schedule A for MFS and foreign MAGI", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
      scheduleA: {
        medicalExpensesCents: 0,
        stateAndLocalTaxesCents: 4_000_000,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        otherItemizedCents: 0,
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const federal = calculateReturn(draft).federal;
    expect(federal.scheduleA?.saltLimitCents).toBe(1_250_000);
    expect(federalSaltCapCents(parsed, federal.agiCents, makeLineMath("cents"))).toBe(1_250_000);

    const withForeign: TaxReturnInputDraft = {
      ...draft,
      scheduleA: { ...draft.scheduleA!, foreignEarnedIncomeExclusionCents: 2_000_000, foreignHousingDeductionCents: 1_000_000 },
    };
    const parsedForeign = TaxReturnInputSchema.parse(withForeign);
    const federalForeign = calculateReturn(withForeign).federal;
    expect(federalSaltCapCents(parsedForeign, federalForeign.agiCents, makeLineMath("cents"))).toBe(
      federalForeign.scheduleA?.saltLimitCents,
    );
  });
});
