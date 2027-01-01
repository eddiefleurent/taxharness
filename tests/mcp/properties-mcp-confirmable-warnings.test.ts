import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sanitizeDiagnostics } from "../../src/mcp/core/sanitize.js";
import { handleMcpMessage } from "../../src/mcp/core/server.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../src/workspace/local-limits.js";

const dirs: string[] = [];

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-confirm-warnings-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("Expected JSON object");
  return parsed;
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function parseTool(result: { content: Array<{ text: string }>; isError?: boolean }) {
  return { error: result.isError === true, body: parseJsonObject(result.content[0]?.text ?? "{}") };
}

async function callMcpWithWorkspace(toolName: string, args: Record<string, unknown>, root: string) {
  if (toolName === "taxharness_check_gaps") {
    return parseTool(await dispatchLocalReasoningTool(toolName, args, root));
  }
  const resolved = await resolveLocalToolArgs(toolName, args, root);
  if (!resolved.ok) return { error: true, body: { error: resolved.error } };
  const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: resolved.args } });
  const raw: unknown = handleMcpMessage(rpc, { complexityLimits: LOCAL_COMPLEXITY_LIMITS, localStdio: true });
  if (!isRecord(raw) || !isRecord(raw.result) || !Array.isArray(raw.result.content)) {
    throw new Error(`Missing MCP result for ${toolName}`);
  }
  const first = raw.result.content[0];
  const text = isRecord(first) && typeof first.text === "string" ? first.text : "{}";
  return { error: raw.result.isError === true, body: parseJsonObject(text) };
}

const HSA_CODE = "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED";

const BASE_1099SA_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
  form1099SAs: [{ owner: "primary", box1GrossDistributionCents: 150_000 }],
};

describe("MCP confirmable blocking warnings parity", () => {
  it("preserves confirmable, confirmLabel, and fieldPath across validate, calculate, filing_plan, and check_gaps without weakening PII redaction", async () => {
    const root = tempRoot();
    const ws = "ws-hsa-meta";
    const opened = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_1099SA_INPUT }, { root }),
    );
    expect(opened.error).toBe(false);
    expect(opened.body.filingReadiness).toBe("draft");

    const validate = await callMcpWithWorkspace("taxharness_validate", { workspace: ws }, root);
    expect(validate.error).toBe(false);
    expect(validate.body.filingReadiness).toBe("draft");
    expect(asRecords(validate.body.blockingReasons)).toEqual([
      expect.objectContaining({ code: HSA_CODE, confirmable: true, confirmLabel: "Confirm as accurate", fieldPath: "reviewedWarnings" }),
    ]);

    const calc = await callMcpWithWorkspace("taxharness_calculate", { workspace: ws }, root);
    expect(calc.error).toBe(false);
    expect(calc.body.filingReadiness).toBe("draft");
    expect(asRecords(calc.body.blockingReasons)).toEqual([
      expect.objectContaining({ code: HSA_CODE, confirmable: true, confirmLabel: "Confirm as accurate", fieldPath: "reviewedWarnings" }),
    ]);

    const plan = await callMcpWithWorkspace("taxharness_filing_plan", { workspace: ws }, root);
    expect(plan.error).toBe(false);
    expect(plan.body.readinessStatus).toBe("draft");
    expect(asRecords(plan.body.blockingReasons)).toEqual([
      expect.objectContaining({ code: HSA_CODE, confirmable: true, confirmLabel: "Confirm as accurate", fieldPath: "reviewedWarnings" }),
    ]);
    const planManual = asRecords(plan.body.manualSteps).find((step) => step.code === HSA_CODE);
    if (planManual) {
      expect(planManual).toMatchObject({ confirmable: true, confirmLabel: "Confirm as accurate", fieldPath: "reviewedWarnings" });
    }

    const gaps = await callMcpWithWorkspace("taxharness_check_gaps", { workspace: ws }, root);
    expect(gaps.error).toBe(false);
    expect(gaps.body.filingReadiness).toBe("draft");
    expect(asRecords(gaps.body.blockingReasons)).toEqual([
      expect.objectContaining({ code: HSA_CODE, confirmable: true, confirmLabel: "Confirm as accurate", fieldPath: "reviewedWarnings" }),
    ]);
    expect(asRecords(gaps.body.reviewQueue)).toContainEqual(
      expect.objectContaining({
        category: "blocking",
        code: HSA_CODE,
        confirmable: true,
        confirmLabel: "Confirm as accurate",
        fieldPath: "reviewedWarnings",
      }),
    );

    const sanitized = sanitizeDiagnostics(
      [
        { code: "CUSTOM_PLAIN", message: "hello Alice" },
        { code: HSA_CODE, message: "leak Alice", confirmable: true, confirmLabel: "Confirm for Alice" },
      ],
      (msg) => msg.replaceAll("Alice", "[redacted]"),
    );
    expect(sanitized[0]).toEqual({ code: "CUSTOM_PLAIN", message: "hello [redacted]" });
    expect(sanitized[1]).toMatchObject({ code: HSA_CODE, confirmable: true, confirmLabel: "Confirm for [redacted]" });
  });

  it("confirms, unconfirms, and supports undo/redo of reviewedWarnings via taxharness_workspace_confirm", async () => {
    const root = tempRoot();
    const ws = "ws-hsa-confirm";
    const opened = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_1099SA_INPUT }, { root }),
    );
    expect(opened.error).toBe(false);
    expect(opened.body.revision).toBe(1);

    const confirmed = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 1, confirmWarnings: [HSA_CODE] },
        { root },
      ),
    );
    expect(confirmed.error).toBe(false);
    expect(confirmed.body.revision).toBe(2);
    expect(confirmed.body.reviewedWarnings).toEqual([HSA_CODE]);

    for (const tool of ["taxharness_validate", "taxharness_calculate", "taxharness_check_gaps"] as const) {
      const res = await callMcpWithWorkspace(tool, { workspace: ws }, root);
      expect(res.error, tool).toBe(false);
      expect(res.body.filingReadiness, tool).toBe("ready");
      expect(res.body.blockingReasons, tool).toEqual([]);
    }
    const readyPlan = await callMcpWithWorkspace("taxharness_filing_plan", { workspace: ws }, root);
    expect(readyPlan.error).toBe(false);
    expect(readyPlan.body.readyToFile).toBe(true);
    expect(readyPlan.body.readinessStatus).toBe("ready");
    expect(readyPlan.body.blockingReasons).toEqual([]);

    const unconfirmed = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 2, unconfirmWarnings: [HSA_CODE] },
        { root },
      ),
    );
    expect(unconfirmed.error).toBe(false);
    expect(unconfirmed.body.revision).toBe(3);
    expect(unconfirmed.body.reviewedWarnings).toEqual([]);

    const statusAfterUnconfirm = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws, includeInput: true }, { root }),
    );
    expect(statusAfterUnconfirm.body.filingReadiness).toBe("draft");
    expect(asRecords(statusAfterUnconfirm.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);
    expect(isRecord(statusAfterUnconfirm.body.input) && Object.hasOwn(statusAfterUnconfirm.body.input, "reviewedWarnings")).toBe(false);

    const undoTo2 = parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws }, { root }));
    expect(undoTo2.error).toBe(false);
    expect(undoTo2.body.revision).toBe(2);
    expect(undoTo2.body.filingReadiness).toBe("ready");

    const undoTo1 = parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws }, { root }));
    expect(undoTo1.error).toBe(false);
    expect(undoTo1.body.revision).toBe(1);
    expect(undoTo1.body.filingReadiness).toBe("draft");

    const redoTo2 = parseTool(await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: ws }, { root }));
    expect(redoTo2.error).toBe(false);
    expect(redoTo2.body.revision).toBe(2);
    expect(redoTo2.body.filingReadiness).toBe("ready");
  });

  it("reports confirmations that a later input change cleared, and stays silent when none were cleared", async () => {
    const root = tempRoot();
    const ws = "ws-cleared-confirm";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_1099SA_INPUT }, { root });
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, expectedRevision: 1, confirmWarnings: [HSA_CODE] },
      { root },
    );
    const patch = async (expectedRevision: number, value: number) =>
      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: ws, expectedRevision, operations: [{ op: "set", field: "primaryAge", value }] },
          { root },
        ),
      );
    const cleared = await patch(2, 41);
    expect(cleared.error).toBe(false);
    expect(cleared.body.clearedReviewedWarnings).toEqual([HSA_CODE]);
    expect(cleared.body.filingReadiness).toBe("draft");
    const later = await patch(3, 42);
    expect(later.error).toBe(false);
    expect(later.body).not.toHaveProperty("clearedReviewedWarnings");
  });

  it("rejects non-confirmable and unknown warning codes without mutating workspace revision", async () => {
    const root = tempRoot();
    const ws = "ws-hsa-reject";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_1099SA_INPUT }, { root });

    for (const badCode of ["W2_OWNER_UNCONFIRMED", "NOT_A_REAL_WARNING_CODE", "STATE_W2_STATE_MISMATCH"]) {
      const rejected = parseTool(
        await dispatchWorkspaceTool("taxharness_workspace_confirm", { workspace: ws, confirmWarnings: [badCode] }, { root }),
      );
      expect(rejected.error, badCode).toBe(true);
      if (badCode === "NOT_A_REAL_WARNING_CODE") expect(JSON.stringify(rejected.body)).not.toContain(badCode);
    }

    const overlap = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, confirmWarnings: [HSA_CODE], unconfirmWarnings: [HSA_CODE] },
        { root },
      ),
    );
    expect(overlap.error).toBe(true);

    const status = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws, includeInput: true }, { root }));
    expect(status.body.revision).toBe(1);
    expect(status.body.filingReadiness).toBe("draft");
    expect(isRecord(status.body.input) && Object.hasOwn(status.body.input, "reviewedWarnings")).toBe(false);
  });

  it("invalidates legacy sidecar warnings before publishing a changed revision", async () => {
    const root = tempRoot();
    const ws = "ws-sidecar-warning";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_1099SA_INPUT }, { root });
    writeFileSync(
      join(root, ws, "sidecar.json"),
      `${JSON.stringify({ schemaVersion: 1, confirmations: { resolvedUnreadPages: [], confirmedW2Owners: {}, reviewedWarnings: [HSA_CODE] } }, null, 2)}\n`,
    );
    const beforePatch = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(beforePatch.body.filingReadiness).toBe("ready");
    const patched = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: ws,
          expectedRevision: 1,
          operations: [{ op: "update", collection: "w2s", id: "w2-1", changes: { box1WagesCents: 9_100_000 } }],
        },
        { root },
      ),
    );
    expect(patched.error).toBe(false);
    expect(patched.body.revision).toBe(2);
    expect(patched.body.clearedReviewedWarnings).toEqual([HSA_CODE]);
    const status = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(status.body.filingReadiness).toBe("draft");
  });

  it("clears stale reviewedWarnings on patch/ingest/submit/edit/investor mutations and preserves them when patching only reviewedWarnings", async () => {
    const root = tempRoot();
    const ws = "ws-hsa-invalidate";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_1099SA_INPUT }, { root });

    const patchOnlyReviewed = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: ws, expectedRevision: 1, operations: [{ op: "add", collection: "reviewedWarnings", value: HSA_CODE }] },
        { root },
      ),
    );
    expect(patchOnlyReviewed.error).toBe(false);
    expect(patchOnlyReviewed.body.revision).toBe(2);
    expect(patchOnlyReviewed.body.filingReadiness).toBe("ready");

    const patchWages = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: ws,
          expectedRevision: 2,
          operations: [{ op: "update", collection: "w2s", id: "w2-1", changes: { box1WagesCents: 9_100_000 } }],
        },
        { root },
      ),
    );
    expect(patchWages.error).toBe(false);
    expect(patchWages.body.revision).toBe(3);
    expect(patchWages.body.filingReadiness).toBe("draft");
    const patchReadiness = isRecord(patchWages.body.readiness) ? patchWages.body.readiness : {};
    expect(patchReadiness.blockingReasonCount).toBe(1);
    expect(patchReadiness.confirmableWarningCount).toBe(1);
    const statusAfterPatch = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(asRecords(statusAfterPatch.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);

    const reconfirm1 = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 3, confirmWarnings: [HSA_CODE] },
        { root },
      ),
    );
    expect(reconfirm1.error).toBe(false);
    expect(reconfirm1.body.revision).toBe(4);

    const csvPath = join(root, "lots.csv");
    writeFileSync(
      csvPath,
      [
        "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
        'ACCT-1,"Index Fund",IDX,000001000,2024-01-10,2025-02-01,$1000.00,$800.00,--,Long Term,Yes',
      ].join("\n"),
    );
    const ingested = parseTool(await dispatchLocalIngestFiles({ paths: [csvPath], workspace: ws, expectedRevision: 4 }, { root }));
    expect(ingested.error).toBe(false);
    expect(ingested.body.revision).toBe(5);
    const statusAfterIngest = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(statusAfterIngest.body.filingReadiness).toBe("draft");
    expect(asRecords(statusAfterIngest.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);

    const reconfirm2 = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 5, confirmWarnings: [HSA_CODE] },
        { root },
      ),
    );
    expect(reconfirm2.error).toBe(false);
    expect(reconfirm2.body.revision).toBe(6);

    const submitted = parseTool(
      await dispatchLocalSubmitExtraction(
        {
          workspace: ws,
          expectedRevision: 6,
          documents: [
            { documentId: "int-doc-1", taxYear: 2025, form1099Ints: [{ payerOrEmployerName: "Bank One", box1Interest: "25.00" }] },
          ],
        },
        { root },
      ),
    );
    expect(submitted.error).toBe(false);
    expect(submitted.body.revision).toBe(7);
    const statusAfterSubmit = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(statusAfterSubmit.body.filingReadiness).toBe("draft");
    expect(asRecords(statusAfterSubmit.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);

    const reconfirm3 = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 7, confirmWarnings: [HSA_CODE] },
        { root },
      ),
    );
    expect(reconfirm3.error).toBe(false);
    expect(reconfirm3.body.revision).toBe(8);

    const statusRev8 = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws, includeInput: true }, { root }),
    );
    const currentInput = isRecord(statusRev8.body.input) ? statusRev8.body.input : {};
    const edited = parseTool(
      editWorkspace(
        ws,
        {
          baseRevision: 8,
          input: {
            ...currentInput,
            w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_200_000, box2FedWithheldCents: 1_500_000 }],
          },
        },
        root,
      ),
    );
    expect(edited.error).toBe(false);
    expect(edited.body.revision).toBe(9);
    expect(edited.body.filingReadiness).toBe("draft");
    expect(asRecords(edited.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);

    const equityWs = "ws-hsa-equity";
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: equityWs,
        input: {
          ...BASE_1099SA_INPUT,
          capitalLots: [
            {
              id: "lot-rsu",
              owner: "primary",
              source: "1099-b",
              broker: "Broker",
              description: "ACME RSU",
              dateAcquired: "2025-02-01",
              dateSold: "2025-06-01",
              quantity: 100,
              proceedsCents: 2_200_000,
              costBasisCents: 0,
              term: "short",
            },
          ],
          equityCompFacts: [
            { id: "fact-rsu", lotId: "lot-rsu", plan: "rsu", quantity: 100, actualCostCents: 0, acquisitionFmvCents: 1_800_000 },
          ],
        },
      },
      { root },
    );
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: equityWs, expectedRevision: 1, confirmWarnings: [HSA_CODE] },
      { root },
    );
    const equityApplied = parseTool(
      await dispatchLocalInvestorTool(
        "taxharness_reconcile_equity_comp",
        { workspace: equityWs, apply: true, expectedRevision: 2 },
        { root },
      ),
    );
    expect(equityApplied.error).toBe(false);
    expect(equityApplied.body.revision).toBe(3);
    const equityStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: equityWs }, { root }));
    expect(equityStatus.body.filingReadiness).toBe("draft");
    expect(asRecords(equityStatus.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);

    const walletWs = "ws-hsa-wallet";
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: walletWs,
        input: {
          ...BASE_1099SA_INPUT,
          capitalLots: [
            {
              id: "da-1",
              owner: "primary",
              source: "crypto",
              broker: "CoinVault",
              accountId: "acct-1",
              description: "BTC",
              symbol: "BTC",
              dateSold: "2025-06-15",
              quantity: 1,
              proceedsCents: 6_000_000,
              costBasisCents: 0,
              term: "short",
              reportedOn1099B: true,
              covered: false,
            },
          ],
          capitalAcquisitions: [
            {
              id: "acq-btc-1",
              broker: "CoinVault",
              accountId: "acct-1",
              description: "BTC",
              symbol: "BTC",
              dateAcquired: "2024-01-10",
              quantity: 1,
              costBasisCents: 3_000_000,
            },
          ],
        },
      },
      { root },
    );
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: walletWs, expectedRevision: 1, confirmWarnings: [HSA_CODE] },
      { root },
    );
    const walletApplied = parseTool(
      await dispatchLocalInvestorTool(
        "taxharness_fill_wallet_basis",
        { workspace: walletWs, method: "fifo", apply: true, expectedRevision: 2 },
        { root },
      ),
    );
    expect(walletApplied.error).toBe(false);
    expect(walletApplied.body.revision).toBe(3);
    const walletStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: walletWs }, { root }));
    expect(walletStatus.body.filingReadiness).toBe("draft");
    expect(asRecords(walletStatus.body.blockingReasons).map((r) => r.code)).toContain(HSA_CODE);
  });
});
