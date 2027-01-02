import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { resolveLocalInputPathArgs } from "../../src/mcp/io/local-input.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { loadWorkspaceState } from "../../src/mcp/workspace/binding.js";
import { unrecordedExtractionReviews } from "../../src/mcp/workspace/extraction-review.js";
import { SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

const dirs: string[] = [];
const NOW = () => "2026-04-15T12:00:00.000Z";

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mcp-audit-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function parseBody(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const READY_BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};

const VALID_W2_ENGINE = {
  owner: "primary",
  employer: "Acme Corp",
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_200_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
};

const FIDELITY_CSV = [
  "Account Name,Symbol,Description,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term",
  "Brokerage 1234,VTI,VANGUARD TOTAL STOCK,10,01/10/2023,06/15/2025,2500.00,2000.00,0.00,Long-term",
].join("\n");

describe("MCP audit readiness, workspace, submit, and ingest hardening", () => {
  it("enforces EXTRACTION_NEEDS_REVIEW when an exported snapshot is passed via inputPath", async () => {
    const root = tempRoot();
    const ws = "snap-review";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: READY_BASE_INPUT }, { root, now: NOW });
    const submitted = await dispatchLocalSubmitExtraction(
      { workspace: ws, documents: [{ legibility: "degraded", w2s: [VALID_W2_ENGINE] }] },
      { root, now: NOW },
    );
    expect(submitted.isError).toBeUndefined();

    const blockedSnap = join(root, "blocked.taxharness.json");
    const exp = await dispatchWorkspaceTool(
      "taxharness_workspace_export_snapshot",
      { workspace: ws, outputPath: blockedSnap },
      { root, now: NOW },
    );
    expect(exp.isError).toBeUndefined();

    for (const toolName of ["taxharness_validate", "taxharness_calculate"] as const) {
      const resolved = await resolveLocalInputPathArgs(toolName, { inputPath: blockedSnap });
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) throw new Error(resolved.error);
      const body = parseBody(dispatchToolCall(toolName, resolved.args));
      expect(body.filingReadiness).toBe("draft");
      const reasons = body.blockingReasons as Array<{ code: string }>;
      expect(reasons.some((r) => r.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
    }

    const txfResolved = await resolveLocalInputPathArgs("taxharness_txf", { inputPath: blockedSnap });
    expect(txfResolved.ok).toBe(true);
    if (!txfResolved.ok) throw new Error(txfResolved.error);
    const txfRes = dispatchToolCall("taxharness_txf", txfResolved.args);
    expect(txfRes.isError).toBe(true);
    expect(String(parseBody(txfRes).error)).toMatch(/filing-ready|review/i);

    const confirmed = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] },
      { root, now: NOW },
    );
    expect(confirmed.isError).toBeUndefined();

    const readySnap = join(root, "ready.taxharness.json");
    await dispatchWorkspaceTool("taxharness_workspace_export_snapshot", { workspace: ws, outputPath: readySnap }, { root, now: NOW });
    const readyResolved = await resolveLocalInputPathArgs("taxharness_validate", { inputPath: readySnap });
    expect(readyResolved.ok).toBe(true);
    if (!readyResolved.ok) throw new Error(readyResolved.error);
    expect(parseBody(dispatchToolCall("taxharness_validate", readyResolved.args)).filingReadiness).toBe("ready");
  });

  it("carries parent branch-active extraction reviews into hub amendment children", async () => {
    const root = tempRoot();
    const created = parseBody(
      await dispatchWorkspaceTool(
        "taxharness_hub_manage",
        { action: "create_return", householdLabel: "Audit Household", taxYear: 2025, label: "2025 Original", input: READY_BASE_INPUT },
        { root, now: NOW },
      ),
    );
    const parentId = (created.entry as { workspaceId: string }).workspaceId;

    const sub = await dispatchLocalSubmitExtraction(
      { workspace: parentId, documents: [{ legibility: "degraded", w2s: [VALID_W2_ENGINE] }] },
      { root, now: NOW },
    );
    expect(sub.isError).toBeUndefined();

    const amended = parseBody(
      await dispatchWorkspaceTool(
        "taxharness_hub_manage",
        { action: "create_amendment", workspace: parentId, label: "2025 Amended" },
        { root, now: NOW },
      ),
    );
    const childId = (amended.entry as { workspaceId: string }).workspaceId;
    const childStatus = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: childId }, { root, now: NOW }));
    expect(childStatus.filingReadiness).toBe("draft");
    expect((childStatus.blockingReasons as Array<{ code: string }>).some((r) => r.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
    expect((childStatus.needs_review as unknown[]).length).toBeGreaterThan(0);

    const blockedWorkpaper = await dispatchWorkspaceTool(
      "taxharness_workspace_export_workpaper",
      { workspace: childId, mode: "full", outputPath: join(root, "child-blocked.zip") },
      { root, now: NOW },
    );
    expect(blockedWorkpaper.isError).toBe(true);

    const confirmChild = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: childId, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] },
      { root, now: NOW },
    );
    expect(confirmChild.isError).toBeUndefined();
    const readyStatus = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: childId }, { root, now: NOW }));
    expect(readyStatus.filingReadiness).toBe("ready");
  });

  it("salvages parseable reviews or writes a repair review and strips prior EXTRACTION_NEEDS_REVIEW on repairSidecar", async () => {
    const root = tempRoot();
    const wsSalvage = "ws-salvage";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: wsSalvage, input: READY_BASE_INPUT }, { root, now: NOW });
    await dispatchLocalSubmitExtraction(
      { workspace: wsSalvage, documents: [{ legibility: "degraded", w2s: [VALID_W2_ENGINE] }] },
      { root, now: NOW },
    );
    const salvageRef = resolveWorkspaceRef(wsSalvage, root);
    if (!salvageRef.ok) throw new Error(salvageRef.error);
    writeFileSync(
      join(salvageRef.value.dir, SIDECAR_FILE),
      JSON.stringify({
        schemaVersion: 1,
        unexpectedField: true,
        ingestWarnings: [{ code: "nr:-:1:legibility", message: "Salvaged review entry", revision: 2 }],
      }),
    );
    const salvagedOpen = parseBody(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: wsSalvage, repairSidecar: true }, { root, now: NOW }),
    );
    expect(salvagedOpen.sidecarRepaired).toBe(true);
    expect(salvagedOpen.filingReadiness).toBe("draft");
    expect((salvagedOpen.needs_review as Array<{ message: string }>).some((r) => r.message === "Salvaged review entry")).toBe(true);

    const wsConfirmed = "ws-confirmed-corrupt";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: wsConfirmed, input: READY_BASE_INPUT }, { root, now: NOW });
    await dispatchLocalSubmitExtraction(
      { workspace: wsConfirmed, documents: [{ legibility: "degraded", w2s: [VALID_W2_ENGINE] }] },
      { root, now: NOW },
    );
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: wsConfirmed, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] },
      { root, now: NOW },
    );
    const beforeCorrupt = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsConfirmed }, { root }));
    expect(beforeCorrupt.filingReadiness).toBe("ready");

    const confRef = resolveWorkspaceRef(wsConfirmed, root);
    if (!confRef.ok) throw new Error(confRef.error);
    writeFileSync(join(confRef.value.dir, SIDECAR_FILE), "{corrupted-json");
    const repaired = parseBody(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: wsConfirmed, repairSidecar: true }, { root, now: NOW }),
    );
    expect(repaired.sidecarRepaired).toBe(true);
    expect(repaired.filingReadiness).toBe("draft");
    expect((repaired.blockingReasons as Array<{ code: string }>).some((r) => r.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
    expect(
      (repaired.needs_review as Array<{ message: string }>).some((r) =>
        r.message.includes("Sidecar was repaired after corruption; re-verify extracted sources before filing"),
      ),
    ).toBe(true);
  });

  it("withholds non-paginated wrong-year documents with tax_year_mismatch across tax years", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(2022, 2023, 2024, 2025, 2026), fc.integer({ min: 2018, max: 2030 }), async (draftYear, docYear) => {
        fc.pre(docYear !== draftYear);
        const res = await dispatchLocalSubmitExtraction({
          taxYear: draftYear,
          filingStatus: "single",
          state: "none",
          documents: [{ taxYear: docYear, w2s: [VALID_W2_ENGINE] }],
        });
        expect(res.isError).toBeUndefined();
        const body = parseBody(res);
        expect(body.appliedCount).toBe(0);
        expect((body.draft as { w2s: unknown[] }).w2s).toEqual([]);
        expect((body.needs_review as Array<{ code: string }>).some((f) => f.code === "tax_year_mismatch")).toBe(true);
        expect((body.documents as Array<{ status: string }>)[0]?.status).toBe("needs_review");
      }),
      { numRuns: 30 },
    );
  });

  it("routes { kind, record }, { formType, records }, and normalized form names, and flags unrouted_records", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("W2", "W-2", "Form W-2", "form_w2"),
        fc.constantFrom("kind_record", "formType_records"),
        async (label, shape) => {
          const doc = shape === "kind_record" ? { kind: label, record: VALID_W2_ENGINE } : { formType: label, records: [VALID_W2_ENGINE] };
          const res = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "single", state: "none", documents: [doc] });
          expect(res.isError).toBeUndefined();
          const body = parseBody(res);
          expect(body.appliedCount).toBe(1);
          expect(body.needs_review).toEqual([]);
          expect((body.draft as { w2s: unknown[] }).w2s).toHaveLength(1);
        },
      ),
      { numRuns: 16 },
    );

    const k1Res = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      documents: [{ formType: "Schedule K-1", record: { entityName: "Alpha LP", form: "1065", ordinaryBusinessCents: 100_000 } }],
    });
    expect(k1Res.isError).toBeUndefined();
    expect(parseBody(k1Res).appliedCount).toBe(1);

    const unroutedCases = [
      { w2s: VALID_W2_ENGINE },
      { record: VALID_W2_ENGINE },
      { records: [VALID_W2_ENGINE] },
      { formType: "W-2", records: VALID_W2_ENGINE },
    ];
    for (const doc of unroutedCases) {
      const res = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "single", state: "none", documents: [doc] });
      expect(res.isError).toBeUndefined();
      const body = parseBody(res);
      expect(body.appliedCount).toBe(0);
      expect((body.needs_review as Array<{ code: string }>).some((f) => f.code === "unrouted_records")).toBe(true);
      expect((body.documents as Array<{ status: string }>)[0]?.status).toBe("needs_review");
    }

    const unsupported = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        documents: [{ formType: "Form 9999", record: { foo: 1 } }],
      }),
    );
    const finding = (unsupported.needs_review as Array<{ code: string; message: string }>).find((f) => f.code === "unsupported_form");
    expect(finding?.code).toBe("unsupported_form");
    expect(finding?.message).toContain("w-2");
    expect(finding?.message).toContain("1099-int");
  });

  it("persists cross_format_duplicate and conflict warnings in workspace sidecar so readiness stays blocked", async () => {
    const root = tempRoot();
    const ws = "ws-dup-warn";
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: ws,
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          form1099Ints: [{ id: "int-1", payer: "Ally Bank", box1InterestCents: 25_000 }],
        },
      },
      { root, now: NOW },
    );
    const submitted = parseBody(
      await dispatchLocalSubmitExtraction(
        { workspace: ws, documents: [{ form1099Ints: [{ payer: "Ally Bank Online", box1InterestCents: 25_000 }] }] },
        { root, now: NOW },
      ),
    );
    expect((submitted.warnings as Array<{ code: string }>).some((w) => w.code === "cross_format_duplicate")).toBe(true);

    const status = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(status.filingReadiness).toBe("draft");
    expect((status.blockingReasons as Array<{ code: string }>).some((r) => r.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
    expect((status.needs_review as Array<{ code: string }>).some((r) => r.code === "cross_format_duplicate")).toBe(true);
  });

  it("rejects mismatched metadata on workspace submit/ingest and rejects taxYear patches on hub-indexed workspaces", async () => {
    const root = tempRoot();
    const created = parseBody(
      await dispatchWorkspaceTool(
        "taxharness_hub_manage",
        {
          action: "create_return",
          householdLabel: "Meta Household",
          taxYear: 2025,
          label: "2025 Return",
          input: { taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" },
        },
        { root, now: NOW },
      ),
    );
    const ws = (created.entry as { workspaceId: string }).workspaceId;
    const csvPath = join(root, "lots.csv");
    writeFileSync(csvPath, FIDELITY_CSV);

    const mismatches: Array<Record<string, unknown>> = [{ taxYear: 2024 }, { filingStatus: "mfj" }, { state: "NY" }];
    for (const bad of mismatches) {
      const subRes = await dispatchLocalSubmitExtraction(
        { workspace: ws, ...bad, documents: [{ w2s: [VALID_W2_ENGINE] }] },
        { root, now: NOW },
      );
      expect(subRes.isError).toBe(true);
      expect(String(parseBody(subRes).error)).toContain("taxharness_workspace_patch");

      const ingRes = await dispatchLocalIngestFiles({ workspace: ws, ...bad, paths: [csvPath] }, { root, now: NOW });
      expect(ingRes.isError).toBe(true);
      expect(String(parseBody(ingRes).error)).toContain("taxharness_workspace_patch");
    }

    const patchYear = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws, operations: [{ op: "set", field: "taxYear", value: 2024 }] },
      { root, now: NOW },
    );
    expect(patchYear.isError).toBe(true);
    expect(String(parseBody(patchYear).error)).toContain("hub-indexed");

    const patchState = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws, operations: [{ op: "set", field: "state", value: "NY" }] },
      { root, now: NOW },
    );
    expect(patchState.isError).toBeUndefined();
  });

  it("handles engine W-2 owner conflicts and omitted owners across filing statuses", async () => {
    const conflictRes = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        primaryNames: ["Jordan Primary"],
        spouseNames: ["Alex Spouse"],
        documents: [{ w2s: [{ ...VALID_W2_ENGINE, owner: "primary", recipientName: "Alex Spouse" }] }],
      }),
    );
    expect((conflictRes.needs_review as Array<{ code: string }>).some((f) => f.code === "owner_conflict")).toBe(true);

    const { owner: _omitted, ...w2NoOwner } = VALID_W2_ENGINE;
    for (const filingStatus of ["single", "hoh", "mfs"] as const) {
      const nonJoint = parseBody(
        await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, state: "none", documents: [{ w2s: [w2NoOwner] }] }),
      );
      expect(nonJoint.needs_review).toEqual([]);
      const row = (nonJoint.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s[0];
      expect(row?.owner).toBe("primary");
      expect(row?.ownerUncertain).toBeUndefined();
      const hinted = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          documents: [{ w2s: [{ ...w2NoOwner, ownerHint: "spouse" }] }],
        }),
      );
      expect((hinted.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s[0]).toMatchObject({ owner: "spouse" });
    }

    const jointResolved = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        primaryNames: ["Jordan Primary"],
        spouseNames: ["Alex Spouse"],
        documents: [{ w2s: [{ ...w2NoOwner, recipientName: "Alex Spouse" }] }],
      }),
    );
    expect(jointResolved.needs_review).toEqual([]);
    const resolvedRow = (jointResolved.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s[0];
    expect(resolvedRow?.owner).toBe("spouse");
    expect(resolvedRow?.ownerUncertain).toBeUndefined();

    const jointUncertain = parseBody(
      await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", state: "none", documents: [{ w2s: [w2NoOwner] }] }),
    );
    const uncertainRow = (jointUncertain.draft as { w2s: Array<{ owner: string; ownerUncertain?: boolean }> }).w2s[0];
    expect(uncertainRow?.owner).toBe("primary");
    expect(uncertainRow?.ownerUncertain).toBe(true);
  });

  it("hardens prior-year 1040, batch finalize errors, ingest exclusivity, confirm filingProgress, and hub_list archived", async () => {
    const invalidPriorYear = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        documents: [{ taxYear: 2025, priorYearForm1040: { adjustedGrossIncome: "90000.00" } }],
      }),
    );
    expect((invalidPriorYear.needs_review as Array<{ code: string }>).some((f) => f.code === "prior_year_mismatch")).toBe(true);
    expect(invalidPriorYear.appliedCount).toBe(0);

    const unknownKeyPrior = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        documents: [{ taxYear: 2024, priorYearForm1040: { adjustedGrossIncome: "90000.00", bogusField: "123" } }],
      }),
    );
    expect((unknownKeyPrior.needs_review as Array<{ code: string }>).some((f) => f.code === "schema_validation")).toBe(true);

    const validPrior = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        documents: [{ taxYear: 2024, priorYearForm1040: { adjustedGrossIncome: "90000.00", totalTax: "12000.00" } }],
      }),
    );
    expect(validPrior.needs_review).toEqual([]);
    expect(validPrior.appliedCount).toBe(1);
    expect((validPrior.documents as Array<{ status: string }>)[0]?.status).toBe("applied");

    const root = tempRoot();
    const docId = `taxharness-pdf-v1:1:${"b".repeat(64)}`;
    const batch = createStagedSubmit({ root });
    const started = parseBody(
      await batch.dispatch({
        action: "start",
        documentId: docId,
        taxYear: 2025,
        draft: { taxYear: 2025, filingStatus: "single", state: "none", w2s: "not-an-array" },
      }),
    );
    const token = String(started.token);
    await batch.dispatch({ action: "append", token, documents: [{ documentId: docId, pageNumber: 1, pageKind: "noise" }] });
    const finalized = await batch.dispatch({ action: "finalize", token });
    expect(finalized.isError).toBe(true);
    const finBody = parseBody(finalized);
    expect(Array.isArray(finBody.issues)).toBe(true);
    expect((finBody.issues as unknown[]).length).toBeGreaterThan(0);

    const ws = "ws-progress";
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: ws,
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          form1099SAs: [{ id: "sa-1", payerName: "HSA Bank", box1GrossDistributionCents: 10_000, distributionCode: "1" }],
        },
      },
      { root, now: NOW },
    );
    const firstConfirm = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, confirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] },
      { root, now: NOW },
    );
    expect(firstConfirm.isError).toBeUndefined();

    const progressConfirm = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, confirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"], filingProgress: { federal: "accepted" } },
      { root, now: NOW },
    );
    expect(progressConfirm.isError).toBeUndefined();
    expect((parseBody(progressConfirm).filingProgress as { federal?: string }).federal).toBe("accepted");

    const badHubList = await dispatchWorkspaceTool("taxharness_hub_list", { archived: "true" }, { root, now: NOW });
    expect(badHubList.isError).toBe(true);
    expect(String(parseBody(badHubList).error)).toContain("boolean");
  });

  it("ignores empty arrays and null values on record-bearing keys for blank noise pages", async () => {
    const root = tempRoot();
    const ws = "ws-blank-noise";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: READY_BASE_INPUT }, { root, now: NOW });
    const blankCases = [
      { pageKind: "noise", w2s: [] },
      { pageKind: "noise", w2s: null },
      { pageKind: "noise", records: [] },
      { pageKind: "noise", record: null },
    ];
    for (const doc of blankCases) {
      const res = parseBody(await dispatchLocalSubmitExtraction({ workspace: ws, documents: [doc] }, { root, now: NOW }));
      expect(res.appliedCount).toBe(0);
      expect(res.needs_review).toEqual([]);
      expect((res.documents as Array<{ status: string }>)[0]?.status).toBe("empty");
    }
    const status = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(status.filingReadiness).toBe("ready");
    expect(status.needs_review).toBeUndefined();
  });

  it("does not reopen confirmed persisted submit warnings when unchanged documents are resubmitted", async () => {
    const root = tempRoot();
    const ws = "ws-confirm-retry";
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: ws, input: { ...READY_BASE_INPUT, form1099Ints: [{ id: "int-1", payer: "Ally Bank", box1InterestCents: 25_000 }] } },
      { root, now: NOW },
    );
    const docs = [
      { form1099Ints: [{ payer: "Ally Bank Online", box1InterestCents: 25_000 }] },
      { form1099Ints: [{ payer: "Ally Bank Online", box1InterestCents: 25_000 }] },
    ];
    const first = parseBody(await dispatchLocalSubmitExtraction({ workspace: ws, documents: docs }, { root, now: NOW }));
    const firstCrossWarn = (first.warnings as Array<{ code: string; message: string }>).find((w) => w.code === "cross_format_duplicate");
    expect(firstCrossWarn?.code).toBe("cross_format_duplicate");
    expect((first.warnings as Array<{ code: string }>).some((w) => w.code === "native_duplicate")).toBe(true);

    const beforeConfirm = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(beforeConfirm.filingReadiness).toBe("draft");
    expect((beforeConfirm.needs_review as Array<{ code: string }>).map((r) => r.code)).toEqual(
      expect.arrayContaining(["cross_format_duplicate", "native_duplicate"]),
    );

    const confirmed = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] },
      { root, now: NOW },
    );
    expect(confirmed.isError).toBeUndefined();
    expect(parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root })).filingReadiness).toBe(
      "ready",
    );

    const retry = parseBody(await dispatchLocalSubmitExtraction({ workspace: ws, documents: docs }, { root, now: NOW }));
    expect((retry.warnings as Array<{ code: string }>).some((w) => w.code === "native_duplicate")).toBe(true);

    const afterRetry = parseBody(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(afterRetry.filingReadiness).toBe("ready");
    expect(afterRetry.blockingReasons).toEqual([]);
    expect(afterRetry.needs_review).toBeUndefined();

    const ref = resolveWorkspaceRef(ws, root);
    if (!ref.ok) throw new Error(ref.error);
    const sidecar = JSON.parse(readFileSync(join(ref.value.dir, SIDECAR_FILE), "utf8")) as {
      ingestWarnings: Array<{ code?: string; message: string }>;
    };
    expect(sidecar.ingestWarnings.filter((entry) => entry.code === "nr:-:-:native_duplicate")).toHaveLength(1);
    expect(sidecar.ingestWarnings.filter((entry) => entry.code === "nr:-:-:cross_format_duplicate")).toHaveLength(1);

    const loaded = loadWorkspaceState(ws, root);
    if (!loaded.ok) throw new Error(loaded.error);
    expect(
      unrecordedExtractionReviews(loaded.loaded, [
        { code: "cross_format_duplicate", message: firstCrossWarn?.message ?? "", pathDigest: null },
      ]),
    ).toEqual([]);
    expect(
      unrecordedExtractionReviews(loaded.loaded, [
        { code: "cross_format_duplicate", message: "Different duplicate warning message.", pathDigest: null },
      ]),
    ).toHaveLength(1);
    expect(unrecordedExtractionReviews(loaded.loaded, [{ code: "legibility", message: "Blurry page.", pathDigest: null }])).toHaveLength(1);
  });
});
