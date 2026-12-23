import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import type { FilingStatus } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { orKidsCreditCents } from "../../src/tax/states/jurisdictions/or.js";
import { runProperty } from "../helpers/property-harness.js";

function independentOrKidsOracle(
  qualifyingIncomeCents: number,
  year: 2023 | 2024 | 2025 | 2026,
  filingStatus: FilingStatus,
  childrenUnder6: number,
): number {
  if (filingStatus === "mfs" || childrenUnder6 <= 0) return 0;
  const paramsByYear = {
    2023: { perChild: 100_000, start: 2_500_000, end: 3_000_000 },
    2024: { perChild: 100_000, start: 2_575_000, end: 3_075_000 },
    2025: { perChild: 105_000, start: 2_655_000, end: 3_155_000 },
    2026: { perChild: 105_000, start: 2_725_000, end: 3_225_000 },
  };
  const { perChild, start, end } = paramsByYear[year];
  const maxCreditCents = Math.min(childrenUnder6, 5) * perChild;
  if (qualifyingIncomeCents <= start) return maxCreditCents;
  if (qualifyingIncomeCents >= end) return 0;
  const excessCents = qualifyingIncomeCents - start;
  const pctPoints = Math.floor((excessCents * 100 + 250_000) / 500_000);
  const reductionCents = Math.floor((maxCreditCents * pctPoints + 50) / 100);
  return Math.max(0, maxCreditCents - reductionCents);
}

function baseOrReturn(taxYear: 2025 | 2026, filingStatus: FilingStatus, wagesCents: number, extra: Record<string, unknown> = {}) {
  return calculateReturn({
    taxYear,
    filingStatus,
    state: "OR",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", employer: "Example Co", owner: "primary", state: "OR", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  });
}

describe("Oregon 2026 draft Kids Credit phaseout and QSBS add-back", () => {
  it("property: matches worksheet line-7 two-decimal rounding oracle across 2023-2026", () => {
    const math = makeLineMath("cents");
    const years = [2023, 2024, 2025, 2026] as const;
    const starts = { 2023: 2_500_000, 2024: 2_575_000, 2025: 2_655_000, 2026: 2_725_000 };
    runProperty({
      name: "OR Kids Credit worksheet line-7 two-decimal rounding (2023-2026)",
      runs: 240,
      baseSeed: 0x04_2026_01,
      generate: (rng) => {
        const year = rng.pick(years);
        const start = starts[year];
        const filingStatus = rng.pick(["single", "mfj", "hoh", "mfs"] as const);
        const childrenUnder6 = rng.int(0, 7);
        const bucket = rng.int(0, 3);
        const qualifyingIncomeCents =
          bucket === 0
            ? rng.int(0, start)
            : bucket === 1
              ? rng.int(start + 1, start + 499_999)
              : bucket === 2
                ? start + rng.pick([2_499, 2_500, 7_499, 7_500, 250_000, 497_499, 497_500])
                : rng.int(start + 500_000, start + 3_000_000);
        return { year, filingStatus, childrenUnder6, qualifyingIncomeCents };
      },
      check: ({ year, filingStatus, childrenUnder6, qualifyingIncomeCents }) => {
        const actual = orKidsCreditCents(qualifyingIncomeCents, year, filingStatus, childrenUnder6, math);
        const expected = independentOrKidsOracle(qualifyingIncomeCents, year, filingStatus, childrenUnder6);
        expect(actual).toBe(expected);
      },
    });
    expect(orKidsCreditCents(2_725_000 + 2_499, 2026, "single", 1, math)).toBe(105_000);
    expect(orKidsCreditCents(2_725_000 + 2_500, 2026, "single", 1, math)).toBe(103_950);
    expect(orKidsCreditCents(2_725_000 + 497_500, 2026, "single", 1, math)).toBe(0);
    expect(orKidsCreditCents(2_575_000 + 2_499, 2024, "single", 1, math)).toBe(100_000);
    expect(orKidsCreditCents(2_575_000 + 2_500, 2024, "single", 1, math)).toBe(99_000);
    expect(orKidsCreditCents(2_655_000 + 2_500, 2025, "single", 1, math)).toBe(103_950);
  });

  it("property: combines Line 8 additions when both out-of-state muni interest and 2026 QSBS add-back apply", () => {
    runProperty({
      name: "OR 2026 single Line 8 row for muni interest + QSBS add-back",
      runs: 40,
      baseSeed: 0x04_2026_03,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: d(rng.int(40_000, 120_000)),
        muniCents: d(rng.int(500, 8_000)),
        qsbsGainCents: d(rng.int(1_000, 25_000)),
      }),
      check: ({ filingStatus, wagesCents, muniCents, qsbsGainCents }) => {
        const result = baseOrReturn(2026, filingStatus, wagesCents, {
          form1099Ints: [
            { id: "muni-1", payer: "Out of State Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniCents, inStateMuniPct: 0 },
          ],
          capitalLots: [
            {
              id: "qsbs-muni",
              source: "1099-b" as const,
              broker: "Example Broker",
              owner: "primary" as const,
              description: "QualCo Founder Shares",
              term: "long" as const,
              dateAcquired: "2018-03-01",
              dateSold: "2026-06-15",
              proceedsCents: d(5_000) + qsbsGainCents,
              costBasisCents: d(5_000),
              basisReportedToIrs: true,
              isQsbs: true,
              qsbsIssuer: "QualCo",
              qsbsAcquiredDate: "2018-03-01",
            },
          ],
        });
        const line8Rows = result.state.lines.filter((l) => l.line === "8");
        expect(line8Rows).toHaveLength(1);
        expect(line8Rows[0]?.amountCents).toBe(muniCents + qsbsGainCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: includes 2026 QSBS add-back in Oregon part-year and nonresident worldwide income (Line 34F)", () => {
    runProperty({
      name: "OR 2026 part-year and nonresident QSBS add-back",
      runs: 40,
      baseSeed: 0x04_2026_04,
      generate: (rng) => ({
        residency: rng.pick(["part_year", "nonresident"] as const),
        ratio: rng.int(10, 90) / 100,
        wagesCents: d(rng.int(50_000, 120_000)),
        qsbsGainCents: d(rng.int(5_000, 40_000)),
      }),
      check: ({ residency, ratio, wagesCents, qsbsGainCents }) => {
        const partYearStates = [{ state: "OR" as const, residency, apportionmentRatio: ratio }];
        const base = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          state: "OR",
          roundingMode: "cents",
          partYearStates,
          w2s: [{ id: "w2-1", employer: "Example Co", owner: "primary", state: "OR", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        });
        const withQsbs = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          state: "OR",
          roundingMode: "cents",
          partYearStates,
          w2s: [{ id: "w2-1", employer: "Example Co", owner: "primary", state: "OR", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          capitalLots: [
            {
              id: "qsbs-pynr",
              source: "1099-b" as const,
              broker: "Example Broker",
              owner: "primary" as const,
              description: "QualCo Founder Shares",
              term: "long" as const,
              dateAcquired: "2018-03-01",
              dateSold: "2026-06-15",
              proceedsCents: d(2_000) + qsbsGainCents,
              costBasisCents: d(2_000),
              isQsbs: true,
              qsbsIssuer: "QualCo",
              qsbsAcquiredDate: "2018-03-01",
            },
          ],
        });
        const baseRow = base.stateReturns?.find((r) => r.code === "OR");
        const qsbsRow = withQsbs.stateReturns?.find((r) => r.code === "OR");
        const base34F = baseRow?.lines.find((l) => l.line === "34F")?.amountCents ?? 0;
        const qsbs34F = qsbsRow?.lines.find((l) => l.line === "34F")?.amountCents ?? 0;
        expect(qsbs34F - base34F).toBe(qsbsGainCents);
        expect(qsbsRow?.formName).toBe(residency === "part_year" ? "Form OR-40-P" : "Form OR-40-N");
        expect(withQsbs.invariants).toEqual([]);
      },
    });
  });

  it("property: adds back excluded IRC 1202 QSBS gain in 2026 but not in 2025", () => {
    runProperty({
      name: "OR 2026 QSBS add-back to Oregon taxable income and Line 8",
      runs: 60,
      baseSeed: 0x04_2026_02,
      generate: (rng) => {
        const filingStatus = rng.pick(["single", "mfj", "hoh"] as const);
        const wagesCents = d(rng.int(35_000, 120_000));
        const basisCents = d(rng.int(1_000, 20_000));
        const gainCents = d(rng.int(5_000, 100_000));
        return { filingStatus, wagesCents, basisCents, gainCents };
      },
      check: ({ filingStatus, wagesCents, basisCents, gainCents }) => {
        const qsbsLot = {
          id: "qsbs-1",
          source: "1099-b" as const,
          broker: "Example Broker",
          owner: "primary" as const,
          description: "QualCo Founder Shares",
          term: "long" as const,
          dateAcquired: "2018-03-01",
          dateSold: "2026-06-15",
          proceedsCents: basisCents + gainCents,
          costBasisCents: basisCents,
          basisReportedToIrs: true,
          isQsbs: true,
          qsbsIssuer: "QualCo",
          qsbsIssuerState: "OR" as const,
          qsbsAcquiredDate: "2018-03-01",
        };
        const base2026 = baseOrReturn(2026, filingStatus, wagesCents);
        const withQsbs2026 = baseOrReturn(2026, filingStatus, wagesCents, { capitalLots: [qsbsLot] });
        expect(withQsbs2026.federal.qsbs?.totalExcludedGainCents).toBe(gainCents);
        expect(withQsbs2026.federal.agiCents).toBe(base2026.federal.agiCents);
        const line8Qsbs = withQsbs2026.state.lines.find((l) => l.line === "8" && l.label.includes("QSBS"));
        expect(line8Qsbs?.amountCents).toBe(gainCents);
        expect(withQsbs2026.state.taxableIncomeCents - base2026.state.taxableIncomeCents).toBe(gainCents);
        expect(withQsbs2026.invariants).toEqual([]);

        const base2025 = baseOrReturn(2025, filingStatus, wagesCents);
        const withQsbs2025 = baseOrReturn(2025, filingStatus, wagesCents, { capitalLots: [{ ...qsbsLot, dateSold: "2025-06-15" }] });
        expect(withQsbs2025.federal.qsbs?.totalExcludedGainCents).toBe(gainCents);
        expect(withQsbs2025.state.taxableIncomeCents).toBe(base2025.state.taxableIncomeCents);
        expect(withQsbs2025.state.lines.some((l) => l.label.includes("QSBS"))).toBe(false);
        expect(withQsbs2025.invariants).toEqual([]);
      },
    });
  });

  it("reduces the 2026 Oregon Kids Credit when excluded QSBS gain pushes qualifying income into the phaseout band", () => {
    const child = [{ age: 3, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true }];
    const wagesOnly = baseOrReturn(2026, "mfj", d(25_000), {
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: child },
    });
    expect(wagesOnly.state.lines.find((l) => l.line === "35")?.amountCents).toBe(d(1_050));

    const withQsbs = baseOrReturn(2026, "mfj", d(25_000), {
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: child },
      capitalLots: [
        {
          id: "qsbs-phaseout",
          source: "1099-b" as const,
          broker: "Example Broker",
          owner: "primary" as const,
          description: "SeedCo QSBS",
          term: "long" as const,
          dateAcquired: "2019-01-10",
          dateSold: "2026-04-10",
          proceedsCents: d(6_000),
          costBasisCents: d(1_000),
          basisReportedToIrs: true,
          isQsbs: true,
          qsbsIssuer: "SeedCo",
          qsbsIssuerState: "OR" as const,
          qsbsAcquiredDate: "2019-01-10",
        },
      ],
    });
    expect(withQsbs.federal.qsbs?.totalExcludedGainCents).toBe(d(5_000));
    expect(withQsbs.federal.agiCents).toBe(d(25_000));
    const expected = independentOrKidsOracle(d(30_000), 2026, "mfj", 1);
    expect(expected).toBe(d(472.5));
    expect(withQsbs.state.lines.find((l) => l.line === "35")?.amountCents).toBe(expected);
    expect(withQsbs.invariants).toEqual([]);
  });
});
