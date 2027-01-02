import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

export function verifyDisjointCarryforwardBatchMerge(): void {
  const disjointBase = {
    taxInput: {
      taxYear: 2025 as const,
      carryoverLedger: {
        version: 1 as const,
        sourceYear: 2024,
        provenance: "calculated" as const,
        entries: [{ kind: "shortTerm" as const, amountCents: 100_000, originYear: 2024, provenance: "calculated" as const }],
        expectedDocuments: [{ form: "brokerage" as const, issuer: "Acme Brokerage" }],
        warnings: [],
      },
      foreignTaxCreditVintages: [{ taxYear: 2023, amountCents: 25_000, basket: "passive" as const }],
    },
    audit: [],
    importWarnings: [],
    totalCostUsd: 0,
  };
  const disjointBatch = {
    taxInput: {
      taxYear: 2025 as const,
      carryoverLedger: {
        version: 1 as const,
        sourceYear: 2024,
        provenance: "calculated" as const,
        entries: [{ kind: "qbi" as const, amountCents: 75_000, originYear: 2024, provenance: "calculated" as const }],
        expectedDocuments: [{ form: "primaryW2" as const, issuer: "Beta Corp" }],
        warnings: [],
      },
      foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: 40_000, basket: "general" as const }],
    },
    files: [new File(["pdf2"], "carryforward-2.pdf", { lastModified: 1_700_000_000_500 })],
  };
  const disjointMerged = mergeIngestBatch(disjointBase, disjointBatch);
  const mergedKinds = disjointMerged.taxInput.carryoverLedger?.entries.map((e) => e.kind) ?? [];
  assert(
    mergedKinds.includes("shortTerm") && mergedKinds.includes("qbi") && mergedKinds.length === 2,
    "mergeIngestBatch dropped distinct incoming carryoverLedger rows",
  );
  assert(
    (disjointMerged.taxInput.carryoverLedger?.expectedDocuments.length ?? 0) === 2,
    "mergeIngestBatch dropped distinct incoming expectedDocuments",
  );
  const mergedVintages = disjointMerged.taxInput.foreignTaxCreditVintages ?? [];
  assert(
    mergedVintages.length === 2 &&
      mergedVintages.some((v) => v.basket === "passive" && v.taxYear === 2023 && v.amountCents === 25_000) &&
      mergedVintages.some((v) => v.basket === "general" && v.taxYear === 2024 && v.amountCents === 40_000),
    "mergeIngestBatch dropped distinct incoming foreignTaxCreditVintages",
  );
  const disjointRemerged = mergeIngestBatch(disjointMerged, disjointBatch);
  assert(disjointRemerged.stats.changed === false, "disjoint carryforward batch re-merge was not idempotent");
}
