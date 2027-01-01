import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpMessage } from "../../src/mcp/core/server.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { readWorkspaceSidecar, SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchLocalInterview, dispatchWorkspaceTool, readWorkspaceInput, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../src/workspace/local-limits.js";
import { parseSnapshot } from "../../src/workspace/return-snapshot.js";
import { readRevision } from "../../src/workspace/revisions.js";
import { listRevisionNumbers, resolveWorkspaceRef } from "../../src/workspace/store.js";

const dirs: string[] = [];

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-unify-")));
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
  if (toolName === "taxharness_filing_packet") {
    return parseTool(await dispatchLocalFilingPacket(resolved.args, LOCAL_COMPLEXITY_LIMITS));
  }
  const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: resolved.args } });
  const raw: unknown = handleMcpMessage(rpc, { complexityLimits: LOCAL_COMPLEXITY_LIMITS, localStdio: true });
  if (!isRecord(raw) || !isRecord(raw.result) || !Array.isArray(raw.result.content)) {
    throw new Error(`Missing MCP result for ${toolName}`);
  }
  const first = raw.result.content[0];
  const text = isRecord(first) && typeof first.text === "string" ? first.text : "{}";
  return { error: raw.result.isError === true, body: parseJsonObject(text) };
}

const INPUT_WITH_ALL_FINDINGS = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [
    {
      id: "w2-uncertain",
      owner: "primary",
      ownerUncertain: true,
      employer: "Synthetic Corp",
      box1WagesCents: 8_000_000,
      box2FedWithheldCents: 1_200_000,
    },
  ],
  form1099SAs: [{ owner: "primary", box1GrossDistributionCents: 100_000 }],
  unreadPages: [{ document: 1, page: 2, reason: "unverified_read" }],
};

describe("Unified sidecar confirmation readiness across all workspace tools", () => {
  it("persists both the W-2 owner and ledger review reported by one confirmation", async () => {
    const root = tempRoot();
    const workspace = "combined-review";
    const carryoverLedger = {
      version: 1,
      sourceYear: 2024,
      provenance: "calculated",
      entries: [],
      expectedDocuments: [],
      warnings: [],
      reviewed: false,
    };
    const input = { ...INPUT_WITH_ALL_FINDINGS, carryoverLedger };
    expect(parseTool(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root })).body).toMatchObject({
      revision: 1,
    });
    const args = {
      workspace,
      confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }],
      confirmCarryoverLedger: { sourceYear: 2024, entryCount: 0 },
    };
    const confirmed = parseTool(await dispatchWorkspaceTool("taxharness_workspace_confirm", args, { root }));
    expect(confirmed.body).toMatchObject({ revision: 2, carryoverLedgerReviewed: true });
    const ref = resolveWorkspaceRef(workspace, root);
    if (!ref.ok) throw new Error(ref.error);
    expect(readRevision(ref.value, 2)).toMatchObject({
      value: { input: { w2s: [{ owner: "spouse" }], carryoverLedger: { reviewed: true } } },
    });
  });

  it("clears unread pages, W-2 owner, and reviewedWarnings identically across status, gaps, calc, filing plan, txf, packet, and exports", async () => {
    const root = tempRoot();
    const outDir = join(root, "exports");
    const ws = "ws-unified";
    const opened = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: INPUT_WITH_ALL_FINDINGS }, { root }),
    );
    expect(opened.error).toBe(false);
    expect(opened.body.filingReadiness).toBe("draft");

    const beforeStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(beforeStatus.body.filingReadiness).toBe("draft");
    const beforeCodes = asRecords(beforeStatus.body.blockingReasons).map((r) => String(r.code));
    expect(beforeCodes).toContain("EXTRACTION_FAILED");
    expect(beforeCodes).toContain("W2_OWNER_UNCONFIRMED");
    expect(beforeCodes).toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");

    const confirmed = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        {
          workspace: ws,
          expectedRevision: 1,
          resolveUnreadPageIndices: [0],
          confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }],
          reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
        },
        { root },
      ),
    );
    expect(confirmed.error).toBe(false);
    expect(confirmed.body.revision).toBe(2);
    expect(confirmed.body.remainingUnreadPages).toBe(0);
    expect(confirmed.body.unconfirmedW2Ids).toEqual([]);
    expect(confirmed.body.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);

    const ref = resolveWorkspaceRef(ws, root);
    if (!ref.ok) throw new Error(ref.error);
    const rev2 = readRevision(ref.value, 2);
    expect(rev2.ok).toBe(true);
    if (rev2.ok) {
      expect(rev2.value.op).toBe("confirm");
      expect(rev2.value.confirmations?.confirmedW2Owners["w2-uncertain"]).toBe("spouse");
      expect(rev2.value.confirmations?.resolvedUnreadPages.length).toBe(1);
    }
    const sidecarAfterConfirm = readWorkspaceSidecar(ref.value);
    expect(sidecarAfterConfirm.ok).toBe(true);
    if (sidecarAfterConfirm.ok) expect(sidecarAfterConfirm.value.confirmations).toBeUndefined();

    const afterStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(afterStatus.error).toBe(false);
    expect(afterStatus.body.revision).toBe(2);
    expect(afterStatus.body.filingReadiness).toBe("ready");
    expect(afterStatus.body.blockingReasons).toEqual([]);

    const validated = await callMcpWithWorkspace("taxharness_validate", { workspace: ws }, root);
    expect(validated.error).toBe(false);
    expect(validated.body.filingReadiness).toBe("ready");
    expect(validated.body.blockingReasons).toEqual([]);

    const calc = await callMcpWithWorkspace("taxharness_calculate", { workspace: ws }, root);
    expect(calc.error).toBe(false);
    expect(calc.body.filingReadiness).toBe("ready");
    expect(calc.body.blockingReasons).toEqual([]);

    const gaps = await callMcpWithWorkspace("taxharness_check_gaps", { workspace: ws }, root);
    expect(gaps.error).toBe(false);
    expect(gaps.body.filingReadiness).toBe("ready");
    expect(gaps.body.blockingReasons).toEqual([]);
    const reviewQueue = asRecords(gaps.body.reviewQueue);
    expect(reviewQueue.some((item) => item.category === "unread_page")).toBe(false);
    expect(reviewQueue.some((item) => item.code === "W2_OWNER_UNCONFIRMED")).toBe(false);
    expect(reviewQueue.some((item) => item.category === "blocking" && item.code === "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED")).toBe(
      false,
    );

    const plan = await callMcpWithWorkspace("taxharness_filing_plan", { workspace: ws }, root);
    expect(plan.error).toBe(false);
    expect(plan.body.readyToFile).toBe(true);
    expect(plan.body.readinessStatus).toBe("ready");
    expect(plan.body.blockingReasons).toEqual([]);

    const txf = await callMcpWithWorkspace("taxharness_txf", { workspace: ws }, root);
    expect(txf.error).toBe(false);
    expect(txf.body.error).toBeUndefined();

    const resolvedPacket = await resolveLocalToolArgs(
      "taxharness_filing_packet",
      { workspace: ws, outputDir: join(outDir, "packet") },
      root,
    );
    expect(resolvedPacket.ok).toBe(true);
    if (resolvedPacket.ok && isRecord(resolvedPacket.args.input)) {
      const packetInput = resolvedPacket.args.input;
      expect(packetInput.unreadPages).toBeUndefined();
      expect(asRecords(packetInput.w2s)[0]).toMatchObject({ owner: "spouse", ownerUncertain: false });
      expect(packetInput.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);
    }
    const packet = await callMcpWithWorkspace("taxharness_filing_packet", { workspace: ws, outputDir: join(outDir, "packet") }, root);
    if (packet.error) {
      expect(String(packet.body.error)).toContain("Official IRS templates not found locally");
      expect(packet.body.status).toBeUndefined();
    }

    const snap = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_export_snapshot", { workspace: ws, outputDir: join(outDir, "snap") }, { root }),
    );
    expect(snap.error).toBe(false);
    const snapText = readFileSync(String(snap.body.path), "utf8");
    const parsedSnap = await parseSnapshot(snapText);
    expect(parsedSnap.ok).toBe(true);
    if (parsedSnap.ok) {
      expect(parsedSnap.value.taxInput.unreadPages ?? []).toEqual([]);
      expect(parsedSnap.value.taxInput.w2s?.[0]?.owner).toBe("spouse");
      expect(parsedSnap.value.taxInput.w2s?.[0]?.ownerUncertain).toBe(false);
      expect(parsedSnap.value.taxInput.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);
      expect(Object.keys(parsedSnap.value.confirmations).length).toBeGreaterThanOrEqual(3);
      expect(parsedSnap.value.confirmations["w2Owner:w2-uncertain"]).toBe("spouse");
      expect(parsedSnap.value.confirmations["reviewedWarning:FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]).toBe("reviewed");
    }

    const carry = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_export_carryforward",
        { workspace: ws, outputDir: join(outDir, "carry") },
        { root },
      ),
    );
    expect(carry.error).toBe(false);
    expect(carry.body.revision).toBe(2);

    const directRead = readWorkspaceInput(ws, root);
    expect(directRead.ok).toBe(true);
    if (directRead.ok) {
      expect(directRead.input.unreadPages).toBeUndefined();
      expect(asRecords(directRead.input.w2s)[0]).toMatchObject({ owner: "spouse", ownerUncertain: false });
    }
  });

  it("rejects stale expectedRevision and no-op/invalid confirmations without creating empty revisions", async () => {
    const root = tempRoot();
    const ws = "ws-stale-confirm";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: INPUT_WITH_ALL_FINDINGS }, { root });
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: ws,
        expectedRevision: 1,
        operations: [{ op: "update", collection: "w2s", id: "w2-uncertain", changes: { box1WagesCents: 8_100_000 } }],
      },
      { root },
    );

    const ref = resolveWorkspaceRef(ws, root);
    if (!ref.ok) throw new Error(ref.error);

    const stale = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 1, resolveUnreadPageIndices: [0] },
        { root },
      ),
    );
    expect(stale.error).toBe(true);
    expect(stale.body.conflict).toBe(true);
    expect(stale.body.revision).toBe(2);
    expect(listRevisionNumbers(ref.value)).toEqual([1, 2]);

    const invalidPage = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 2, resolveUnreadPages: [{ document: 9, page: 9, reason: "unverified_read" }] },
        { root },
      ),
    );
    expect(invalidPage.error).toBe(true);
    expect(listRevisionNumbers(ref.value)).toEqual([1, 2]);

    const okConfirm = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 2, confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }] },
        { root },
      ),
    );
    expect(okConfirm.error).toBe(false);
    expect(okConfirm.body.revision).toBe(3);

    const noop = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 3, confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }] },
        { root },
      ),
    );
    expect(noop.error).toBe(true);
    expect(listRevisionNumbers(ref.value)).toEqual([1, 2, 3]);
  });

  it("treats legacy v1 unscoped unreadPage keys as expired and migrates active legacy sidecar confirmations on confirm", async () => {
    const root = tempRoot();
    const ws = "ws-legacy-v1";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: INPUT_WITH_ALL_FINDINGS }, { root });
    const ref = resolveWorkspaceRef(ws, root);
    if (!ref.ok) throw new Error(ref.error);
    writeFileSync(
      join(ref.value.dir, SIDECAR_FILE),
      JSON.stringify({
        schemaVersion: 1,
        answers: { states: "no" },
        confirmations: { resolvedUnreadPages: ["1:2:unverified_read"], confirmedW2Owners: { "w2-uncertain": "spouse" } },
      }),
      { mode: 0o600 },
    );

    const status = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(status.error).toBe(false);
    expect(status.body.filingReadiness).toBe("draft");
    const codes = asRecords(status.body.blockingReasons).map((r) => String(r.code));
    expect(codes).toContain("EXTRACTION_FAILED");
    expect(codes).not.toContain("W2_OWNER_UNCONFIRMED");

    const migrated = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 1, resolveUnreadPageIndices: [0] },
        { root },
      ),
    );
    expect(migrated.error).toBe(false);
    expect(migrated.body.revision).toBe(2);
    expect(migrated.body.unconfirmedW2Ids).toEqual([]);

    const sidecarAfter = readWorkspaceSidecar(ref.value);
    expect(sidecarAfter.ok).toBe(true);
    if (sidecarAfter.ok) {
      expect(sidecarAfter.value.answers).toEqual({ states: "no" });
      expect(sidecarAfter.value.confirmations).toBeUndefined();
    }
  });

  it("restores exact confirmation state on undo and redo, and preserves confirmations across subsequent patches and staged batches", async () => {
    const root = tempRoot();
    const ws = "ws-rev-undo-redo";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: INPUT_WITH_ALL_FINDINGS }, { root });
    const confirmed = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        {
          workspace: ws,
          expectedRevision: 1,
          resolveUnreadPageIndices: [0],
          confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }],
          reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
        },
        { root },
      ),
    );
    expect(confirmed.error).toBe(false);
    expect(confirmed.body.revision).toBe(2);

    const undone = parseTool(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws }, { root }));
    expect(undone.error).toBe(false);
    expect(undone.body.revision).toBe(1);
    expect(undone.body.filingReadiness).toBe("draft");
    const undoReadiness = isRecord(undone.body.readiness) ? undone.body.readiness : {};
    expect(Number(undoReadiness.blockingReasonCount)).toBeGreaterThan(0);
    const undoneStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    const undoCodes = asRecords(undoneStatus.body.blockingReasons).map((r) => String(r.code));
    expect(undoCodes).toContain("EXTRACTION_FAILED");
    expect(undoCodes).toContain("W2_OWNER_UNCONFIRMED");

    const redone = parseTool(await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: ws }, { root }));
    expect(redone.error).toBe(false);
    expect(redone.body.revision).toBe(2);
    expect(redone.body.filingReadiness).toBe("ready");
    const redoReadiness = isRecord(redone.body.readiness) ? redone.body.readiness : {};
    expect(redoReadiness.blockingReasonCount).toBe(0);
    const redoneStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(redoneStatus.body.blockingReasons).toEqual([]);

    const patched = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: ws,
          expectedRevision: 2,
          operations: [{ op: "update", collection: "w2s", id: "w2-uncertain", changes: { box1WagesCents: 8_200_000 } }],
        },
        { root },
      ),
    );
    expect(patched.error).toBe(false);
    expect(patched.body.revision).toBe(3);
    expect(patched.body.filingReadiness).toBe("draft");
    const patchReadiness = isRecord(patched.body.readiness) ? patched.body.readiness : {};
    expect(patchReadiness.blockingReasonCount).toBe(1);
    const patchedStatus = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(asRecords(patchedStatus.body.blockingReasons).map((r) => String(r.code))).toEqual([
      "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
    ]);

    const staged = createStagedSubmit({ root });
    const docId = `taxharness-pdf-v1:1:${createHash("sha256").update("reextract-scope").digest("hex")}`;
    const started = parseTool(await staged.dispatch({ action: "start", documentId: docId, workspace: ws, expectedRevision: 3 }));
    const token = String(started.body.token);
    await staged.dispatch({
      action: "append",
      token,
      documents: [
        {
          documentId: docId,
          pageNumber: 1,
          taxYear: 2025,
          capitalLots: [
            {
              source: "1099-b",
              payerOrEmployerName: "Broker",
              term: "short",
              covered: false,
              form8949Box: "B",
              description: "Lot Reextract",
              proceeds: "100.00",
              basis: "80.00",
            },
          ],
        },
      ],
    });
    const finalized = parseTool(await staged.dispatch({ action: "finalize", token }));
    expect(finalized.error).toBe(false);
    expect(finalized.body.revision).toBe(4);

    const statusRev4 = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(statusRev4.body.filingReadiness).toBe("draft");
    expect(asRecords(statusRev4.body.blockingReasons).map((r) => String(r.code))).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);
  });

  it("keeps a corrected owner when confirming another finding", async () => {
    const root = tempRoot();
    const workspace = "correct-owner";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input: INPUT_WITH_ALL_FINDINGS }, { root });
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace, expectedRevision: 1, confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }] },
      { root },
    );
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace,
        expectedRevision: 2,
        operations: [{ op: "update", collection: "w2s", id: "w2-uncertain", changes: { owner: "primary" } }],
      },
      { root },
    );
    const confirmed = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace, expectedRevision: 3, resolveUnreadPageIndices: [0] },
        { root },
      ),
    );
    expect(confirmed.body).toMatchObject({ revision: 4, confirmations: { confirmedW2Owners: {} } });
    const ref = resolveWorkspaceRef(workspace, root);
    if (!ref.ok) throw new Error(ref.error);
    expect(readRevision(ref.value, 4)).toMatchObject({ value: { input: { w2s: [{ owner: "primary" }] } } });
  });

  it("surfaces corrupt sidecar.json diagnostics in status/open and repairs via repairSidecar without affecting confirmed revisions", async () => {
    const root = tempRoot();
    const ws = "ws-corrupt-sidecar";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: INPUT_WITH_ALL_FINDINGS }, { root });
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      {
        workspace: ws,
        expectedRevision: 1,
        resolveUnreadPageIndices: [0],
        confirmW2Owners: [{ id: "w2-uncertain", owner: "spouse" }],
        reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
      },
      { root },
    );

    const ref = resolveWorkspaceRef(ws, root);
    if (!ref.ok) throw new Error(ref.error);
    writeFileSync(join(ref.value.dir, SIDECAR_FILE), "{not valid json", { mode: 0o600 });

    const statusCorrupt = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(statusCorrupt.error).toBe(false);
    expect(statusCorrupt.body.revision).toBe(2);
    expect(statusCorrupt.body.filingReadiness).toBe("draft");
    expect(statusCorrupt.body.sidecarStatus).toBe("corrupt");
    expect(String(statusCorrupt.body.sidecarWarning)).toContain("repairSidecar");

    const openCorrupt = parseTool(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws }, { root }));
    expect(openCorrupt.error).toBe(false);
    expect(openCorrupt.body.sidecarStatus).toBe("corrupt");

    const interviewBlocked = parseTool(await dispatchLocalInterview({ workspace: ws }, root));
    expect(interviewBlocked.error).toBe(true);
    expect(String(interviewBlocked.body.error)).toContain("repairSidecar");

    const repaired = parseTool(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, repairSidecar: true }, { root }));
    expect(repaired.error).toBe(false);
    expect(repaired.body.sidecarRepaired).toBe(true);
    expect(repaired.body.sidecarStatus).toBeUndefined();
    expect(repaired.body.sidecarWarning).toBeUndefined();
    expect(repaired.body.revision).toBe(2);
    expect(repaired.body.filingReadiness).toBe("draft");
    expect(listRevisionNumbers(ref.value)).toEqual([1, 2]);

    const interviewAfterRepair = parseTool(await dispatchLocalInterview({ workspace: ws, answers: { states: "no" } }, root));
    expect(interviewAfterRepair.error).toBe(false);

    const backup = readdirSync(ref.value.dir).find((name) => name.endsWith(".bak"));
    expect(readFileSync(join(ref.value.dir, String(backup)), "utf8")).toBe("{not valid json");
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, repairSidecar: true }, { root });
    expect(readWorkspaceSidecar(ref.value)).toMatchObject({ ok: true, value: { answers: { states: "no" } } });
    const confirmedRepair = parseTool(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: ws, expectedRevision: 2, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] },
        { root },
      ),
    );
    expect(confirmedRepair.error).toBe(false);
    const statusClean = parseTool(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(statusClean.error).toBe(false);
    expect(statusClean.body.sidecarWarning).toBeUndefined();
    expect(statusClean.body.filingReadiness).toBe("ready");

    const decoy = join(root, "decoy-sidecar.json");
    writeFileSync(decoy, "{}", { mode: 0o600 });
    rmSync(join(ref.value.dir, SIDECAR_FILE), { force: true });
    symlinkSync(decoy, join(ref.value.dir, SIDECAR_FILE));
    const repairSymlink = parseTool(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, repairSidecar: true }, { root }),
    );
    expect(repairSymlink.error).toBe(true);
    expect(String(repairSymlink.body.error)).toContain("symlink");
  });
});
