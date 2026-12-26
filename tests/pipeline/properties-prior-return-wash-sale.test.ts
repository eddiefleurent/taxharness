import { expect, it } from "vitest";
import { mergePriorReturnSummaries } from "../../src/pipeline/prior-return.js";
import { normalizePriorSummary } from "../../src/tax/prior-return-summary.js";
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
