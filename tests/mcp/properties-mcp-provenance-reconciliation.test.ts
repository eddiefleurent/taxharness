import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { contentHashFor, dispatchLocalSubmitExtraction, pathDigestFor } from "../../src/mcp/submit/extraction.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { readWorkspaceSidecar, updateWorkspaceSidecar } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInput } from "../../src/tax/core/schemas.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { readRevision } from "../../src/workspace/revisions.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";
import {
  MAX_SUBMITTED_PROVENANCE_ENTRIES,
  mergeSubmittedProvenance,
  type SubmittedProvenanceEntry,
} from "../../src/workspace/submitted-provenance.js";

const NOW = () => "2026-03-20T12:00:00.000Z";

interface SubmitPayload {
  draft: TaxReturnInput;
  workspace?: string;
  revision?: number;
  appliedCount: number;
  deduplicatedCount: number;
  needs_review: Array<{ code: string; message: string; pathDigest?: string | null }>;
  warnings: Array<{ code: string; message: string }>;
  documents: Array<{ pathDigest: string | null; status: string; recordCounts: Record<string, number> }>;
}

function parseSubmit(result: McpToolCallResult): SubmitPayload {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as SubmitPayload;
}

function parseTool(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function tempRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "taxharness-provenance-")));
}

async function openWorkspace(root: string, workspace: string) {
  parseTool(
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace, input: { taxYear: 2025, filingStatus: "mfj", state: "NC" } },
      { root, now: NOW },
    ),
  );
}

function make1098(sourcePath: string, lender: string, interest: string, propertyTax: string) {
  return {
    sourcePath,
    form1098s: [
      {
        payerOrEmployerName: lender,
        box1MortgageInterest: interest,
        box2OutstandingPrincipal: "300,000.00",
        box5MortgageInsurancePremiums: "600.00",
        propertyTax,
      },
    ],
  };
}

function make1095A(documentId: string, premium: string, slcsp: string, aptc: string) {
  return {
    documentId,
    pageNumber: 1,
    form1095As: [
      {
        months: [
          { month: 1, enrollmentPremium: premium, slcsp, aptc },
          { month: 2, enrollmentPremium: premium, slcsp, aptc },
        ],
      },
    ],
  };
}

describe("revision-scoped content hashes with clear and undo reconciliation", () => {
  it("flags corrected Form 1098 resubmission as needs_review conflict and unblocks after clearing scheduleA", async () => {
    const root = tempRoot();
    try {
      await openWorkspace(root, "resubmit-1098");
      const path = "/docs/1098.pdf";
      const original = make1098(path, "First Bank", "10,000.00", "2,000.00");
      const corrected = make1098(path, "First Bank", "12,500.00", "2,400.00");

      const first = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1098", documents: [original] }, { root, now: NOW }),
      );
      expect(first.appliedCount).toBe(1);
      expect(first.documents[0]?.status).toBe("applied");
      expect(first.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
      expect(first.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);

      const replay = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1098", documents: [original] }, { root, now: NOW }),
      );
      expect(replay.appliedCount).toBe(0);
      expect(replay.documents[0]?.status).toBe("duplicate");
      expect(replay.needs_review).toEqual([]);
      expect(replay.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);

      const conflict = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1098", documents: [corrected] }, { root, now: NOW }),
      );
      expect(conflict.appliedCount).toBe(0);
      expect(conflict.documents[0]?.status).toBe("needs_review");
      expect(conflict.needs_review).toHaveLength(1);
      expect(conflict.needs_review[0]?.code).toBe("form_1098_resubmission_conflict");
      expect(conflict.needs_review[0]?.message).toContain("scheduleA");
      expect(conflict.needs_review[0]?.message).toContain("taxharness_workspace_undo");
      expect(conflict.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "resubmit-1098", operations: [{ op: "set", field: "scheduleA", value: null }] },
          { root, now: NOW },
        ),
      );

      const reapplied = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1098", documents: [corrected] }, { root, now: NOW }),
      );
      expect(reapplied.appliedCount).toBe(1);
      expect(reapplied.documents[0]?.status).toBe("applied");
      expect(reapplied.needs_review).toEqual([]);
      expect(reapplied.draft.scheduleA?.mortgageInterestCents).toBe(1_250_000);
      expect(reapplied.draft.scheduleA?.realEstateTaxesCents).toBe(240_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("flags corrected Form 1095-A resubmission as needs_review conflict and unblocks after clearing form8962", async () => {
    const root = tempRoot();
    try {
      await openWorkspace(root, "resubmit-1095a");
      const docId = "taxharness-pdf-v1:1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const original = make1095A(docId, "500.00", "600.00", "200.00");
      const corrected = make1095A(docId, "550.00", "650.00", "225.00");

      const first = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1095a", documents: [original] }, { root, now: NOW }),
      );
      expect(first.appliedCount).toBe(1);
      expect(first.documents[0]?.status).toBe("applied");
      expect(first.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 20_000 });

      const replay = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1095a", documents: [original] }, { root, now: NOW }),
      );
      expect(replay.appliedCount).toBe(0);
      expect(replay.documents[0]?.status).toBe("duplicate");
      expect(replay.needs_review).toEqual([]);

      const conflict = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1095a", documents: [corrected] }, { root, now: NOW }),
      );
      expect(conflict.appliedCount).toBe(0);
      expect(conflict.documents[0]?.status).toBe("needs_review");
      expect(conflict.needs_review).toHaveLength(1);
      expect(conflict.needs_review[0]?.code).toBe("form_1095a_resubmission_conflict");
      expect(conflict.needs_review[0]?.message).toContain("form8962");
      expect(conflict.needs_review[0]?.message).toContain("taxharness_workspace_undo");
      expect(conflict.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 20_000 });

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "resubmit-1095a", operations: [{ op: "set", field: "form8962", value: null }] },
          { root, now: NOW },
        ),
      );

      const reapplied = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "resubmit-1095a", documents: [corrected] }, { root, now: NOW }),
      );
      expect(reapplied.appliedCount).toBe(1);
      expect(reapplied.documents[0]?.status).toBe("applied");
      expect(reapplied.needs_review).toEqual([]);
      expect(reapplied.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 55_000, slcspCents: 65_000, aptcCents: 22_500 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("drops only the cleared form bucket when patching scheduleA vs form8962", async () => {
    const root = tempRoot();
    try {
      await openWorkspace(root, "bucket-isolation");
      const doc1098 = make1098("/docs/1098.pdf", "Bank A", "8,000.00", "1,500.00");
      const doc1095A = make1095A(
        "taxharness-pdf-v1:1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "450.00",
        "550.00",
        "180.00",
      );

      parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "bucket-isolation", documents: [doc1098, doc1095A] }, { root, now: NOW }),
      );

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "bucket-isolation", operations: [{ op: "set", field: "scheduleA", value: null }] },
          { root, now: NOW },
        ),
      );

      const replay1095A = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "bucket-isolation", documents: [doc1095A] }, { root, now: NOW }),
      );
      expect(replay1095A.appliedCount).toBe(0);
      expect(replay1095A.documents[0]?.status).toBe("duplicate");

      const reapplied1098 = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "bucket-isolation", documents: [doc1098] }, { root, now: NOW }),
      );
      expect(reapplied1098.appliedCount).toBe(1);
      expect(reapplied1098.documents[0]?.status).toBe("applied");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("restores revision-scoped provenance on undo and redo across multi-lender Form 1098 revisions", async () => {
    const root = tempRoot();
    try {
      await openWorkspace(root, "undo-1098");
      const lenderA = make1098("/docs/lender-a.pdf", "Lender A", "10,000.00", "2,000.00");
      const lenderB = make1098("/docs/lender-b.pdf", "Lender B", "4,000.00", "1,000.00");
      const lenderBCorrected = make1098("/docs/lender-b.pdf", "Lender B", "4,500.00", "1,200.00");

      const rev2 = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "undo-1098", documents: [lenderA] }, { root, now: NOW }));
      expect(rev2.revision).toBe(2);
      const rev3 = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "undo-1098", documents: [lenderB] }, { root, now: NOW }));
      expect(rev3.revision).toBe(3);
      expect(rev3.draft.scheduleA?.mortgageInterestCents).toBe(1_400_000);

      const undoneTo2 = parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "undo-1098" }, { root, now: NOW }));
      expect(undoneTo2.revision).toBe(2);

      const replayA = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "undo-1098", documents: [lenderA] }, { root, now: NOW }),
      );
      expect(replayA.appliedCount).toBe(0);
      expect(replayA.documents[0]?.status).toBe("duplicate");
      expect(replayA.needs_review).toEqual([]);

      const redoneTo3 = parseTool(await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: "undo-1098" }, { root, now: NOW }));
      expect(redoneTo3.revision).toBe(3);

      const replayBAfterRedo = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "undo-1098", documents: [lenderB] }, { root, now: NOW }),
      );
      expect(replayBAfterRedo.appliedCount).toBe(0);
      expect(replayBAfterRedo.documents[0]?.status).toBe("duplicate");

      parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "undo-1098" }, { root, now: NOW }));
      const reappliedB = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "undo-1098", documents: [lenderBCorrected] }, { root, now: NOW }),
      );
      expect(reappliedB.appliedCount).toBe(1);
      expect(reappliedB.documents[0]?.status).toBe("applied");
      expect(reappliedB.draft.scheduleA?.mortgageInterestCents).toBe(1_450_000);
      expect(reappliedB.draft.scheduleA?.realEstateTaxesCents).toBe(320_000);

      parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "undo-1098", steps: 2 }, { root, now: NOW }));
      const reappliedA = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "undo-1098", documents: [lenderA] }, { root, now: NOW }),
      );
      expect(reappliedA.appliedCount).toBe(1);
      expect(reappliedA.documents[0]?.status).toBe("applied");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("round-trips submittedProvenance through Backup v2 snapshots without leaking raw paths and stays compatible with legacy submittedPathDigests", async () => {
    const root = tempRoot();
    try {
      await openWorkspace(root, "snap-prov");
      const rawPath = "/private/alice-smith/sensitive-lender-1098.pdf";
      const doc1098 = make1098(rawPath, "First Mortgage Co", "9,000.00", "1,800.00");
      const doc1098Corrected = make1098(rawPath, "First Mortgage Co", "9,500.00", "1,900.00");
      parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "snap-prov", documents: [doc1098] }, { root, now: NOW }));

      const ref = resolveWorkspaceRef("snap-prov", root);
      expect(ref.ok).toBe(true);
      if (!ref.ok) throw new Error(ref.error);
      const rev2Raw = readFileSync(join(ref.value.dir, "revisions", "000002.json"), "utf8");
      expect(rev2Raw).not.toContain("alice-smith");
      expect(rev2Raw).not.toContain("sensitive-lender-1098.pdf");

      const snapPath = join(root, "snap-prov.taxharness.json");
      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_export_snapshot",
          { workspace: "snap-prov", outputPath: snapPath },
          { root, now: NOW },
        ),
      );
      const snapText = readFileSync(snapPath, "utf8");
      expect(snapText).not.toContain("alice-smith");
      expect(snapText).not.toContain("sensitive-lender-1098.pdf");
      const parsedSnap = await parseSnapshot(snapText);
      expect(parsedSnap.ok).toBe(true);
      if (!parsedSnap.ok) return;
      expect(parsedSnap.value.submittedProvenance).toHaveLength(1);
      expect(parsedSnap.value.submittedProvenance?.[0]?.pathDigest).toBe(pathDigestFor(rawPath));
      expect(parsedSnap.value.submittedProvenance?.[0]?.formKind).toBe("form1098");

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "snap-prov-restored", inputPath: snapPath },
          { root, now: NOW },
        ),
      );
      const replayRestored = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "snap-prov-restored", documents: [doc1098] }, { root, now: NOW }),
      );
      expect(replayRestored.appliedCount).toBe(0);
      expect(replayRestored.documents[0]?.status).toBe("duplicate");

      const conflictRestored = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "snap-prov-restored", documents: [doc1098Corrected] }, { root, now: NOW }),
      );
      expect(conflictRestored.appliedCount).toBe(0);
      expect(conflictRestored.documents[0]?.status).toBe("needs_review");
      expect(conflictRestored.needs_review[0]?.code).toBe("form_1098_resubmission_conflict");

      const legacyPath = "/docs/legacy-1098.pdf";
      const legacyDigest = pathDigestFor(legacyPath);
      if (!legacyDigest) throw new Error("Expected path digest");
      const legacySnapshot = await serializeSnapshot({
        options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
        taxInput: {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "NC",
          roundingMode: "cents",
          scheduleA: {
            mortgageInterestCents: 500_000,
            realEstateTaxesCents: 100_000,
            stateAndLocalTaxesCents: 0,
            mortgageAverageBalanceCents: 0,
            mortgageInsurancePremiumsCents: 0,
            charitableCashCents: 0,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
            otherItemizedCents: 0,
          },
        },
        confirmations: {},
        importWarnings: [],
        submittedPathDigests: [legacyDigest],
      });
      expect(legacySnapshot.ok).toBe(true);
      if (!legacySnapshot.ok) return;
      const legacySnapFile = join(root, "legacy.taxharness.json");
      const { writeFileSync } = await import("node:fs");
      writeFileSync(legacySnapFile, legacySnapshot.value);
      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "legacy-restored", inputPath: legacySnapFile },
          { root, now: NOW },
        ),
      );
      const legacyDoc = make1098(legacyPath, "Legacy Bank", "5,000.00", "1,000.00");
      const legacyReplay = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "legacy-restored", documents: [legacyDoc] }, { root, now: NOW }),
      );
      expect(legacyReplay.appliedCount).toBe(0);
      expect(legacyReplay.documents[0]?.status).toBe("duplicate");

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "legacy-restored", operations: [{ op: "set", field: "scheduleA", value: null }] },
          { root, now: NOW },
        ),
      );
      const legacyRef = resolveWorkspaceRef("legacy-restored", root);
      if (!legacyRef.ok) throw new Error(legacyRef.error);
      const legacySidecar = readWorkspaceSidecar(legacyRef.value);
      expect(legacySidecar.ok).toBe(true);
      if (legacySidecar.ok) expect(legacySidecar.value.submittedPathDigests).toBeUndefined();

      const legacyReapplied = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: "legacy-restored", documents: [legacyDoc] }, { root, now: NOW }),
      );
      expect(legacyReapplied.appliedCount).toBe(1);
      expect(legacyReapplied.documents[0]?.status).toBe("applied");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reconciles legacy sidecar submittedPathDigests on undo and enforces the 10,000 provenance entry cap", async () => {
    const root = tempRoot();
    try {
      await openWorkspace(root, "legacy-undo");
      const legacyPath = "/docs/old-1098.pdf";
      const legacyDigest = pathDigestFor(legacyPath);
      if (!legacyDigest) throw new Error("Expected path digest");
      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "legacy-undo",
            operations: [
              {
                op: "set",
                field: "scheduleA",
                value: {
                  mortgageInterestCents: 600_000,
                  realEstateTaxesCents: 0,
                  stateAndLocalTaxesCents: 0,
                  mortgageAverageBalanceCents: 0,
                  mortgageInsurancePremiumsCents: 0,
                  charitableCashCents: 0,
                  charitableNonCashCents: 0,
                  medicalExpensesCents: 0,
                  otherItemizedCents: 0,
                },
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      const ref = resolveWorkspaceRef("legacy-undo", root);
      if (!ref.ok) throw new Error(ref.error);
      const seeded = updateWorkspaceSidecar(ref.value, (current) => ({ ...current, submittedPathDigests: [legacyDigest] }));
      expect(seeded.ok).toBe(true);

      parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "legacy-undo" }, { root, now: NOW }));
      const afterUndo = readWorkspaceSidecar(ref.value);
      expect(afterUndo.ok).toBe(true);
      if (afterUndo.ok) expect(afterUndo.value.submittedPathDigests).toBeUndefined();

      const rev1 = readRevision(ref.value, 1);
      expect(rev1.ok).toBe(true);
      if (rev1.ok) expect(rev1.value.submittedProvenance).toBeUndefined();

      const hashA = contentHashFor("form1098", [{ id: "local-0", lender: "Bank", box1MortgageInterestCents: 100 }]);
      const hashB = contentHashFor("form1098", [{ id: "local-9", lender: "Bank", box1MortgageInterestCents: 100 }]);
      expect(hashA).toBe(hashB);

      const overflow: SubmittedProvenanceEntry[] = Array.from({ length: MAX_SUBMITTED_PROVENANCE_ENTRIES + 25 }, (_, i) => ({
        pathDigest: i.toString(16).padStart(64, "0"),
        formKind: "form1098",
        contentHash: hashA,
      }));
      const capped = mergeSubmittedProvenance(undefined, overflow);
      expect(capped).toHaveLength(MAX_SUBMITTED_PROVENANCE_ENTRIES);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves Form 1098 replay and Form 1095-A conflict tracking across editWorkspace and investor apply:true edits", async () => {
    const root = tempRoot();
    try {
      const ws = "carry-forward-edits";
      const submit = (documents: unknown[]) => dispatchLocalSubmitExtraction({ workspace: ws, documents }, { root, now: NOW });
      const runInv = (name: string, args: Record<string, unknown>) =>
        dispatchLocalInvestorTool(name, { workspace: ws, apply: true, ...args }, { root, now: NOW });
      const common = { owner: "primary", costBasisCents: 0, term: "short" };
      const lot = {
        ...common,
        id: "lot-rsu",
        source: "1099-b",
        broker: "B",
        description: "RSU",
        dateAcquired: "2025-02-01",
        dateSold: "2025-06-01",
        quantity: 100,
        proceedsCents: 2_200_000,
      };
      const crypto = {
        ...common,
        id: "da-1",
        source: "crypto",
        broker: "CV",
        accountId: "a1",
        description: "BTC",
        symbol: "BTC",
        dateSold: "2025-06-15",
        quantity: 1,
        proceedsCents: 9_000_000,
        reportedOn1099B: true,
        covered: false,
      };
      const fact = { id: "fact-rsu", lotId: "lot-rsu", plan: "rsu", quantity: 100, actualCostCents: 0, acquisitionFmvCents: 1_800_000 };
      const acq = {
        id: "acq-btc",
        broker: "CV",
        accountId: "a1",
        description: "BTC",
        symbol: "BTC",
        dateAcquired: "2024-01-10",
        quantity: 1,
        costBasisCents: 3_000_000,
      };
      const input = {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "NC",
        roundingMode: "cents",
        capitalLots: [lot, crypto],
        equityCompFacts: [fact],
        capitalAcquisitions: [acq],
      };
      parseTool(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input }, { root, now: NOW }));

      const doc1098 = make1098("/docs/1098-edit.pdf", "First Bank", "12,000.00", "2,000.00");
      const docId = "taxharness-pdf-v1:1:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
      const doc1095A = make1095A(docId, "500.00", "600.00", "200.00");
      const doc1095ACorrected = make1095A(docId, "550.00", "650.00", "225.00");
      const first = parseSubmit(await submit([doc1098, doc1095A]));
      expect(first.revision).toBe(2);
      expect(first.draft.scheduleA?.mortgageInterestCents).toBe(1_200_000);

      const assertIntact = async () => {
        const replay1098 = parseSubmit(await submit([doc1098]));
        expect(replay1098.appliedCount).toBe(0);
        expect(replay1098.documents[0]?.status).toBe("duplicate");
        expect(replay1098.draft.scheduleA?.mortgageInterestCents).toBe(1_200_000);
        const conflict1095A = parseSubmit(await submit([doc1095ACorrected]));
        expect(conflict1095A.appliedCount).toBe(0);
        expect(conflict1095A.documents[0]?.status).toBe("needs_review");
        expect(conflict1095A.needs_review[0]?.code).toBe("form_1095a_resubmission_conflict");
      };

      expect(parseTool(editWorkspace(ws, { baseRevision: 2, input: { ...first.draft, state: "CA" } }, root, NOW)).revision).toBe(3);
      await assertIntact();
      expect(parseTool(await runInv("taxharness_reconcile_equity_comp", { expectedRevision: 3 }))).toMatchObject({
        applied: true,
        revision: 4,
      });
      await assertIntact();
      expect(parseTool(await runInv("taxharness_fill_wallet_basis", { method: "fifo", expectedRevision: 4 }))).toMatchObject({
        applied: true,
        revision: 5,
      });
      await assertIntact();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("drops only the cleared provenance bucket when editWorkspace clears scheduleA or form8962", async () => {
    const root = tempRoot();
    try {
      const ws = "edit-clear-provenance";
      const submit = (documents: unknown[]) => dispatchLocalSubmitExtraction({ workspace: ws, documents }, { root, now: NOW });
      await openWorkspace(root, ws);
      const doc1098 = make1098("/docs/1098-clear.pdf", "Bank A", "12,000.00", "2,000.00");
      const doc1098Corrected = make1098("/docs/1098-clear.pdf", "Bank A", "13,000.00", "2,100.00");
      const docId = "taxharness-pdf-v1:1:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
      const doc1095A = make1095A(docId, "500.00", "600.00", "200.00");
      const doc1095ACorrected = make1095A(docId, "550.00", "650.00", "225.00");
      const first = parseSubmit(await submit([doc1098, doc1095A]));
      const { scheduleA: _clearedA, ...withoutScheduleA } = first.draft;
      expect(parseTool(editWorkspace(ws, { baseRevision: 2, input: withoutScheduleA }, root, NOW)).revision).toBe(3);
      const stillConflict1095A = parseSubmit(await submit([doc1095ACorrected]));
      expect(stillConflict1095A.appliedCount).toBe(0);
      expect(stillConflict1095A.needs_review[0]?.code).toBe("form_1095a_resubmission_conflict");
      const reapplied1098 = parseSubmit(await submit([doc1098Corrected]));
      expect(reapplied1098.appliedCount).toBe(1);
      expect(reapplied1098.draft.scheduleA?.mortgageInterestCents).toBe(1_300_000);
      const { form8962: _cleared8962, ...withoutForm8962 } = reapplied1098.draft;
      expect(parseTool(editWorkspace(ws, { baseRevision: 4, input: withoutForm8962 }, root, NOW)).revision).toBe(5);
      const stillReplay1098 = parseSubmit(await submit([doc1098Corrected]));
      expect(stillReplay1098.appliedCount).toBe(0);
      expect(stillReplay1098.documents[0]?.status).toBe("duplicate");
      const reapplied1095A = parseSubmit(await submit([doc1095ACorrected]));
      expect(reapplied1095A.appliedCount).toBe(1);
      expect(reapplied1095A.draft.form8962?.months?.[0]?.enrollmentPremiumsCents).toBe(55_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
