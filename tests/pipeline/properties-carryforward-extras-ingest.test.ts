import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { DocumentImportError } from "../../src/parsers/index.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { type CarryoverLedger, FTC_BASKET_KINDS } from "../../src/tax/core/continuity.js";
import { type FilingStatus, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const TARGET_YEARS: readonly TaxYear[] = [2024, 2025, 2026];
const BASKETS = ["passive", "general", "foreign_branch"] as const;

function makeAttestedLedger(sourceYear: number, amountCents: number): CarryoverLedger {
  return {
    version: 1,
    reviewed: false,
    sourceYear,
    provenance: "user_attested",
    entries: [{ kind: "shortTerm", amountCents, provenance: "user_attested" }],
    expectedDocuments: [],
    warnings: ["Review imported carryforward balances before filing."],
  };
}

describe("pipeline ingestDocuments carryforward extras acceptance", () => {
  it("accepts valid foreignTaxCreditVintages and matching-year carryoverLedger in ingestDocuments", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.array(
          fc.record({
            offset: fc.integer({ min: 1, max: 10 }),
            amountCents: fc.integer({ min: 1, max: 2_000_000 }),
            basket: fc.constantFrom(...BASKETS),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (taxYear, stCents, rawVintages) => {
          const priorTaxYear = taxYear - 1;
          const vintages = rawVintages.map(({ offset, amountCents, basket }) => ({ taxYear: taxYear - offset, amountCents, basket }));
          const ledger = makeAttestedLedger(priorTaxYear, stCents);
          const payload = {
            schemaVersion: 1,
            priorTaxYear,
            shortTermLossCarryforwardCents: stCents,
            foreignTaxCreditVintages: vintages,
            carryoverLedger: ledger,
          };
          const result = await ingestDocuments(
            [{ filename: "carryforward.json", mimeType: "application/json", content: JSON.stringify(payload) }],
            "case-extras-valid",
            taxYear,
          );
          expect(TaxReturnInputSchema.safeParse(result.taxInput).success).toBe(true);
          expect(result.taxInput.priorShortTermLossCarryforwardCents).toBe(stCents);
          expect(result.taxInput.foreignTaxCreditVintages).toEqual(vintages);
          expect(result.taxInput.carryoverLedger).toEqual(ledger);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("merges extras across distinct files without false deduplication or overwriting, and skips mismatched-year ledgers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.constantFrom(...BASKETS),
        async (taxYear, vintageCents, ledgerCents, basket) => {
          const priorTaxYear = taxYear - 1;
          const vintages = [{ taxYear: priorTaxYear, amountCents: vintageCents, basket }];
          const ledger = makeAttestedLedger(priorTaxYear, ledgerCents);
          const doc1 = {
            filename: "vintages.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({ schemaVersion: 1, priorTaxYear, foreignTaxCreditVintages: vintages }),
          };
          const doc2 = {
            filename: "ledger.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({ schemaVersion: 1, priorTaxYear, carryoverLedger: ledger }),
          };
          const doc3OverwriteAttempt = {
            filename: "second-vintages.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              foreignTaxCreditVintages: [{ taxYear: priorTaxYear, amountCents: vintageCents + 999, basket }],
              carryoverLedger: makeAttestedLedger(priorTaxYear, ledgerCents + 999),
            }),
          };
          const combined = await ingestDocuments([doc1, doc2, doc3OverwriteAttempt], "case-extras-merge", taxYear);
          expect(combined.duplicatesDropped).toBe(0);
          expect(combined.taxInput.foreignTaxCreditVintages).toEqual(vintages);
          expect(combined.taxInput.carryoverLedger).toEqual(ledger);
          expect(combined.taxInput.priorShortTermLossCarryforwardCents).toBe(ledgerCents);
          expect(combined.importWarnings.some((w) => w.message.includes("carryoverLedger"))).toBe(true);
          expect(combined.importWarnings.some((w) => w.message.includes("foreignTaxCreditVintages"))).toBe(true);

          const mismatched = await ingestDocuments(
            [
              {
                filename: "mismatched-ledger.json",
                mimeType: "application/json",
                content: JSON.stringify({
                  schemaVersion: 1,
                  priorTaxYear,
                  carryoverLedger: makeAttestedLedger(priorTaxYear - 1, ledgerCents),
                }),
              },
            ],
            "case-extras-mismatch",
            taxYear,
          );
          expect(TaxReturnInputSchema.safeParse(mismatched.taxInput).success).toBe(true);
          expect(mismatched.taxInput.carryoverLedger).toBeUndefined();
        },
      ),
      { numRuns: 20 },
    );
  });

  it("warns on invalid foreignTaxCreditVintages without dropping valid scalar balances and rejects unknown keys", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 3_000_000 }),
        fc.integer({ min: 1900, max: 1979 }),
        fc.constantFrom(...BASKETS),
        fc.stringMatching(/^[a-z][a-zA-Z0-9]{4,12}$/),
        async (taxYear, stCents, badYear, basket, unknownKey) => {
          const invalidVintages = await ingestDocuments(
            [
              {
                filename: "bad-vintages.json",
                mimeType: "application/json",
                content: JSON.stringify({
                  schemaVersion: 1,
                  priorTaxYear: taxYear - 1,
                  shortTermLossCarryforwardCents: stCents,
                  foreignTaxCreditVintages: [{ taxYear: badYear, amountCents: 50_000, basket }],
                }),
              },
            ],
            "case-invalid-vintages",
            taxYear,
          );
          expect(invalidVintages.taxInput.priorShortTermLossCarryforwardCents).toBe(stCents);
          expect(invalidVintages.taxInput.foreignTaxCreditVintages).toBeUndefined();
          expect(invalidVintages.importWarnings.some((w) => /vintages were not imported/i.test(w.message))).toBe(true);

          if (unknownKey === "schemaVersion" || unknownKey === "carryoverLedger" || unknownKey === "foreignTaxCreditVintages") return;
          await expect(
            ingestDocuments(
              [
                {
                  filename: "unknown-key.json",
                  mimeType: "application/json",
                  content: JSON.stringify({
                    schemaVersion: 1,
                    priorTaxYear: taxYear - 1,
                    foreignTaxCreditVintages: [{ taxYear: taxYear - 1, amountCents: 50_000, basket }],
                    [unknownKey]: true,
                  }),
                },
              ],
              "case-unknown-key",
              taxYear,
            ),
          ).rejects.toThrow(DocumentImportError);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("hydrates scalar losses and FTC vintages from a ledger-only JSON so calculateReturn uses them, and warns on invalid ledgers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.constantFrom(...BASKETS),
        async (taxYear, stCents, ftcCents, basket) => {
          const priorTaxYear = taxYear - 1;
          const ledgerOnly: CarryoverLedger = {
            version: 1,
            reviewed: false,
            sourceYear: priorTaxYear,
            provenance: "user_attested",
            entries: [
              { kind: "shortTerm", amountCents: stCents, provenance: "user_attested" },
              { kind: FTC_BASKET_KINDS[basket], originYear: priorTaxYear, amountCents: ftcCents, provenance: "user_attested" },
            ],
            expectedDocuments: [],
            warnings: ["Review imported carryforward balances before filing."],
          };
          const ingested = await ingestDocuments(
            [
              {
                filename: "ledger-only.json",
                mimeType: "application/json",
                content: JSON.stringify({ schemaVersion: 1, priorTaxYear, carryoverLedger: ledgerOnly }),
              },
            ],
            "case-ledger-only",
            taxYear,
          );
          expect(TaxReturnInputSchema.safeParse(ingested.taxInput).success).toBe(true);
          expect(ingested.taxInput.priorShortTermLossCarryforwardCents).toBe(stCents);
          expect(ingested.taxInput.foreignTaxCreditVintages).toEqual([{ basket, taxYear: priorTaxYear, amountCents: ftcCents }]);
          const computed = calculateReturn(ingested.taxInput);
          expect(computed.federal.scheduleD.netShortTermGainLossCents).toBe(-stCents);

          const invalidLedger = await ingestDocuments(
            [
              {
                filename: "bad-ledger.json",
                mimeType: "application/json",
                content: JSON.stringify({
                  schemaVersion: 1,
                  priorTaxYear,
                  shortTermLossCarryforwardCents: stCents,
                  carryoverLedger: { ...ledgerOnly, reviewed: "no" },
                }),
              },
            ],
            "case-invalid-ledger",
            taxYear,
          );
          expect(invalidLedger.taxInput.priorShortTermLossCarryforwardCents).toBe(stCents);
          expect(invalidLedger.taxInput.carryoverLedger).toBeUndefined();
          expect(invalidLedger.importWarnings.some((w) => /ledger was not imported/i.test(w.message))).toBe(true);
        },
      ),
      { numRuns: 15 },
    );
  });

  it("skips spouse IRA basis from prior-year ledger or scalars on non-joint target returns", async () => {
    const statuses: readonly FilingStatus[] = ["single", "mfs", "hoh", "mfj"];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.constantFrom(...statuses),
        fc.integer({ min: 100, max: 2_000_000 }),
        fc.boolean(),
        async (taxYear, filingStatus, spouseBasis, ledgerOnly) => {
          const priorTaxYear = taxYear - 1;
          const payload = ledgerOnly
            ? {
                schemaVersion: 1,
                priorTaxYear,
                filingStatus: "mfj",
                carryoverLedger: {
                  version: 1,
                  reviewed: false,
                  sourceYear: priorTaxYear,
                  provenance: "user_attested",
                  entries: [{ kind: "spouseIra", amountCents: spouseBasis, provenance: "user_attested" }],
                  expectedDocuments: [],
                  warnings: ["Review imported carryforward balances before filing."],
                },
              }
            : { schemaVersion: 1, priorTaxYear, filingStatus: "mfj", spouseForm8606BasisCarryforwardCents: spouseBasis };
          const ingested = await ingestDocuments(
            [{ filename: "carryforward.json", mimeType: "application/json", content: JSON.stringify(payload) }],
            "case-spouse-basis",
            taxYear,
            { filingStatus },
          );
          if (filingStatus === "mfj") expect(ingested.taxInput.spouseForm8606?.priorBasisCents).toBe(spouseBasis);
          else expect(ingested.taxInput.spouseForm8606).toBeUndefined();

          const sink = createStructuredIngestSink({
            taxYear,
            importWarnings: [],
            sources: new WeakMap(),
            pdfSources: new WeakMap(),
            lifecycles: new WeakMap(),
            accountIds: new WeakMap(),
          });
          sink.carryforwardTaxInput = { spouseForm8606: { priorBasisCents: spouseBasis } };
          const { merged } = mergeStructuredIngest({ taxYear, filingStatus, state: "none" }, sink, [], {
            taxYear,
            filingStatus,
            state: "none",
          });
          const mergedSpouse = merged.spouseForm8606 as { priorBasisCents?: number } | undefined;
          if (filingStatus === "mfj") expect(mergedSpouse?.priorBasisCents).toBe(spouseBasis);
          else expect(mergedSpouse).toBeUndefined();
        },
      ),
      { numRuns: 24 },
    );
  });

  it("warns on scalar-vs-ledger loss mismatches in either file order and within a single file", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 100, max: 2_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        async (taxYear, st1, delta) => {
          const priorTaxYear = taxYear - 1;
          const st2 = st1 + delta;
          const scalarDoc = {
            filename: "scalar.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({ schemaVersion: 1, priorTaxYear, shortTermLossCarryforwardCents: st1 }),
          };
          const ledgerDoc = {
            filename: "ledger.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({ schemaVersion: 1, priorTaxYear, carryoverLedger: makeAttestedLedger(priorTaxYear, st2) }),
          };
          const scalarFirst = await ingestDocuments([scalarDoc, ledgerDoc], "case-scalar-first", taxYear);
          expect(scalarFirst.taxInput.priorShortTermLossCarryforwardCents).toBe(st1);
          expect(scalarFirst.importWarnings.some((w) => w.message.includes("shortTermLossCarryforwardCents"))).toBe(true);
          for (const w of scalarFirst.importWarnings) expect(w.message).not.toMatch(/\$\d/);

          const ledgerFirst = await ingestDocuments([ledgerDoc, scalarDoc], "case-ledger-first", taxYear);
          expect(ledgerFirst.taxInput.priorShortTermLossCarryforwardCents).toBe(st2);
          expect(ledgerFirst.importWarnings.some((w) => w.message.includes("shortTermLossCarryforwardCents"))).toBe(true);

          const sameFile = await ingestDocuments(
            [
              {
                filename: "combined.json",
                mimeType: "application/json",
                content: JSON.stringify({
                  schemaVersion: 1,
                  priorTaxYear,
                  shortTermLossCarryforwardCents: st1,
                  carryoverLedger: makeAttestedLedger(priorTaxYear, st2),
                }),
              },
            ],
            "case-same-file-mismatch",
            taxYear,
          );
          expect(sameFile.taxInput.priorShortTermLossCarryforwardCents).toBe(st1);
          expect(sameFile.importWarnings.some((w) => /kept your entered short-term capital loss/i.test(w.message))).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("warns when two carryforward files with identical scalars contain conflicting ledgers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        async (taxYear, amount, delta) => {
          const priorTaxYear = taxYear - 1;
          const doc1 = {
            filename: "ledger-a.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              carryoverLedger: {
                version: 1,
                reviewed: false,
                sourceYear: priorTaxYear,
                provenance: "user_attested",
                entries: [{ kind: "charityCash", amountCents: amount, originYear: priorTaxYear, provenance: "user_attested" }],
                expectedDocuments: [],
                warnings: ["Review imported carryforward balances before filing."],
              },
            }),
          };
          const doc2 = {
            filename: "ledger-b.json",
            mimeType: "application/json" as const,
            content: JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              carryoverLedger: {
                version: 1,
                reviewed: false,
                sourceYear: priorTaxYear,
                provenance: "user_attested",
                entries: [{ kind: "charityCash", amountCents: amount + delta, originYear: priorTaxYear, provenance: "user_attested" }],
                expectedDocuments: [],
                warnings: ["Review imported carryforward balances before filing."],
              },
            }),
          };
          const ingested = await ingestDocuments([doc1, doc2], "case-conflicting-ledgers", taxYear);
          expect(ingested.duplicatesDropped).toBe(0);
          expect(ingested.taxInput.carryoverLedger?.entries[0]?.amountCents).toBe(amount);
          expect(ingested.importWarnings.some((w) => w.message.includes("carryoverLedger"))).toBe(true);
          for (const w of ingested.importWarnings) expect(w.message).not.toMatch(/\$\d/);
        },
      ),
      { numRuns: 20 },
    );
  });
});
