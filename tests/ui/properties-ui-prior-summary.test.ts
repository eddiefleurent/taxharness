import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../src/tax/index.js";
import { DRAFT_SCHEMA_VERSION, type DraftStorage, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { buildDraftPayload } from "../../src/ui/draft/use-draft-payload.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { createWorkspaceActions } from "../../src/ui/workbench/workspace-actions.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";

const OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" };
const INPUT = TaxReturnInputSchema.parse({ ...OPTIONS, w2s: [] });

const rawSummaryArb = fc.record({
  priorTaxYear: fc.option(fc.integer({ min: 2020, max: 2025 }), { nil: undefined }),
  agiCents: fc.integer({ min: -10_000_000, max: 10_000_000 }),
  totalTaxCents: fc.integer({ min: 0, max: 10_000_000 }),
  shortTermLossCarryforwardCents: fc.integer({ min: 0, max: 5_000_000 }),
  longTermLossCarryforwardCents: fc.integer({ min: 0, max: 5_000_000 }),
  qbiLossCarryforwardCents: fc.integer({ min: 0, max: 5_000_000 }),
  charitableCarryoverCents: fc.integer({ min: 0, max: 5_000_000 }),
  detectedPayers: fc.array(fc.constantFrom("Acme", "Fidelity", "Synthetic Bank"), { maxLength: 4 }),
  hadBrokerage: fc.boolean(),
  hadBankInterest: fc.boolean(),
  hadSideGig: fc.boolean(),
  hadRetirement: fc.boolean(),
});

const summaryArb = rawSummaryArb.map(
  (raw): PriorYearReturnSummary => ({
    source: "carryforward_json",
    ...(raw.priorTaxYear !== undefined ? { priorTaxYear: raw.priorTaxYear } : {}),
    agiCents: raw.agiCents,
    totalTaxCents: raw.totalTaxCents,
    shortTermLossCarryforwardCents: raw.shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents: raw.longTermLossCarryforwardCents,
    qbiLossCarryforwardCents: raw.qbiLossCarryforwardCents,
    charitableCarryoverCents: raw.charitableCarryoverCents,
    detectedPayers: raw.detectedPayers,
    hadBrokerage: raw.hadBrokerage,
    hadBankInterest: raw.hadBankInterest,
    hadSideGig: raw.hadSideGig,
    hadRetirement: raw.hadRetirement,
  }),
);

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function makeActions(
  setPriorSummary: (
    value: PriorYearReturnSummary | null | ((current: PriorYearReturnSummary | null) => PriorYearReturnSummary | null),
  ) => void,
) {
  const noop = () => undefined;
  const guard = { cancel: noop, start: noop, finish: noop, isCurrent: () => true, isDisposed: () => false, inFlight: () => false };
  return createWorkspaceActions({
    setPriorSummary,
    calcGuard: guard,
    ingestGuard: guard,
    carryforwardGuard: guard,
    dispatchIngest: noop,
    pdfExport: { cancel: noop },
    returnFiles: { cancelSnapshotLoad: noop, clearStatus: noop },
    setError: noop,
    setErrorKind: noop,
    setCarryforwardStatus: noop,
    setIngestNotice: noop,
    setConfirmSampleReplace: noop,
    draftSave: { cancel: noop },
    prefs: { adoptSaved: noop, clearSavedMark: noop },
    setup: { confirmWith: noop, reset: noop },
    dispatchDoc: noop,
    workspaceMainRef: { current: null },
    setFiles: noop,
    setNames: noop,
    setPrivacyConsent: noop,
    setFileStatuses: noop,
    taxInputRef: { current: null },
    calculateIntoDoc: noop,
    options: OPTIONS,
    confirmedOptions: OPTIONS,
    docRef: { current: { kind: "empty" } },
    applyCalculation: noop,
    resetDraftPersistence: noop,
    ownerId: "owner-a",
    taxInput: null,
    isSample: false,
    setTab: noop,
    names: { primary: "", spouse: "" },
    privacyConsent: false,
    ingestMode: "append",
    setIngestMode: noop,
    files: [],
  } as never);
}

describe("Round 4 UI priorSummary preservation", () => {
  it("round-trips priorSummary through draft payloads, drafts, snapshots, restore, and resume", async () => {
    await fc.assert(
      fc.asyncProperty(summaryArb, fc.boolean(), async (priorSummary, include) => {
        const storage = memoryStorage();
        const payload = buildDraftPayload({
          taxInput: INPUT,
          isSample: false,
          options: OPTIONS,
          confirmations: {},
          importWarnings: [],
          deferredCategories: [],
          checkedTransferLines: [],
          expectedIncomeTypes: [],
          priorSummary: include ? priorSummary : null,
        });
        expect(payload?.priorSummary).toEqual(include ? priorSummary : undefined);
        if (!payload) return;
        const savedAt = saveDraft(payload, storage, { ownerId: "owner-a", isSample: false });
        expect(savedAt).not.toBeNull();
        const loaded = loadDraft(storage, null, { ownerId: "owner-a" });
        expect(loaded?.taxInput).toEqual(INPUT);
        expect(loaded?.priorSummary).toEqual(include ? priorSummary : undefined);

        const serialized = await serializeSnapshot({
          options: OPTIONS,
          taxInput: INPUT,
          confirmations: {},
          importWarnings: [],
          ...(include ? { priorSummary } : {}),
        });
        expect(serialized.ok).toBe(true);
        if (!serialized.ok) return;
        const parsed = await parseSnapshot(serialized.value);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.priorSummary).toEqual(include ? priorSummary : undefined);

        let restored: PriorYearReturnSummary | null = include ? null : priorSummary;
        const actions = makeActions((value) => {
          restored = typeof value === "function" ? value(restored) : value;
        });
        actions.restoreSnapshot(parsed.value);
        expect(restored).toEqual(include ? priorSummary : null);

        let resumed: PriorYearReturnSummary | null = include ? null : priorSummary;
        const resumeActions = makeActions((value) => {
          resumed = typeof value === "function" ? value(resumed) : value;
        });
        if (loaded) resumeActions.adoptSavedDraft(loaded);
        expect(resumed).toEqual(include ? priorSummary : null);
      }),
      { numRuns: 12 },
    );
  });

  it("drops a malformed persisted priorSummary without discarding the draft", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000 }), (badValue) => {
        const storage = memoryStorage();
        storage.setItem(
          draftKeyForOwner("owner-a", 2025),
          JSON.stringify({
            schemaVersion: DRAFT_SCHEMA_VERSION,
            ownerId: "owner-a",
            taxYear: 2025,
            savedAt: "2026-04-01T00:00:00.000Z",
            isSample: false,
            draft: {
              taxInput: INPUT,
              options: OPTIONS,
              confirmations: {},
              importWarnings: [],
              priorSummary: { source: "carryforward_json", shortTermLossCarryforwardCents: -badValue },
            },
          }),
        );
        const loaded = loadDraft(storage, null, { ownerId: "owner-a" });
        expect(loaded?.taxInput).toEqual(INPUT);
        expect(loaded?.priorSummary).toBeUndefined();
      }),
      { numRuns: 8 },
    );
  });
});
