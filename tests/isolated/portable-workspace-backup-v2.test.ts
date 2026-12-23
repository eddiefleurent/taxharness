import { createHash } from "node:crypto";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FilingProgress, summarizeFilingProgress } from "../../src/pipeline/filing-progress.js";
import type { PageAuditRecord } from "../../src/pipeline/types.js";
import { type Answers, type Inventory, planInterview } from "../../src/tax/index.js";
import type { ReturnImportSources } from "../../src/ui/draft/return-state.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { useReturnFiles } from "../../src/ui/review/ReturnFileActions.js";
import { useWorkspacePrefs } from "../../src/ui/workbench/use-workspace-prefs.js";
import { createWorkspaceActions } from "../../src/ui/workbench/workspace-actions.js";
import type { ReturnOptions } from "../../src/workspace/return-options.js";
import {
  canonicalJson,
  parseSnapshot,
  SNAPSHOT_FORMAT,
  SNAPSHOT_LEGACY_VERSION,
  SNAPSHOT_VERSION,
  serializeSnapshot,
} from "../../src/workspace/return-snapshot.js";
import { mountDom } from "../helpers/ui-return-workflows-helpers.js";

const SAVED_AT = "2026-03-10T15:30:00.000Z";

const BASE_OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "cents" };

const SAMPLE_INVENTORY: Inventory = [
  { form: "primaryW2", issuer: "Acme Corp", status: "expected" },
  { form: "interest", issuer: "First Bank", status: "waiting" },
  { form: "dividends", issuer: "Vanguard", status: "corrected" },
];

const SAMPLE_ANSWERS: Answers = {
  states: "no",
  jobs: "1",
  spouseJobs: "1",
  banks: "2",
  closed: "yes",
  rollover: "no",
  breaksRetirementEdu: "yes",
};

const SAMPLE_FILING_PROGRESS: FilingProgress = { federal: "pending", NC: "rejected" };

const SAMPLE_AUDIT: readonly PageAuditRecord[] = [
  {
    source: { uploadIndex: 0, physicalPage: 1 },
    filename: "acme-w2.pdf",
    pageIndex: 0,
    triage: { formType: "w2", formTypeConfidence: 0.98, route: "extract", model: "test/model", costUsd: 0.002 },
    outcome: "records_extracted",
    totalCostUsd: 0.002,
    skippedAsNoise: false,
    modelUsed: "test/model",
    escalated: false,
    recordsExtracted: 1,
    needsHumanReview: false,
    ownerAttribution: "primary",
  },
  {
    filename: "cover-letter.pdf",
    pageIndex: 0,
    triage: { formType: "unknown", formTypeConfidence: 0.12, route: "skip", model: "test/model", costUsd: 0.001 },
    skipReason: "no_tax_content",
    totalCostUsd: 0.001,
    skippedAsNoise: true,
    modelUsed: null,
    escalated: false,
    recordsExtracted: 0,
  },
];

const SAMPLE_IMPORT_SOURCES: ReturnImportSources = {
  files: [],
  records: {
    w2s: { 0: { uploadIndex: 0, physicalPage: 1 } },
    form1099Ints: { 0: { uploadIndex: 1, physicalPage: 2 } },
    form1099Divs: {},
    capitalLots: {},
  },
  unreadDocs: { "blurry-scan.pdf": 1 },
};

function signEnvelope(body: unknown, version: number = SNAPSHOT_LEGACY_VERSION): string {
  const checksum = `sha256:${createHash("sha256").update(canonicalJson(body)).digest("hex")}`;
  return JSON.stringify({ format: SNAPSHOT_FORMAT, version, savedAt: SAVED_AT, checksum, body });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Portable Workspace Backup v2", () => {
  it("serializes and restores full workspace state including review decisions, inventory, answers, filing progress, sources, and audit", async () => {
    const serialized = await serializeSnapshot(
      {
        options: BASE_OPTIONS,
        taxInput: SAMPLE_2025_INPUT,
        confirmations: { "w2:0:box1": "confirmed", "warning:0": "reviewed" },
        importWarnings: [
          { filename: "blurry-scan.pdf", message: "Low contrast on page 1", sources: [{ uploadIndex: 2, physicalPage: 1 }] },
        ],
        deferredCategories: ["side_gig", "crypto"],
        checkedTransferLines: ["1040:1a", "1040:2b", "NC-D400:6"],
        expectedIncomeTypes: ["w2", "bank_interest", "brokerage"],
        filingProgress: SAMPLE_FILING_PROGRESS,
        inventory: SAMPLE_INVENTORY,
        answers: SAMPLE_ANSWERS,
        importSources: { records: SAMPLE_IMPORT_SOURCES.records, unreadDocs: SAMPLE_IMPORT_SOURCES.unreadDocs },
        audit: SAMPLE_AUDIT,
      },
      new Date(SAVED_AT),
    );

    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;

    const rawEnvelope = JSON.parse(serialized.value);
    expect(rawEnvelope.format).toBe(SNAPSHOT_FORMAT);
    expect(rawEnvelope.version).toBe(SNAPSHOT_VERSION);
    expect(rawEnvelope.savedAt).toBe(SAVED_AT);
    expect(rawEnvelope.body.importSources.files).toBeUndefined();
    expect(serialized.value).not.toContain("authorization");
    expect(serialized.value).not.toContain("sessionToken");

    const parsed = await parseSnapshot(serialized.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.value.options).toEqual(BASE_OPTIONS);
    expect(parsed.value.confirmations).toEqual({ "w2:0:box1": "confirmed", "warning:0": "reviewed" });
    expect(parsed.value.importWarnings).toEqual([
      { filename: "blurry-scan.pdf", message: "Low contrast on page 1", sources: [{ uploadIndex: 2, physicalPage: 1 }] },
    ]);
    expect(parsed.value.deferredCategories).toEqual(["side_gig", "crypto"]);
    expect(parsed.value.checkedTransferLines).toEqual(["1040:1a", "1040:2b", "NC-D400:6"]);
    expect(parsed.value.expectedIncomeTypes).toEqual(["w2", "bank_interest", "brokerage"]);
    expect(parsed.value.filingProgress).toEqual(SAMPLE_FILING_PROGRESS);
    expect(parsed.value.inventory).toEqual(SAMPLE_INVENTORY);
    expect(parsed.value.answers).toEqual(SAMPLE_ANSWERS);
    expect(parsed.value.importSources).toEqual({ records: SAMPLE_IMPORT_SOURCES.records, unreadDocs: SAMPLE_IMPORT_SOURCES.unreadDocs });
    expect(parsed.value.audit).toEqual(SAMPLE_AUDIT);

    const expectedPlan = planInterview(SAMPLE_2025_INPUT, SAMPLE_ANSWERS, null, ["w2", "bank_interest", "brokerage"], SAMPLE_INVENTORY);
    const restoredPlan = planInterview(
      parsed.value.taxInput,
      parsed.value.answers,
      null,
      parsed.value.expectedIncomeTypes,
      parsed.value.inventory,
    );
    expect(restoredPlan).toEqual(expectedPlan);
    expect(summarizeFilingProgress(parsed.value.taxInput, parsed.value.filingProgress)).toEqual(
      summarizeFilingProgress(SAMPLE_2025_INPUT, SAMPLE_FILING_PROGRESS),
    );
  });

  it("upgrades v1 snapshots by defaulting missing workspace fields and round-trips to v2 as a fixed point", async () => {
    const v1Body = {
      options: BASE_OPTIONS,
      taxInput: SAMPLE_2025_INPUT,
      confirmations: { "w2:0:ein": "verified" },
      importWarnings: [{ filename: "old.pdf", message: "minor note" }],
    };
    const v1Text = signEnvelope(v1Body, SNAPSHOT_LEGACY_VERSION);

    const parsedV1 = await parseSnapshot(v1Text);
    expect(parsedV1.ok).toBe(true);
    if (!parsedV1.ok) return;

    expect(parsedV1.value.confirmations).toEqual({ "w2:0:ein": "verified" });
    expect(parsedV1.value.importWarnings).toEqual([{ filename: "old.pdf", message: "minor note" }]);
    expect(parsedV1.value.deferredCategories).toEqual([]);
    expect(parsedV1.value.checkedTransferLines).toEqual([]);
    expect(parsedV1.value.expectedIncomeTypes).toEqual([]);
    expect(parsedV1.value.filingProgress).toEqual({});
    expect(parsedV1.value.inventory).toEqual([]);
    expect(parsedV1.value.answers).toEqual({});
    expect(parsedV1.value.importSources).toBeUndefined();
    expect(parsedV1.value.audit).toBeUndefined();

    const upgradedText = await serializeSnapshot(parsedV1.value, new Date(SAVED_AT));
    expect(upgradedText.ok).toBe(true);
    if (!upgradedText.ok) return;
    expect(JSON.parse(upgradedText.value).version).toBe(SNAPSHOT_VERSION);

    const reparsed = await parseSnapshot(upgradedText.value);
    expect(reparsed).toEqual(parsedV1);
  });

  it("rejects corrupted, tampered, and invalid v2 backups including unsupported versions and unknown fields", async () => {
    const valid = await serializeSnapshot(
      {
        options: BASE_OPTIONS,
        taxInput: SAMPLE_2025_INPUT,
        confirmations: {},
        importWarnings: [],
        inventory: SAMPLE_INVENTORY,
        answers: SAMPLE_ANSWERS,
        filingProgress: SAMPLE_FILING_PROGRESS,
      },
      new Date(SAVED_AT),
    );
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;

    const envelope = JSON.parse(valid.value);

    const tampered = structuredClone(envelope);
    tampered.body.checkedTransferLines = ["1040:99"];
    expect(await parseSnapshot(JSON.stringify(tampered))).toEqual({ ok: false, error: expect.stringContaining("checksum") });

    const badInventory = structuredClone(envelope);
    badInventory.body.inventory = [
      { form: "primaryW2", issuer: "Same Co", status: "expected" },
      { form: "primaryW2", issuer: "same co", status: "expected" },
    ];
    expect((await parseSnapshot(signEnvelope(badInventory.body, SNAPSHOT_VERSION))).ok).toBe(false);

    const badProgress = structuredClone(envelope);
    badProgress.body.filingProgress = { federal: "invented_stage" };
    expect((await parseSnapshot(signEnvelope(badProgress.body, SNAPSHOT_VERSION))).ok).toBe(false);

    const extraField = structuredClone(envelope);
    extraField.body.secretToken = "leak";
    expect((await parseSnapshot(signEnvelope(extraField.body, SNAPSHOT_VERSION))).ok).toBe(false);

    const futureVersion = structuredClone(envelope);
    futureVersion.version = 3;
    expect((await parseSnapshot(JSON.stringify(futureVersion))).ok).toBe(false);
  });

  it("strips raw binary File objects when exporting through useReturnFiles and restores full state into a fresh workspace", async () => {
    const savedBlobs: Blob[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;

    let latestFiles: ReturnType<typeof useReturnFiles> | null = null;
    const restoredSnapshots: unknown[] = [];

    function ExportProbe() {
      latestFiles = useReturnFiles({
        options: BASE_OPTIONS,
        taxInput: SAMPLE_2025_INPUT,
        result: null,
        confirmations: { "w2:0:box1": "confirmed" },
        importWarnings: [{ filename: "acme-w2.pdf", message: "Check box 12" }],
        deferredCategories: ["side_gig"],
        checkedTransferLines: ["1040:1a"],
        expectedIncomeTypes: ["w2", "bank_interest"],
        filingProgress: SAMPLE_FILING_PROGRESS,
        inventory: SAMPLE_INVENTORY,
        answers: SAMPLE_ANSWERS,
        importSources: {
          ...SAMPLE_IMPORT_SOURCES,
          files: [new File(["%PDF-1.4 secret-binary"], "acme-w2.pdf", { type: "application/pdf" })],
        },
        audit: SAMPLE_AUDIT,
        onRestore: (snapshot) => restoredSnapshots.push(snapshot),
      });
      return createElement("div");
    }

    try {
      await mountDom(createElement(ExportProbe));
      URL.createObjectURL = (blob: Blob | MediaSource) => {
        if (typeof (blob as Blob).text === "function") savedBlobs.push(blob as Blob);
        return "blob:backup-test";
      };
      URL.revokeObjectURL = () => undefined;
      await act(async () => {
        latestFiles?.props.onSaveSnapshot();
        await vi.waitFor(() => {
          expect(savedBlobs).toHaveLength(1);
        });
      });
      const firstBlob = savedBlobs[0];
      if (!firstBlob) throw new Error("Expected exported blob");
      const exportedText = await firstBlob.text();
      expect(exportedText).not.toContain("secret-binary");

      const parsed = await parseSnapshot(exportedText);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const latestPrefsRef: { current: ReturnType<typeof useWorkspacePrefs> | null } = { current: null };
      const dispatchedActions: unknown[] = [];
      const confirmWith = vi.fn();
      const setTab = vi.fn();
      const calculateIntoDoc = vi.fn();

      function RestoreProbe() {
        latestPrefsRef.current = useWorkspacePrefs(null);
        return createElement("div");
      }

      await mountDom(createElement(RestoreProbe));
      expect(latestPrefsRef.current?.inventory).toEqual([]);
      expect(latestPrefsRef.current?.answers).toEqual({});
      expect(latestPrefsRef.current?.filingProgress).toEqual({});
      expect(latestPrefsRef.current?.deferredCategories).toEqual([]);
      expect(latestPrefsRef.current?.checkedTransferLines).toEqual([]);
      expect(latestPrefsRef.current?.expectedIncomeTypes).toEqual([]);

      const prefs = latestPrefsRef.current;
      if (!prefs) throw new Error("Missing restored prefs");

      const noop = vi.fn();
      const guard = { cancel: noop, start: noop, finish: noop, isCurrent: () => true, isDisposed: () => false, inFlight: () => false };
      const actions = createWorkspaceActions({
        setPriorSummary: noop,
        localBatch: {
          phase: { kind: "idle" },
          pendingAuth: false,
          clearPendingAuth: noop,
          markPendingAuth: noop,
          begin: noop,
          finish: noop,
          fail: noop,
          reset: noop,
        } as never,
        calcGuard: guard as never,
        ingestGuard: guard as never,
        dispatchIngest: noop,
        pdfExport: { cancel: noop } as never,
        carryforwardGuard: guard as never,
        returnFiles: { cancelSnapshotLoad: noop, clearStatus: noop } as never,
        setError: noop,
        setErrorKind: noop,
        setCarryforwardStatus: noop,
        setIngestNotice: noop,
        setConfirmSampleReplace: noop,
        draftSave: { cancel: noop } as never,
        prefs,
        setup: { confirmWith, reset: noop, profile: { taxYear: 2025, filingStatus: "mfj", state: "NC" } } as never,
        dispatchDoc: (action) => dispatchedActions.push(action),
        workspaceMainRef: { current: null },
        setFiles: noop,
        setNames: noop,
        setPrivacyConsent: noop,
        setFileStatuses: noop,
        taxInputRef: { current: null },
        calculateIntoDoc,
        options: BASE_OPTIONS,
        confirmedOptions: BASE_OPTIONS,
        docRef: { current: { kind: "empty" } } as never,
        applyCalculation: noop,
        resetDraftPersistence: noop,
        ownerId: "device",
        taxInput: null,
        isSample: false,
        setTab,
        names: { primary: "", spouse: "" },
        privacyConsent: false,
        ingestMode: "append",
        setIngestMode: noop,
        files: [],
      });

      await act(async () => {
        actions.restoreSnapshot(parsed.value);
      });

      expect(confirmWith).toHaveBeenCalledWith(BASE_OPTIONS);
      expect(latestPrefsRef.current?.inventory).toEqual(SAMPLE_INVENTORY);
      expect(latestPrefsRef.current?.answers).toEqual(SAMPLE_ANSWERS);
      expect(latestPrefsRef.current?.filingProgress).toEqual(SAMPLE_FILING_PROGRESS);
      expect(latestPrefsRef.current?.deferredCategories).toEqual(["side_gig"]);
      expect(latestPrefsRef.current?.checkedTransferLines).toEqual(["1040:1a"]);
      expect(latestPrefsRef.current?.expectedIncomeTypes).toEqual(["w2", "bank_interest"]);
      expect(latestPrefsRef.current?.lastSavedAt).toBeNull();
      expect(dispatchedActions).toContainEqual({
        type: "replace",
        taxInput: parsed.value.taxInput,
        result: null,
        audit: SAMPLE_AUDIT,
        importSources: { files: [], records: SAMPLE_IMPORT_SOURCES.records, unreadDocs: SAMPLE_IMPORT_SOURCES.unreadDocs },
        confirmations: { "w2:0:box1": "confirmed" },
        importWarnings: [{ filename: "acme-w2.pdf", message: "Check box 12" }],
        totalCostUsd: 0,
      });
      expect(setTab).toHaveBeenCalledWith("review");
      expect(calculateIntoDoc).toHaveBeenCalledWith(parsed.value.taxInput, false);
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });
});
