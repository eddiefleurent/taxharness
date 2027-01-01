import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { d } from "../../src/tax/core/params-years.js";
import { type FilingStatus, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function qsbsLot(overrides: Record<string, unknown>) {
  return {
    id: "qsbs-lot",
    source: "1099-b" as const,
    broker: "Carta",
    description: "Acme Corp QSBS",
    symbol: "ACME",
    term: "long" as const,
    dateAcquired: "2008-06-01",
    dateSold: "2025-06-01",
    proceedsCents: d(10_000_000),
    costBasisCents: d(10_000),
    isQsbs: true,
    ...overrides,
  };
}

describe("IRC §1202(b)(1)(A) prior eligible gain per-issuer dollar cap", () => {
  it("property: legacy prior exclusion on a 100% lot warns once for the shared issuer in either sale order", () => {
    const full = qsbsLot({ id: "full", dateAcquired: "2018-06-01", qsbsPriorExcludedCents: d(2_000_000) });
    const partial = qsbsLot({ id: "partial", dateAcquired: "2009-06-01" });
    for (const capitalLots of [
      [full, partial],
      [partial, full],
    ]) {
      const result = calculateReturn(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", capitalLots }));
      expect(result.warnings.filter((w) => w.code === "QSBS_LEGACY_PRIOR_EXCLUDED_USED")).toHaveLength(1);
      expect(result.federal.qsbs?.totalEligibleGainCents).toBe(d(8_000_000));
    }
  });

  it("property: multi-year 50%/75% and mixed-tier sales cannot exceed statutory pre-OBBBA or post-OBBBA dollar cap", () => {
    const regimes: Array<{
      filingStatus: FilingStatus;
      capCents: number;
      taxYear: 2025 | 2026;
      priorAcquired: string;
      priorSold: string;
      currentAcquired: string;
      currentSold: string;
    }> = [
      {
        filingStatus: "single",
        capCents: d(10_000_000),
        taxYear: 2025,
        priorAcquired: "2008-06-01",
        priorSold: "2024-06-01",
        currentAcquired: "2008-06-01",
        currentSold: "2025-06-01",
      },
      {
        filingStatus: "mfj",
        capCents: d(10_000_000),
        taxYear: 2025,
        priorAcquired: "2009-06-01",
        priorSold: "2024-06-01",
        currentAcquired: "2009-06-01",
        currentSold: "2025-06-01",
      },
      {
        filingStatus: "mfs",
        capCents: d(5_000_000),
        taxYear: 2025,
        priorAcquired: "2008-06-01",
        priorSold: "2024-06-01",
        currentAcquired: "2008-06-01",
        currentSold: "2025-06-01",
      },
      {
        filingStatus: "single",
        capCents: d(10_000_000),
        taxYear: 2025,
        priorAcquired: "2008-06-01",
        priorSold: "2024-06-01",
        currentAcquired: "2018-01-15",
        currentSold: "2025-06-01",
      },
      {
        filingStatus: "mfs",
        capCents: d(5_000_000),
        taxYear: 2025,
        priorAcquired: "2009-06-01",
        priorSold: "2024-06-01",
        currentAcquired: "2018-01-15",
        currentSold: "2025-06-01",
      },
      {
        filingStatus: "single",
        capCents: d(15_000_000),
        taxYear: 2026,
        priorAcquired: "2025-07-05",
        priorSold: "2028-07-05",
        currentAcquired: "2025-07-05",
        currentSold: "2029-07-05",
      },
      {
        filingStatus: "mfs",
        capCents: d(7_500_000),
        taxYear: 2026,
        priorAcquired: "2025-07-05",
        priorSold: "2028-07-05",
        currentAcquired: "2025-07-05",
        currentSold: "2030-07-05",
      },
    ];

    runProperty({
      name: "multi-year QSBS sales match same-year two-lot cap conservation",
      runs: 28,
      baseSeed: 0x1202_2026,
      generate: (rng) => ({
        regimeIdx: rng.int(0, regimes.length - 1),
        priorGainMillions: rng.int(2, 12),
        currentGainMillions: rng.int(2, 12),
      }),
      check: ({ regimeIdx, priorGainMillions, currentGainMillions }) => {
        const regime = regimes[regimeIdx]!;
        const basisCents = 0;
        const priorGainCents = d(priorGainMillions * 1_000_000);
        const currentGainCents = d(currentGainMillions * 1_000_000);

        const year1 = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: regime.taxYear,
            filingStatus: regime.filingStatus,
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                id: "yr1",
                qsbsAcquiredDate: regime.priorAcquired,
                dateSold: regime.priorSold,
                costBasisCents: basisCents,
                proceedsCents: basisCents + priorGainCents,
              }),
            ],
          }),
        );

        const year1Eligible = year1.federal.qsbs?.totalEligibleGainCents ?? 0;

        const year2 = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: regime.taxYear,
            filingStatus: regime.filingStatus,
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                id: "yr2",
                qsbsAcquiredDate: regime.currentAcquired,
                dateSold: regime.currentSold,
                costBasisCents: basisCents,
                proceedsCents: basisCents + currentGainCents,
                qsbsPriorEligibleGainCents: year1Eligible,
              }),
            ],
          }),
        );

        const combinedSameYear = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: regime.taxYear,
            filingStatus: regime.filingStatus,
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                id: "yr1",
                qsbsAcquiredDate: regime.priorAcquired,
                dateSold: regime.priorSold,
                costBasisCents: basisCents,
                proceedsCents: basisCents + priorGainCents,
              }),
              qsbsLot({
                id: "yr2",
                qsbsAcquiredDate: regime.currentAcquired,
                dateSold: regime.currentSold,
                costBasisCents: basisCents,
                proceedsCents: basisCents + currentGainCents,
              }),
            ],
          }),
        );

        const year2Eligible = year2.federal.qsbs?.totalEligibleGainCents ?? 0;
        expect(year1Eligible + year2Eligible).toBeLessThanOrEqual(regime.capCents);
        expect(year1Eligible + year2Eligible).toBe(combinedSameYear.federal.qsbs?.totalEligibleGainCents);
        expect((year1.federal.qsbs?.totalExcludedGainCents ?? 0) + (year2.federal.qsbs?.totalExcludedGainCents ?? 0)).toBe(
          combinedSameYear.federal.qsbs?.totalExcludedGainCents,
        );
        expect((year1.federal.qsbs?.total28RateGainCents ?? 0) + (year2.federal.qsbs?.total28RateGainCents ?? 0)).toBe(
          combinedSameYear.federal.qsbs?.total28RateGainCents,
        );
        expect(year2.warnings.some((w) => w.code === "QSBS_LEGACY_PRIOR_EXCLUDED_USED")).toBe(false);
        expect(year2.invariants).toEqual([]);
      },
    });
  });

  it("property: 10x aggregate basis cap prong survives dollar cap exhaustion across 50%, 75%, and 100% tiers", () => {
    const tiers: Array<[string, 50 | 75 | 100]> = [
      ["2008-06-01", 50],
      ["2009-06-01", 75],
      ["2018-06-01", 100],
    ];
    runProperty({
      name: "10x aggregate basis cap survives exhausted dollar cap on all tiers",
      runs: 18,
      baseSeed: 0x1202_2027,
      generate: (rng) => ({ tierIdx: rng.int(0, tiers.length - 1), basisMillions: rng.int(2, 5), mfs: rng.bool() }),
      check: ({ tierIdx, basisMillions, mfs }) => {
        const [acquiredDate, pct] = tiers[tierIdx]!;
        const basisCents = d(basisMillions * 1_000_000);
        const tenXBasisCents = basisCents * 10;
        const gainCents = tenXBasisCents + d(3_000_000);
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: mfs ? "mfs" : "single",
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                dateAcquired: acquiredDate,
                costBasisCents: basisCents,
                proceedsCents: basisCents + gainCents,
                qsbsPriorEligibleGainCents: d(15_000_000),
              }),
            ],
          }),
        );
        const expectedExcluded = (tenXBasisCents * pct) / 100;
        expect(result.federal.qsbs?.totalEligibleGainCents).toBe(tenXBasisCents);
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(expectedExcluded);
        expect(result.federal.qsbs?.total28RateGainCents).toBe(tenXBasisCents - expectedExcluded);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: prefers qsbsPriorEligibleGainCents when both prior fields appear and warns on legacy fallback at every tier", () => {
    runProperty({
      name: "qsbsPriorEligibleGainCents precedence and legacy qsbsPriorExcludedCents advisory warning",
      runs: 18,
      baseSeed: 0x1202_2028,
      generate: (rng) => ({ tier: rng.int(0, 2), priorEligibleMillions: rng.int(0, 9), legacyExcludedMillions: rng.int(1, 5) }),
      check: ({ tier, priorEligibleMillions, legacyExcludedMillions }) => {
        const acquiredDate = tier === 0 ? "2008-06-01" : tier === 1 ? "2009-06-01" : "2018-06-01";
        const priorEligibleCents = d(priorEligibleMillions * 1_000_000);
        const legacyExcludedCents = d(legacyExcludedMillions * 1_000_000);
        const basisCents = d(10_000);
        const gainCents = d(12_000_000);

        const withBoth = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                dateAcquired: acquiredDate,
                costBasisCents: basisCents,
                proceedsCents: basisCents + gainCents,
                qsbsPriorEligibleGainCents: priorEligibleCents,
                qsbsPriorExcludedCents: legacyExcludedCents,
              }),
            ],
          }),
        );

        const withNewOnly = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                dateAcquired: acquiredDate,
                costBasisCents: basisCents,
                proceedsCents: basisCents + gainCents,
                qsbsPriorEligibleGainCents: priorEligibleCents,
              }),
            ],
          }),
        );

        expect(withBoth.federal.qsbs).toEqual(withNewOnly.federal.qsbs);
        expect(withBoth.warnings.some((w) => w.code === "QSBS_LEGACY_PRIOR_EXCLUDED_USED")).toBe(false);
        expect(withBoth.invariants).toEqual([]);

        const withLegacyOnly = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              qsbsLot({
                dateAcquired: acquiredDate,
                costBasisCents: basisCents,
                proceedsCents: basisCents + gainCents,
                qsbsPriorExcludedCents: legacyExcludedCents,
              }),
            ],
          }),
        );

        expect(withLegacyOnly.warnings.some((w) => w.code === "QSBS_LEGACY_PRIOR_EXCLUDED_USED")).toBe(true);
        expect(withLegacyOnly.invariants).toEqual([]);
      },
    });
  });

  it("property: Form 6251 AMT preference reflects capped exclusion when prior eligible gain reduces remaining dollar cap", () => {
    runProperty({
      name: "Form 6251 Line 3 QSBS AMT preference tracks remaining dollar cap after prior eligible gain",
      runs: 12,
      baseSeed: 0x1202_2029,
      generate: (rng) => ({ is75: rng.bool(), priorEligibleMillions: rng.int(4, 9) }),
      check: ({ is75, priorEligibleMillions }) => {
        const pct = is75 ? 75 : 50;
        const acquiredDate = is75 ? "2009-06-01" : "2008-06-01";
        const priorEligibleCents = d(priorEligibleMillions * 1_000_000);
        const remainingCapCents = d(10_000_000) - priorEligibleCents;
        const basisCents = d(10_000);
        const gainCents = d(10_000_000);
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: d(800_000), box2FedWithheldCents: 0 }],
          capitalLots: [
            qsbsLot({
              dateAcquired: acquiredDate,
              costBasisCents: basisCents,
              proceedsCents: basisCents + gainCents,
              qsbsPriorEligibleGainCents: priorEligibleCents,
            }),
          ],
        });
        const result = calculateReturn(input);
        const expectedExcluded = (remainingCapCents * pct) / 100;
        const expectedAmtPref = (expectedExcluded * 7) / 100;
        expect(result.federal.qsbs?.totalEligibleGainCents).toBe(remainingCapCents);
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(expectedExcluded);
        expect(result.federal.qsbs?.totalAmtPreferenceCents).toBe(expectedAmtPref);
        expect(result.federal.form6251?.qsbsAmtPreferenceCents).toBe(expectedAmtPref);
        const f6251 = mapForm6251Fields(input, result);
        expect(f6251.text[FORM_6251_FIELDS.line3OtherAdjustments]).toBe(formatIrsDollarString(expectedAmtPref, "cents"));
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
