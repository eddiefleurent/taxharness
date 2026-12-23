import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const line = (rows: { line: string; amountCents: number }[], id: string) => rows.find((l) => l.line === id)?.amountCents ?? 0;

function yctcReturn(wagesDollars: number, lossDollars: number, gamblingDollars: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    state: "CA",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "E", state: "CA", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
    scheduleCNetProfitCents: -d(lossDollars),
    ...(gamblingDollars > 0 ? { gamblingWinningsCents: d(gamblingDollars) } : {}),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 3 }],
    },
  };
}

describe("CA YCTC zero-earned ceilings", () => {
  it("property: compensation, net-loss, and federal AGI ceilings gate the zero-earned YCTC independently", () => {
    runProperty({
      name: "2025 YCTC compensation net-loss and AGI ceilings",
      runs: 28,
      baseSeed: 0x3514_0012,
      generate: (rng) =>
        rng.pick([
          { wages: 34_000, loss: 34_000, gambling: 0, expected: d(1_189) },
          { wages: 35_640, loss: 35_640, gambling: 0, expected: d(1_189) },
          { wages: 35_641, loss: 35_641, gambling: 0, expected: 0 },
          { wages: 34_000, loss: 35_640, gambling: 0, expected: d(1_189) },
          { wages: 34_000, loss: 35_641, gambling: 0, expected: 0 },
          { wages: 34_000, loss: 34_000, gambling: 32_900, expected: d(1_189) },
          { wages: 34_000, loss: 34_000, gambling: 33_000, expected: 0 },
        ]),
      check: ({ wages, loss, gambling, expected }) => {
        const res = calculateReturn(yctcReturn(wages, loss, gambling));
        expect(res.invariants).toEqual([]);
        expect(line(res.state.lines, "76")).toBe(expected);
      },
    });
  });

  it("uses the independent 3_564_000-cent ceiling literal at and above the boundary", () => {
    const atCeiling: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "CA",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w", owner: "primary", employer: "E", state: "CA", box1WagesCents: 3_564_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: -3_564_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 3 }],
      },
    };
    expect(line(calculateReturn(atCeiling).state.lines, "76")).toBe(118_900);
    const aboveCeiling: TaxReturnInputDraft = {
      ...atCeiling,
      w2s: [{ id: "w", owner: "primary", employer: "E", state: "CA", box1WagesCents: 3_564_100, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: -3_564_100,
    };
    expect(line(calculateReturn(aboveCeiling).state.lines, "76")).toBe(0);
  });

  it("pays the full $1,189 YCTC for $34,000 wages offset by a $34,000 business loss", () => {
    const res = calculateReturn(yctcReturn(34_000, 34_000, 0));
    expect(line(res.state.lines, "13")).toBe(0);
    expect(line(res.state.lines, "75")).toBe(0);
    expect(line(res.state.lines, "76")).toBe(d(1_189));
  });
});

describe("CA HSA W-2 code W add-back and taxable distribution subtraction", () => {
  const hsaReturn = (codeW: boolean, distribution: boolean): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "E",
        state: "CA",
        box1WagesCents: d(50_000),
        box2FedWithheldCents: 0,
        ...(codeW ? { box12: [{ code: "W" as const, amountCents: d(4_000) }] } : {}),
      },
    ],
    ...(codeW || distribution ? { hsa: { coverage: "self" as const, eligibleMonths: 12 } } : {}),
    ...(distribution
      ? { form1099SAs: [{ owner: "primary" as const, box1GrossDistributionCents: d(1_000), qualifiedMedicalExpensesCents: 0 }] }
      : {}),
  });

  it("property: lines 14/16/17/19 reflect code W and taxable distributions independently and together", () => {
    runProperty({
      name: "CA HSA additions and subtractions",
      runs: 12,
      baseSeed: 0xca11_0016,
      generate: (rng) =>
        rng.pick([
          { codeW: false, distribution: false, line14: 0, line16: 0, line17: d(50_000), line19: d(44_294) },
          { codeW: true, distribution: false, line14: 0, line16: d(4_000), line17: d(54_000), line19: d(48_294) },
          { codeW: false, distribution: true, line14: d(1_000), line16: 0, line17: d(50_000), line19: d(44_294) },
          { codeW: true, distribution: true, line14: d(1_000), line16: d(4_000), line17: d(54_000), line19: d(48_294) },
        ]),
      check: (c) => {
        const res = calculateReturn(hsaReturn(c.codeW, c.distribution));
        expect(res.invariants).toEqual([]);
        expect(line(res.state.lines, "14")).toBe(c.line14);
        expect(line(res.state.lines, "16")).toBe(c.line16);
        expect(line(res.state.lines, "17")).toBe(c.line17);
        expect(line(res.state.lines, "19")).toBe(c.line19);
        expect(line(res.state.lines, "13") - line(res.state.lines, "14") + line(res.state.lines, "16")).toBe(c.line17);
      },
    });
  });
});

describe("CA Form 540 QSS spouse facts", () => {
  it("property: 2025 CA QSS ignores spouse code W, age 66, blind, and claimable while retaining 2 personal exemptions", () => {
    runProperty({
      name: "ca-qss-spouse-facts-ignored",
      runs: 24,
      baseSeed: 0xca11_0017,
      generate: (rng) => ({ roundingMode: rng.pick(ROUNDING_MODES), wagesDollars: rng.pick([40_000, 50_000, 60_000]) }),
      check: ({ roundingMode, wagesDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          primaryAge: 40,
          spouseAge: 66,
          spouseBlind: true,
          spouseClaimable: true,
          state: "CA",
          roundingMode,
          w2s: [
            { id: "w", owner: "primary", employer: "E", state: "CA", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 },
            {
              id: "ws",
              owner: "spouse",
              employer: "E",
              state: "CA",
              box1WagesCents: 0,
              box2FedWithheldCents: 0,
              box12: [{ code: "W" as const, amountCents: d(4_000) }],
            },
          ],
        };
        const res = calculateReturn(base);
        expect(res.invariants).toEqual([]);
        expect(line(res.state.lines, "16")).toBe(0);
        expect(line(res.state.lines, "17")).toBe(line(res.state.lines, "13"));
        expect(line(res.state.lines, "32")).toBe(d(306));
        const baseline = calculateReturn({
          ...base,
          spouseAge: undefined,
          spouseBlind: undefined,
          spouseClaimable: undefined,
          w2s: (base.w2s ?? []).slice(0, 1),
        });
        expect(baseline.invariants).toEqual([]);
        expect(line(baseline.state.lines, "32")).toBe(d(306));
        expect(line(res.state.lines, "17")).toBe(line(baseline.state.lines, "17"));
        expect(line(res.state.lines, "19")).toBe(line(baseline.state.lines, "19"));
        expect(line(res.state.lines, "32")).toBe(line(baseline.state.lines, "32"));
        expect(res.state.totalTaxCents).toBe(baseline.state.totalTaxCents);
      },
    });
  });
});
