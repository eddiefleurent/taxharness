import { describe, expect, it } from "vitest";
import { TAX_YEARS, type TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const d = (dollars: number) => dollars * 100;

const halfUpBps = (num: number, den: number): number => Number((2n * BigInt(num) * 10_000n + BigInt(den)) / (2n * BigInt(den)));

function gaRowOf(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.find((entry) => entry.code === "GA");
  if (!row) throw new Error("Expected GA stateReturns row");
  return row;
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  const found = lines.find((item) => item.line === line);
  if (!found) throw new Error(`Missing line ${line}`);
  return found.amountCents;
}

function lineLabel(lines: readonly { line: string; label: string }[], line: string): string {
  const found = lines.find((item) => item.line === line);
  if (!found) throw new Error(`Missing line ${line}`);
  return found.label;
}

describe("Georgia Schedule 3 review fixes", () => {
  it("caps part-year Column C retirement exclusion to earned income when a pension has no state tag", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "GA",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w-ga",
          owner: "primary",
          employer: "GA Co",
          box1WagesCents: d(100_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r-untagged",
          payer: "Post-Move Pension",
          box1GrossDistributionCents: d(65_000),
          box2aTaxableAmountCents: d(65_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
      partYearStates: [
        { state: "GA", residency: "part_year", stateSourceIncomeCents: d(100_000), residentDays: 183 },
        { state: "FL", residency: "part_year", stateSourceIncomeCents: d(65_000), residentDays: 182 },
      ],
    };

    const result = calculateReturn(input);
    const ga = gaRowOf(result);
    expect(lineCents(ga.lines, "Sch 3 8A")).toBe(d(100_000));
    expect(lineCents(ga.lines, "Sch 3 8C")).toBe(d(95_000));
    expect(ga.warnings.some((w) => w.code === "GA_PART_YEAR_RETIREMENT_EXCLUSION_REVIEW")).toBe(true);
    expect(result.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(false);
    expect(result.invariants).toEqual([]);

    runProperty({
      name: "GA part-year untagged pension never subtracts worldwide exclusion from GA wages",
      runs: 40,
      baseSeed: 0x6491_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        gaWages: rng.int(20_000, 200_000) * 100,
        pension: rng.int(10_000, 65_000) * 100,
      }),
      check: ({ taxYear, gaWages, pension }) => {
        const earnedCap = taxYear >= 2024 ? d(5_000) : d(4_000);
        const res = calculateReturn({
          ...input,
          taxYear,
          w2s: [{ ...input.w2s![0]!, box1WagesCents: gaWages }],
          form1099Rs: [{ ...input.form1099Rs![0]!, box1GrossDistributionCents: pension, box2aTaxableAmountCents: pension }],
          partYearStates: [
            { state: "GA", residency: "part_year", stateSourceIncomeCents: gaWages, residentDays: 183 },
            { state: "FL", residency: "part_year", stateSourceIncomeCents: pension, residentDays: 182 },
          ],
        });
        const row = gaRowOf(res);
        expect(lineCents(row.lines, "Sch 3 8C")).toBe(gaWages - Math.min(earnedCap, gaWages));
        expect(row.warnings.some((w) => w.code === "GA_PART_YEAR_RETIREMENT_EXCLUSION_REVIEW")).toBe(true);
        expect(res.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(false);
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("uses Box 16 state wages when present on GA-tagged W-2s for Column C tips/overtime and earned-income exclusions", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "FL",
      roundingMode: "cents",
      primaryAge: 35,
      w2s: [
        {
          id: "w-ga",
          owner: "primary",
          employer: "GA Hospitality",
          box1WagesCents: d(100_000),
          box16StateWagesCents: d(60_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
        {
          id: "w-fl",
          owner: "primary",
          employer: "FL Hospitality",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: 0,
          state: "FL",
          box17StateWithheldCents: 0,
        },
      ],
      obbbDeductions: { qualifiedTipsCents: d(1_750), qualifiedOvertimeCents: d(1_750) },
      partYearStates: [
        { state: "FL", residency: "full_year" },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: d(60_000) },
      ],
    };

    const result = calculateReturn(input);
    const ga = gaRowOf(result);
    expect(lineCents(ga.lines, "Sch 3 8A")).toBe(d(136_500));
    expect(lineCents(ga.lines, "Sch 3 8C")).toBe(d(58_500));
    expect(result.invariants).toEqual([]);

    const seniorResult = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "FL",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w-ga-small-box16",
          owner: "primary",
          employer: "GA Co",
          box1WagesCents: d(100_000),
          box16StateWagesCents: d(3_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r-fl",
          payer: "FL Pension",
          box1GrossDistributionCents: d(65_000),
          box2aTaxableAmountCents: d(65_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "FL",
        },
      ],
      partYearStates: [
        { state: "FL", residency: "full_year" },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: d(3_000) },
      ],
    });
    expect(lineCents(gaRowOf(seniorResult).lines, "Sch 3 8C")).toBe(0);

    runProperty({
      name: "GA tips/overtime Column C share uses Box 16 when positive",
      runs: 40,
      baseSeed: 0x6492_0002,
      generate: (rng) => {
        const gaBox1 = rng.int(50_000, 120_000) * 100;
        const gaBox16 = rng.int(10_000, gaBox1 / 100) * 100;
        const flWages = rng.int(10_000, 80_000) * 100;
        const tips = rng.int(500, 4_000) * 100;
        return { gaBox1, gaBox16, flWages, tips };
      },
      check: ({ gaBox1, gaBox16, flWages, tips }) => {
        const res = calculateReturn({
          ...input,
          w2s: [
            { ...input.w2s![0]!, box1WagesCents: gaBox1, box16StateWagesCents: gaBox16 },
            { ...input.w2s![1]!, box1WagesCents: flWages },
          ],
          obbbDeductions: { qualifiedTipsCents: tips, qualifiedOvertimeCents: 0 },
          partYearStates: [
            { state: "FL", residency: "full_year" },
            { state: "GA", residency: "nonresident", stateSourceIncomeCents: gaBox16 },
          ],
        });
        const cappedTips = Math.min(d(1_750), tips);
        const expectedShare = Number(
          (BigInt(cappedTips) * BigInt(gaBox16) * 2n + BigInt(gaBox1 + flWages)) / (2n * BigInt(gaBox1 + flWages)),
        );
        expect(lineCents(gaRowOf(res).lines, "Sch 3 8C")).toBe(gaBox16 - expectedShare);
      },
    });
  });

  it("keeps GA apportionmentRatio on the unadjusted income-share basis so GA+FL movers avoid false ratio-total warnings", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "GA",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w-ga",
          owner: "primary",
          employer: "GA Co",
          box1WagesCents: d(50_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r-ga",
          payer: "GA Pension",
          box1GrossDistributionCents: d(30_000),
          box2aTaxableAmountCents: d(30_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "GA",
        },
        {
          id: "r-fl",
          payer: "FL Pension",
          box1GrossDistributionCents: d(35_000),
          box2aTaxableAmountCents: d(35_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "FL",
        },
      ],
      partYearStates: [
        { state: "GA", residency: "part_year", stateSourceIncomeCents: d(80_000), residentDays: 183 },
        { state: "FL", residency: "part_year", stateSourceIncomeCents: d(35_000), residentDays: 182 },
      ],
    };

    const result = calculateReturn(input);
    const ga = gaRowOf(result);
    const fl = result.stateReturns?.find((entry) => entry.code === "FL");
    if (!fl) throw new Error("Expected FL stateReturns row");
    expect(ga.apportionmentRatio).toBe(0.6957);
    expect(fl.apportionmentRatio).toBeCloseTo(35_000 / 115_000, 6);
    expect(ga.apportionmentRatio + fl.apportionmentRatio).toBeCloseTo(1, 3);
    expect(result.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(false);
    expect(lineCents(ga.lines, "Sch 3 8A")).toBe(d(50_000));
    expect(lineCents(ga.lines, "Sch 3 8C")).toBe(d(45_000));
    expect(lineCents(ga.lines, "Sch 3 12")).toBe(d(10_800));
    expect(lineLabel(ga.lines, "Sch 3 12")).toContain("0.9000");
    expect(lineCents(ga.lines, "Sch 3 13")).toBe(d(34_200));
    expect(result.invariants).toEqual([]);

    runProperty({
      name: "GA+FL part-year movers with complete unadjusted income allocation emit no ratio-total warning",
      runs: 40,
      baseSeed: 0x6493_0003,
      generate: (rng) => ({
        gaWages: rng.int(20_000, 120_000) * 100,
        gaPension: rng.int(10_000, 60_000) * 100,
        flPension: rng.int(10_000, 60_000) * 100,
      }),
      check: ({ gaWages, gaPension, flPension }) => {
        const gaSource = gaWages + gaPension;
        const res = calculateReturn({
          ...input,
          w2s: [{ ...input.w2s![0]!, box1WagesCents: gaWages }],
          form1099Rs: [
            { ...input.form1099Rs![0]!, box1GrossDistributionCents: gaPension, box2aTaxableAmountCents: gaPension },
            { ...input.form1099Rs![1]!, box1GrossDistributionCents: flPension, box2aTaxableAmountCents: flPension },
          ],
          partYearStates: [
            { state: "GA", residency: "part_year", stateSourceIncomeCents: gaSource, residentDays: 183 },
            { state: "FL", residency: "part_year", stateSourceIncomeCents: flPension, residentDays: 182 },
          ],
        });
        const gaRow = gaRowOf(res);
        const total = gaSource + flPension;
        expect(gaRow.apportionmentRatio).toBe(halfUpBps(gaSource, total) / 10_000);
        expect(res.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(false);
        const colA = lineCents(gaRow.lines, "Sch 3 8A");
        const colC = lineCents(gaRow.lines, "Sch 3 8C");
        const dedFull = lineCents(gaRow.lines, "Sch 3 10");
        const expectedSch3Bps = colA > 0 ? Math.min(10_000, halfUpBps(colC, colA)) : 0;
        const expectedProrated = Number((2n * BigInt(dedFull) * BigInt(expectedSch3Bps) + 10_000n) / 20_000n);
        expect(lineCents(gaRow.lines, "Sch 3 12")).toBe(expectedProrated);
      },
    });
  });
});
