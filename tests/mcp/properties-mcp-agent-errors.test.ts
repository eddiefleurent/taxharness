import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { FILING_STATUSES, STATE_CODES, TAX_YEARS } from "../../src/tax/core/schemas.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const roots: string[] = [];
function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mcp-errors-")));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function runStdio(requests: readonly unknown[], env: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", () => resolvePromise({ stdout, stderr }));
    child.stdin.write(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
    child.stdin.end();
  });
}

function callTool(id: number, name: string, args: Record<string, unknown>) {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

function parseRows(stdout: string): Array<{ id: number; result?: Record<string, unknown>; error?: { code: number; message: string } }> {
  return stdout
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { id: number; result?: Record<string, unknown>; error?: { code: number; message: string } });
}

function toolPayload(row: { result?: Record<string, unknown> } | undefined): { isError: boolean; body: Record<string, unknown> } {
  const result = (row?.result ?? {}) as { isError?: boolean; content?: Array<{ text?: string }> };
  return { isError: result.isError === true, body: JSON.parse(result.content?.[0]?.text ?? "{}") as Record<string, unknown> };
}

describe("MCP prompts/list and prompts/get error diagnostics", () => {
  it("lists allowed values in prompts/list argument descriptions", () => {
    const res = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "prompts/list" });
    expect(res && "result" in res).toBe(true);
    const prompts = (res as { result: { prompts: Array<{ name: string; arguments?: Array<{ name: string; description: string }> }> } })
      .result.prompts;
    const householdPrompts = prompts.filter((p) => p.arguments?.some((a) => a.name === "filingStatus"));
    expect(householdPrompts.length).toBeGreaterThanOrEqual(3);
    for (const prompt of prompts) {
      const yearArg = prompt.arguments?.find((a) => a.name === "taxYear");
      expect(yearArg?.name).toBe("taxYear");
      for (const year of TAX_YEARS) expect(yearArg?.description).toContain(String(year));
      const statusArg = prompt.arguments?.find((a) => a.name === "filingStatus");
      if (statusArg) {
        for (const status of FILING_STATUSES) expect(statusArg.description).toContain(status);
      }
      const stateArg = prompt.arguments?.find((a) => a.name === "state");
      if (stateArg) {
        expect(stateArg.description).toContain("none");
        expect(stateArg.description).toContain("CA");
        expect(stateArg.description).toContain("NY");
      }
    }
  });

  it("separates unknown prompts from bad arguments, names the argument, lists allowed values, and never echoes values", () => {
    const householdPromptArb = fc.constantFrom("tax_interview", "file_return", "folder_to_filed");
    const secretValueArb = fc
      .string({ minLength: 8, maxLength: 24 })
      .filter((s) => /^[a-z0-9_-]+$/i.test(s) && !["tax_interview", "file_return", "folder_to_filed"].includes(s));

    fc.assert(
      fc.property(secretValueArb, (badName) => {
        const res = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: `missing_${badName}` } });
        expect(res && "error" in res).toBe(true);
        const err = (res as { error: { code: number; message: string } }).error;
        expect(err.code).toBe(-32602);
        expect(err.message).toContain("Unknown prompt");
        expect(err.message).toContain("folder_to_filed");
        expect(err.message).not.toContain(`missing_${badName}`);
      }),
      { numRuns: 20 },
    );

    fc.assert(
      fc.property(
        householdPromptArb,
        fc.constantFrom(
          { key: "filingStatus", bad: "married_jointly_secret", expected: ["single", "mfj", "hoh", "mfs"] },
          { key: "filingStatus", bad: "head_of_household_secret", expected: ["single", "mfj", "hoh", "mfs"] },
          { key: "taxYear", bad: "1998", expected: ["2022", "2023", "2024", "2025", "2026"] },
          { key: "state", bad: "ZZ_SECRET", expected: ["none", "CA", "NY", "VA"] },
        ),
        (promptName, spec) => {
          const res = handleMcpRequest({
            jsonrpc: "2.0",
            id: 2,
            method: "prompts/get",
            params: { name: promptName, arguments: { [spec.key]: spec.bad } },
          });
          expect(res && "error" in res).toBe(true);
          const err = (res as { error: { code: number; message: string } }).error;
          expect(err.code).toBe(-32602);
          expect(err.message).not.toContain("Unknown prompt");
          expect(err.message).toContain(spec.key);
          for (const allowed of spec.expected) expect(err.message).toContain(allowed);
          expect(err.message).not.toContain(spec.bad);
        },
      ),
      { numRuns: 20 },
    );

    const badStateCount = STATE_CODES.length;
    const badStateRes = handleMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "prompts/get",
      params: { name: "folder_to_filed", arguments: { state: "INVALID" } },
    }) as { error: { message: string } };
    expect(badStateRes.error.message.split(",").length).toBe(badStateCount);
  });
});

describe("MCP workspace patch, undo, and redo diagnostics over stdio", () => {
  it("guides callers from set-on-collection and add-with-value mistakes and documents op keys in tools/list", async () => {
    const root = tempRoot();
    const { stdout, stderr } = await runStdio(
      [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        callTool(2, "taxharness_workspace_open", {
          workspace: "ws",
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "VA",
            roundingMode: "wholeDollar",
            scheduleCBusinesses: [{ id: "c-0", businessName: "Existing", owner: "primary", grossReceiptsCents: 100 }],
          },
        }),
        callTool(3, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "set", field: "scheduleCBusinesses", value: [] }],
        }),
        callTool(4, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "add", collection: "scheduleCBusinesses", value: { id: "c-secret-999", grossReceiptsCents: 100 } }],
        }),
        callTool(5, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "add", collection: "scheduleCBusinesses", value: "scalar-secret-888" }],
        }),
        callTool(6, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "set", field: "reviewedWarnings", value: ["WARN"] }],
        }),
        callTool(7, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "add", collection: "scheduleCBusinesses", changes: { id: "c-1" } }],
        }),
        callTool(8, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "update", collection: "scheduleCBusinesses", id: "c-1", value: { grossReceiptsCents: 200 } }],
        }),
      ],
      { TAXHARNESS_WORKSPACE_DIR: root },
    );
    expect(stderr).toBe("");
    const rows = parseRows(stdout);

    const tools = (rows[0]?.result?.tools ?? []) as Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    const patchTool = tools.find((tool) => tool.name === "taxharness_workspace_patch");
    expect(patchTool?.description).toContain("record");
    expect(patchTool?.description).toContain("changes");
    const opProps = (
      (patchTool?.inputSchema ?? {}) as { properties: { operations: { items: { properties: Record<string, { description?: string }> } } } }
    ).properties.operations.items.properties;
    expect(opProps.op?.description).toContain("record");
    expect(opProps.op?.description).toContain("changes");
    expect(opProps.op?.description).toContain("field+value");

    const setCol = toolPayload(rows[2]);
    expect(setCol.isError).toBe(true);
    const setColMsg = JSON.stringify(setCol.body.issues);
    expect(setColMsg).toContain("collection");
    expect(setColMsg).toContain("add");
    expect(setColMsg).toContain("record");
    expect(setColMsg).not.toContain("must be a top-level TaxReturnInput key");

    const addObjVal = toolPayload(rows[3]);
    expect(addObjVal.isError).toBe(true);
    const addObjValMsg = JSON.stringify(addObjVal.body.issues);
    expect(addObjValMsg).toContain("record");
    expect(addObjValMsg).toContain("value");
    expect(addObjValMsg).not.toContain("c-secret-999");

    const addScalarVal = toolPayload(rows[4]);
    expect(addScalarVal.isError).toBe(true);
    const addScalarValMsg = JSON.stringify(addScalarVal.body.issues);
    expect(addScalarValMsg).toContain("record");
    expect(addScalarValMsg).toContain("value");
    expect(addScalarValMsg).not.toContain("scalar-secret-888");

    const setPrimCol = toolPayload(rows[5]);
    expect(setPrimCol.isError).toBe(true);
    expect(JSON.stringify(setPrimCol.body.issues)).toContain("reviewedWarnings.0");
    expect(JSON.stringify(setPrimCol.body.issues)).toContain("Unknown warning code");

    const addBadKey = toolPayload(rows[6]);
    expect(addBadKey.isError).toBe(true);
    expect(JSON.stringify(addBadKey.body.issues)).toContain("record");

    const updateVal = toolPayload(rows[7]);
    expect(updateVal.isError).toBe(true);
    expect(JSON.stringify(updateVal.body.issues)).toContain("changes");
    expect(JSON.stringify(updateVal.body.issues)).toContain("value");
  });

  it("accepts expectedRevision on undo and redo and refuses stale revisions without moving head", async () => {
    const root = tempRoot();
    const { stdout, stderr } = await runStdio(
      [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        callTool(2, "taxharness_workspace_open", {
          workspace: "ws",
          input: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" },
        }),
        callTool(3, "taxharness_workspace_patch", {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "set", field: "filingStatus", value: "hoh" }],
        }),
        callTool(4, "taxharness_workspace_undo", { workspace: "ws", expectedRevision: 99 }),
        callTool(5, "taxharness_workspace_undo", { workspace: "ws", expectedRevision: 2 }),
        callTool(6, "taxharness_workspace_redo", { workspace: "ws", expectedRevision: 99 }),
        callTool(7, "taxharness_workspace_redo", { workspace: "ws", expectedRevision: 1 }),
        callTool(8, "taxharness_workspace_undo", { workspace: "ws", expectedRevision: "bad" }),
      ],
      { TAXHARNESS_WORKSPACE_DIR: root },
    );
    expect(stderr).toBe("");
    const rows = parseRows(stdout);

    const tools = (rows[0]?.result?.tools ?? []) as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>;
    for (const toolName of ["taxharness_workspace_undo", "taxharness_workspace_redo"]) {
      const def = tools.find((tool) => tool.name === toolName);
      expect(def?.inputSchema.properties).toHaveProperty("expectedRevision");
    }

    const staleUndo = toolPayload(rows[3]);
    expect(staleUndo.isError).toBe(true);
    expect(staleUndo.body).toMatchObject({
      error: "Workspace is not at expectedRevision; read status and retry.",
      revision: 2,
      conflict: true,
    });

    const okUndo = toolPayload(rows[4]);
    expect(okUndo.isError).toBe(false);
    expect(okUndo.body.revision).toBe(1);
    expect(okUndo.body.canRedo).toBe(true);

    const staleRedo = toolPayload(rows[5]);
    expect(staleRedo.isError).toBe(true);
    expect(staleRedo.body).toMatchObject({
      error: "Workspace is not at expectedRevision; read status and retry.",
      revision: 1,
      conflict: true,
    });

    const okRedo = toolPayload(rows[6]);
    expect(okRedo.isError).toBe(false);
    expect(okRedo.body.revision).toBe(2);
    expect(okRedo.body.canRedo).toBe(false);

    const badRev = toolPayload(rows[7]);
    expect(badRev.isError).toBe(true);
    expect(badRev.body.error).toBe("expectedRevision must be an integer.");
  });
});

describe("MCP dependent credit special situations guidance", () => {
  it("names federalDependentCredits.specialSituations, lists Schedule 8812 lines 2a-2c exclusions, and notes $0 withholding", async () => {
    const base = {
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Example Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
    };
    const root = tempRoot();
    const { stdout, stderr } = await runStdio(
      [
        { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "taxharness://schema/tax-return-input" } },
        callTool(2, "taxharness_calculate", { input: base }),
        callTool(3, "taxharness_calculate", {
          input: {
            ...base,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
            },
          },
        }),
        callTool(4, "taxharness_calculate", {
          input: {
            ...base,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              specialSituations: true,
              dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
            },
          },
        }),
        callTool(5, "taxharness_calculate", {
          input: {
            ...base,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              specialSituations: false,
              dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
            },
          },
        }),
      ],
      { TAXHARNESS_WORKSPACE_DIR: root },
    );
    expect(stderr).toBe("");
    const rows = parseRows(stdout);

    const schemaText = ((rows[0]?.result?.contents ?? []) as Array<{ text: string }>)[0]?.text ?? "";
    const schema = JSON.parse(schemaText) as {
      properties: { federalDependentCredits: { properties: { specialSituations: { description?: string } } } };
    };
    const desc = schema.properties.federalDependentCredits.properties.specialSituations.description ?? "";
    expect(desc).toContain("Puerto Rico");
    expect(desc).toContain("2555");
    expect(desc).toContain("4563");
    expect(desc).toContain("$0");

    const expectListedGuidance = (message: string) => {
      expect(message).toContain("federalDependentCredits.specialSituations");
      expect(message).toContain("Puerto Rico");
      expect(message).toContain("puertoRicoExcludedIncomeCents");
      expect(message).toContain("2555");
      expect(message).toContain("form2555ExclusionCents");
      expect(message).toContain("4563");
      expect(message).toContain("form4563ExclusionCents");
      expect(message).toContain("$0");
    };

    const rosterCalc = toolPayload(rows[1]).body;
    const rosterBlocker = (rosterCalc.blockingReasons as Array<{ code: string; message: string }>).find(
      (r) => r.code === "DEPENDENT_CREDIT_DEPENDENT_ROSTER",
    );
    expect(rosterBlocker?.code).toBe("DEPENDENT_CREDIT_DEPENDENT_ROSTER");
    expectListedGuidance(rosterBlocker?.message ?? "");

    const missingCalc = toolPayload(rows[2]).body;
    expect((missingCalc.federal as { childTaxCreditAndOdcCents: number }).childTaxCreditAndOdcCents).toBe(0);
    const missingBlocker = (missingCalc.blockingReasons as Array<{ code: string; message: string }>).find(
      (r) => r.code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS",
    );
    expect(missingBlocker?.code).toBe("DEPENDENT_CREDIT_SPECIAL_SITUATIONS");
    expectListedGuidance(missingBlocker?.message ?? "");

    const trueCalc = toolPayload(rows[3]).body;
    expect((trueCalc.federal as { childTaxCreditAndOdcCents: number }).childTaxCreditAndOdcCents).toBe(0);
    const trueBlocker = (trueCalc.blockingReasons as Array<{ code: string; message: string }>).find(
      (r) => r.code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS",
    );
    expect(trueBlocker?.code).toBe("DEPENDENT_CREDIT_SPECIAL_SITUATIONS");
    expectListedGuidance(trueBlocker?.message ?? "");

    const answeredCalc = toolPayload(rows[4]).body;
    expect((answeredCalc.federal as { childTaxCreditAndOdcCents: number }).childTaxCreditAndOdcCents).toBe(50_000);
  });
});
