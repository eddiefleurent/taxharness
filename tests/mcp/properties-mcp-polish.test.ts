import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getMcpPrompt } from "../../src/mcp/core/prompts.js";
import {
  EXTRACTION_RECORDS_GUIDE_URI,
  LOCAL_MCP_RESOURCES,
  listMcpResources,
  MCP_RESOURCES,
  readMcpResource,
  WORKSPACE_GUIDE_URI,
} from "../../src/mcp/core/resources.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const NOW = "2026-12-22T15:00:00.000Z";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-polish-"));
  tempDirs.push(dir);
  return dir;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function parsePayload(result: { content?: unknown[]; structuredContent?: unknown; isError?: boolean }) {
  if (result.structuredContent !== undefined) return { isError: result.isError === true, payload: asRecord(result.structuredContent) };
  const first = asRecord(result.content?.[0]);
  const text = typeof first.text === "string" ? first.text : "{}";
  const parsed: unknown = JSON.parse(text);
  return { isError: result.isError === true, payload: asRecord(parsed) };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("MCP ergonomics round 2 polish", () => {
  it("exposes compact extraction-records guide only on local stdio MCP", () => {
    expect(MCP_RESOURCES.some((r) => r.uri === EXTRACTION_RECORDS_GUIDE_URI)).toBe(false);
    expect(LOCAL_MCP_RESOURCES.some((r) => r.uri === EXTRACTION_RECORDS_GUIDE_URI)).toBe(true);
    expect(readMcpResource(EXTRACTION_RECORDS_GUIDE_URI, false).ok).toBe(false);

    const read = readMcpResource(EXTRACTION_RECORDS_GUIDE_URI, true);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.content.mimeType).toBe("text/markdown");
    expect(Buffer.byteLength(read.content.text)).toBeLessThan(6_000);
    for (const token of [
      "w2s",
      "form1099Ints",
      "form1099Divs",
      "form1099Rs",
      "form1099Necs",
      "capitalLots",
      "accountId",
      "integer cents",
      "Account Number",
      "Date Acquired",
      "Date Sold",
      "Proceeds",
      "Cost Basis",
      "Basis Reported to IRS",
    ]) {
      expect(read.content.text).toContain(token);
    }
  });

  it("updates folder_to_filed prompt with batch search, roundingMode, workspaceRevision, guide URI, and includeInput", () => {
    const prompt = getMcpPrompt("folder_to_filed", { taxYear: 2025 });
    expect(prompt.ok).toBe(true);
    if (!prompt.ok) return;
    const text = prompt.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
    expect(text).toContain("names: [...]");
    expect(text).toContain('roundingMode: "wholeDollar"');
    expect(text).toContain("entry.workspaceRevision");
    expect(text).toContain(EXTRACTION_RECORDS_GUIDE_URI);
    expect(text).toContain("includeInput: false");
  });

  it("includes cloud-LLM privacy reminder, pre-download filing-plan choice, and formatted-dollar guidance in prompts", () => {
    for (const name of ["tax_interview", "folder_to_filed"] as const) {
      const prompt = getMcpPrompt(name, { taxYear: 2025 });
      expect(prompt.ok).toBe(true);
      if (!prompt.ok) continue;
      const text = prompt.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
      const privacyIndex = text.search(/cloud-backed assistant.*zero network calls.*provider/i);
      const stepOneIndex = text.indexOf("Step 1");
      expect(privacyIndex).toBeGreaterThan(-1);
      expect(privacyIndex).toBeLessThan(stepOneIndex);
      expect(text).toMatch(/summaryUsd\s*\/\s*taxharness_transfer_sheet/);
      expect(text).toMatch(/hand-converting integer cents/i);
    }
    const folder = getMcpPrompt("folder_to_filed", { taxYear: 2025 });
    expect(folder.ok).toBe(true);
    if (!folder.ok) return;
    const folderText = folder.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
    expect(folderText).toMatch(/taxharness_filing_plan with compact: false/);
    for (const option of [
      "eligible free and low-cost e-file options (such as Cash App Taxes, FreeTaxUSA, or OLT) with their federal/state costs",
      "taxharness_txf",
      "taxharness_filing_packet",
    ]) {
      expect(folderText).toContain(option);
    }
    expect(folderText).toMatch(/chooses their filing path before downloading paper PDF templates/i);
  });

  it("keeps compact tools/list payload strictly within byte budget", () => {
    const compactBytes = Buffer.byteLength(JSON.stringify(compactToolDefinitions(DISCOVERY_TOOLS)));
    expect(compactBytes).toBeLessThan(4_500);
  });

  it("persists sanitized ingest warnings across status, check_gaps, undo/redo, and confirm/unconfirm", async () => {
    const dir = makeTempDir();
    const root = join(dir, "ws");
    const wsId = "polish-ws";
    const opened = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: wsId, taxYear: 2025, filingStatus: "single", state: "NC" },
        { root, now: () => NOW },
      ),
    );
    expect(opened.isError).toBe(false);

    const csvPath = join(dir, "alice_broker_secret_12345.csv");
    writeFileSync(
      csvPath,
      ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term", "ETF,2023-01-10,2025-06-15,5000.00,4000.00,Long", ""].join("\n"),
    );

    const ingested = parsePayload(
      await dispatchLocalIngestFiles({ workspace: wsId, expectedRevision: 1, paths: [csvPath], taxYear: 2025 }, { root, now: () => NOW }),
    );
    expect(ingested.isError, JSON.stringify(ingested.payload)).toBe(false);
    expect(ingested.payload.revision).toBe(2);
    const warnings = Array.isArray(ingested.payload.warnings) ? ingested.payload.warnings.map(asRecord) : [];
    expect(warnings.length).toBeGreaterThan(0);

    const sidecarRaw = readFileSync(join(root, wsId, SIDECAR_FILE), "utf8");
    expect(sidecarRaw).not.toContain("alice_broker_secret_12345.csv");
    const sidecar = asRecord(JSON.parse(sidecarRaw));
    const persisted = Array.isArray(sidecar.ingestWarnings) ? sidecar.ingestWarnings.map(asRecord) : [];
    expect(persisted.length).toBeGreaterThan(0);
    expect(persisted[0]?.revision).toBe(2);
    expect(persisted[0]?.fileIndex).toBe(0);

    const status = parsePayload(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId }, { root, now: () => NOW }));
    expect(status.isError).toBe(false);
    const statusWarnings = Array.isArray(status.payload.ingestWarnings) ? status.payload.ingestWarnings.map(asRecord) : [];
    expect(statusWarnings.length).toBeGreaterThan(0);

    const gaps = parsePayload(await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: wsId }, root));
    expect(gaps.isError).toBe(false);
    const queue = Array.isArray(gaps.payload.reviewQueue) ? gaps.payload.reviewQueue.map(asRecord) : [];
    expect(queue.some((item) => item.category === "notice" && item.code === "INGEST_WARNING")).toBe(true);

    const undone = parsePayload(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: wsId }, { root, now: () => NOW }));
    expect(undone.isError).toBe(false);
    expect(undone.payload.revision).toBe(1);
    expect(asRecord(undone.payload.readiness).ingestWarningCount).toBeUndefined();

    const redone = parsePayload(await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: wsId }, { root, now: () => NOW }));
    expect(redone.isError).toBe(false);
    expect(redone.payload.revision).toBe(2);
    expect(asRecord(redone.payload.readiness).ingestWarningCount).toBe(persisted.length);

    const confirmed = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: wsId, confirmWarnings: ["INGEST_WARNING"] },
        { root, now: () => NOW },
      ),
    );
    expect(confirmed.isError, JSON.stringify(confirmed.payload)).toBe(false);
    expect(confirmed.payload.reviewedWarnings).toContain("INGEST_WARNING");

    const statusAfter = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId }, { root, now: () => NOW }),
    );
    expect(statusAfter.payload.ingestWarnings).toBeUndefined();

    const gapsAfter = parsePayload(await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: wsId }, root));
    const confirmedList = Array.isArray(gapsAfter.payload.confirmedWarnings) ? gapsAfter.payload.confirmedWarnings.map(asRecord) : [];
    expect(confirmedList.some((item) => item.code === "INGEST_WARNING")).toBe(true);
    const queueAfter = Array.isArray(gapsAfter.payload.reviewQueue) ? gapsAfter.payload.reviewQueue.map(asRecord) : [];
    expect(queueAfter.some((item) => item.code === "INGEST_WARNING")).toBe(false);

    const unconfirmed = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: wsId, unconfirmWarnings: ["INGEST_WARNING"] },
        { root, now: () => NOW },
      ),
    );
    expect(unconfirmed.isError).toBe(false);
    const statusReopened = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId }, { root, now: () => NOW }),
    );
    expect(Array.isArray(statusReopened.payload.ingestWarnings)).toBe(true);
  });

  it("supports includeInput: false on submit_extraction and includeHistory: false on workspace_status/patch", async () => {
    const root = join(makeTempDir(), "ws");
    const wsId = "compact-flags";
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: wsId, taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" },
      { root, now: () => NOW },
    );

    const omittedDraft = parsePayload(
      await dispatchLocalSubmitExtraction(
        {
          workspace: wsId,
          expectedRevision: 1,
          includeInput: false,
          documents: [{ form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 1200 }] }],
        },
        { root, now: () => NOW },
      ),
    );
    expect(omittedDraft.isError, JSON.stringify(omittedDraft.payload)).toBe(false);
    expect(omittedDraft.payload.draft).toBeUndefined();
    expect(omittedDraft.payload.workspace).toBe(wsId);
    expect(omittedDraft.payload.revision).toBe(2);
    expect(omittedDraft.payload.appliedCount).toBe(1);
    expect(Array.isArray(omittedDraft.payload.documents)).toBe(true);

    const defaultOmittedDraft = parsePayload(
      await dispatchLocalSubmitExtraction(
        {
          workspace: wsId,
          expectedRevision: 2,
          documents: [{ form1099Ints: [{ id: "int-default", payer: "Bank", box1InterestCents: 250 }] }],
        },
        { root, now: () => NOW },
      ),
    );
    expect(defaultOmittedDraft.isError).toBe(false);
    expect(defaultOmittedDraft.payload.draft).toBeUndefined();

    const withDraft = parsePayload(
      await dispatchLocalSubmitExtraction(
        {
          workspace: wsId,
          expectedRevision: 3,
          includeInput: true,
          documents: [{ form1099Ints: [{ id: "int-2", payer: "Bank", box1InterestCents: 500 }] }],
        },
        { root, now: () => NOW },
      ),
    );
    expect(withDraft.isError).toBe(false);
    expect(asRecord(withDraft.payload.draft).taxYear).toBe(2025);

    const statusCompact = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId, includeHistory: false }, { root, now: () => NOW }),
    );
    expect(statusCompact.isError).toBe(false);
    expect(statusCompact.payload.history).toBeUndefined();
    expect(statusCompact.payload.revision).toBe(4);
    expect(statusCompact.payload.canUndo).toBe(true);

    const statusDefault = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId }, { root, now: () => NOW }),
    );
    expect(Array.isArray(statusDefault.payload.history)).toBe(true);

    const patchCompact = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: wsId,
          expectedRevision: 4,
          includeHistory: false,
          operations: [{ op: "set", field: "roundingMode", value: "wholeDollar" }],
        },
        { root, now: () => NOW },
      ),
    );
    expect(patchCompact.isError).toBe(false);
    expect(patchCompact.payload.history).toBeUndefined();
    expect(patchCompact.payload.revision).toBe(5);
    expect(patchCompact.payload.applied).toBe(1);
  });

  it("rejects non-boolean compact flags", async () => {
    const root = join(makeTempDir(), "ws");
    const workspace = "bad-flags";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "NC" }, { root });
    const operations = [{ op: "set", field: "roundingMode", value: "wholeDollar" }];
    for (const value of ["false", 0, null]) {
      const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeHistory: value }, { root });
      const patch = await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace, operations, includeHistory: value }, { root });
      const submit = await dispatchLocalSubmitExtraction({ workspace, includeInput: value, documents: [] }, { root });
      expect([status.isError, patch.isError, submit.isError]).toEqual([true, true, true]);
    }
    const after = parsePayload(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace }, { root }));
    expect(after.payload.revision).toBe(1);
  });

  it("keeps earlier ingest warnings, never persists file names, and follows the revision branch", async () => {
    const dir = makeTempDir();
    const root = join(dir, "ws");
    const workspace = "branches";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "NC" }, { root });
    const ingest = async (name: string, body: string) => {
      const path = join(dir, name);
      writeFileSync(path, body);
      const result = parsePayload(await dispatchLocalIngestFiles({ workspace, paths: [path] }, { root, now: () => NOW }));
      expect(result.isError, JSON.stringify(result.payload)).toBe(false);
    };
    const run = async (tool: string, args: Record<string, unknown> = {}) =>
      parsePayload(await dispatchWorkspaceTool(tool, { workspace, ...args }, { root, now: () => NOW })).payload;
    const warningCount = async () => {
      const { ingestWarnings } = await run("taxharness_workspace_status");
      return Array.isArray(ingestWarnings) ? ingestWarnings.length : 0;
    };
    const lot = (symbol: string) =>
      `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term\n${symbol},2023-01-10,2025-06-15,50.00,40.00,Long\n`;

    await ingest("first-private-name.png", "x");
    const afterFirst = await warningCount();
    expect(afterFirst).toBeGreaterThan(0);
    await run("taxharness_workspace_confirm", { confirmWarnings: ["INGEST_WARNING"] });
    expect(await warningCount()).toBe(0);
    await ingest("second-private-name.csv", lot("AAA"));
    const afterSecond = await warningCount();
    expect(afterSecond).toBeGreaterThan(afterFirst);
    const stored = readFileSync(join(root, workspace, SIDECAR_FILE), "utf8");
    expect(stored).not.toContain("private-name");

    await run("taxharness_workspace_undo");
    expect(await warningCount()).toBeLessThan(afterSecond);
    await run("taxharness_workspace_patch", { operations: [{ op: "set", field: "roundingMode", value: "wholeDollar" }] });
    const onNewBranch = await warningCount();
    expect(onNewBranch).toBeLessThan(afterSecond);
    await ingest("third-private-name.csv", lot("BBB"));
    await run("taxharness_workspace_undo");
    expect(await warningCount()).toBe(onNewBranch);
    await run("taxharness_workspace_redo");
    expect(await warningCount()).toBeGreaterThan(onNewBranch);
  });

  it("selects headless resource metadata in resources/list across all localStdio and headless combinations", () => {
    const baseUris = MCP_RESOURCES.map((resource) => resource.uri);
    const localUris = LOCAL_MCP_RESOURCES.map((resource) => resource.uri);
    const combinations: ReadonlyArray<{ localStdio: boolean; headless: boolean }> = [
      { localStdio: false, headless: false },
      { localStdio: false, headless: true },
      { localStdio: true, headless: false },
      { localStdio: true, headless: true },
    ];

    for (const { localStdio, headless } of combinations) {
      const expectedUris = localStdio ? localUris : baseUris;
      const direct = listMcpResources(localStdio, headless);
      expect(direct.map((resource) => resource.uri)).toEqual(expectedUris);

      const standard = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "resources/list" }, { localStdio, headless });
      expect(standard && "result" in standard).toBe(true);
      if (!standard || !("result" in standard)) continue;
      const standardResult = asRecord(standard.result);
      expect(standardResult.ttlMs).toBeUndefined();
      expect(standardResult.resources).toEqual(direct);

      const cached = handleMcpRequest(
        { jsonrpc: "2.0", id: 2, method: "resources/list" },
        { localStdio, headless, protocolVersion: "2026-07-28" },
      );
      expect(cached && "result" in cached).toBe(true);
      if (!cached || !("result" in cached)) continue;
      const cachedResult = asRecord(cached.result);
      expect(cachedResult.ttlMs).toBe(3600000);
      expect(cachedResult.resources).toEqual(direct);

      const catalog = direct.find((resource) => resource.uri === "taxharness://catalog");
      expect(catalog?.name).toBe("catalog");
      const workspace = direct.find((resource) => resource.uri === WORKSPACE_GUIDE_URI);
      expect(Boolean(workspace)).toBe(localStdio);

      if (headless) {
        const serialized = JSON.stringify(direct);
        expect(serialized).not.toMatch(/ui bridge|taxharness_ui_bridge_|browser review/i);
      } else {
        expect(catalog?.description).toMatch(/UI bridge/i);
        if (localStdio) expect(workspace?.description).toMatch(/local browser review/i);
        expect(direct).toEqual(localStdio ? LOCAL_MCP_RESOURCES : MCP_RESOURCES);
      }
    }

    expect(MCP_RESOURCES.find((resource) => resource.uri === "taxharness://catalog")?.description).toMatch(/UI bridge/i);
    expect(LOCAL_MCP_RESOURCES.find((resource) => resource.uri === WORKSPACE_GUIDE_URI)?.description).toMatch(/local browser review/i);
  });

  it("preserves active, reviewed, and unconfirmed ingestWarnings across applied and no-op patch and edit calls", async () => {
    const dir = makeTempDir();
    const root = join(dir, "ws");
    const wsId = "patch-edit-warnings";
    const open = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: wsId, taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" },
        { root, now: () => NOW },
      ),
    );
    expect(open.isError).toBe(false);

    const csvPath = join(dir, "broker_lots.csv");
    writeFileSync(
      csvPath,
      ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term", "ETF,2023-01-10,2025-06-15,5000.00,4000.00,Long", ""].join("\n"),
    );
    const ingested = parsePayload(
      await dispatchLocalIngestFiles({ workspace: wsId, expectedRevision: 1, paths: [csvPath], taxYear: 2025 }, { root, now: () => NOW }),
    );
    expect(ingested.isError, JSON.stringify(ingested.payload)).toBe(false);

    const statusActive = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId, includeInput: true }, { root, now: () => NOW }),
    );
    expect(statusActive.isError).toBe(false);
    const expectedWarnings = statusActive.payload.ingestWarnings;
    expect(Array.isArray(expectedWarnings) && expectedWarnings.length > 0).toBe(true);

    const patchApplied = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: wsId, operations: [{ op: "set", field: "roundingMode", value: "wholeDollar" }] },
        { root, now: () => NOW },
      ),
    );
    expect(patchApplied.isError).toBe(false);
    expect(patchApplied.payload.applied).toBe(1);
    expect(asRecord(patchApplied.payload.readiness).ingestWarningCount).toBe((expectedWarnings as unknown[]).length);

    const patchNoop = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: wsId, operations: [{ op: "set", field: "roundingMode", value: "wholeDollar" }] },
        { root, now: () => NOW },
      ),
    );
    expect(patchNoop.isError).toBe(false);
    expect(patchNoop.payload.applied).toBe(0);
    expect(asRecord(patchNoop.payload.readiness).ingestWarningCount).toBe((expectedWarnings as unknown[]).length);

    const beforeEdit = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId, includeInput: true }, { root, now: () => NOW }),
    );
    const revBeforeEdit = Number(beforeEdit.payload.revision);
    const inputBeforeEdit = asRecord(beforeEdit.payload.input);

    const editNoop = parsePayload(editWorkspace(wsId, { baseRevision: revBeforeEdit, input: inputBeforeEdit }, root, () => NOW));
    expect(editNoop.isError).toBe(false);
    expect(editNoop.payload.applied).toBe(0);
    expect(editNoop.payload.ingestWarnings).toEqual(expectedWarnings);

    const editApplied = parsePayload(
      editWorkspace(wsId, { baseRevision: revBeforeEdit, input: { ...inputBeforeEdit, roundingMode: "cents" } }, root, () => NOW),
    );
    expect(editApplied.isError).toBe(false);
    expect(editApplied.payload.applied).toBe(1);
    expect(editApplied.payload.ingestWarnings).toEqual(expectedWarnings);

    const confirmed = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: wsId, confirmWarnings: ["INGEST_WARNING"] },
        { root, now: () => NOW },
      ),
    );
    expect(confirmed.isError).toBe(false);

    const patchReviewedNoop = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: wsId, operations: [{ op: "set", field: "roundingMode", value: "cents" }] },
        { root, now: () => NOW },
      ),
    );
    expect(patchReviewedNoop.isError).toBe(false);
    expect(patchReviewedNoop.payload.applied).toBe(0);
    expect(asRecord(patchReviewedNoop.payload.readiness).ingestWarningCount).toBeUndefined();

    const patchReviewedPreserved = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: wsId, operations: [{ op: "set", field: "privateActivityBondExcludedCents", value: 0 }] },
        { root, now: () => NOW },
      ),
    );
    expect(patchReviewedPreserved.isError, JSON.stringify(patchReviewedPreserved.payload)).toBe(false);
    expect(patchReviewedPreserved.payload.applied).toBe(1);
    expect(asRecord(patchReviewedPreserved.payload.readiness).ingestWarningCount).toBeUndefined();

    const reviewedStatus = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId, includeInput: true }, { root, now: () => NOW }),
    );
    const reviewedRev = Number(reviewedStatus.payload.revision);
    const reviewedInput = asRecord(reviewedStatus.payload.input);

    const editReviewedNoop = parsePayload(editWorkspace(wsId, { baseRevision: reviewedRev, input: reviewedInput }, root, () => NOW));
    expect(editReviewedNoop.isError).toBe(false);
    expect(editReviewedNoop.payload.applied).toBe(0);
    expect(editReviewedNoop.payload.ingestWarnings).toBeUndefined();

    const editReviewedPreserved = parsePayload(
      editWorkspace(
        wsId,
        { baseRevision: reviewedRev, input: { ...reviewedInput, privateActivityBondExcludedCents: 100 } },
        root,
        () => NOW,
      ),
    );
    expect(editReviewedPreserved.isError, JSON.stringify(editReviewedPreserved.payload)).toBe(false);
    expect(editReviewedPreserved.payload.applied).toBe(1);
    expect(editReviewedPreserved.payload.ingestWarnings).toBeUndefined();

    const unconfirmed = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: wsId, unconfirmWarnings: ["INGEST_WARNING"] },
        { root, now: () => NOW },
      ),
    );
    expect(unconfirmed.isError).toBe(false);

    const patchUnconfirmed = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: wsId, operations: [{ op: "set", field: "roundingMode", value: "cents" }] },
        { root, now: () => NOW },
      ),
    );
    expect(patchUnconfirmed.isError).toBe(false);
    expect(patchUnconfirmed.payload.applied).toBe(0);
    expect(asRecord(patchUnconfirmed.payload.readiness).ingestWarningCount).toBe((expectedWarnings as unknown[]).length);

    const reopenedStatus = parsePayload(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: wsId, includeInput: true }, { root, now: () => NOW }),
    );
    const reopenedRev = Number(reopenedStatus.payload.revision);
    const reopenedInput = asRecord(reopenedStatus.payload.input);

    const editUnconfirmed = parsePayload(
      editWorkspace(wsId, { baseRevision: reopenedRev, input: { ...reopenedInput, roundingMode: "wholeDollar" } }, root, () => NOW),
    );
    expect(editUnconfirmed.isError).toBe(false);
    expect(editUnconfirmed.payload.applied).toBe(1);
    expect(editUnconfirmed.payload.ingestWarnings).toEqual(expectedWarnings);

    writeFileSync(join(root, wsId, SIDECAR_FILE), "{corrupt json");
    const corruptPatch = parsePayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: wsId, operations: [{ op: "set", field: "roundingMode", value: "wholeDollar" }] },
        { root, now: () => NOW },
      ),
    );
    expect(corruptPatch.isError).toBe(false);
    const corruptReadiness = asRecord(corruptPatch.payload.readiness);
    expect(corruptPatch.payload.filingReadiness).toBe("draft");
    expect(corruptPatch.payload.sidecarStatus).toBe("corrupt");
    expect(corruptReadiness.ingestWarningCount).toBeUndefined();
    expect(Number(corruptReadiness.blockingReasonCount)).toBeGreaterThan(0);

    const corruptEdit = parsePayload(
      editWorkspace(
        wsId,
        { baseRevision: Number(editUnconfirmed.payload.revision), input: { ...reopenedInput, roundingMode: "wholeDollar" } },
        root,
        () => NOW,
      ),
    );
    expect(corruptEdit.isError).toBe(false);
    expect(corruptEdit.payload.filingReadiness).toBe("draft");
    expect(corruptEdit.payload.sidecarStatus).toBe("corrupt");
    expect(corruptEdit.payload.ingestWarnings).toBeUndefined();
    const corruptEditReasons = Array.isArray(corruptEdit.payload.blockingReasons) ? corruptEdit.payload.blockingReasons.map(asRecord) : [];
    expect(corruptEditReasons.some((reason) => reason.code === "SIDECAR_CORRUPT")).toBe(true);
  });
});
