import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";
import {
  handleMcpMessage,
  handleMcpRequest,
  type JsonRpcErrorResponse,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  MCP_TOOLS,
  type McpToolCallResult,
} from "../../src/mcp/core/server.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { CalculationReceiptBundle } from "../../src/tax/receipts.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

function expectSuccess(response: JsonRpcResponse | null): JsonRpcSuccessResponse {
  expect(response).not.toBeNull();
  if (response === null || "error" in response) {
    throw new Error(`Expected JSON-RPC success response, got: ${JSON.stringify(response)}`);
  }
  return response;
}

function expectError(response: JsonRpcResponse | null): JsonRpcErrorResponse {
  expect(response).not.toBeNull();
  if (response === null || "result" in response) {
    throw new Error(`Expected JSON-RPC error response, got: ${JSON.stringify(response)}`);
  }
  return response;
}

function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  id: number | string = 1,
): { callResult: McpToolCallResult; payload: T } {
  const response = expectSuccess(handleMcpRequest({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }));
  const callResult = response.result as McpToolCallResult;
  expect(callResult.content).toHaveLength(1);
  expect(callResult.content[0]?.type).toBe("text");
  const payload = JSON.parse(callResult.content[0]?.text ?? "{}") as T;
  if (callResult.structuredContent !== undefined) expect(callResult.structuredContent).toEqual(payload);
  if (callResult.isError) expect(callResult.structuredContent).toBeUndefined();
  return { callResult, payload };
}

function runStdioExchange(
  lines: readonly string[],
  options: { args?: readonly string[]; env?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const scriptPath = MCP_LOCAL_SERVER;
    const child = spawn("bun", [scriptPath, "--tool-mode=full", ...(options.args ?? [])], {
      cwd: process.cwd(),
      env: options.env ? { ...process.env, ...options.env } : process.env,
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
    child.on("close", (exitCode) => resolvePromise({ stdout, stderr, exitCode }));
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}

describe("TaxHarness local MCP server", () => {
  it("returns caller-held interview progress without echoing employers or unknown answers", () => {
    const input = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      w2s: [{ id: "one", owner: "primary", employer: "Synthetic private employer", box1WagesCents: 100, box2FedWithheldCents: 0 }],
    };
    const { payload } = callTool("taxharness_interview", { input, answers: { states: "no", household: "no", jobs: "1", spouseJobs: "1" } });
    expect(payload.next).toBe("banks");
    expect(payload.missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
    expect(JSON.stringify(payload)).not.toContain("Synthetic private employer");
    expect(callTool("taxharness_interview", { input }).payload.next).toBe("states");
    const invalid = callTool("taxharness_interview", { input, answers: { jobs: "sensitive input" } });
    expect(invalid.callResult.isError).toBe(true);
    expect(JSON.stringify(invalid)).not.toContain("sensitive input");
  });

  it("handles initialize, notifications/initialized, ping, and tools/list", () => {
    const initEcho = expectSuccess(
      handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
    );
    expect(initEcho.result).toMatchObject({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: "taxharness-mcp", title: "TaxHarness", version: "0.1.0" },
    });
    expect((initEcho.result as Record<string, unknown>).instructions).toContain("taxharness_template");
    expect((initEcho.result as Record<string, unknown>).instructions).not.toContain("taxharness://guides/workspace");
    const initDefault = expectSuccess(
      handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }),
    );
    expect(initDefault.result).toMatchObject({ protocolVersion: "2025-11-25" });
    expect(handleMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const ping = expectSuccess(handleMcpRequest({ jsonrpc: "2.0", id: "ping-1", method: "ping" }));
    expect(ping.id).toBe("ping-1");
    expect(ping.result).toEqual({});
    const list = expectSuccess(handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/list" }));
    const result = list.result as { tools: typeof MCP_TOOLS };
    const expectedTools = [
      "template validate calculate receipts interview cross_check",
      "transfer_sheet txf filing_plan reconcile_external workpaper_verify",
      "explain_line diff_returns scenario_plan check_gaps second_opinion",
      "reconcile_equity_comp fill_wallet_basis inspect_wash_sales",
    ]
      .join(" ")
      .split(" ")
      .map((name) => `taxharness_${name}`);
    expect(result.tools.map((tool) => tool.name)).toEqual(expectedTools);
    for (const tool of result.tools) {
      expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.title).toMatch(/^[A-Z]/);
      if (tool.outputSchema !== undefined) expect(tool.outputSchema.type).toBe("object");
    }
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(30000);
    const validateTool = result.tools.find((tool) => tool.name === "taxharness_validate")!;
    const skeleton = (validateTool.inputSchema.properties as Record<string, unknown>).input as Record<string, unknown>;
    expect(Object.keys((skeleton.properties as Record<string, unknown>) ?? {})).toContain("w2s");
    expect(skeleton.additionalProperties).toBe(true);
  });

  it("returns JSON-RPC errors for parse error, malformed request, unknown method, and invalid tool params", () => {
    const parseErr = expectError(handleMcpMessage("{not valid json"));
    expect(parseErr.id).toBeNull();
    expect(parseErr.error.code).toBe(-32700);
    const badObj = expectError(handleMcpRequest(["not", "an", "object"]));
    expect(badObj.error.code).toBe(-32600);
    const badVersion = expectError(handleMcpRequest({ jsonrpc: "1.0", id: 10, method: "ping" }));
    expect(badVersion.id).toBe(10);
    expect(badVersion.error.code).toBe(-32600);
    const unknownMethod = expectError(handleMcpRequest({ jsonrpc: "2.0", id: 11, method: "bogus/method" }));
    expect(unknownMethod.id).toBe(11);
    expect(unknownMethod.error.code).toBe(-32601);
    const missingToolName = expectError(handleMcpRequest({ jsonrpc: "2.0", id: 12, method: "tools/call", params: {} }));
    expect(missingToolName.id).toBe(12);
    expect(missingToolName.error.code).toBe(-32602);
  });

  it("executes full round-trip across template, validate, calculate, receipts, and cross-check without echoing employer/PII", () => {
    const templateCall = callTool("taxharness_template", { taxYear: 2025 });
    expect(templateCall.callResult.isError).toBeUndefined();
    const template = TaxReturnInputSchema.parse(templateCall.payload);
    expect(template.taxYear).toBe(2025);
    const validateOk = callTool("taxharness_validate", { input: templateCall.payload });
    expect(validateOk.callResult.isError).toBeUndefined();
    expect(validateOk.payload).toEqual({ ok: true, issues: [], hints: [], filingReadiness: "ready", blockingReasons: [], manualSteps: [] });
    const secretEmployer = "Acme Secret Payroll Holdings LLC 123-45-6789";
    const returnInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2-1", owner: "primary", employer: secretEmployer, box1WagesCents: 9500000, box2FedWithheldCents: 1500000 }],
    };
    const expected = calculateReturn(returnInput);
    const calcCall = callTool("taxharness_calculate", { input: returnInput });
    expect(calcCall.callResult.isError).toBeUndefined();
    const calcText = calcCall.callResult.content[0]?.text ?? "";
    expect(calcText).not.toContain(secretEmployer);
    expect(calcText).not.toContain("123-45-6789");
    const federal = calcCall.payload.federal as Record<string, unknown>;
    expect(["standard", "itemized"]).toContain(federal.deductionUsed);
    const listedTools = (
      expectSuccess(handleMcpRequest({ jsonrpc: "2.0", id: "schema-check", method: "tools/list" })).result as {
        tools: Array<{ name: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }>;
      }
    ).tools;
    const calcTool = listedTools.find((tool) => tool.name === "taxharness_calculate")!;
    const inputProps = (calcTool.inputSchema as Record<string, Record<string, Record<string, Record<string, unknown>>>>).properties!.input!
      .properties as Record<string, unknown>;
    expect(Object.keys(inputProps)).toEqual(
      expect.arrayContaining(["form1099Ints", "form1099Divs", "capitalLots", "scheduleCNetProfitCents"]),
    );
    for (const key of Object.keys(inputProps)) {
      expect(key in TaxReturnInputSchema.shape).toBe(true);
    }
    expect(calcTool.outputSchema).toBeUndefined();
    const rawCalcTool = MCP_TOOLS.find((tool) => tool.name === "taxharness_calculate")!;
    const federalSchema = (rawCalcTool.outputSchema!.properties as Record<string, Record<string, unknown>>).federal!;
    expect((federalSchema.properties as Record<string, unknown>).deductionUsed).toEqual({ type: "string", enum: ["standard", "itemized"] });
    expect(federal.agiCents).toBe(expected.federal.agiCents);
    expect(federal.taxableIncomeCents).toBe(expected.federal.taxableIncomeCents);
    expect(federal.totalTaxCents).toBe(expected.federal.totalTaxCents);
    expect(federal.totalPaymentsCents).toBe(expected.federal.totalPaymentsCents);
    expect(federal.refundOrOwedCents).toBe(expected.federal.refundOrOwedCents);
    expect(federal.childTaxCreditAndOdcCents).toBe(expected.federal.childTaxCreditAndOdcCents);
    expect(federal.scheduleRCreditCents).toBe(expected.federal.scheduleRCreditCents ?? 0);
    expect(calcCall.payload.invariants).toEqual([]);
    const states = calcCall.payload.states as Array<Record<string, unknown>>;
    expect(states).toHaveLength(1);
    expect(states[0]?.code).toBe("NC");
    expect(states[0]?.totalTaxCents).toBe(expected.state.totalTaxCents);
    const receiptsCall = callTool<CalculationReceiptBundle>("taxharness_receipts", { input: returnInput });
    expect(receiptsCall.callResult.isError).toBeUndefined();
    const receiptsText = receiptsCall.callResult.content[0]?.text ?? "";
    expect(receiptsText).not.toContain(secretEmployer);
    const bundle = receiptsCall.payload;
    expect(bundle.schemaVersion).toBe("1.0");
    expect(bundle.taxYear).toBe(2025);
    expect(bundle.receipts.some((receipt) => receipt.id === "f1040.11" && receipt.amountCents === expected.federal.agiCents)).toBe(true);
    expect(bundle.receipts.some((receipt) => receipt.id === "f1040.24" && receipt.amountCents === expected.federal.totalTaxCents)).toBe(
      true,
    );
    expect(bundle.receipts.some((receipt) => receipt.id === "state.NC" && receipt.amountCents === expected.state.totalTaxCents)).toBe(true);
    const crossLinesCall = callTool("taxharness_cross_check", {
      input: returnInput,
      filedLines: {
        taxYear: 2025,
        line1zWagesCents: expected.federal.wagesCents,
        "11": expected.federal.agiCents,
        "15": expected.federal.taxableIncomeCents,
        "24": expected.federal.totalTaxCents,
      },
    });
    expect(crossLinesCall.callResult.isError).toBeUndefined();
    expect(crossLinesCall.payload.matched).toBe(true);
    expect(crossLinesCall.payload.taxYearMismatch).toBe(false);
    const linesSummary = crossLinesCall.payload.summary as Record<string, number>;
    expect(linesSummary.matchedCount).toBe(4);
    expect(linesSummary.mismatchCount).toBe(0);
    const filedText = [
      "Form 1040 2025",
      `Line 1z Total wages ${(expected.federal.wagesCents / 100).toFixed(2)}`,
      `Line 11 Adjusted gross income ${(expected.federal.agiCents / 100).toFixed(2)}`,
      `Line 15 Taxable income ${(expected.federal.taxableIncomeCents / 100).toFixed(2)}`,
      `Line 24 Total tax ${((expected.federal.totalTaxCents + 50000) / 100).toFixed(2)}`,
    ].join("\n");
    const crossTextCall = callTool("taxharness_cross_check", { input: returnInput, filedText });
    expect(crossTextCall.callResult.isError).toBeUndefined();
    expect(crossTextCall.payload.matched).toBe(false);
    const textSummary = crossTextCall.payload.summary as Record<string, number>;
    expect(textSummary.matchedCount).toBe(3);
    expect(textSummary.mismatchCount).toBe(1);
  });

  it("builds transfer sheet and TXF exports without echoing caller labels and blocks on invariants", () => {
    const exportInput = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-secret-id",
          owner: "primary",
          employer: "Acme Secret Payroll 123-45-6789",
          box1WagesCents: 9500000,
          box2FedWithheldCents: 1500000,
          state: "NC",
          box16StateWagesCents: 9500000,
          box17StateWithheldCents: 350000,
        },
      ],
      form1099Ints: [
        { id: "int-secret", owner: "primary", payer: "Secret Bank 123-45-6789", box1InterestCents: 10000, box4FedWithheldCents: 0 },
      ],
      capitalLots: [
        {
          id: "lot-secret",
          source: "1099-b",
          broker: "Secret Broker 123-45-6789",
          description: "SecretStock XYZ 123-45-6789",
          dateAcquired: "2024-01-15",
          dateSold: "2025-02-01",
          proceedsCents: 200000,
          costBasisCents: 100000,
          term: "long",
          covered: true,
          reportedOn1099B: true,
        },
      ],
    };
    const secrets = ["Acme Secret Payroll", "Secret Bank", "SecretStock", "Secret Broker", "123-45-6789", "w2-secret-id", "lot-secret"];
    const sheet = callTool("taxharness_transfer_sheet", { input: exportInput });
    expect(sheet.callResult.isError).toBeUndefined();
    expect(sheet.payload.lineCount).toBe((sheet.payload.lines as unknown[]).length);
    expect(sheet.payload.markdown as string).toContain("| Form 1040 | 11a | Adjusted Gross Income (AGI) |");
    for (const secret of secrets) expect(JSON.stringify(sheet)).not.toContain(secret);
    const txf = callTool("taxharness_txf", { input: exportInput });
    expect(txf.callResult.isError).toBeUndefined();
    for (const needle of ["V042", "PPayer 1", "PAsset 1"]) expect(txf.payload.txf as string).toContain(needle);
    for (const secret of secrets) expect(JSON.stringify(txf)).not.toContain(secret);
    const blockedInput = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "123-45-6789", owner: "primary", employer: "Secret Corp", box1WagesCents: 100, box2FedWithheldCents: 200 }],
    };
    for (const name of ["taxharness_transfer_sheet", "taxharness_txf"]) {
      const blocked = callTool(name, { input: blockedInput });
      expect(blocked.callResult.isError).toBe(true);
      expect(blocked.payload.error).toContain("Export blocked");
      expect(JSON.stringify(blocked)).not.toContain("Secret Corp");
      expect(JSON.stringify(blocked)).not.toContain("123-45-6789");
    }
  });

  it("returns structured validation issues and isError true for invalid tool inputs", () => {
    const badValidate = callTool("taxharness_validate", { input: { taxYear: 1999 } });
    expect(badValidate.callResult.isError).toBeUndefined();
    expect(badValidate.payload.ok).toBe(false);
    expect((badValidate.payload.issues as Array<unknown>).length).toBeGreaterThan(0);
    const badYear = callTool("taxharness_template", { taxYear: 2019 });
    expect(badYear.callResult.isError).toBe(true);
    const badCalc = callTool("taxharness_calculate", { input: { taxYear: 1999 } });
    expect(badCalc.callResult.isError).toBe(true);
    const badReceipts = callTool("taxharness_receipts", { input: { taxYear: 1999 } });
    expect(badReceipts.callResult.isError).toBe(true);
    const missingFiled = callTool("taxharness_cross_check", { input: { taxYear: 2025 } });
    expect(missingFiled.callResult.isError).toBe(true);
    const badFiledLines = callTool("taxharness_cross_check", { input: { taxYear: 2025 }, filedLines: { bogusLine: 100 } });
    expect(badFiledLines.callResult.isError).toBe(true);
    const unknownTool = callTool("taxharness_unknown", {});
    expect(unknownTool.callResult.isError).toBe(true);
    expect(handleMcpRequest({ jsonrpc: "2.0", method: "ping" })).toBeNull();
    const zeroId = handleMcpRequest({ jsonrpc: "2.0", id: 0, method: "ping" }) as JsonRpcSuccessResponse;
    expect(zeroId.id).toBe(0);
    const nullId = handleMcpRequest({ jsonrpc: "2.0", id: null, method: "ping" }) as JsonRpcSuccessResponse;
    expect(nullId.id).toBeNull();
    const yearMismatch = callTool("taxharness_cross_check", {
      input: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [{ id: "w1", owner: "primary", employer: "Secret Corp", box1WagesCents: 1000000, box2FedWithheldCents: 0 }],
      },
      filedLines: { taxYear: 2024, line1zWagesCents: 1000000 },
    });
    expect(yearMismatch.callResult.isError).toBeUndefined();
    expect(yearMismatch.payload.taxYearMismatch).toBe(true);
    expect(yearMismatch.payload.matched).toBe(false);
    expect(JSON.stringify(yearMismatch.payload)).not.toContain("Secret Corp");
    const overflowRaw = JSON.stringify({
      jsonrpc: "2.0",
      id: "req-overflow-42",
      method: "tools/call",
      params: {
        name: "taxharness_calculate",
        arguments: {
          input: {
            taxYear: 2025,
            filingStatus: "single",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Private Secret Employer LLC",
                box1WagesCents: Number.MAX_SAFE_INTEGER,
                box2FedWithheldCents: 0,
              },
              { id: "w2", owner: "primary", employer: "Private Secret Employer LLC", box1WagesCents: 100, box2FedWithheldCents: 0 },
            ],
          },
        },
      },
    });
    const overflowResp = handleMcpMessage(overflowRaw);
    expect(overflowResp).toMatchObject({ jsonrpc: "2.0", id: "req-overflow-42", result: { isError: true } });
    expect(JSON.stringify(overflowResp)).toContain("Calculation could not complete");
    expect(JSON.stringify(overflowResp)).not.toContain("Private Secret Employer LLC");
  });

  it("negotiates dual-era protocol versions and rejects unsupported meta versions without echoing input", () => {
    for (const version of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]) {
      const init = expectSuccess(
        handleMcpRequest({ jsonrpc: "2.0", id: version, method: "initialize", params: { protocolVersion: version } }),
      );
      expect((init.result as Record<string, unknown>).protocolVersion).toBe(version);
    }
    const discover = expectSuccess(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 9,
        method: "server/discover",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }),
    );
    const discoverResult = discover.result as Record<string, unknown>;
    expect(discoverResult.resultType).toBe("complete");
    expect(discoverResult.supportedVersions).toEqual(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]);
    expect(discoverResult.ttlMs).toBe(3600000);
    expect(discoverResult).not.toHaveProperty("cacheScope");
    expect((discoverResult._meta as Record<string, unknown>)["io.modelcontextprotocol/serverInfo"]).toMatchObject({
      name: "taxharness-mcp",
    });
    const list2026 = expectSuccess(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }),
    );
    expect(list2026.result).toMatchObject({ ttlMs: 3600000 });
    expect(list2026.result).not.toHaveProperty("cacheScope");
    const unsupported = expectError(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "1999-secret-version" } },
      }),
    );
    expect(unsupported.error.code).toBe(-32022);
    expect(unsupported.error.data).toEqual({ supportedVersions: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] });
    expect(JSON.stringify(unsupported)).not.toContain("1999-secret-version");
    const batch = expectError(handleMcpRequest([{ jsonrpc: "2.0", id: 1, method: "ping" }]));
    expect(batch.error.code).toBe(-32600);
    expect(batch.error.message).toContain("batching is not supported");
  });

  it("serves resources and prompts without echoing untrusted input", () => {
    const list = expectSuccess(handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "resources/list" }));
    const resources = (list.result as { resources: Array<{ uri: string; mimeType: string }> }).resources;
    expect(resources.map((resource) => resource.uri)).toEqual([
      "taxharness://catalog",
      "taxharness://schema/tax-return-input",
      "taxharness://guides/interview",
      "taxharness://guides/filing",
    ]);
    const catalog = expectSuccess(
      handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "taxharness://catalog" } }),
    );
    const catalogContent = (catalog.result as { contents: Array<{ mimeType: string; text: string }> }).contents[0]!;
    expect(catalogContent.mimeType).toBe("application/json");
    const catalogJson = JSON.parse(catalogContent.text) as Record<string, unknown>;
    expect(catalogJson.taxYears).toContain(2025);
    expect(catalogJson.tools).toContain("taxharness_calculate");
    const schema = expectSuccess(
      handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "taxharness://schema/tax-return-input" } }),
    );
    const schemaText = (schema.result as { contents: Array<{ text: string }> }).contents[0]!.text;
    expect(JSON.parse(schemaText)).toMatchObject({ type: "object" });
    expect(schemaText.length).toBeGreaterThan(10000);
    const guide = expectSuccess(
      handleMcpRequest({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "taxharness://guides/interview" } }),
    );
    expect((guide.result as { contents: Array<{ mimeType: string; text: string }> }).contents[0]?.mimeType).toBe("text/markdown");
    expect((guide.result as { contents: Array<{ text: string }> }).contents[0]?.text).toContain("taxharness_validate");
    const unknownResource = expectError(
      handleMcpRequest({ jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: `taxharness://secret-${"x".repeat(500)}` } }),
    );
    expect(unknownResource.error.code).toBe(-32602);
    expect(JSON.stringify(unknownResource)).not.toContain("x".repeat(50));
    const promptList = expectSuccess(handleMcpRequest({ jsonrpc: "2.0", id: 6, method: "prompts/list" }));
    expect((promptList.result as { prompts: Array<{ name: string }> }).prompts.slice(0, 3).map((prompt) => prompt.name)).toEqual([
      "tax_interview",
      "cross_check_1040",
      "file_return",
    ]);
    const interview = expectSuccess(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 7,
        method: "prompts/get",
        params: { name: "tax_interview", arguments: { taxYear: 2025, filingStatus: "single", state: "NC" } },
      }),
    );
    expect(JSON.stringify(interview.result)).toContain("taxharness_interview");
    expect(JSON.stringify(interview.result)).toContain("taxharness_calculate");
    const crossCheck = expectSuccess(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 8,
        method: "prompts/get",
        params: { name: "cross_check_1040", arguments: { taxYear: 2025 } },
      }),
    );
    expect(JSON.stringify(crossCheck.result)).toContain("taxharness_cross_check");
    expect(JSON.stringify(crossCheck.result)).toContain("taxharness_receipts");
    const unknownPrompt = expectError(
      handleMcpRequest({ jsonrpc: "2.0", id: 9, method: "prompts/get", params: { name: "nope-secret-prompt" } }),
    );
    expect(unknownPrompt.error.code).toBe(-32602);
    expect(JSON.stringify(unknownPrompt)).not.toContain("nope-secret-prompt");
    const invalidPromptArgs = expectError(
      handleMcpRequest({ jsonrpc: "2.0", id: 10, method: "prompts/get", params: { name: "tax_interview", arguments: { taxYear: 1999 } } }),
    );
    expect(invalidPromptArgs.error.code).toBe(-32602);
    const stringYearInterview = expectSuccess(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 11,
        method: "prompts/get",
        params: { name: "tax_interview", arguments: { taxYear: "2025", filingStatus: "single", state: "NC" } },
      }),
    );
    expect(JSON.stringify(stringYearInterview.result)).toContain("Tax year: 2025.");
    const stringYearCrossCheck = expectSuccess(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 12,
        method: "prompts/get",
        params: { name: "cross_check_1040", arguments: { taxYear: "2025" } },
      }),
    );
    expect(JSON.stringify(stringYearCrossCheck.result)).toContain("Tax year: 2025.");
    const nonStringCoercion = expectError(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 13,
        method: "prompts/get",
        params: { name: "tax_interview", arguments: { filingStatus: { toString: null } } },
      }),
    );
    expect(nonStringCoercion.error.code).toBe(-32602);
    const idNotification = expectError(handleMcpRequest({ jsonrpc: "2.0", id: 7, method: "notifications/secret-ssn-123-45-6789" }));
    expect(idNotification.id).toBe(7);
    expect(idNotification.error.code).toBe(-32601);
    expect(JSON.stringify(idNotification)).not.toContain("123-45-6789");
    const diagnosticLeakCheck = callTool("taxharness_calculate", {
      input: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [{ id: "123-45-6789", owner: "primary", employer: "Secret Corp", box1WagesCents: 100, box2FedWithheldCents: 200 }],
      },
    });
    expect(diagnosticLeakCheck.callResult.isError).toBeUndefined();
    expect(diagnosticLeakCheck.callResult.content[0]?.text ?? "").not.toContain("123-45-6789");
    expect(JSON.stringify(diagnosticLeakCheck.callResult.structuredContent)).not.toContain("123-45-6789");
    expect((diagnosticLeakCheck.payload.invariants as Array<unknown>).length).toBeGreaterThan(0);
  });

  it("runs src/mcp/server.ts over stdio with newline-delimited JSON-RPC messages", async () => {
    const rpc = (id: number, method: string, params?: unknown) =>
      JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    const exchange = await runStdioExchange([
      rpc(1, "initialize", { protocolVersion: "2025-03-26" }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      rpc(2, "tools/list"),
      rpc(3, "tools/call", { name: "taxharness_template", arguments: { taxYear: 2025 } }),
    ]);
    expect(exchange.exitCode).toBe(0);
    expect(exchange.stderr).toBe("");
    const responses = exchange.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as JsonRpcSuccessResponse);
    expect(responses).toHaveLength(3);
    expect(responses[0]?.id).toBe(1);
    expect((responses[0]!.result as Record<string, unknown>).protocolVersion).toBe("2025-03-26");
    expect(responses[1]?.id).toBe(2);
    expect((responses[1]!.result as { tools: Array<{ name: string }> }).tools).toHaveLength(39);
    expect(responses[2]?.id).toBe(3);
    const toolCall = responses[2]?.result as McpToolCallResult;
    const starter = TaxReturnInputSchema.parse(JSON.parse(toolCall.content[0]?.text ?? "{}"));
    expect(starter.taxYear).toBe(2025);
  });

  it("omits and rejects UI bridge tools when disabled via --no-ui-bridge or TAXHARNESS_DISABLE_UI_BRIDGE=1", async () => {
    const rpc = (id: number, method: string, params?: unknown) =>
      JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    const lines = [
      rpc(1, "tools/list"),
      rpc(2, "tools/call", { name: "taxharness_ui_bridge_start", arguments: { workspace: "ws" } }),
      rpc(3, "tools/call", { name: "taxharness_ui_bridge_stop", arguments: {} }),
      rpc(4, "resources/read", { uri: "taxharness://catalog" }),
      rpc(5, "resources/read", { uri: "taxharness://guides/workspace" }),
    ];
    const modes: Array<{ args?: readonly string[]; env?: Record<string, string> }> = [
      { args: ["--no-ui-bridge"] },
      { env: { TAXHARNESS_DISABLE_UI_BRIDGE: "1" } },
      { env: { TAXHARNESS_MCP_HEADLESS: "1" } },
    ];
    for (const opts of modes) {
      const exchange = await runStdioExchange(lines, opts);
      expect(exchange.exitCode).toBe(0);
      expect(exchange.stderr).toBe("");
      const responses: Array<Record<string, unknown>> = exchange.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const byId = new Map(responses.map((response) => [response.id, response]));
      expect(byId.get(1)).toHaveProperty("result.tools.length", 37);
      expect(JSON.stringify(byId.get(1))).not.toContain("taxharness_ui_bridge_");
      expect([byId.get(2), byId.get(3)]).toEqual(
        [2, 3].map((id) => expect.objectContaining({ id, result: expect.objectContaining({ isError: true }) })),
      );
      expect(JSON.stringify([byId.get(4), byId.get(5)])).not.toContain("taxharness_ui_bridge_");
    }
  });
});
