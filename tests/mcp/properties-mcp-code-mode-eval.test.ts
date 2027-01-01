import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const MAX_COMPACT_TOOLS_LIST_BYTES = 2_200;
const EXPECTED_META_TOOLS = ["taxharness_tool_search", "taxharness_tool_call", "taxharness_code_execute"] as const;
const STD_DED_2025_SINGLE = 1_575_000;
const BRACKET_22_FLOOR_2025_SINGLE = 4_847_500;
const BRACKET_22_BASE_TAX_2025_SINGLE = 557_850;
const BRACKET_24_FLOOR_2025_SINGLE = 10_335_000;
const BRACKET_24_BASE_TAX_2025_SINGLE = 1_765_100;

const FROZEN_INTENTS = [
  { query: "ingest W-2 and 1099 files", expected: "taxharness_ingest_files" },
  { query: "submit extracted W-2 data", expected: "taxharness_submit_extraction" },
  { query: "check missing tax breaks and gaps", expected: "taxharness_check_gaps" },
  { query: "explain a line on form 1040", expected: "taxharness_explain_line" },
  { query: "compare what-if scenarios", expected: "taxharness_diff_returns" },
  { query: "export filing packet pdf", expected: "taxharness_filing_packet" },
  { query: "calculate federal and state refund", expected: "taxharness_calculate" },
  { query: "validate return input", expected: "taxharness_validate" },
  { query: "open workspace", expected: "taxharness_workspace_open" },
  { query: "filing plan instructions", expected: "taxharness_filing_plan" },
] as const;

const MUTATING_TOOLS = [
  "taxharness_workspace_open",
  "taxharness_workspace_patch",
  "taxharness_ingest_files",
  "taxharness_submit_extraction",
  "taxharness_filing_packet",
] as const;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

const rpcSchema = z.object({ jsonrpc: z.literal("2.0"), id: z.number().int(), result: z.record(z.string(), z.unknown()) });
const toolResultSchema = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })).min(1) });
const toolsListSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });
const searchSchema = z.object({ matches: z.array(z.object({ name: z.string(), inputSchema: z.unknown().optional() })) });
const summarySchema = z.object({
  agiCents: z.number().int(),
  taxableIncomeCents: z.number().int(),
  totalTaxCents: z.number().int(),
  totalPaymentsCents: z.number().int(),
  refundOrOwedCents: z.number().int(),
  validationOk: z.boolean(),
  blockingReasons: z.array(z.string()),
  filingReadiness: z.string(),
});
const execResultSchema = z.object({
  result: summarySchema,
  logs: z.array(z.string()),
  calls: z.array(z.object({ name: z.string(), ok: z.boolean() })),
});
const rawCalcSchema = z.object({ filingReadiness: z.string(), federal: z.record(z.string(), z.unknown()) });
const rawPlanSchema = z.object({ blockingReasons: z.array(z.object({ code: z.string() })) });

function single2025TaxOracle(wagesDollars: number, interestDollars: number, withheldDollars: number) {
  const agiCents = (wagesDollars + interestDollars) * 100;
  const taxableIncomeCents = agiCents - STD_DED_2025_SINGLE;
  const effectiveTaxable = taxableIncomeCents < 10_000_000 ? Math.floor(taxableIncomeCents / 5_000) * 5_000 + 2_500 : taxableIncomeCents;
  const rawTaxCents =
    effectiveTaxable <= BRACKET_24_FLOOR_2025_SINGLE
      ? BRACKET_22_BASE_TAX_2025_SINGLE + ((effectiveTaxable - BRACKET_22_FLOOR_2025_SINGLE) * 22) / 100
      : BRACKET_24_BASE_TAX_2025_SINGLE + ((effectiveTaxable - BRACKET_24_FLOOR_2025_SINGLE) * 24) / 100;
  const totalTaxCents = Math.floor((rawTaxCents + 50) / 100) * 100;
  const totalPaymentsCents = withheldDollars * 100;
  return { agiCents, taxableIncomeCents, totalTaxCents, totalPaymentsCents, refundOrOwedCents: totalPaymentsCents - totalTaxCents };
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

async function startCompactServer(headless: boolean) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-codemode-eval-")));
  tempDirs.push(dir);
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    HOME: dir,
    TMPDIR: dir,
    TAXHARNESS_WORKSPACE_DIR: join(dir, "workspaces"),
    ...(headless ? { TAXHARNESS_MCP_HEADLESS: "1" } : {}),
  };
  const child = spawn("bun", [MCP_LOCAL_SERVER], { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout });
  const reader = lines[Symbol.asyncIterator]();
  const closed = new Promise<void>((done) => child.once("close", () => done()));
  child.stderr.resume();
  let lastId = 0;

  async function rpc(method: string, params: Record<string, unknown>) {
    const id = ++lastId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const next = await reader.next();
    if (next.done) throw new Error(`Server closed during ${method}`);
    const parsed = rpcSchema.parse(JSON.parse(next.value));
    if (parsed.id !== id) throw new Error(`Unexpected response id ${parsed.id}`);
    return parsed.result;
  }

  async function callTool(name: string, args: Record<string, unknown>) {
    const result = await rpc("tools/call", { name, arguments: args });
    const parsed = toolResultSchema.parse(result);
    return {
      isError: parsed.isError === true,
      payload: z.unknown().parse(JSON.parse(parsed.content[0]?.text ?? "null")),
      bytes: jsonBytes(result),
    };
  }

  await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "codemode-eval", version: "1" } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const listResult = await rpc("tools/list", {});

  const stop = async () => {
    child.stdin.end();
    lines.close();
    await closed.catch(() => undefined);
  };

  return { dir, listResult, callTool, stop };
}

it.each([true, false])(
  "cleans the benchmark directory with Bun off PATH and executable available=%s",
  (available) => {
    const root = mkdtempSync(join(tmpdir(), "bench-test-"));
    try {
      const script = "./scripts/eval/mcp-clean-agent-bench.ts";
      const setup = available ? "" : 'Object.defineProperty(process, "execPath", { value: process.env.TMPDIR + "/missing-bun" });';
      const code = `process.env.PATH = process.env.TMPDIR; ${setup} await import("${script}")`;
      const result = spawnSync("bun", ["-e", code], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 20000 });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(available ? 0 : 1);
      if (!available) expect(result.stderr).toContain("missing-bun");
      expect(readdirSync(root).filter((name) => name.startsWith("taxharness-clean-agent-bench-"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);

describe("MCP Code Mode clean-agent eval invariants", () => {
  it("lists exactly the three compact meta-tools within 2,200 bytes in default and headless modes", async () => {
    for (const headless of [false, true]) {
      const server = await startCompactServer(headless);
      try {
        const listed = toolsListSchema.parse(server.listResult).tools.map((tool) => tool.name);
        expect(listed).toEqual([...EXPECTED_META_TOOLS]);
        expect(jsonBytes(server.listResult)).toBeLessThanOrEqual(MAX_COMPACT_TOOLS_LIST_BYTES);
      } finally {
        await server.stop();
      }
    }
  }, 30_000);

  it("cuts returned context bytes by >= 60% via sandbox chaining while preserving exact federal cents and blockers", async () => {
    const server = await startCompactServer(true);
    try {
      let counter = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 80_000, max: 180_000 }),
          fc.integer({ min: 0, max: 5_000 }),
          fc.integer({ min: 5_000, max: 45_000 }),
          fc.boolean(),
          async (wagesDollars, interestDollars, withheldDollars, confirmNoDependents) => {
            const ws = `eval-${++counter}`;
            const input: Record<string, unknown> = {
              taxYear: 2025,
              filingStatus: "single",
              state: "TX",
              roundingMode: "wholeDollar",
              w2s: [
                {
                  id: "w1",
                  owner: "primary",
                  employer: "Test Corp",
                  box1WagesCents: wagesDollars * 100,
                  box2FedWithheldCents: withheldDollars * 100,
                },
              ],
              form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Test Bank", box1InterestCents: interestDollars * 100 }] : [],
              ...(confirmNoDependents ? { federalDependentCredits: { dependents: [] } } : {}),
            };
            const opened = await server.callTool("taxharness_tool_call", {
              name: "taxharness_workspace_open",
              arguments: { workspace: ws, input },
            });
            expect(opened.isError).toBe(false);

            const code = [
              `const calc = await taxharness.call("taxharness_calculate", { workspace: "${ws}" });`,
              `const val = await taxharness.call("taxharness_validate", { workspace: "${ws}" });`,
              `const plan = await taxharness.call("taxharness_filing_plan", { workspace: "${ws}" });`,
              "return {",
              "  agiCents: calc.federal.agiCents,",
              "  taxableIncomeCents: calc.federal.taxableIncomeCents,",
              "  totalTaxCents: calc.federal.totalTaxCents,",
              "  totalPaymentsCents: calc.federal.totalPaymentsCents,",
              "  refundOrOwedCents: calc.federal.refundOrOwedCents,",
              "  validationOk: val.ok,",
              "  blockingReasons: (plan.blockingReasons ?? []).map((item) => item.code),",
              "  filingReadiness: plan.readinessStatus,",
              "};",
            ].join("\n");
            const chained = await server.callTool("taxharness_code_execute", { code });
            expect(chained.isError).toBe(false);
            const execData = execResultSchema.parse(chained.payload);
            expect(execData.calls).toEqual([
              { name: "taxharness_calculate", ok: true },
              { name: "taxharness_validate", ok: true },
              { name: "taxharness_filing_plan", ok: true },
            ]);

            const rawCalc = await server.callTool("taxharness_tool_call", { name: "taxharness_calculate", arguments: { workspace: ws } });
            const rawVal = await server.callTool("taxharness_tool_call", { name: "taxharness_validate", arguments: { workspace: ws } });
            const rawPlan = await server.callTool("taxharness_tool_call", { name: "taxharness_filing_plan", arguments: { workspace: ws } });
            expect(rawCalc.isError).toBe(false);
            expect(rawVal.isError).toBe(false);
            expect(rawPlan.isError).toBe(false);

            const rawBytes = rawCalc.bytes + rawVal.bytes + rawPlan.bytes;
            expect(chained.bytes).toBeLessThanOrEqual(Math.floor(rawBytes * 0.4));

            const oracle = single2025TaxOracle(wagesDollars, interestDollars, withheldDollars);
            expect(execData.result.agiCents).toBe(oracle.agiCents);
            expect(execData.result.taxableIncomeCents).toBe(oracle.taxableIncomeCents);
            expect(execData.result.totalTaxCents).toBe(oracle.totalTaxCents);
            expect(execData.result.totalPaymentsCents).toBe(oracle.totalPaymentsCents);
            expect(execData.result.refundOrOwedCents).toBe(oracle.refundOrOwedCents);

            const parsedRawCalc = rawCalcSchema.parse(rawCalc.payload);
            const parsedRawPlan = rawPlanSchema.parse(rawPlan.payload);
            expect(execData.result.agiCents).toBe(parsedRawCalc.federal.agiCents);
            expect(execData.result.totalTaxCents).toBe(parsedRawCalc.federal.totalTaxCents);
            expect(execData.result.refundOrOwedCents).toBe(parsedRawCalc.federal.refundOrOwedCents);
            expect(execData.result.filingReadiness).toBe(parsedRawCalc.filingReadiness);
            expect(execData.result.blockingReasons).toEqual(parsedRawPlan.blockingReasons.map((item) => item.code));
            if (confirmNoDependents) {
              expect(execData.result.blockingReasons).not.toContain("DEPENDENT_CREDIT_DEPENDENT_ROSTER");
              if (oracle.refundOrOwedCents >= 0) {
                expect(execData.result.blockingReasons).toEqual([]);
                expect(execData.result.filingReadiness).toBe("ready");
              }
            } else {
              expect(execData.result.blockingReasons).toContain("DEPENDENT_CREDIT_DEPENDENT_ROSTER");
              expect(execData.result.filingReadiness).toBe("draft");
            }
          },
        ),
        { numRuns: 6 },
      );
    } finally {
      await server.stop();
    }
  }, 60_000);

  it("rejects mutating tools and file-writing arguments inside taxharness_code_execute", async () => {
    const server = await startCompactServer(true);
    try {
      await fc.assert(
        fc.asyncProperty(fc.constantFrom(...MUTATING_TOOLS), async (toolName) => {
          const res = await server.callTool("taxharness_code_execute", { code: `return await taxharness.call("${toolName}", {});` });
          expect(res.isError).toBe(true);
          expect(JSON.stringify(res.payload)).toContain("taxharness_tool_call");
        }),
        { numRuns: MUTATING_TOOLS.length },
      );

      for (const writeArg of ['{ outputPath: "/tmp/out.txf" }', '{ outputDir: "/tmp/out" }']) {
        const res = await server.callTool("taxharness_code_execute", {
          code: `return await taxharness.call("taxharness_calculate", ${writeArg});`,
        });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res.payload)).toContain("taxharness_tool_call");
      }

      const opened = await server.callTool("taxharness_tool_call", {
        name: "taxharness_workspace_open",
        arguments: {
          workspace: "demo",
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "TX",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w1", owner: "primary", employer: "Test Corp", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
          },
        },
      });
      expect(opened.isError).toBe(false);

      for (const [toolName, args] of [
        ["taxharness_check_gaps", { workspace: "demo" }],
        ["taxharness_interview", { workspace: "demo" }],
        ["taxharness_reconcile_equity_comp", { workspace: "demo" }],
        ["taxharness_fill_wallet_basis", { workspace: "demo" }],
        ["taxharness_txf", { workspace: "demo" }],
      ] as const) {
        const res = await server.callTool("taxharness_code_execute", {
          code: `const out = await taxharness.call(${JSON.stringify(toolName)}, ${JSON.stringify(args)}); return typeof out === "object" && out !== null;`,
        });
        expect(res.isError, toolName).toBe(false);
      }

      for (const [toolName, args] of [
        ["taxharness_check_gaps", { workspace: "demo", priorSummary: { taxYear: 2024 } }],
        ["taxharness_check_gaps", { workspace: "demo", prior1040Text: "Form 1040" }],
        ["taxharness_check_gaps", { workspace: "demo", inventory: [] }],
        ["taxharness_interview", { workspace: "demo", answers: {} }],
        ["taxharness_interview", { workspace: "demo", inventory: [] }],
        ["taxharness_interview", { workspace: "demo", expected: [] }],
        ["taxharness_interview", { workspace: "demo", prior: {} }],
        ["taxharness_interview", { workspace: "demo", prior1040Text: "Form 1040" }],
        ["taxharness_reconcile_equity_comp", { workspace: "demo", apply: true, expectedRevision: 1 }],
        ["taxharness_reconcile_equity_comp", { workspace: "demo", expectedRevision: 1 }],
        ["taxharness_fill_wallet_basis", { workspace: "demo", apply: true, expectedRevision: 1 }],
        ["taxharness_fill_wallet_basis", { workspace: "demo", expectedRevision: 1 }],
        ["taxharness_txf", { workspace: "demo", outputPath: "/tmp/out.txf" }],
      ] as const) {
        const res = await server.callTool("taxharness_code_execute", {
          code: `return await taxharness.call(${JSON.stringify(toolName)}, ${JSON.stringify(args)});`,
        });
        expect(res.isError, `${toolName}:${JSON.stringify(args)}`).toBe(true);
        expect(JSON.stringify(res.payload)).toContain("taxharness_tool_call");
      }
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("handles taxharness proxy thenables without hanging and supports search options objects and recovery errors over stdio", async () => {
    const server = await startCompactServer(true);
    try {
      const started = Date.now();
      const returnedProxy = await server.callTool("taxharness_code_execute", { code: "return taxharness;" });
      const awaitedProxy = await server.callTool("taxharness_code_execute", {
        code: "const x = await taxharness; return [typeof x.then, typeof x.catch, typeof x.finally];",
      });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(returnedProxy.isError).toBe(false);
      expect(awaitedProxy.isError).toBe(false);
      expect(z.object({ result: z.array(z.string()) }).parse(awaitedProxy.payload).result).toEqual(["undefined", "undefined", "undefined"]);

      const objSearch = await server.callTool("taxharness_code_execute", {
        code: [
          'const byNames = await taxharness.search({ names: ["taxharness_calculate", "taxharness_validate"] });',
          'const byCategory = await taxharness.search({ category: "workspace", includeSchema: true });',
          'const byQuery = await taxharness.search({ query: "1099-INT" });',
          'const byPositional = await taxharness.search("1099", "investor");',
          "return {",
          "  byNames: byNames.matches.map((m) => ({ name: m.name, lean: m.argKeys !== undefined && m.inputSchema === undefined })),",
          "  byCategoryAllHaveSchemas: byCategory.matches.length > 3 && byCategory.matches.every((m) => m.inputSchema !== undefined),",
          "  byQuery: byQuery.matches.map((m) => m.name),",
          "  byPositional: byPositional.matches.map((m) => m.name),",
          "};",
        ].join("\n"),
      });
      expect(objSearch.isError).toBe(false);
      const searchResult = z
        .object({
          result: z.object({
            byNames: z.array(z.object({ name: z.string(), lean: z.boolean() })),
            byCategoryAllHaveSchemas: z.boolean(),
            byQuery: z.array(z.string()),
            byPositional: z.array(z.string()),
          }),
        })
        .parse(objSearch.payload).result;
      expect(searchResult.byNames).toEqual([
        { name: "taxharness_calculate", lean: true },
        { name: "taxharness_validate", lean: true },
      ]);
      expect(searchResult.byCategoryAllHaveSchemas).toBe(true);
      expect(searchResult.byQuery).toEqual(["taxharness_ingest_files", "taxharness_submit_extraction"]);
      expect(searchResult.byPositional).toContain("taxharness_fill_wallet_basis");

      const badObjSearch = await server.callTool("taxharness_code_execute", {
        code: 'return await taxharness.search({ query: "w-2" }, "ingest");',
      });
      expect(badObjSearch.isError).toBe(true);

      const unknownKeySearch = await server.callTool("taxharness_code_execute", {
        code: 'return await taxharness.search({ query: "w-2", limit: 5 });',
      });
      expect(unknownKeySearch.isError).toBe(true);

      const nullArgsCall = await server.callTool("taxharness_tool_call", { name: "taxharness_calculate", arguments: null });
      expect(nullArgsCall.isError).toBe(true);
      expect(JSON.stringify(nullArgsCall.payload)).toContain("arguments must be an object.");

      const shortNameCall = await server.callTool("taxharness_tool_call", { name: "workspace_patch", arguments: {} });
      expect(shortNameCall.isError).toBe(true);
      expect(JSON.stringify(shortNameCall.payload)).toContain("taxharness_workspace_patch");

      const shortNameSandboxCall = await server.callTool("taxharness_code_execute", {
        code: 'return await taxharness.call("calculate", {});',
      });
      expect(shortNameSandboxCall.isError).toBe(true);
      expect(JSON.stringify(shortNameSandboxCall.payload)).toContain("taxharness_calculate");
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("discovers every clean-agent taxpayer intent within top 3 matches over stdio", async () => {
    const server = await startCompactServer(true);
    try {
      for (const intent of FROZEN_INTENTS) {
        const res = await server.callTool("taxharness_tool_search", { query: intent.query });
        expect(res.isError).toBe(false);
        const top3 = searchSchema
          .parse(res.payload)
          .matches.slice(0, 3)
          .map((match) => match.name);
        expect(top3).toContain(intent.expected);
      }
    } finally {
      await server.stop();
    }
  }, 30_000);
});
