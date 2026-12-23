import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CAPITAL_LOT_LIMIT_MESSAGE, CapitalLotLimitError } from "../../src/pipeline/capital-lot-limit.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type CapitalLot, MAX_CAPITAL_LOTS } from "../../src/tax/core/schemas.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";

function makeSyntheticLot(index: number, accountId = "ACCT-99887766"): CapitalLot {
  return {
    id: `lot-${index}`,
    source: "1099-b",
    broker: "Fidelity",
    accountId,
    description: `TICKER-${index}`,
    dateAcquired: "2024-01-15",
    dateSold: "2025-02-01",
    proceedsCents: 20_000 + index,
    costBasisCents: 10_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    reportedOn1099B: true,
  };
}

describe("capital lot limit enforcement in draft merges", () => {
  it("enforces MAX_CAPITAL_LOTS in mergeDraftBatch and mergeIngestBatch while allowing exact-limit merges and replays", () => {
    const baseLots = Array.from({ length: 3_000 }, (_, i) => makeSyntheticLot(i));
    const baseInput = { taxYear: 2025 as const, filingStatus: "single" as const, state: "NC" as const, capitalLots: baseLots };
    const baseFile = new File(["a"], "acct-a.csv", { type: "text/csv", lastModified: 1_700_000_000_001 });
    const nextFile = new File(["b"], "acct-b.csv", { type: "text/csv", lastModified: 1_700_000_000_002 });

    const oversizedIncoming = Array.from({ length: 2_001 }, (_, i) => makeSyntheticLot(3_000 + i));
    expect(() =>
      mergeDraftBatch(
        { taxInput: baseInput, audit: [], fileKeys: ["acct-a.csv"], importWarnings: [], totalCostUsd: 0 },
        { taxInput: { ...baseInput, capitalLots: oversizedIncoming }, fileKeys: ["acct-b.csv"] },
      ),
    ).toThrow(CapitalLotLimitError);
    expect(() =>
      mergeIngestBatch(
        { taxInput: baseInput, audit: [], importSources: { files: [baseFile] }, importWarnings: [], totalCostUsd: 0 },
        { taxInput: { ...baseInput, capitalLots: oversizedIncoming }, files: [nextFile] },
      ),
    ).toThrow(CAPITAL_LOT_LIMIT_MESSAGE);
    expect(baseInput.capitalLots).toHaveLength(3_000);

    const exactIncoming = Array.from({ length: MAX_CAPITAL_LOTS - 3_000 }, (_, i) => makeSyntheticLot(3_000 + i));
    const exactDraft = mergeDraftBatch(
      { taxInput: baseInput, audit: [], fileKeys: ["acct-a.csv"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...baseInput, capitalLots: exactIncoming }, fileKeys: ["acct-b.csv"] },
    );
    expect(exactDraft.taxInput.capitalLots).toHaveLength(MAX_CAPITAL_LOTS);
    const exactUi = mergeIngestBatch(
      { taxInput: baseInput, audit: [], importSources: { files: [baseFile] }, importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...baseInput, capitalLots: exactIncoming }, files: [nextFile] },
    );
    expect(exactUi.taxInput.capitalLots).toHaveLength(MAX_CAPITAL_LOTS);

    const replayedDraft = mergeDraftBatch(
      { taxInput: baseInput, audit: [], fileKeys: ["acct-a.csv"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...baseInput, capitalLots: baseLots }, fileKeys: ["acct-a.csv"] },
    );
    expect(replayedDraft.taxInput.capitalLots).toHaveLength(3_000);
    expect(replayedDraft.stats.duplicatesSkipped).toBe(3_000);

    const verifiedOverlapIncoming = [...baseLots.slice(0, 1_000), ...Array.from({ length: 1_500 }, (_, i) => makeSyntheticLot(3_000 + i))];
    const dedupedDraft = mergeDraftBatch(
      { taxInput: baseInput, audit: [], fileKeys: ["acct-a.csv"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...baseInput, capitalLots: verifiedOverlapIncoming }, fileKeys: ["acct-b.csv"] },
    );
    expect(dedupedDraft.taxInput.capitalLots).toHaveLength(4_500);
    expect(dedupedDraft.stats.duplicatesSkipped).toBe(1_000);
  });

  it("property: mergeDraftBatch enforces MAX_CAPITAL_LOTS on post-deduplication lot count", () => {
    const pool = Array.from({ length: MAX_CAPITAL_LOTS + 20 }, (_, i) => makeSyntheticLot(i, "ACCT-12345678"));

    fc.assert(
      fc.property(
        fc.integer({ min: MAX_CAPITAL_LOTS - 10, max: MAX_CAPITAL_LOTS }),
        fc.integer({ min: 0, max: 15 }),
        fc.integer({ min: 0, max: 10 }),
        (baseCount, distinctIncoming, duplicateIncoming) => {
          const baseLots = pool.slice(0, baseCount);
          const incomingLots = [
            ...pool.slice(0, Math.min(duplicateIncoming, baseCount)),
            ...pool.slice(baseCount, baseCount + distinctIncoming),
          ];
          const run = () =>
            mergeDraftBatch(
              {
                taxInput: { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: baseLots },
                audit: [],
                fileKeys: ["a.csv"],
                importWarnings: [],
                totalCostUsd: 0,
              },
              { taxInput: { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: incomingLots }, fileKeys: ["b.csv"] },
            );
          if (baseCount + distinctIncoming > MAX_CAPITAL_LOTS) {
            expect(run).toThrow(CapitalLotLimitError);
          } else {
            expect(run().taxInput.capitalLots).toHaveLength(baseCount + distinctIncoming);
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});
