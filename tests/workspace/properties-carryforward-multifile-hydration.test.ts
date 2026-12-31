import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CarryoverLedger, CarryoverLedgerSchema } from "../../src/tax/core/continuity.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { applyCarryforwardFileTexts, importCarryforwardJson } from "../../src/workspace/carryforward.js";

const TARGET_YEARS: readonly TaxYear[] = [2023, 2024, 2025, 2026];
const BASKETS = ["passive", "general", "foreign_branch"] as const;

function emptyDraft(taxYear: TaxYear, filingStatus: TaxReturnInputDraft["filingStatus"] = "single"): TaxReturnInputDraft {
  return { taxYear, filingStatus, state: "none", roundingMode: "cents", w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] };
}

function makeCalculatedLedger(sourceYear: number, stCents: number, ltCents: number): CarryoverLedger {
  const entries: CarryoverLedger["entries"] = [];
  if (stCents > 0) entries.push({ kind: "shortTerm", amountCents: stCents, provenance: "calculated" });
  if (ltCents > 0) entries.push({ kind: "longTerm", amountCents: ltCents, provenance: "calculated" });
  return { version: 1, reviewed: true, sourceYear, provenance: "calculated", entries, expectedDocuments: [], warnings: [] };
}

describe("multi-file carryforward hydration and ledger merging", () => {
  it("preserves prior non-zero ST, LT, and QBI losses and merges ledger entries across multi-file imports", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.option(fc.integer({ min: 1, max: 5_000_000 }), { nil: undefined }),
        (taxYear, st1, lt1, qbi1, amt2, ira2, st2Override) => {
          const priorTaxYear = taxYear - 1;
          const file1 = JSON.stringify({
            schemaVersion: 1,
            priorTaxYear,
            shortTermLossCarryforwardCents: st1,
            longTermLossCarryforwardCents: lt1,
            qbiLossCarryforwardCents: qbi1,
          });
          const file2 = JSON.stringify({
            schemaVersion: 1,
            priorTaxYear,
            ...(st2Override !== undefined ? { shortTermLossCarryforwardCents: st2Override } : {}),
            amtCreditCarryforwardCents: amt2,
            traditionalIraBasisCarryforwardCents: ira2,
          });
          const result = applyCarryforwardFileTexts(null, { taxYear, filingStatus: "single", state: "none", roundingMode: "cents" }, [
            { name: "file1.json", text: file1 },
            { name: "file2.json", text: file2 },
          ]);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          const expectedSt = st2Override ?? st1;
          expect(result.nextInput.priorShortTermLossCarryforwardCents).toBe(expectedSt);
          expect(result.nextInput.priorLongTermLossCarryforwardCents).toBe(lt1);
          expect(result.nextInput.priorQbiLossCarryforwardCents).toBe(qbi1);
          expect(result.nextInput.priorYearAmtCreditCents).toBe(amt2);
          expect(result.nextInput.form8606?.priorBasisCents).toBe(ira2);

          const ledger = result.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger to be present after multi-file import");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          expect(ledger.reviewed).toBe(false);
          expect(ledger.warnings.length).toBeGreaterThan(0);

          const byKind = new Map(ledger.entries.map((entry) => [entry.kind, entry.amountCents]));
          expect(ledger.entries.length).toBe(byKind.size);
          expect(byKind.get("shortTerm")).toBe(expectedSt);
          expect(byKind.get("longTerm")).toBe(lt1);
          expect(byKind.get("qbi")).toBe(qbi1);
          expect(byKind.get("amt")).toBe(amt2);
          expect(byKind.get("ira")).toBe(ira2);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("initializes explicit 0 loss fields on single-file empty draft and preserves spouseForm8606 clearing", () => {
    fc.assert(
      fc.property(fc.constantFrom(...TARGET_YEARS), fc.integer({ min: 1, max: 1_000_000 }), (taxYear, spouseBasis) => {
        const empty = emptyDraft(taxYear, "single");
        const singleFile = importCarryforwardJson(empty, JSON.stringify({ schemaVersion: 1, priorTaxYear: taxYear - 1 }));
        expect(singleFile.ok).toBe(true);
        if (!singleFile.ok) return;
        expect(singleFile.nextInput.priorShortTermLossCarryforwardCents).toBe(0);
        expect(singleFile.nextInput.priorLongTermLossCarryforwardCents).toBe(0);
        expect(singleFile.nextInput.priorQbiLossCarryforwardCents).toBe(0);

        const mfjExisting: TaxReturnInputDraft = { ...emptyDraft(taxYear, "mfj"), spouseForm8606: { priorBasisCents: spouseBasis } };
        const cleared = importCarryforwardJson(
          mfjExisting,
          JSON.stringify({ schemaVersion: 1, priorTaxYear: taxYear - 1, spouseForm8606BasisCarryforwardCents: 0 }),
        );
        expect(cleared.ok).toBe(true);
        if (!cleared.ok) return;
        expect(cleared.nextInput.spouseForm8606?.priorBasisCents).toBe(0);
      }),
      { numRuns: 20 },
    );
  });

  it("keeps warnings non-empty when merging user_attested rows into a calculated ledger and skips mismatched-year explicit ledgers", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (taxYear, st1, lt1, amt2, ira2) => {
          const priorTaxYear = taxYear - 1;
          const initialLedger = makeCalculatedLedger(priorTaxYear, st1, lt1);
          const existing: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            priorShortTermLossCarryforwardCents: st1,
            priorLongTermLossCarryforwardCents: lt1,
            carryoverLedger: initialLedger,
          };
          const merged = importCarryforwardJson(
            existing,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              amtCreditCarryforwardCents: amt2,
              traditionalIraBasisCarryforwardCents: ira2,
            }),
          );
          expect(merged.ok).toBe(true);
          if (!merged.ok) return;
          const ledger = merged.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger to be present after merging into calculated ledger");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          expect(ledger.reviewed).toBe(false);
          expect(ledger.warnings.length).toBeGreaterThan(0);
          expect(ledger.entries.map((entry) => entry.kind)).toEqual(["shortTerm", "longTerm", "amt", "ira"]);
          expect(merged.nextInput.priorShortTermLossCarryforwardCents).toBe(st1);
          expect(merged.nextInput.priorLongTermLossCarryforwardCents).toBe(lt1);

          const mismatchedLedger: CarryoverLedger = {
            version: 1,
            reviewed: false,
            sourceYear: priorTaxYear - 1,
            provenance: "user_attested",
            entries: [{ kind: "qbi", amountCents: 99_000, provenance: "user_attested" }],
            expectedDocuments: [],
            warnings: ["Mismatched year ledger"],
          };
          const skipped = importCarryforwardJson(
            merged.nextInput,
            JSON.stringify({ schemaVersion: 1, priorTaxYear, carryoverLedger: mismatchedLedger }),
          );
          expect(skipped.ok).toBe(true);
          if (!skipped.ok) return;
          expect(skipped.nextInput.carryoverLedger).toEqual(ledger);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("rejects unknown top-level keys even when foreignTaxCreditVintages or carryoverLedger are present", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.constantFrom(...BASKETS),
        fc.stringMatching(/^[a-z][a-zA-Z0-9]{4,12}$/),
        (taxYear, basket, unknownKey) => {
          if (unknownKey === "schemaVersion" || unknownKey === "carryoverLedger" || unknownKey === "foreignTaxCreditVintages") return;
          const payload = {
            schemaVersion: 1,
            priorTaxYear: taxYear - 1,
            foreignTaxCreditVintages: [{ taxYear: taxYear - 1, amountCents: 10_000, basket }],
            [unknownKey]: 123,
          };
          const imported = importCarryforwardJson(emptyDraft(taxYear), JSON.stringify(payload));
          expect(imported.ok).toBe(false);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("deduplicates scalar charitable and passive rows against existing dated or source-identified ledger rows", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        (taxYear, charityCents, passiveCents) => {
          const priorTaxYear = taxYear - 1;
          const existingLedger: CarryoverLedger = {
            version: 1,
            reviewed: true,
            sourceYear: priorTaxYear,
            provenance: "calculated",
            entries: [
              { kind: "charityCash", amountCents: charityCents, originYear: priorTaxYear, provenance: "calculated" },
              { kind: "passive", amountCents: passiveCents, source: "passive_activity:0", provenance: "calculated" },
            ],
            expectedDocuments: [],
            warnings: [],
          };
          const existing: TaxReturnInputDraft = { ...emptyDraft(taxYear), carryoverLedger: existingLedger };
          const repeated = importCarryforwardJson(
            existing,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              charitableContributionCarryoverCents: charityCents,
              passiveActivityLossCarryforwardCents: passiveCents,
            }),
          );
          expect(repeated.ok).toBe(true);
          if (!repeated.ok) return;
          const ledger = repeated.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger after repeating charity and passive balances");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          const charityRows = ledger.entries.filter((e) => e.kind === "charityCash");
          const passiveRows = ledger.entries.filter((e) => e.kind === "passive");
          expect(charityRows).toEqual([
            { kind: "charityCash", amountCents: charityCents, originYear: priorTaxYear, provenance: "calculated" },
          ]);
          expect(passiveRows).toEqual([
            { kind: "passive", amountCents: passiveCents, source: "passive_activity:0", provenance: "calculated" },
          ]);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("clears prior ST, LT, and QBI losses in draft and ledger on explicit zero corrections while preserving omitted fields", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 3_000_000 }),
        fc.integer({ min: 1, max: 3_000_000 }),
        fc.integer({ min: 1, max: 3_000_000 }),
        (taxYear, st, lt, qbi) => {
          const priorTaxYear = taxYear - 1;
          const initial = importCarryforwardJson(
            emptyDraft(taxYear),
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              shortTermLossCarryforwardCents: st,
              longTermLossCarryforwardCents: lt,
              qbiLossCarryforwardCents: qbi,
            }),
          );
          expect(initial.ok).toBe(true);
          if (!initial.ok) return;

          const clearedSt = importCarryforwardJson(
            initial.nextInput,
            JSON.stringify({ schemaVersion: 1, priorTaxYear, shortTermLossCarryforwardCents: 0 }),
          );
          expect(clearedSt.ok).toBe(true);
          if (!clearedSt.ok) return;
          expect(clearedSt.nextInput.priorShortTermLossCarryforwardCents).toBe(0);
          expect(clearedSt.nextInput.priorLongTermLossCarryforwardCents).toBe(lt);
          expect(clearedSt.nextInput.priorQbiLossCarryforwardCents).toBe(qbi);
          const ledger = clearedSt.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger after explicit zero correction");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          expect(ledger.entries.some((e) => e.kind === "shortTerm")).toBe(false);
          expect(ledger.entries.find((e) => e.kind === "longTerm")?.amountCents).toBe(lt);
          expect(ledger.entries.find((e) => e.kind === "qbi")?.amountCents).toBe(qbi);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("preserves both amounts when importing two FTC vintages for the same basket and year into an existing ledger, and warns on invalid ledgers", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.constantFrom(...BASKETS),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (taxYear, basket, amt1, amt2, stCents) => {
          const priorTaxYear = taxYear - 1;
          const existing: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            priorShortTermLossCarryforwardCents: stCents,
            carryoverLedger: makeCalculatedLedger(priorTaxYear, stCents, 0),
          };
          const imported = importCarryforwardJson(
            existing,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              foreignTaxCreditVintages: [
                { taxYear: priorTaxYear, amountCents: amt1, basket },
                { taxYear: priorTaxYear, amountCents: amt2, basket },
              ],
            }),
          );
          expect(imported.ok).toBe(true);
          if (!imported.ok) return;
          const ledger = imported.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger after same-year FTC vintage import");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          const ftcTotal = ledger.entries
            .filter((e) => e.kind.startsWith("ftc") && e.originYear === priorTaxYear)
            .reduce((sum, e) => sum + e.amountCents, 0);
          expect(ftcTotal).toBe(amt1 + amt2);

          const badLedger = importCarryforwardJson(
            emptyDraft(taxYear),
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              shortTermLossCarryforwardCents: stCents,
              carryoverLedger: { ...makeCalculatedLedger(priorTaxYear, stCents, 0), reviewed: "no" },
            }),
          );
          expect(badLedger.ok).toBe(true);
          if (!badLedger.ok) return;
          expect(badLedger.nextInput.priorShortTermLossCarryforwardCents).toBe(stCents);
          expect(badLedger.warnings.some((w) => /ledger was not imported/i.test(w))).toBe(true);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("preserves detailed charity and passive ledger rows with a warning when an aggregate scalar total differs", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        (taxYear, cashCents, nonCashCents, passiveA, passiveB, delta) => {
          const priorTaxYear = taxYear - 1;
          const detailedEntries: CarryoverLedger["entries"] = [
            { kind: "charityCash", amountCents: cashCents, originYear: priorTaxYear, provenance: "calculated" },
            { kind: "charityNonCash", amountCents: nonCashCents, originYear: priorTaxYear - 1, provenance: "calculated" },
            { kind: "passive", amountCents: passiveA, source: "passive_activity:0", provenance: "calculated" },
            { kind: "passive", amountCents: passiveB, source: "passive_activity:1", provenance: "calculated" },
          ];
          const existing: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            carryoverLedger: {
              version: 1,
              reviewed: true,
              sourceYear: priorTaxYear,
              provenance: "calculated",
              entries: detailedEntries,
              expectedDocuments: [],
              warnings: [],
            },
          };
          const imported = importCarryforwardJson(
            existing,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              charitableContributionCarryoverCents: cashCents + nonCashCents + delta,
              passiveActivityLossCarryforwardCents: passiveA + passiveB + delta,
            }),
          );
          expect(imported.ok).toBe(true);
          if (!imported.ok) return;
          const ledger = imported.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger after conflicting aggregate import");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          expect(ledger.reviewed).toBe(false);
          expect(ledger.entries).toEqual(detailedEntries);
          expect(imported.warnings.some((w) => /charitable.*differs.*detailed ledger rows/i.test(w))).toBe(true);
          expect(imported.warnings.some((w) => /passive.*differs.*detailed ledger rows/i.test(w))).toBe(true);
          expect(ledger.warnings.some((w) => /charitable.*differs.*detailed ledger rows/i.test(w))).toBe(true);
          expect(ledger.warnings.some((w) => /passive.*differs.*detailed ledger rows/i.test(w))).toBe(true);
          for (const warning of [...imported.warnings, ...ledger.warnings]) expect(warning).not.toMatch(/\$\d/);

          const singleDetailed: TaxReturnInputDraft = {
            ...emptyDraft(taxYear),
            carryoverLedger: {
              version: 1,
              reviewed: true,
              sourceYear: priorTaxYear,
              provenance: "calculated",
              entries: [
                { kind: "charityNonCash", amountCents: nonCashCents, originYear: priorTaxYear, provenance: "calculated" },
                { kind: "passive", amountCents: passiveA, source: "passive_activity:0", provenance: "calculated" },
              ],
              expectedDocuments: [],
              warnings: [],
            },
          };
          const singleImported = importCarryforwardJson(
            singleDetailed,
            JSON.stringify({
              schemaVersion: 1,
              priorTaxYear,
              charitableContributionCarryoverCents: nonCashCents + delta,
              passiveActivityLossCarryforwardCents: passiveA + delta,
            }),
          );
          expect(singleImported.ok).toBe(true);
          if (!singleImported.ok) return;
          expect(singleImported.nextInput.carryoverLedger?.entries).toEqual(singleDetailed.carryoverLedger?.entries);
          expect(singleImported.warnings.some((w) => /charitable.*differs.*detailed ledger rows/i.test(w))).toBe(true);
          expect(singleImported.warnings.some((w) => /passive.*differs.*detailed ledger rows/i.test(w))).toBe(true);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("clears conflicting positive entries in a supplied same-year ledger on explicit zero loss correction and warns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 1, max: 3_000_000 }),
        fc.integer({ min: 1, max: 3_000_000 }),
        fc.integer({ min: 1, max: 3_000_000 }),
        (taxYear, st, lt, qbi) => {
          const priorTaxYear = taxYear - 1;
          const suppliedLedger: CarryoverLedger = {
            version: 1,
            reviewed: true,
            sourceYear: priorTaxYear,
            provenance: "calculated",
            entries: [
              { kind: "shortTerm", amountCents: st, provenance: "calculated" },
              { kind: "longTerm", amountCents: lt, provenance: "calculated" },
              { kind: "qbi", amountCents: qbi, provenance: "calculated" },
            ],
            expectedDocuments: [],
            warnings: [],
          };
          const imported = importCarryforwardJson(
            emptyDraft(taxYear),
            JSON.stringify({ schemaVersion: 1, priorTaxYear, shortTermLossCarryforwardCents: 0, carryoverLedger: suppliedLedger }),
          );
          expect(imported.ok).toBe(true);
          if (!imported.ok) return;
          expect(imported.nextInput.priorShortTermLossCarryforwardCents).toBe(0);
          expect(imported.nextInput.priorLongTermLossCarryforwardCents).toBe(lt);
          expect(imported.nextInput.priorQbiLossCarryforwardCents).toBe(qbi);
          const ledger = imported.nextInput.carryoverLedger;
          if (!ledger) throw new Error("expected carryoverLedger after zero correction with supplied ledger");
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          expect(ledger.reviewed).toBe(false);
          expect(ledger.entries.some((entry) => entry.kind === "shortTerm")).toBe(false);
          expect(ledger.entries.find((entry) => entry.kind === "longTerm")?.amountCents).toBe(lt);
          expect(ledger.entries.find((entry) => entry.kind === "qbi")?.amountCents).toBe(qbi);
          expect(imported.warnings.some((w) => /explicit zero loss carryover cleared/i.test(w))).toBe(true);
          expect(ledger.warnings.some((w) => /explicit zero loss carryover cleared/i.test(w))).toBe(true);
          for (const warning of [...imported.warnings, ...ledger.warnings]) expect(warning).not.toMatch(/\$\d/);
        },
      ),
      { numRuns: 25 },
    );
  });
});
