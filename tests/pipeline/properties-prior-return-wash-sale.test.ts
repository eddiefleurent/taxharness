import { expect, it } from "vitest";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "../../src/pipeline/prior-return.js";
import { normalizePriorSummary, PriorYearReturnSummarySchema } from "../../src/tax/prior-return-summary.js";
import { runProperty } from "../helpers/property-harness.js";

it("retains deferred wash-sale evidence once regardless of same-year document order", () => {
  runProperty({
    name: "prior summary deferred wash-sale fidelity",
    baseSeed: 53359,
    runs: 32,
    generate: (rng) => rng.int(1, 999_999),
    check: (basisAdjustmentCents) => {
      const page = normalizePriorSummary({ priorTaxYear: 2025, totalTaxCents: 12345 });
      const evidence = {
        deferredWashSaleBasisCents: basisAdjustmentCents,
        deferredWashSaleLots: [
          {
            acquisitionId: "buy",
            lossLotId: "sale",
            securityKey: "TEST",
            microShares: 1000000,
            basisAdjustmentCents,
            tackedAcquiredDate: "2025-01-02",
          },
        ],
      };
      const snapshot = normalizePriorSummary({ source: "carryforward_json", priorTaxYear: 2025, ...evidence });
      const older = normalizePriorSummary({ ...snapshot, priorTaxYear: 2024 });
      for (const batch of [
        [page, snapshot],
        [snapshot, page],
        [page, snapshot, snapshot],
      ]) {
        expect(mergePriorReturnSummaries(batch)?.summary).toMatchObject({ ...evidence, totalTaxCents: 12345 });
      }
      expect(mergePriorReturnSummaries([older, page])?.summary).toEqual({ ...page, hadBrokerage: true });
    },
  });
});

it("merges distinct same-year wash-sale lots across permutations, deduplicates snapshots, and preserves basis-only max and schema cap", () => {
  runProperty({
    name: "multi-summary wash-sale lot merge and deduplication",
    baseSeed: 53360,
    runs: 50,
    generate: (rng) => ({
      basisA: rng.int(1, 500_000),
      basisB: rng.int(1, 500_000),
      basisC: rng.int(1, 500_000),
      sharesA: rng.int(1, 5_000_000),
      sharesB: rng.int(1, 5_000_000),
      includeReplacementDate: rng.bool(),
    }),
    check: ({ basisA, basisB, basisC, sharesA, sharesB, includeReplacementDate }) => {
      const lotA = {
        acquisitionId: "acq-a",
        lossLotId: "loss-a",
        securityKey: "AAPL",
        microShares: sharesA,
        basisAdjustmentCents: basisA,
        tackedAcquiredDate: "2025-01-10",
        ...(includeReplacementDate ? { replacementAcquiredDate: "2025-02-01" } : {}),
      };
      const lotB = {
        acquisitionId: "acq-b",
        lossLotId: "loss-b",
        securityKey: "MSFT",
        microShares: sharesB,
        basisAdjustmentCents: basisB,
        tackedAcquiredDate: "2025-03-15",
      };
      const lotC = { ...lotA, replacementAcquiredDate: includeReplacementDate ? "2025-02-05" : "2025-02-01", basisAdjustmentCents: basisC };
      const s1 = normalizePriorSummary({
        source: "carryforward_json",
        priorTaxYear: 2025,
        deferredWashSaleBasisCents: basisA,
        deferredWashSaleLots: [lotA],
      });
      const s2 = normalizePriorSummary({
        source: "carryforward_json",
        priorTaxYear: 2025,
        deferredWashSaleBasisCents: basisB,
        deferredWashSaleLots: [lotB],
      });
      const s3 = normalizePriorSummary({
        source: "carryforward_json",
        priorTaxYear: 2025,
        deferredWashSaleBasisCents: basisC,
        deferredWashSaleLots: [lotC],
      });
      const expectedTotal = Number(BigInt(basisA) + BigInt(basisB) + BigInt(basisC));
      const permutations = [
        [s1, s2, s3],
        [s3, s2, s1],
        [s2, s1, s3, s1, s2],
      ];
      const baseline = mergePriorReturnSummaries(permutations[0] ?? []);
      expect(baseline?.summary.deferredWashSaleBasisCents).toBe(expectedTotal);
      expect(baseline?.summary.deferredWashSaleLots?.length).toBe(3);
      for (const batch of permutations) {
        const merged = mergePriorReturnSummaries(batch);
        expect(merged?.summary.deferredWashSaleBasisCents).toBe(expectedTotal);
        expect(merged?.summary.deferredWashSaleLots).toEqual(baseline?.summary.deferredWashSaleLots);
        expect(PriorYearReturnSummarySchema.parse(merged?.summary).deferredWashSaleLots?.length).toBe(3);
      }

      const smaller = normalizePriorSummary({ priorTaxYear: 2025, deferredWashSaleBasisCents: basisA });
      const larger = normalizePriorSummary({ priorTaxYear: 2025, deferredWashSaleBasisCents: basisA + basisB });
      for (const batch of [
        [smaller, larger],
        [larger, smaller],
      ]) {
        const mergedBasisOnly = mergePriorReturnSummaries(batch);
        expect(mergedBasisOnly?.summary.deferredWashSaleBasisCents).toBe(basisA + basisB);
        expect(mergedBasisOnly?.summary.deferredWashSaleLots).toBeUndefined();
      }
    },
  });

  const makeLot = (idx: number) => ({
    acquisitionId: `acq-${idx}`,
    lossLotId: `loss-${idx}`,
    securityKey: "VTI",
    microShares: 1_000_000,
    basisAdjustmentCents: 100,
    tackedAcquiredDate: "2025-01-02",
  });
  const firstHalf = Array.from({ length: 300 }, (_, i) => makeLot(i));
  const secondHalf = Array.from({ length: 300 }, (_, i) => makeLot(i + 300));
  const capped = mergePriorReturnSummaries([
    normalizePriorSummary({ priorTaxYear: 2025, deferredWashSaleLots: firstHalf, deferredWashSaleBasisCents: 30_000 }),
    normalizePriorSummary({ priorTaxYear: 2025, deferredWashSaleLots: secondHalf, deferredWashSaleBasisCents: 30_000 }),
  ]);
  expect(capped?.summary.deferredWashSaleLots?.length).toBe(500);
  expect(capped?.summary.deferredWashSaleBasisCents).toBe(60_000);
  expect(capped?.conflicts).toEqual([]);
  expect(PriorYearReturnSummarySchema.parse(capped?.summary).deferredWashSaleLots?.length).toBe(500);
});

it("flags conflicts and emits warnings for differing wash-sale basis, filing status, and dependents including zero", () => {
  const statuses = ["single", "mfj", "mfs", "hoh"] as const;
  runProperty({
    name: "prior-return conflict detection for wash-sale basis, filing status, and dependents",
    baseSeed: 53361,
    runs: 60,
    generate: (rng) => ({
      basis1: rng.int(1, 500_000),
      basisDelta: rng.int(1, 100_000),
      statusIndex: rng.int(0, statuses.length - 1),
      dependentsNonZero: rng.int(1, 10),
    }),
    check: ({ basis1, basisDelta, statusIndex, dependentsNonZero }) => {
      const basis2 = basis1 + basisDelta;
      const status1 = statuses[statusIndex] ?? "single";
      const status2 = statuses[(statusIndex + 1) % statuses.length] ?? "mfj";
      const left = normalizePriorSummary({
        priorTaxYear: 2025,
        deferredWashSaleBasisCents: basis1,
        filingStatus: status1,
        dependentCount: 0,
      });
      const right = normalizePriorSummary({
        priorTaxYear: 2025,
        deferredWashSaleBasisCents: basis2,
        filingStatus: status2,
        dependentCount: dependentsNonZero,
      });
      const merged = mergePriorReturnSummaries([left, right]);
      expect(merged?.conflicts).toEqual([
        `deferredWashSaleBasisCents (${basis1} vs ${basis2} cents)`,
        `filingStatus (${status1} vs ${status2})`,
        `dependentCount (0 vs ${dependentsNonZero})`,
      ]);
      const warnings = priorReturnConflictWarnings(merged);
      expect(warnings.length).toBe(1);
      const message = warnings[0]?.message ?? "";
      expect(message).toContain("deferredWashSaleBasisCents");
      expect(message).toContain("filingStatus");
      expect(message).toContain("dependentCount");
      expect(message).toContain("wash-sale basis");
      expect(message).toContain("filing status");
      expect(message).toContain("dependents");

      const matching = mergePriorReturnSummaries([
        left,
        normalizePriorSummary({ priorTaxYear: 2025, deferredWashSaleBasisCents: 0, filingStatus: status1 }),
      ]);
      expect(matching?.conflicts).toEqual([]);
      expect(priorReturnConflictWarnings(matching)).toEqual([]);
    },
  });
});

const washLot = (id: string, cents: number) => ({
  acquisitionId: `acq-${id}`,
  lossLotId: `loss-${id}`,
  securityKey: "VTI",
  microShares: 1_000_000,
  basisAdjustmentCents: cents,
  tackedAcquiredDate: "2025-01-02",
});

const washSummary = (basis: number | undefined, lots: ReturnType<typeof washLot>[] = []) =>
  normalizePriorSummary({
    priorTaxYear: 2025,
    ...(basis !== undefined ? { deferredWashSaleBasisCents: basis } : {}),
    ...(lots.length > 0 ? { deferredWashSaleLots: lots } : {}),
  });

it("never lowers a reported wash-sale total and warns only when totals cannot be reconciled from lots", () => {
  runProperty({
    name: "prior-return wash-sale unitemized basis and disjoint lots",
    baseSeed: 53362,
    runs: 60,
    generate: (rng) => ({ first: rng.int(1, 500_000), second: rng.int(1, 500_000), unitemized: rng.int(1, 500_000) }),
    check: ({ first, second, unitemized }) => {
      const reported = first + unitemized;
      const partial = washSummary(reported, [washLot("a", first)]);
      for (const batch of [
        [partial, washSummary(undefined)],
        [washSummary(undefined), partial],
      ]) {
        const merged = mergePriorReturnSummaries(batch);
        expect(merged?.summary.deferredWashSaleBasisCents).toBe(reported);
        expect(merged?.conflicts).toEqual([]);
      }

      const disjoint = mergePriorReturnSummaries([washSummary(first, [washLot("a", first)]), washSummary(second, [washLot("b", second)])]);
      expect(disjoint?.summary.deferredWashSaleBasisCents).toBe(first + second);
      expect(priorReturnConflictWarnings(disjoint)).toEqual([]);

      const aboveLots = first + second + unitemized;
      const totalExceedsLots = mergePriorReturnSummaries([
        washSummary(aboveLots, [washLot("a", first)]),
        washSummary(second, [washLot("b", second)]),
      ]);
      expect(totalExceedsLots?.summary.deferredWashSaleBasisCents).toBe(aboveLots);
      expect(priorReturnConflictWarnings(totalExceedsLots).length).toBe(1);

      const totalMatchesOther = mergePriorReturnSummaries([partial, washSummary(reported, [washLot("b", reported)])]);
      expect(totalMatchesOther?.summary.deferredWashSaleBasisCents).toBe(first + reported);
      expect(priorReturnConflictWarnings(totalMatchesOther)).toEqual([]);

      const larger = reported + second;
      const lotsExceedTotal = mergePriorReturnSummaries([partial, washSummary(larger, [washLot("b", larger)])]);
      expect(lotsExceedTotal?.summary.deferredWashSaleBasisCents).toBe(first + larger);
      expect(priorReturnConflictWarnings(lotsExceedTotal).length).toBe(1);

      const overlapping = mergePriorReturnSummaries([
        washSummary(first, [washLot("a", first)]),
        washSummary(first + unitemized, [washLot("a", first + unitemized)]),
      ]);
      expect(overlapping?.conflicts).toEqual(["deferredWashSaleLots (overlapping lots disagree)"]);
    },
  });
});

it("counts an identical lot row repeated within one summary only once and raises no conflict", () => {
  runProperty({
    name: "prior-return repeated identical wash-sale lot row",
    baseSeed: 53363,
    runs: 40,
    generate: (rng) => ({ cents: rng.int(1, 500_000), other: rng.int(1, 500_000), copies: rng.int(2, 4) }),
    check: ({ cents, other, copies }) => {
      const lot = washLot("a", cents);
      const rows = Array.from({ length: copies }, () => lot);
      const single = washSummary(cents, [lot]);
      for (const repeated of [washSummary(undefined, rows), washSummary(cents, rows), washSummary(cents * copies, rows)]) {
        for (const batch of [
          [repeated, single],
          [single, repeated],
        ]) {
          const merged = mergePriorReturnSummaries(batch);
          expect(merged?.summary.deferredWashSaleLots).toEqual([lot]);
          expect(merged?.summary.deferredWashSaleBasisCents).toBe(cents);
          expect(merged?.conflicts).toEqual([]);
        }
        const disjoint = mergePriorReturnSummaries([repeated, washSummary(other, [washLot("b", other)])]);
        expect(disjoint?.summary.deferredWashSaleBasisCents).toBe(cents + other);
        expect(disjoint?.conflicts).toEqual([]);
      }
    },
  });
});
