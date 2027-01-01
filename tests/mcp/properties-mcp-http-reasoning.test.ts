import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool, REASONING_TOOL_NAMES, REASONING_TOOLS } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { app } from "../../src/server/app.js";
import { calculateReturn } from "../../src/tax/engine.js";

const BASE = "http://127.0.0.1";

interface RpcToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: Array<{ type: string; text: string }>;
}

async function postMcp(body: unknown): Promise<{ status: number; text: string; json: Record<string, unknown> }> {
  const response = await app.fetch(
    new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }),
    {},
  );
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

async function callHttpTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; result: RpcToolResult; payload: unknown }> {
  const { status, text, json } = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(status).toBe(200);
  const result = json.result as RpcToolResult;
  return { text, result, payload: JSON.parse(result.content[0]?.text ?? "{}") };
}

function makeReturnInput(wagesCents: number, withheldCents: number, employer = "Acme Corp") {
  return {
    taxYear: 2025 as const,
    filingStatus: "single" as const,
    state: "NC" as const,
    roundingMode: "wholeDollar" as const,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary" as const,
        employer,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: withheldCents,
        state: "NC" as const,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: Math.floor(withheldCents / 4),
      },
    ],
  };
}

function makeInvestorInput(broker = "Secret Broker 987654321", accountId = "ACCT-9988776655") {
  return {
    ...makeReturnInput(12_000_000, 2_200_000, "Secret Employer 123-45-6789"),
    capitalLots: [
      {
        id: "lot-rsu",
        source: "1099-b" as const,
        broker,
        accountId,
        description: "ACME RSU",
        symbol: "ACME",
        quantity: 100,
        term: "short" as const,
        covered: false,
        dateAcquired: "2025-02-01",
        dateSold: "2025-03-01",
        proceedsCents: 1_500_000,
        costBasisCents: 0,
      },
      {
        id: "lot-crypto",
        source: "crypto" as const,
        broker,
        accountId,
        description: "BTC",
        symbol: "BTC",
        quantity: 1,
        term: "long" as const,
        covered: false,
        dateAcquired: "2023-01-10",
        dateSold: "2025-06-15",
        proceedsCents: 8_000_000,
        costBasisCents: 0,
      },
      {
        id: "lot-wash",
        source: "1099-b" as const,
        broker,
        accountId,
        description: "VTI",
        symbol: "VTI",
        quantity: 10,
        term: "short" as const,
        covered: true,
        dateAcquired: "2025-01-05",
        dateSold: "2025-04-01",
        proceedsCents: 200_000,
        costBasisCents: 250_000,
        washSaleDisallowedCents: 50_000,
      },
    ],
    capitalAcquisitions: [
      {
        id: "acq-btc",
        broker,
        accountId,
        symbol: "BTC",
        description: "BTC",
        dateAcquired: "2023-01-10",
        quantity: 1,
        costBasisCents: 3_000_000,
      },
    ],
    equityCompFacts: [
      { id: "rsu-1", lotId: "lot-rsu", plan: "rsu" as const, quantity: 100, actualCostCents: 0, acquisitionFmvCents: 1_400_000 },
    ],
  };
}

describe("HTTP MCP stateless reasoning tools", () => {
  it("lists all 18 stateless tools under 32 KB, excludes stdio-only tools, and keeps stdio deduplicated", async () => {
    const list = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.status).toBe(200);
    const result = list.json.result as { tools: Array<{ name: string }> };
    const httpNames = result.tools.map((tool) => tool.name);
    expect(httpNames).toHaveLength(18);
    expect(new Set(httpNames).size).toBe(18);
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(32 * 1024);
    for (const name of REASONING_TOOL_NAMES) expect(httpNames).toContain(name);

    const catalogRes = await postMcp({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "taxharness://catalog" } });
    expect(catalogRes.status).toBe(200);
    const catalogText = (catalogRes.json.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? "{}";
    const catalog = JSON.parse(catalogText) as { httpTools: string[]; stdioOnlyTools: Array<{ name: string; stdioOnly: boolean }> };
    expect(catalog.httpTools).toHaveLength(18);
    expect([...catalog.httpTools].sort()).toEqual([...httpNames].sort());
    const stdioOnlyNames = new Set(catalog.stdioOnlyTools.map((tool) => tool.name));
    for (const name of REASONING_TOOL_NAMES) expect(stdioOnlyNames.has(name)).toBe(false);
    for (const name of httpNames) expect(stdioOnlyNames.has(name)).toBe(false);

    const headlessStdio = resolveStdioTools(true);
    const fullStdio = resolveStdioTools(false);
    expect(headlessStdio).toHaveLength(36);
    expect(new Set(headlessStdio.map((tool) => tool.name)).size).toBe(36);
    expect(fullStdio).toHaveLength(38);
    expect(new Set(fullStdio.map((tool) => tool.name)).size).toBe(38);
    const localSecondOpinion = headlessStdio.find((tool) => tool.name === "taxharness_second_opinion");
    expect(localSecondOpinion?.inputSchema.properties).toHaveProperty("packetPdfPath");
    expect(localSecondOpinion?.inputSchema.properties).toHaveProperty("workspace");
    const localEquity = headlessStdio.find((tool) => tool.name === "taxharness_reconcile_equity_comp");
    expect(localEquity?.inputSchema.properties).toHaveProperty("apply");
    expect(localEquity?.inputSchema.properties).toHaveProperty("expectedRevision");
  });

  it("matches stateless stdio output across generated inputs for all seven reasoning tools", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 3_000_000, max: 25_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 500_000, max: 3_000_000 }),
        async (wages, delta, withheld) => {
          const baseInput = makeReturnInput(wages, withheld);
          const afterInput = makeReturnInput(wages + delta, withheld);
          const calc = calculateReturn(baseInput);

          const explainArgs = { input: baseInput, line: "1a" };
          const httpExplain = await callHttpTool("taxharness_explain_line", explainArgs);
          const coreExplain = dispatchReasoningTool("taxharness_explain_line", explainArgs, undefined, false);
          expect(httpExplain.result.isError).toBeUndefined();
          expect(httpExplain.payload).toEqual(JSON.parse(coreExplain.content[0]?.text ?? "{}"));
          expect(httpExplain.text).not.toContain('"recordId"');
          expect((httpExplain.payload as { line: { amountCents: number } }).line.amountCents).toBe(calc.federal.wagesCents);

          const localExplain = await dispatchLocalReasoningTool("taxharness_explain_line", explainArgs);
          expect((JSON.parse(localExplain.content[0]?.text ?? "{}") as { line: { amountCents: number } }).line.amountCents).toBe(
            calc.federal.wagesCents,
          );

          const diffArgs = { before: { input: baseInput }, after: { input: afterInput } };
          const httpDiff = await callHttpTool("taxharness_diff_returns", diffArgs);
          const coreDiff = dispatchReasoningTool("taxharness_diff_returns", diffArgs, undefined, false);
          expect(httpDiff.result.isError).toBeUndefined();
          expect(httpDiff.payload).toEqual(JSON.parse(coreDiff.content[0]?.text ?? "{}"));

          const gapsArgs = { input: baseInput };
          const httpGaps = await callHttpTool("taxharness_check_gaps", gapsArgs);
          const coreGaps = dispatchReasoningTool("taxharness_check_gaps", gapsArgs, undefined, false);
          expect(httpGaps.result.isError).toBeUndefined();
          expect(httpGaps.payload).toEqual(JSON.parse(coreGaps.content[0]?.text ?? "{}"));

          const packetArgs = {
            input: baseInput,
            packet: {
              taxYear: 2025,
              lines: [
                {
                  form: "Form 1040",
                  line: "11",
                  amountCents: calc.federal.agiCents,
                  evidence: { page: 1, printedLabel: "11 Adjusted gross income", legibility: "clear" },
                },
              ],
            },
          };
          const httpSecond = await callHttpTool("taxharness_second_opinion", packetArgs);
          const coreSecond = dispatchReasoningTool("taxharness_second_opinion", packetArgs, undefined, false);
          expect(httpSecond.result.isError).toBeUndefined();
          expect(httpSecond.payload).toEqual(JSON.parse(coreSecond.content[0]?.text ?? "{}"));
        },
      ),
      { numRuns: 5 },
    );

    const investorInput = makeInvestorInput("Masked Broker LLC", "ACCT-12345678");
    for (const [name, args] of [
      ["taxharness_reconcile_equity_comp", { input: investorInput }],
      ["taxharness_fill_wallet_basis", { input: investorInput, method: "fifo" }],
      ["taxharness_inspect_wash_sales", { input: investorInput }],
    ] as const) {
      const httpCall = await callHttpTool(name, args);
      const coreCall = dispatchReasoningTool(name, args, undefined, false);
      expect(httpCall.result.isError, name).toBeUndefined();
      expect(httpCall.payload, name).toEqual(JSON.parse(coreCall.content[0]?.text ?? "{}"));
      if (name !== "taxharness_inspect_wash_sales") {
        expect((httpCall.payload as { applied: boolean }).applied, name).toBe(false);
      }
      if (name === "taxharness_fill_wallet_basis") {
        expect(httpCall.text).not.toContain("ACCT-12345678");
        expect(httpCall.text).not.toContain("Masked Broker LLC");
      }
    }
  });

  it("sanitizes caller PII and rejects undeclared top-level, nested diff, and oversized inputs without echoing secrets", async () => {
    const secretEmployer = "Acme Secret Payroll 123-45-6789";
    const secretBroker = "Private Vault Brokerage 987654321";
    const secretAccount = "998877665544";
    const sensitiveInput = {
      ...makeInvestorInput(secretBroker, secretAccount),
      w2s: [
        { id: "w2-1", owner: "primary" as const, employer: secretEmployer, box1WagesCents: 12_000_000, box2FedWithheldCents: 2_200_000 },
      ],
    };
    const cases: Array<[string, Record<string, unknown>]> = [
      ["taxharness_explain_line", { input: sensitiveInput, line: "1a" }],
      ["taxharness_diff_returns", { before: { input: sensitiveInput }, after: { input: sensitiveInput } }],
      ["taxharness_check_gaps", { input: sensitiveInput }],
      [
        "taxharness_second_opinion",
        { input: sensitiveInput, packet: { taxYear: 2025, lines: [{ form: "Form 1040", line: "1a", amountCents: 12_000_000 }] } },
      ],
      ["taxharness_reconcile_equity_comp", { input: sensitiveInput }],
      ["taxharness_fill_wallet_basis", { input: sensitiveInput }],
      ["taxharness_inspect_wash_sales", { input: sensitiveInput }],
    ];
    for (const [name, args] of cases) {
      const { text, result } = await callHttpTool(name, args);
      expect(result.isError, name).toBeUndefined();
      expect(text, name).not.toContain(secretEmployer);
      expect(text, name).not.toContain("123-45-6789");
      expect(text, name).not.toContain(secretBroker);
      expect(text, name).not.toContain(secretAccount);
    }

    for (const tool of REASONING_TOOLS) {
      for (const localKey of ["workspace", "inputPath", "packetPdfPath", "apply", "expectedRevision", "secret-key"]) {
        const { text, result } = await callHttpTool(tool.name, { [localKey]: "secret-value-999" });
        expect(result.isError, `${tool.name}:${localKey}`).toBe(true);
        expect(text, `${tool.name}:${localKey}`).toContain("Unexpected tool argument");
        expect(text, `${tool.name}:${localKey}`).not.toContain("secret-key");
        expect(text, `${tool.name}:${localKey}`).not.toContain("secret-value-999");
      }
      const longIntent = await callHttpTool(tool.name, { intent: "x".repeat(201) });
      expect(longIntent.result.isError, tool.name).toBe(true);
    }

    for (const side of ["before", "after"] as const) {
      for (const badKey of ["workspace", "inputPath", "revision", "secret-nested-key"]) {
        const valid = { input: makeReturnInput(8_000_000, 1_000_000) };
        const args = { before: valid, after: valid, [side]: { ...valid, [badKey]: "secret-nested-value" } };
        const { text, result } = await callHttpTool("taxharness_diff_returns", args);
        expect(result.isError, `${side}:${badKey}`).toBe(true);
        expect(text, `${side}:${badKey}`).toContain(`${side} accepts only input.`);
        expect(text, `${side}:${badKey}`).not.toContain("secret-nested-key");
        expect(text, `${side}:${badKey}`).not.toContain("secret-nested-value");
      }
    }

    const baseSide = makeReturnInput(9_000_000, 1_500_000);
    const tightLimits = { maxDepth: 10, maxNodes: 30, maxStringLength: 1000, maxArrayLength: 50 };
    const perSideAllowed = dispatchToolCall(
      "taxharness_diff_returns",
      { before: { input: baseSide }, after: { input: baseSide } },
      tightLimits,
    );
    expect(perSideAllowed.isError).toBeUndefined();
    const oversizedSide = dispatchToolCall(
      "taxharness_diff_returns",
      {
        before: { input: { ...baseSide, w2s: Array.from({ length: 10 }, (_, idx) => ({ ...baseSide.w2s[0], id: `w2-secret-${idx}` })) } },
        after: { input: baseSide },
      },
      tightLimits,
    );
    expect(oversizedSide.isError).toBe(true);
    expect(JSON.stringify(oversizedSide)).toContain("complexity limits");
    expect(JSON.stringify(oversizedSide)).not.toContain("w2-secret");
  });

  it("never echoes prior-year payer names from priorSummary in check_gaps responses", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 0, max: 999_999 }), { minLength: 1, maxLength: 6 }),
        fc.constantFrom("payers", "detectedPayers"),
        fc.constantFrom("compact", "full"),
        async (ids, key, detail) => {
          const payers = ids.map((id) => `Zyxwo${id} Private Holdings`);
          const args = { input: makeReturnInput(8_000_000, 1_000_000), priorSummary: { [key]: payers }, detail };
          const local = await dispatchLocalReasoningTool("taxharness_check_gaps", args);
          const http = await callHttpTool("taxharness_check_gaps", args);
          for (const text of [http.text, local.content[0]?.text ?? ""]) {
            expect(text).toContain("prior_year_missing_payers");
            for (const payer of payers) expect(text).not.toContain(payer.split(" ")[0]);
          }
        },
      ),
      { numRuns: 10 },
    );
  });

  it("advertises in HTTP tool descriptions no argument that the HTTP schema rejects", async () => {
    const list = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const { tools } = list.json.result as {
      tools: Array<{ name: string; description: string; inputSchema: { properties?: Record<string, unknown> } }>;
    };
    const stdioTools = resolveStdioTools(false);
    const localOnlyKeys = new Set(
      stdioTools.flatMap((local) => {
        const remote = tools.find((tool) => tool.name === local.name);
        if (!remote) return [];
        return Object.keys(local.inputSchema.properties ?? {}).filter((key) => !Object.hasOwn(remote.inputSchema.properties ?? {}, key));
      }),
    );
    expect([...localOnlyKeys]).toEqual(expect.arrayContaining(["apply", "expectedRevision", "workspace", "inputPath"]));
    for (const tool of tools) {
      for (const key of localOnlyKeys) {
        if (Object.hasOwn(tool.inputSchema.properties ?? {}, key)) continue;
        expect(tool.description, `${tool.name}:${key}`).not.toMatch(new RegExp(`\\b${key}\\b`, "i"));
      }
    }
    expect(stdioTools.find((tool) => tool.name === "taxharness_reconcile_equity_comp")?.description).toContain("apply:true");
  });

  it("completes the second_opinion_reconcile workflow end-to-end over POST /mcp with zero Unknown tool errors", async () => {
    const promptRes = await postMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "prompts/get",
      params: { name: "second_opinion_reconcile", arguments: { taxYear: 2025 } },
    });
    expect(promptRes.status).toBe(200);
    expect(promptRes.text).toContain("taxharness_second_opinion");
    expect(promptRes.text).toContain("taxharness_explain_line");

    const tpl = await callHttpTool("taxharness_template", { taxYear: 2025, filingStatus: "single", state: "NC", includeExamples: false });
    expect(tpl.result.isError).toBeUndefined();
    const input = {
      ...(tpl.payload as Record<string, unknown>),
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Workflow Employer",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_800_000,
          state: "NC",
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 425_000,
        },
      ],
    };

    const validated = await callHttpTool("taxharness_validate", { input });
    expect(validated.result.isError).toBeUndefined();
    expect((validated.payload as { ok: boolean }).ok).toBe(true);

    const calculated = await callHttpTool("taxharness_calculate", { input });
    expect(calculated.result.isError).toBeUndefined();
    const calcPayload = calculated.payload as {
      federal: { agiCents: number; taxableIncomeCents: number; totalTaxCents: number; refundOrOwedCents: number };
      states: Array<{ code: string; totalTaxCents: number; refundCents: number; amountOwedCents: number }>;
    };

    const filedTotalTaxCents = calcPayload.federal.totalTaxCents + 50_000;
    const secondOpinion = await callHttpTool("taxharness_second_opinion", {
      input,
      packet: {
        taxYear: 2025,
        lines: [
          {
            form: "Form 1040",
            line: "11",
            amountCents: calcPayload.federal.agiCents,
            evidence: { page: 1, printedLabel: "11 Adjusted gross income", legibility: "clear" },
          },
          {
            form: "Form 1040",
            line: "24",
            amountCents: filedTotalTaxCents,
            evidence: { page: 2, printedLabel: "24 Total tax", legibility: "clear" },
          },
        ],
      },
    });
    expect(secondOpinion.result.isError).toBeUndefined();
    expect(secondOpinion.text).not.toContain("Unknown tool.");

    const nc = calcPayload.states[0]!;
    const reconciled = await callHttpTool("taxharness_reconcile_external", {
      input,
      external: {
        federal: {
          agiCents: calcPayload.federal.agiCents,
          taxableIncomeCents: calcPayload.federal.taxableIncomeCents,
          totalTaxCents: calcPayload.federal.totalTaxCents,
          refundOrOwedCents: calcPayload.federal.refundOrOwedCents,
        },
        states: [{ code: nc.code, totalTaxCents: nc.totalTaxCents, refundOrOwedCents: nc.refundCents - nc.amountOwedCents }],
      },
    });
    expect(reconciled.result.isError).toBeUndefined();
    expect((reconciled.payload as { matched: boolean }).matched).toBe(true);

    const explained = await callHttpTool("taxharness_explain_line", { input, line: "24" });
    expect(explained.result.isError).toBeUndefined();
    expect(explained.text).not.toContain("Unknown tool.");
    expect((explained.payload as { line: { amountCents: number } }).line.amountCents).toBe(calcPayload.federal.totalTaxCents);
  });
});
