import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { startHeadless } from "../helpers/mcp-headless-client.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-stdio-lifecycle-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

const FIDELITY_CSV = [
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
  'ACCT-1,"Fund Alpha",FAAA,000001000,2024-01-10,2025-02-01,$200.00,$100.00,--,Long Term,Yes',
].join("\n");

const W2_DOC = {
  sourcePath: "/tmp/synthetic-w2.pdf",
  w2s: [
    {
      payerOrEmployerName: "Synthetic Payroll",
      box1Wages: "80,000.00",
      box2FedWithheld: "10,000.00",
      box3SsWages: "80,000.00",
      box4SsWithheld: "4,960.00",
      box5MedicareWages: "80,000.00",
      box6MedicareWithheld: "1,160.00",
    },
  ],
};

function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string, prefix: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else out[`${prefix}${entry.name}`] = readFileSync(path, "utf8");
    }
  };
  walk(dir, "");
  return out;
}

describe("unified stdio MCP workspace lifecycle and argument validation", () => {
  it("runs open, ingest, extraction, second opinion, amend, and roll-forward on one workspace", async () => {
    const dir = tempDir();
    const csvPath = join(dir, "lots.csv");
    const inputPath = join(dir, "amended-input.json");
    writeFileSync(csvPath, FIDELITY_CSV);

    const calls: string[] = [];
    const client = await startHeadless(dir, calls);
    try {
      const opened = await client.call("taxharness_workspace_open", {
        workspace: "ca-return",
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        intent: "open california workspace",
      });
      expect(opened.created).toBe(true);
      expect(opened.revision).toBe(1);

      const openedStatus = await client.call("taxharness_workspace_status", { workspace: "ca-return", includeInput: true });
      expect(openedStatus.input).toMatchObject({ state: "CA", filingStatus: "single", roundingMode: "cents" });

      const ingested = await client.call("taxharness_ingest_files", {
        workspace: "ca-return",
        expectedRevision: 1,
        paths: [csvPath],
        intent: "ingest brokerage csv",
      });
      expect(ingested.workspace).toBe("ca-return");
      expect(ingested.revision).toBe(2);
      expect(ingested.counts).toMatchObject({ capitalLots: 1 });
      expect(ingested.input).toMatchObject({ state: "CA", roundingMode: "cents" });

      const extracted = await client.call("taxharness_submit_extraction", {
        workspace: "ca-return",
        expectedRevision: 2,
        documents: [W2_DOC],
        intent: "submit extracted w2",
      });
      expect(extracted.workspace).toBe("ca-return");
      expect(extracted.revision).toBe(3);
      expect(extracted.appliedCount).toBe(1);
      const mergedDraft = TaxReturnInputSchema.parse(extracted.draft);
      expect(mergedDraft).toMatchObject({ state: "CA", filingStatus: "single", roundingMode: "cents" });
      expect(mergedDraft.w2s).toHaveLength(1);
      expect(mergedDraft.capitalLots).toHaveLength(1);

      const oracle = calculateReturn(mergedDraft);
      const secondOpinion = await client.call("taxharness_second_opinion", {
        workspace: "ca-return",
        intent: "verify against filed return",
        packet: { taxYear: 2025, lines: [{ form: "Form 1040", line: "11", amountCents: oracle.federal.agiCents }] },
      });
      expect(secondOpinion.taxYear).toBe(2025);
      expect(secondOpinion.rows).toHaveProperty("0.status", "match");
      expect(secondOpinion.rows).toHaveProperty("0.deltaCents", 0);

      const amendment = {
        original: { taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" },
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "income",
        confirmed: true,
      };
      const amendedByWorkspace = await client.call("taxharness_amend_return", {
        workspace: "ca-return",
        amendment,
        intent: "prepare 1040-x from workspace",
      });
      expect(amendedByWorkspace.report).toMatchObject({
        taxYear: 2025,
        rows: expect.arrayContaining([expect.objectContaining({ line: "1", correctedCents: oracle.federal.agiCents })]),
      });

      writeFileSync(inputPath, JSON.stringify(mergedDraft));
      const amendedByPath = await client.call("taxharness_amend_return", { inputPath, amendment, intent: "prepare 1040-x from inputPath" });
      expect(amendedByPath.report).toEqual(amendedByWorkspace.report);

      const rolled = await client.call("taxharness_roll_forward", {
        workspace: "ca-2026",
        rollForwardFrom: "ca-return",
        intent: "seed 2026 draft",
      });
      expect(rolled.created).toBe(true);
      expect(rolled.revision).toBe(1);
      expect(rolled.continuity).toMatchObject({ sourceYear: 2025 });

      const rolledStatus = await client.call("taxharness_workspace_status", { workspace: "ca-2026", includeInput: true });
      expect(rolledStatus.input).toMatchObject({ roundingMode: "cents" });
    } finally {
      await client.stop();
    }
  });

  it("rejects unknown top-level arguments, preserves password guidance, and validates intent", async () => {
    const dir = tempDir();
    const calls: string[] = [];
    const client = await startHeadless(dir, calls);
    try {
      const badSubmit = await client.error("taxharness_submit_extraction", { documents: [W2_DOC], workspce: "typo" });
      expect(String(badSubmit.error)).toContain("Unexpected tool argument");

      const badIngest = await client.error("taxharness_ingest_files", {
        paths: [join(dir, "missing.csv")],
        password: "top-secret-password",
      });
      expect(String(badIngest.error)).toBe("Unexpected tool argument. Never send passwords in tool arguments.");
      expect(JSON.stringify(badIngest)).not.toContain("top-secret-password");

      const badRollForward = await client.error("taxharness_roll_forward", { workspace: "next", rollForwardFrom: "prev", extraKey: true });
      expect(String(badRollForward.error)).toContain("Unexpected tool argument");

      const badIntent = await client.error("taxharness_workspace_open", {
        workspace: "ws",
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        intent: "x".repeat(201),
      });
      expect(String(badIntent.error)).toContain("Invalid intent");
    } finally {
      await client.stop();
    }
  });

  it("accepts intent alongside batch in taxharness_submit_extraction while rejecting extra non-intent keys", async () => {
    const dir = tempDir();
    const calls: string[] = [];
    const client = await startHeadless(dir, calls);
    const documentId = `taxharness-pdf-v1:1:${createHash("sha256").update("synthetic-batch-pdf").digest("hex")}`;
    try {
      const started = await client.call("taxharness_submit_extraction", {
        intent: "start staged batch",
        batch: { action: "start", documentId, taxYear: 2025, filingStatus: "single", state: "CA" },
      });
      const token = String(started.token);
      expect(token.length).toBeGreaterThan(0);

      const badBatch = await client.error("taxharness_submit_extraction", {
        intent: "invalid mixed args",
        taxYear: 2025,
        batch: { action: "discard", token },
      });
      expect(String(badBatch.error)).toBe("Provide batch as the only argument.");

      const appended = await client.call("taxharness_submit_extraction", {
        intent: "append page 1",
        batch: {
          action: "append",
          token,
          documents: [
            {
              documentId,
              pageNumber: 1,
              pageKind: "other",
              taxYear: 2025,
              w2s: [{ payerOrEmployerName: "Batch Co", box1Wages: "50,000.00", box2FedWithheld: "5,000.00" }],
            },
          ],
        },
      });
      expect(appended.pagesComplete).toBe(1);

      const finalized = await client.call("taxharness_submit_extraction", {
        intent: "finalize batch",
        batch: { action: "finalize", token },
      });
      expect(finalized.appliedCount).toBe(1);

      const read = await client.call("taxharness_submit_extraction", {
        intent: "read batch output",
        batch: { action: "read", token, offset: 0 },
      });
      const parsed = JSON.parse(String(read.json)) as { draft: { state: string; w2s: unknown[] } };
      expect(parsed.draft.state).toBe("CA");
      expect(parsed.draft.w2s).toHaveLength(1);

      const discarded = await client.call("taxharness_submit_extraction", { intent: "discard batch", batch: { action: "discard", token } });
      expect(discarded.discarded).toBe(true);
    } finally {
      await client.stop();
    }
  });

  it("enforces source exclusivity, expectedRevision concurrency, and outputPath non-mutation", async () => {
    const dir = tempDir();
    const csvPath = join(dir, "lots.csv");
    const basePath = join(dir, "base.json");
    const outputPath = join(dir, "out.json");
    writeFileSync(csvPath, FIDELITY_CSV);
    writeFileSync(basePath, JSON.stringify({ taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" }));

    const calls: string[] = [];
    const client = await startHeadless(dir, calls);
    try {
      await client.call("taxharness_workspace_open", { workspace: "ws", taxYear: 2025, filingStatus: "single", state: "CA" });
      const wsDir = join(dir, "workspaces", "ws");
      const before = snapshotTree(wsDir);

      const bothIngest = await client.error("taxharness_ingest_files", { workspace: "ws", baseInputPath: basePath, paths: [csvPath] });
      expect(String(bothIngest.error)).toContain("not both");

      const staleIngest = await client.error("taxharness_ingest_files", { workspace: "ws", expectedRevision: 99, paths: [csvPath] });
      expect(staleIngest.conflict).toBe(true);
      expect(staleIngest.revision).toBe(1);

      const bothSubmit = await client.error("taxharness_submit_extraction", {
        workspace: "ws",
        draft: { taxYear: 2025, filingStatus: "single", state: "CA" },
        documents: [W2_DOC],
      });
      expect(String(bothSubmit.error)).toContain("not both");

      const staleSubmit = await client.error("taxharness_submit_extraction", {
        workspace: "ws",
        expectedRevision: 99,
        documents: [W2_DOC],
      });
      expect(staleSubmit.conflict).toBe(true);
      expect(staleSubmit.revision).toBe(1);

      const bothAmend = await client.error("taxharness_amend_return", {
        workspace: "ws",
        input: { taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" },
        amendment: {
          original: { taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" },
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "income",
          confirmed: true,
        },
      });
      expect(String(bothAmend.error)).toContain("only one");

      expect(snapshotTree(wsDir)).toEqual(before);

      const withOutput = await client.call("taxharness_ingest_files", { workspace: "ws", outputPath, paths: [csvPath] });
      expect(withOutput.outputPath).toBe(outputPath);
      expect(withOutput.revision).toBeUndefined();
      expect(snapshotTree(wsDir)).toEqual(before);
      const written = JSON.parse(readFileSync(outputPath, "utf8")) as Record<string, unknown>;
      expect(written.state).toBe("CA");
      expect(written.capitalLots as unknown[]).toHaveLength(1);

      const directList = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as {
        result: { tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }> };
      };
      for (const tool of directList.result.tools) {
        expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("workspace");
      }
    } finally {
      await client.stop();
    }
  });
});
