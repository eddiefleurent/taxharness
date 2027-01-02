import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import type { PriorYearCarryforward } from "../../src/parsers/index.js";
import { mergeCarryforwardFields, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { applyCarryforwardImport } from "../../src/pipeline/structured-carryforward.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { mergeCarryoverLedgers, mergeForeignTaxCreditVintages } from "../../src/tax/carryover-merge.js";
import { type CarryoverLedger, CarryoverLedgerSchema, type CarryRow } from "../../src/tax/core/continuity.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { importCarryforwardJson } from "../../src/workspace/carryforward.js";

const TY2025_PLUS: readonly TaxYear[] = [2025, 2026];
const BASKETS = ["passive", "general", "foreign_branch"] as const;

function baseCarryforward(priorTaxYear: number, overrides: Partial<PriorYearCarryforward> = {}): PriorYearCarryforward {
  return {
    schemaVersion: 1,
    priorTaxYear,
    shortTermLossCarryforwardCents: 0,
    longTermLossCarryforwardCents: 0,
    amtCreditCarryforwardCents: 0,
    passiveActivityLossCarryforwardCents: 0,
    charitableContributionCarryoverCents: 0,
    qbiLossCarryforwardCents: 0,
    ...overrides,
  };
}

function makeLedger(
  sourceYear: number,
  entries: CarryRow[],
  provenance: "calculated" | "user_attested" = "user_attested",
): CarryoverLedger {
  return {
    version: 1,
    sourceYear,
    provenance,
    entries,
    expectedDocuments: [],
    warnings: provenance === "user_attested" ? ["Verify prior-year carryover ledger before filing."] : [],
  };
}

function emptyDraft(taxYear: TaxYear): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
  };
}

function scalarFieldForBasket(basket: (typeof BASKETS)[number]) {
  if (basket === "passive") return "priorForeignTaxCreditCarryforwardCents" as const;
  if (basket === "general") return "priorForeignGeneralTaxCreditCarryforwardCents" as const;
  return "priorForeignBranchTaxCreditCarryforwardCents" as const;
}

describe("carryforward reconciliation, split vintage, and limit invariants", () => {
  it("property: skips incoming FTC vintages for baskets with existing scalars while accepting other baskets and keeping returns schema-valid", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.constantFrom(...BASKETS),
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 500_000 }),
        (taxYear, scalarBasket, scalarAmt, existingVintageAmt, incomingOtherAmt) => {
          const otherBaskets = BASKETS.filter((b) => b !== scalarBasket);
          const existingBasket = otherBaskets[0]!;
          const incomingNewBasket = otherBaskets[1]!;
          const scalarField = scalarFieldForBasket(scalarBasket);
          const priorYear = taxYear - 1;

          const baseDraft: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            [scalarField]: scalarAmt,
            foreignTaxCreditVintages: [{ basket: existingBasket, taxYear: priorYear, amountCents: existingVintageAmt }],
          };
          const incomingBatch: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            foreignTaxCreditVintages: [
              { basket: scalarBasket, taxYear: priorYear, amountCents: scalarAmt },
              { basket: incomingNewBasket, taxYear: priorYear, amountCents: incomingOtherAmt },
            ],
          };

          const batchMerged = mergeDraftBatch(
            { taxInput: baseDraft, audit: [], fileKeys: ["a.json:1"], importWarnings: [], totalCostUsd: 0 },
            { taxInput: incomingBatch, fileKeys: ["b.json:2"] },
          );
          expect(TaxReturnInputSchema.safeParse(batchMerged.taxInput).success).toBe(true);
          expect(batchMerged.taxInput[scalarField]).toBe(scalarAmt);
          expect(batchMerged.taxInput.foreignTaxCreditVintages).toEqual([
            { basket: existingBasket, taxYear: priorYear, amountCents: existingVintageAmt },
            { basket: incomingNewBasket, taxYear: priorYear, amountCents: incomingOtherAmt },
          ]);
          expect(batchMerged.importWarnings.some((w) => w.filename === "Foreign Tax Credit")).toBe(true);
          for (const w of batchMerged.importWarnings) expect(w.message).not.toMatch(/\$\d/);

          const sink = createStructuredIngestSink({
            taxYear,
            importWarnings: [],
            sources: new WeakMap(),
            pdfSources: new WeakMap(),
            lifecycles: new WeakMap(),
            accountIds: new WeakMap(),
          });
          sink.carryforwardTaxInput = { foreignTaxCreditVintages: incomingBatch.foreignTaxCreditVintages };
          const mcpWarnings: { filename: string; message: string }[] = [];
          const { merged: mcpMerged } = mergeStructuredIngest({ ...baseDraft }, sink, mcpWarnings, {
            taxYear,
            filingStatus: "single",
            state: "none",
          });
          expect(TaxReturnInputSchema.safeParse(mcpMerged).success).toBe(true);
          expect(mcpMerged.foreignTaxCreditVintages).toEqual(batchMerged.taxInput.foreignTaxCreditVintages);
          expect(mcpWarnings.some((w) => w.filename === "Foreign Tax Credit")).toBe(true);

          const wsImported = importCarryforwardJson(
            baseDraft,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear: priorYear,
              foreignTaxCreditVintages: [{ basket: scalarBasket, taxYear: priorYear, amountCents: scalarAmt }],
            }),
          );
          expect(wsImported.ok).toBe(true);
          if (wsImported.ok) {
            expect(TaxReturnInputSchema.safeParse(wsImported.nextInput).success).toBe(true);
            expect(wsImported.nextInput[scalarField]).toBe(0);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: batch merge rejects incoming scalar-backed ledger rows that contradict retained draft scalars and warns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 10_000, max: 1_000_000 }),
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 10_000, max: 1_000_000 }),
        fc.integer({ min: 10_000, max: 1_000_000 }),
        (taxYear, retainedQbi, delta, stAmt, amtCredit) => {
          const priorYear = taxYear - 1;
          const incomingQbi = retainedQbi + delta;
          const baseDraft: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            priorQbiLossCarryforwardCents: retainedQbi,
            priorShortTermLossCarryforwardCents: stAmt,
            carryoverLedger: makeLedger(
              priorYear,
              [{ kind: "shortTerm", amountCents: stAmt, originYear: priorYear, provenance: "calculated" }],
              "calculated",
            ),
          };
          const incomingBatch: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            priorQbiLossCarryforwardCents: incomingQbi,
            priorYearAmtCreditCents: amtCredit,
            carryoverLedger: makeLedger(
              priorYear,
              [
                { kind: "qbi", amountCents: incomingQbi, originYear: priorYear, provenance: "calculated" },
                { kind: "amt", amountCents: amtCredit, originYear: priorYear, provenance: "calculated" },
              ],
              "calculated",
            ),
          };

          const merged = mergeDraftBatch(
            { taxInput: baseDraft, audit: [], fileKeys: ["a.json:1"], importWarnings: [], totalCostUsd: 0 },
            { taxInput: incomingBatch, fileKeys: ["b.json:2"] },
          );
          expect(merged.taxInput.priorQbiLossCarryforwardCents).toBe(retainedQbi);
          expect(merged.taxInput.priorYearAmtCreditCents).toBe(amtCredit);
          const entries = merged.taxInput.carryoverLedger?.entries ?? [];
          expect(entries.some((e) => e.kind === "qbi")).toBe(false);
          expect(entries.find((e) => e.kind === "shortTerm")?.amountCents).toBe(stAmt);
          expect(entries.find((e) => e.kind === "amt")?.amountCents).toBe(amtCredit);
          expect(merged.importWarnings.some((w) => w.filename === "Carryover Ledger")).toBe(true);
          for (const w of merged.importWarnings) expect(w.message).not.toMatch(/\$\d/);

          const remerged = mergeDraftBatch(
            {
              taxInput: merged.taxInput,
              audit: merged.audit,
              fileKeys: merged.fileKeys,
              importWarnings: merged.importWarnings,
              totalCostUsd: merged.totalCostUsd,
            },
            { taxInput: incomingBatch, fileKeys: ["b.json:2"] },
          );
          expect(remerged.stats.changed).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: reconciles combined scalar-backed ledger totals across distinct row keys without double-counting while conserving complementary rows", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 20_000, max: 1_000_000 }),
        fc.integer({ min: 1_000, max: 19_000 }),
        (taxYear, totalLoss, partA) => {
          const priorYear = taxYear - 1;
          const partB = totalLoss - partA;
          const sink: { carryforwards?: PriorYearCarryforward[]; carryforwardTaxInput?: Partial<TaxReturnInputDraft>; taxYear?: TaxYear } =
            { taxYear };
          const warnings: string[] = [];

          applyCarryforwardImport(
            sink,
            baseCarryforward(priorYear, { shortTermLossCarryforwardCents: totalLoss }),
            { carryoverLedger: makeLedger(priorYear, [{ kind: "shortTerm", amountCents: totalLoss, provenance: "user_attested" }]) },
            (m) => warnings.push(m),
          );
          applyCarryforwardImport(
            sink,
            baseCarryforward(priorYear, { shortTermLossCarryforwardCents: totalLoss }),
            {
              carryoverLedger: makeLedger(priorYear, [
                { kind: "shortTerm", amountCents: totalLoss, originYear: priorYear, provenance: "user_attested" },
              ]),
            },
            (m) => warnings.push(m),
          );

          const stRows = (sink.carryforwardTaxInput?.carryoverLedger?.entries ?? []).filter((e) => e.kind === "shortTerm");
          expect(stRows.reduce((sum, r) => sum + r.amountCents, 0)).toBe(totalLoss);
          expect(sink.carryforwardTaxInput?.priorShortTermLossCarryforwardCents).toBe(totalLoss);

          const compBase: Partial<TaxReturnInputDraft> = {
            taxYear,
            priorShortTermLossCarryforwardCents: totalLoss,
            carryoverLedger: makeLedger(priorYear, [
              { kind: "shortTerm", amountCents: partA, source: "broker-a", provenance: "user_attested" },
            ]),
          };
          const compIncoming: Partial<TaxReturnInputDraft> = {
            taxYear,
            carryoverLedger: makeLedger(priorYear, [
              { kind: "shortTerm", amountCents: partB, source: "broker-b", provenance: "user_attested" },
            ]),
          };
          const compUpdate = mergeCarryforwardFields(compBase, compIncoming);
          const compStRows = (compUpdate.carryoverLedger?.entries ?? []).filter((e) => e.kind === "shortTerm");
          expect(compStRows.length).toBe(2);
          expect(compStRows.reduce((sum, r) => sum + r.amountCents, 0)).toBe(totalLoss);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: workspace explicit-ledger imports replace stale scalar rows and reconcile charity and passive aggregates in both orderings", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 50_000, max: 1_000_000 }),
        fc.integer({ min: 10_000, max: 40_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 100_000 }),
        (taxYear, oldQbi, newQbi, stAmt, cashCharity, nonCashCharity, passiveA, delta) => {
          const priorYear = taxYear - 1;
          const existingQbiDraft: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            priorQbiLossCarryforwardCents: oldQbi,
            priorLongTermLossCarryforwardCents: passiveA,
            carryoverLedger: makeLedger(priorYear, [
              { kind: "qbi", amountCents: oldQbi, originYear: priorYear, provenance: "user_attested" },
              { kind: "longTerm", amountCents: passiveA, provenance: "user_attested" },
            ]),
          };
          const qbiUpdated = importCarryforwardJson(
            existingQbiDraft,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear: priorYear,
              qbiLossCarryforwardCents: newQbi,
              carryoverLedger: makeLedger(priorYear, [{ kind: "shortTerm", amountCents: stAmt, provenance: "user_attested" }]),
            }),
          );
          expect(qbiUpdated.ok).toBe(true);
          if (!qbiUpdated.ok) return;
          expect(qbiUpdated.nextInput.priorQbiLossCarryforwardCents).toBe(newQbi);
          const qbiEntries = (qbiUpdated.nextInput.carryoverLedger?.entries ?? []).filter((e) => e.kind === "qbi");
          expect(qbiEntries.reduce((s, r) => s + r.amountCents, 0)).toBe(newQbi);
          expect(qbiUpdated.nextInput.carryoverLedger?.entries.find((e) => e.kind === "longTerm")?.amountCents).toBe(passiveA);
          expect(qbiUpdated.nextInput.carryoverLedger?.entries.find((e) => e.kind === "shortTerm")?.amountCents).toBe(stAmt);

          const totalCharity = cashCharity + nonCashCharity;
          const passiveB = stAmt;
          const totalPassive = passiveA + passiveB;
          const detailedEntries: CarryRow[] = [
            { kind: "charityCash", amountCents: cashCharity, originYear: priorYear, provenance: "calculated" },
            { kind: "charityNonCash", amountCents: nonCashCharity, originYear: priorYear - 1, provenance: "calculated" },
            { kind: "passive", amountCents: passiveA, source: "passive_activity:0", provenance: "calculated" },
            { kind: "passive", amountCents: passiveB, source: "passive_activity:1", provenance: "calculated" },
          ];
          const aggregateEntries: CarryRow[] = [
            { kind: "charityCash", amountCents: totalCharity, provenance: "user_attested" },
            { kind: "passive", amountCents: totalPassive, provenance: "user_attested" },
          ];

          const detailedFirst = importCarryforwardJson(
            { ...emptyDraft(taxYear), carryoverLedger: makeLedger(priorYear, detailedEntries, "calculated") },
            JSON.stringify({ schemaVersion: 1, priorTaxYear: priorYear, carryoverLedger: makeLedger(priorYear, aggregateEntries) }),
          );
          expect(detailedFirst.ok).toBe(true);
          if (!detailedFirst.ok) return;
          expect(CarryoverLedgerSchema.safeParse(detailedFirst.nextInput.carryoverLedger).success).toBe(true);
          expect(detailedFirst.nextInput.carryoverLedger?.entries).toEqual(detailedEntries);

          const detailedMismatch = importCarryforwardJson(
            { ...emptyDraft(taxYear), carryoverLedger: makeLedger(priorYear, detailedEntries, "calculated") },
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear: priorYear,
              carryoverLedger: makeLedger(priorYear, [
                { kind: "charityCash", amountCents: totalCharity + delta, provenance: "user_attested" },
                { kind: "passive", amountCents: totalPassive + delta, provenance: "user_attested" },
              ]),
            }),
          );
          expect(detailedMismatch.ok).toBe(true);
          if (!detailedMismatch.ok) return;
          expect(detailedMismatch.nextInput.carryoverLedger?.entries).toEqual(detailedEntries);
          expect(detailedMismatch.warnings.some((w) => /charitable/i.test(w))).toBe(true);
          expect(detailedMismatch.warnings.some((w) => /passive/i.test(w))).toBe(true);
          for (const w of detailedMismatch.warnings) expect(w).not.toMatch(/\$\d/);

          const aggregateFirst = importCarryforwardJson(
            { ...emptyDraft(taxYear), carryoverLedger: makeLedger(priorYear, aggregateEntries) },
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear: priorYear,
              carryoverLedger: makeLedger(priorYear, detailedEntries, "calculated"),
            }),
          );
          expect(aggregateFirst.ok).toBe(true);
          if (!aggregateFirst.ok) return;
          expect(CarryoverLedgerSchema.safeParse(aggregateFirst.nextInput.carryoverLedger).success).toBe(true);
          expect(aggregateFirst.nextInput.carryoverLedger?.entries).toEqual(detailedEntries);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: reconciles split FTC vintages at the (basket, taxYear) total level without inflating Form 1116 balances", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.constantFrom(...BASKETS),
        fc.integer({ min: 5_000, max: 300_000 }),
        fc.integer({ min: 5_000, max: 300_000 }),
        fc.integer({ min: 1_000, max: 100_000 }),
        (taxYear, basket, part1, part2, delta) => {
          const priorYear = taxYear - 1;
          const total = part1 + part2;
          const consolidated = [{ basket, taxYear: priorYear, amountCents: total }];
          const split = [
            { basket, taxYear: priorYear, amountCents: part1 },
            { basket, taxYear: priorYear, amountCents: part2 },
          ];

          const keepSplitIntoConsolidated = mergeForeignTaxCreditVintages(consolidated, split, { policy: "keep_existing", taxYear });
          expect(keepSplitIntoConsolidated.changed).toBe(false);
          expect(keepSplitIntoConsolidated.conflicts).toBe(0);
          expect((keepSplitIntoConsolidated.vintages ?? []).reduce((s, v) => s + v.amountCents, 0)).toBe(total);

          const keepConsolidatedIntoSplit = mergeForeignTaxCreditVintages(split, consolidated, { policy: "keep_existing", taxYear });
          expect(keepConsolidatedIntoSplit.changed).toBe(false);
          expect(keepConsolidatedIntoSplit.conflicts).toBe(0);
          expect((keepConsolidatedIntoSplit.vintages ?? []).reduce((s, v) => s + v.amountCents, 0)).toBe(total);

          const keepConflictingSplit = mergeForeignTaxCreditVintages(
            consolidated,
            [
              { basket, taxYear: priorYear, amountCents: part1 },
              { basket, taxYear: priorYear, amountCents: part2 + delta },
            ],
            { policy: "keep_existing", taxYear },
          );
          expect(keepConflictingSplit.conflicts).toBe(1);
          expect(keepConflictingSplit.warnings.length).toBeGreaterThan(0);
          expect((keepConflictingSplit.vintages ?? []).reduce((s, v) => s + v.amountCents, 0)).toBe(total);

          const overwriteSplitWithConsolidated = mergeForeignTaxCreditVintages(split, consolidated, {
            policy: "overwrite_incoming",
            taxYear,
          });
          expect(overwriteSplitWithConsolidated.vintages).toEqual(consolidated);
          expect((overwriteSplitWithConsolidated.vintages ?? []).reduce((s, v) => s + v.amountCents, 0)).toBe(total);

          const wsOverwrite = importCarryforwardJson(
            { ...emptyDraft(taxYear), foreignTaxCreditVintages: split },
            JSON.stringify({ schemaVersion: 1, priorTaxYear: priorYear, foreignTaxCreditVintages: consolidated }),
          );
          expect(wsOverwrite.ok).toBe(true);
          if (!wsOverwrite.ok) return;
          const computed = calculateReturn({
            ...wsOverwrite.nextInput,
            foreignPassiveIncomeCents: 2_000_000,
            w2s: [{ id: "w1", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 1_500_000, owner: "primary" }],
            form1099Divs: [
              {
                id: "d1",
                payer: "Broker",
                box1aOrdinaryDividendsCents: 2_000_000,
                box1bQualifiedDividendsCents: 0,
                box7ForeignTaxPaidCents: 10_000,
                owner: "primary",
              },
            ],
          });
          if (basket === "passive") {
            const applied = computed.federal.form1116?.vintages?.appliedCarryforwardCents ?? 0;
            const remaining = (computed.federal.form1116?.vintages?.remainingVintages ?? [])
              .filter((v) => v.taxYear === priorYear)
              .reduce((s, v) => s + v.amountCents, 0);
            expect(applied + remaining).toBe(total);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: prunes expired FTC vintages and consolidates splits at the 32-row cap, and warns explicitly on hard overflow for vintages and 12,000-row ledgers", () => {
    const taxYear: TaxYear = 2025;
    const expiredExisting = Array.from({ length: 32 }, (_, i) => ({
      basket: BASKETS[i % 3]!,
      taxYear: 1990 + Math.floor(i / 3),
      amountCents: 10_000 + i * 100,
    }));
    const activeIncoming = [{ basket: "passive" as const, taxYear: 2024, amountCents: 75_000 }];

    const prunedResult = mergeForeignTaxCreditVintages(expiredExisting, activeIncoming, { policy: "overwrite_incoming", taxYear });
    expect(prunedResult.vintages?.length).toBe(32);
    expect(prunedResult.conflicts).toBe(0);
    expect(prunedResult.vintages?.some((v) => v.basket === "passive" && v.taxYear === 2024 && v.amountCents === 75_000)).toBe(true);

    const wsPruned = importCarryforwardJson(
      { ...emptyDraft(taxYear), foreignTaxCreditVintages: expiredExisting },
      JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024, foreignTaxCreditVintages: activeIncoming }),
    );
    expect(wsPruned.ok).toBe(true);
    if (wsPruned.ok) {
      expect(TaxReturnInputSchema.safeParse(wsPruned.nextInput).success).toBe(true);
      expect(wsPruned.nextInput.foreignTaxCreditVintages?.some((v) => v.taxYear === 2024 && v.amountCents === 75_000)).toBe(true);
    }

    const splitExisting = [
      ...Array.from({ length: 30 }, (_, i) => ({ basket: BASKETS[i % 3]!, taxYear: 2015 + Math.floor(i / 3), amountCents: 10_000 })),
      { basket: "passive" as const, taxYear: 2024, amountCents: 5_000 },
      { basket: "general" as const, taxYear: 2024, amountCents: 6_000 },
    ];
    const splitPruned = mergeForeignTaxCreditVintages(
      splitExisting.slice(0, 31).concat([{ basket: "passive", taxYear: 2023, amountCents: 4_000 }]),
      [{ basket: "foreign_branch", taxYear: 2010, amountCents: 8_000 }],
      { policy: "keep_existing", taxYear },
    );
    expect(splitPruned.vintages?.length).toBeLessThanOrEqual(32);
    expect(splitPruned.conflicts).toBe(0);
    expect(splitPruned.vintages?.filter((v) => v.basket === "passive" && v.taxYear === 2023).reduce((s, v) => s + v.amountCents, 0)).toBe(
      14_000,
    );

    const noYearOverflow = mergeForeignTaxCreditVintages(expiredExisting, activeIncoming, { policy: "keep_existing" });
    expect(noYearOverflow.vintages?.length).toBe(32);
    expect(noYearOverflow.conflicts).toBeGreaterThan(0);
    expect(noYearOverflow.warnings.some((w) => /32-entry limit/i.test(w))).toBe(true);

    const fullEntries: CarryRow[] = Array.from({ length: 12_000 }, (_, i) => ({
      kind: "passive",
      amountCents: 100,
      source: `passive_activity:${i}`,
      provenance: "calculated",
    }));
    const fullExistingLedger = makeLedger(2024, fullEntries, "calculated");
    const extraIncomingLedger = makeLedger(
      2024,
      [{ kind: "qbi", amountCents: 50_000, originYear: 2024, provenance: "calculated" }],
      "calculated",
    );
    const ledgerOverflow = mergeCarryoverLedgers(fullExistingLedger, extraIncomingLedger, { policy: "keep_existing" });
    expect(ledgerOverflow.ledger?.entries.length).toBe(12_000);
    expect(ledgerOverflow.conflicts).toBeGreaterThan(0);
    expect(ledgerOverflow.overflowed).toBe(true);
    expect(ledgerOverflow.warnings.some((w) => /maximum entry limit/i.test(w))).toBe(true);

    const wsOverflow = importCarryforwardJson(
      { ...emptyDraft(taxYear), carryoverLedger: fullExistingLedger },
      JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024, carryoverLedger: extraIncomingLedger }),
    );
    expect(wsOverflow.ok).toBe(true);
    if (wsOverflow.ok) {
      expect(CarryoverLedgerSchema.safeParse(wsOverflow.nextInput.carryoverLedger).success).toBe(true);
      expect(wsOverflow.warnings.some((w) => /maximum entry limit/i.test(w))).toBe(true);
    }
  });
});
