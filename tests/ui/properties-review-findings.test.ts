import { describe, expect, it } from "vitest";
import type { PageAuditRecord } from "../../src/pipeline/ingest.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import {
  createInitialReturnDocument,
  type ReturnDocumentAction,
  type ReturnDocumentState,
  reduceReturnDocument,
  returnDocumentView,
  workspaceOpenFindings,
} from "../../src/ui/draft/return-state.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { extractedPageCount } from "../../src/ui/review/AuditTable.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { createWorkspaceIngestActions } from "../../src/ui/workbench/workspace-ingest-actions.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

type DraftW2 = NonNullable<TaxReturnInputDraft["w2s"]>[number];

function makeUncertainW2(rng: SeededRng, index: number, stateWithheld = false): DraftW2 {
  const base = SAMPLE_2025_INPUT.w2s![0]!;
  return {
    ...base,
    id: `w2-${index}-${rng.digits(4)}`,
    employer: `Employer ${index + 1}-${rng.digits(3)}`,
    box1WagesCents: rng.cents(20_000, 150_000),
    box2FedWithheldCents: rng.cents(1_000, 20_000),
    ownerUncertain: true,
    state: stateWithheld ? "" : "NC",
    box17StateWithheldCents: stateWithheld ? rng.cents(100, 5_000) : 0,
  };
}

function makeCountAuditPage(index: number): PageAuditRecord {
  return {
    filename: `w2-batch-${index}.pdf`,
    pageIndex: index,
    triage: { formType: "w2", formTypeConfidence: 1, route: "w2", model: "test", costUsd: 0 },
    skippedAsNoise: false,
    modelUsed: null,
    escalated: false,
    recordsExtracted: 1,
    totalCostUsd: 0,
    needsHumanReview: true,
    receipts: { passed: true, hardFail: false, failures: [] },
    judge: { passed: false, yesProb: 0.2, needsEscalation: false, checks: [{ id: "record_count_correct", passed: false, yesProb: 0.2 }] },
  };
}

function confirmAllFindings(doc: ReturnDocumentState): ReturnDocumentState {
  const view = returnDocumentView(doc);
  const open = workspaceOpenFindings(
    doc.kind === "loaded",
    view.taxInput?.w2s,
    view.audit,
    view.confirmations,
    view.importSources?.records,
  );
  return open.reduce(
    (current, finding) => reduceReturnDocument(current, { type: "confirm_finding", key: finding.key, context: finding.context }),
    doc,
  );
}

function openFindingsFor(doc: ReturnDocumentState) {
  const view = returnDocumentView(doc);
  return workspaceOpenFindings(doc.kind === "loaded", view.taxInput?.w2s, view.audit, view.confirmations, view.importSources?.records);
}

function makeIngestActionsForDoc(initial: ReturnDocumentState) {
  const docRef: { current: ReturnDocumentState } = { current: initial };
  const taxInputRef: { current: TaxReturnInputDraft | null } = { current: returnDocumentView(initial).taxInput };
  const noop = () => undefined;
  const guard = {
    cancel: noop,
    start: () => ({ gen: 1, signal: new AbortController().signal }),
    finish: noop,
    isCurrent: () => true,
    isDisposed: () => false,
    inFlight: () => false,
  };
  const options = { taxYear: 2025 as const, filingStatus: "mfj" as const, state: "NC" as const, roundingMode: "cents" as const };
  const dispatchDoc = (action: ReturnDocumentAction) => {
    docRef.current = reduceReturnDocument(docRef.current, action);
    taxInputRef.current = returnDocumentView(docRef.current).taxInput;
  };
  const actions = createWorkspaceIngestActions({
    setPriorSummary: noop,
    localBatch: { batchLocalOnly: true },
    calcGuard: guard,
    ingestGuard: guard,
    carryforwardGuard: guard,
    dispatchIngest: noop,
    pdfExport: { cancel: noop },
    returnFiles: { cancelSnapshotLoad: noop, clearStatus: noop, loadSnapshot: noop },
    setError: noop,
    setErrorKind: noop,
    setCarryforwardStatus: noop,
    setIngestNotice: noop,
    setConfirmSampleReplace: noop,
    draftSave: { cancel: noop },
    prefs: { adoptSaved: noop, clearSavedMark: noop, resetPrefs: noop },
    setup: { confirmWith: noop, reset: noop, confirmedOptions: options, profile: { taxYear: 2025, filingStatus: "mfj", state: "NC" } },
    dispatchDoc,
    workspaceMainRef: { current: null },
    setFiles: noop,
    setNames: noop,
    setPrivacyConsent: noop,
    setFileStatuses: noop,
    taxInputRef,
    calculateIntoDoc: (next: TaxReturnInputDraft) => dispatchDoc({ type: "apply_calculation", taxInput: next, result: null, exact: true }),
    options,
    confirmedOptions: options,
    docRef,
    applyCalculation: noop,
    resetDraftPersistence: noop,
    ownerId: "owner-a",
    taxInput: returnDocumentView(initial).taxInput,
    isSample: false,
    setTab: noop,
    names: { primary: "", spouse: "" },
    privacyConsent: false,
    ingestMode: "append",
    setIngestMode: noop,
    files: [],
  } as never);
  return { actions, getDoc: () => docRef.current };
}

describe("review findings preserve evidence and reopen on edits", () => {
  it("counts only pages that produced records", () => {
    for (let unresolved = 0; unresolved < 4; unresolved++) {
      const audit = [{ recordsExtracted: 2 }, ...Array.from({ length: unresolved }, () => ({ recordsExtracted: 0 }))] as PageAuditRecord[];
      expect(extractedPageCount(audit)).toBe(1);
    }
  });

  it("finds state withholding without a state and removes the finding when corrected", () => {
    const base = SAMPLE_2025_INPUT.w2s![0]!;
    for (const amount of [1, 100, 10000]) {
      const input = { ...SAMPLE_2025_INPUT, w2s: [{ ...base, state: "", box17StateWithheldCents: amount }] };
      expect(reviewFindingsForW2s(input.w2s, []).some((finding) => finding.key.endsWith("-state"))).toBe(true);
      expect(
        reviewFindingsForW2s({ ...input, w2s: [{ ...input.w2s[0]!, state: "NC" }] }.w2s, []).some((finding) =>
          finding.key.endsWith("-state"),
        ),
      ).toBe(false);
    }
  });
  it("binds a count confirmation to the W-2 values", () => {
    const page = {
      filename: "synthetic.pdf",
      pageIndex: 0,
      triage: { formType: "w2" },
      skippedAsNoise: false,
      recordsExtracted: 1,
      needsHumanReview: true,
      receipts: { hardFail: false },
      judge: { checks: [{ id: "record_count_correct", passed: false }] },
    } as unknown as PageAuditRecord;
    const first = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, [page]).find((finding) => finding.confirmable)!;
    expect(first.confirmable).toBe(true);
    const row = SAMPLE_2025_INPUT.w2s![0]!;
    const edited = { ...SAMPLE_2025_INPUT, w2s: [{ ...row, box1WagesCents: row.box1WagesCents + 1 }] };
    const second = reviewFindingsForW2s(edited.w2s, [page]).find((finding) => finding.confirmable)!;
    expect(second.key).toBe(first.key);
    expect(second.context).not.toBe(first.context);
  });

  it("keeps the historical Box 17 finding after the current state is corrected", () => {
    const row = SAMPLE_2025_INPUT.w2s![0]!;
    const page = {
      filename: "synthetic.pdf",
      pageIndex: 0,
      triage: { formType: "w2" },
      recordsExtracted: 1,
      needsHumanReview: true,
    } as PageAuditRecord;
    for (const amount of [1, 100, 10000]) {
      const input = { ...SAMPLE_2025_INPUT, w2s: [{ ...row, state: "NC", box17StateWithheldCents: amount }] };
      const findings = reviewFindingsForW2s(input.w2s, [page]);
      expect(findings.some((finding) => finding.key.endsWith("-state"))).toBe(false);
      expect(findings.some((finding) => finding.key.endsWith("-unresolved"))).toBe(true);
    }
  });

  it("Property RF-1: unrelated apply_calculation edits preserve valid W-2 confirmations", () => {
    runProperty({
      name: "preserve confirmations on unrelated edits",
      runs: 40,
      baseSeed: 0x5732_0001,
      generate: (rng) => {
        const w2Count = 1 + rng.int(0, 2);
        const w2s = Array.from({ length: w2Count }, (_, idx) => makeUncertainW2(rng, idx, rng.bool(0.5)));
        const audit = rng.bool(0.5) ? [makeCountAuditPage(0)] : [];
        const baseInput: TaxReturnInputDraft = { ...SAMPLE_2025_INPUT, w2s, form1099Ints: [] };
        const editedInput: TaxReturnInputDraft = {
          ...baseInput,
          form1099Ints: [{ id: `int-${rng.digits(4)}`, payer: `Bank ${rng.digits(3)}`, box1InterestCents: rng.cents(10, 5_000) }],
        };
        return { baseInput, editedInput, audit };
      },
      check: ({ baseInput, editedInput, audit }) => {
        const initial = createInitialReturnDocument({ taxInput: baseInput, result: null, audit });
        const confirmed = confirmAllFindings(initial);
        const beforeConfirmations = returnDocumentView(confirmed).confirmations;
        expect(Object.keys(beforeConfirmations).length).toBeGreaterThan(0);
        expect(openFindingsFor(confirmed)).toEqual([]);

        const afterEdit = reduceReturnDocument(confirmed, { type: "apply_calculation", taxInput: editedInput, result: null });
        expect(returnDocumentView(afterEdit).confirmations).toEqual(beforeConfirmations);
        expect(openFindingsFor(afterEdit)).toEqual([]);
      },
    });
  });

  it("Property RF-2: editing a confirmed W-2 row invalidates that row permanently while keeping unchanged rows", () => {
    runProperty({
      name: "invalidate edited W-2 confirmation",
      runs: 40,
      baseSeed: 0x5732_0002,
      generate: (rng) => {
        const w2s = [makeUncertainW2(rng, 0), makeUncertainW2(rng, 1)];
        const wageDelta = rng.int(1, 50_000);
        return { baseInput: { ...SAMPLE_2025_INPUT, w2s }, wageDelta };
      },
      check: ({ baseInput, wageDelta }) => {
        const confirmed = confirmAllFindings(createInitialReturnDocument({ taxInput: baseInput, result: null }));
        const initialConfirmations = returnDocumentView(confirmed).confirmations;
        expect(Object.keys(initialConfirmations).sort()).toEqual(["w2-0-owner", "w2-1-owner"]);

        const editedW2s = [{ ...baseInput.w2s![0]!, box1WagesCents: baseInput.w2s![0]!.box1WagesCents + wageDelta }, baseInput.w2s![1]!];
        const afterEdit = reduceReturnDocument(confirmed, {
          type: "apply_calculation",
          taxInput: { ...baseInput, w2s: editedW2s },
          result: null,
        });
        expect(returnDocumentView(afterEdit).confirmations).toEqual({ "w2-1-owner": initialConfirmations["w2-1-owner"] });
        expect(openFindingsFor(afterEdit).map((finding) => finding.key)).toEqual(["w2-0-owner"]);

        const afterRevert = reduceReturnDocument(afterEdit, { type: "apply_calculation", taxInput: baseInput, result: null });
        expect(returnDocumentView(afterRevert).confirmations).toEqual({ "w2-1-owner": initialConfirmations["w2-1-owner"] });
        expect(openFindingsFor(afterRevert).map((finding) => finding.key)).toEqual(["w2-0-owner"]);
      },
    });
  });

  it("Property RF-3: reordering or deleting W-2 rows drops mismatched index-based confirmations", () => {
    runProperty({
      name: "drop mismatched confirmations on W-2 reorder or delete",
      runs: 40,
      baseSeed: 0x5732_0003,
      generate: (rng) => {
        const first = makeUncertainW2(rng, 0);
        const second = { ...makeUncertainW2(rng, 1), box1WagesCents: first.box1WagesCents + rng.int(100, 10_000) };
        return { baseInput: { ...SAMPLE_2025_INPUT, w2s: [first, second] } };
      },
      check: ({ baseInput }) => {
        const confirmed = confirmAllFindings(createInitialReturnDocument({ taxInput: baseInput, result: null }));
        const [first, second] = baseInput.w2s!;

        const reordered = reduceReturnDocument(confirmed, {
          type: "apply_calculation",
          taxInput: { ...baseInput, w2s: [second!, first!] },
          result: null,
        });
        expect(returnDocumentView(reordered).confirmations).toEqual({});
        expect(openFindingsFor(reordered).map((finding) => finding.key)).toEqual(["w2-0-owner", "w2-1-owner"]);

        const deletedFirst = reduceReturnDocument(confirmed, {
          type: "apply_calculation",
          taxInput: { ...baseInput, w2s: [second!] },
          result: null,
        });
        expect(returnDocumentView(deletedFirst).confirmations).toEqual({});
        expect(openFindingsFor(deletedFirst).map((finding) => finding.key)).toEqual(["w2-0-owner"]);
      },
    });
  });

  it("Property RF-4: rollover replace preserves valid confirmations, prunes stale keys, and fresh replace or clear resets", () => {
    runProperty({
      name: "replace and clear confirmation retention",
      runs: 40,
      baseSeed: 0x5732_0004,
      generate: (rng) => {
        const w2s = [makeUncertainW2(rng, 0), makeUncertainW2(rng, 1)];
        const carryover = rng.cents(100, 20_000);
        const wageDelta = rng.int(1, 25_000);
        return { baseInput: { ...SAMPLE_2025_INPUT, w2s }, carryover, wageDelta };
      },
      check: ({ baseInput, carryover, wageDelta }) => {
        const confirmed = confirmAllFindings(createInitialReturnDocument({ taxInput: baseInput, result: null }));
        const savedConfirmations = returnDocumentView(confirmed).confirmations;

        const rolloverInput: TaxReturnInputDraft = { ...baseInput, priorShortTermLossCarryforwardCents: carryover };
        const afterRollover = reduceReturnDocument(confirmed, {
          type: "replace",
          taxInput: rolloverInput,
          result: null,
          confirmations: savedConfirmations,
        });
        expect(returnDocumentView(afterRollover).confirmations).toEqual(savedConfirmations);
        expect(openFindingsFor(afterRollover)).toEqual([]);

        const modifiedRolloverInput: TaxReturnInputDraft = {
          ...rolloverInput,
          w2s: [{ ...baseInput.w2s![0]!, box1WagesCents: baseInput.w2s![0]!.box1WagesCents + wageDelta }, baseInput.w2s![1]!],
        };
        const afterModifiedRollover = reduceReturnDocument(confirmed, {
          type: "replace",
          taxInput: modifiedRolloverInput,
          result: null,
          confirmations: savedConfirmations,
        });
        expect(returnDocumentView(afterModifiedRollover).confirmations).toEqual({ "w2-1-owner": savedConfirmations["w2-1-owner"] });
        expect(openFindingsFor(afterModifiedRollover).map((finding) => finding.key)).toEqual(["w2-0-owner"]);

        const afterFreshReplace = reduceReturnDocument(confirmed, { type: "replace", taxInput: baseInput, result: null });
        expect(returnDocumentView(afterFreshReplace).confirmations).toEqual({});
        expect(openFindingsFor(afterFreshReplace).map((finding) => finding.key)).toEqual(["w2-0-owner", "w2-1-owner"]);

        const afterClear = reduceReturnDocument(confirmed, { type: "clear" });
        expect(returnDocumentView(afterClear).confirmations).toEqual({});
      },
    });
  });

  it("Property RF-5: applyPriorYearRollover preserves valid W-2 confirmations through commitPriorInput", () => {
    runProperty({
      name: "applyPriorYearRollover preserves valid confirmations",
      runs: 30,
      baseSeed: 0x5732_0005,
      generate: (rng) => {
        const w2s = [makeUncertainW2(rng, 0), makeUncertainW2(rng, 1)];
        const carryover = rng.cents(500, 30_000);
        return { baseInput: { ...SAMPLE_2025_INPUT, w2s }, carryover };
      },
      check: ({ baseInput, carryover }) => {
        const confirmed = confirmAllFindings(createInitialReturnDocument({ taxInput: baseInput, result: null }));
        const expectedConfirmations = returnDocumentView(confirmed).confirmations;
        const { actions, getDoc } = makeIngestActionsForDoc(confirmed);

        const nextInput: TaxReturnInputDraft = { ...baseInput, priorShortTermLossCarryforwardCents: carryover };
        actions.applyPriorYearRollover(nextInput, { taxYear: 2024, confirmed: true, lines: [], warnings: [] });

        const updated = getDoc();
        expect(returnDocumentView(updated).confirmations).toEqual(expectedConfirmations);
        expect(openFindingsFor(updated)).toEqual([]);
      },
    });
  });
});
