#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { hasOfficialAcroFormTemplates } from "../../src/export/index.js";
import { findLocalFormsDir } from "../../src/workspace/local-templates.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER_PATH = join(REPO_ROOT, "src/mcp/server.ts");
const MAX_TOOLS_LIST_BYTES = 2_200;
const MIN_SAVINGS_PCT = 60;
const META_TOOLS = ["taxharness_tool_search", "taxharness_tool_call", "taxharness_code_execute"] as const;

const EMPLOYER = "Quillfeather Robotics Holdings";
const PAYER = "Marrowgate Private Brokerage";
const ACCOUNT = "ZQ-99817263";
const SYNTHETIC_TIN = "987-65-4321";

const ORACLE_WAGES = 150_000_00;
const ORACLE_WITHHELD = 30_000_00;
const ORACLE_INTEREST = 1_200_00;
const ORACLE_ORD_DIV = 3_000_00;
const ORACLE_QUAL_DIV = 2_000_00;
const ORACLE_ST_GAIN = 1_000_00;
const ORACLE_LT_GAIN = 5_000_00;
const STD_DED_2025_SINGLE = 15_750_00;
const FLOOR_24_2025_SINGLE = 103_350_00;
const BASE_TAX_24_2025_SINGLE = 17_651_00;

function computeIndependentOracle() {
  const agiCents = ORACLE_WAGES + ORACLE_INTEREST + ORACLE_ORD_DIV + ORACLE_ST_GAIN + ORACLE_LT_GAIN;
  const taxableIncomeCents = agiCents - STD_DED_2025_SINGLE;
  const preferentialCents = ORACLE_QUAL_DIV + ORACLE_LT_GAIN;
  const ordinaryCents = taxableIncomeCents - preferentialCents;
  const totalTaxCents = BASE_TAX_24_2025_SINGLE + ((ordinaryCents - FLOOR_24_2025_SINGLE) * 24) / 100 + (preferentialCents * 15) / 100;
  return {
    agiCents,
    taxableIncomeCents,
    totalTaxCents,
    totalPaymentsCents: ORACLE_WITHHELD,
    refundOrOwedCents: ORACLE_WITHHELD - totalTaxCents,
  };
}

const FROZEN_INTENTS = [
  { id: "ingest_w2_1099", query: "ingest W-2 and 1099 files", expected: "taxharness_ingest_files" },
  { id: "submit_w2", query: "submit extracted W-2 data", expected: "taxharness_submit_extraction" },
  { id: "check_gaps", query: "check missing tax breaks and gaps", expected: "taxharness_check_gaps" },
  { id: "explain_line", query: "explain a line on form 1040", expected: "taxharness_explain_line" },
  { id: "what_if", query: "compare what-if scenarios", expected: "taxharness_diff_returns" },
  { id: "filing_packet", query: "export filing packet pdf", expected: "taxharness_filing_packet" },
  { id: "calculate", query: "calculate federal and state refund", expected: "taxharness_calculate" },
  { id: "validate", query: "validate return input", expected: "taxharness_validate" },
  { id: "workspace_open", query: "open workspace", expected: "taxharness_workspace_open" },
  { id: "filing_plan", query: "filing plan instructions", expected: "taxharness_filing_plan" },
  { id: "crypto_basis", query: "crypto 1099-DA wallet cost basis", expected: "taxharness_fill_wallet_basis" },
  { id: "wash_sales", query: "wash sale 8949 capital loss", expected: "taxharness_inspect_wash_sales" },
  { id: "amend_1040x", query: "amend 1040-X return", expected: "taxharness_amend_return" },
  { id: "txf_export", query: "export TXF for TurboTax", expected: "taxharness_txf" },
  { id: "equity_comp", query: "reconcile RSU equity comp W-2 1099-B", expected: "taxharness_reconcile_equity_comp" },
] as const;

const CONSOLIDATED_CSV = [
  "1099-INT,Account Number,Payer Name,Interest Income,Recipient TIN",
  `1099-INT,${ACCOUNT},${PAYER},1200.00,${SYNTHETIC_TIN}`,
  "1099-DIV,Account Number,Payer Name,Total Ordinary Dividends,Qualified Dividends",
  `1099-DIV,${ACCOUNT},${PAYER},3000.00,2000.00`,
  "1099-B,Account,Security Description,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
  `1099-B,${ACCOUNT},Alpha Fund,AAAA,2025-01-06,2025-06-02,4000.00,3000.00,Short Term,Yes`,
  `1099-B,${ACCOUNT},Beta Fund,BBBB,2022-03-01,2025-07-01,12000.00,7000.00,Long Term,Yes`,
].join("\n");

const rpcSchema = z.object({ jsonrpc: z.literal("2.0"), id: z.number().int(), result: z.record(z.string(), z.unknown()) });
const toolResultSchema = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })).min(1) });
const toolsListSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });
const searchSchema = z.object({ total: z.number().int(), matches: z.array(z.object({ name: z.string() })) });
const revisionSchema = z.object({ revision: z.number().int() });
const packetSchema = z.object({ files: z.array(z.object({ kind: z.string(), path: z.string(), bytes: z.number().int() })) });
const summarySchema = z.object({
  agiCents: z.number().int(),
  taxableIncomeCents: z.number().int(),
  totalTaxCents: z.number().int(),
  totalPaymentsCents: z.number().int(),
  refundOrOwedCents: z.number().int(),
  validationOk: z.boolean(),
  validationIssues: z.number().int(),
  invariants: z.array(z.string()),
  warnings: z.array(z.string()),
  filingReadiness: z.string().nullable(),
  blockingReasons: z.array(z.string()),
  optionCount: z.number().int(),
});
const codeExecuteSchema = z.object({
  result: summarySchema,
  logs: z.array(z.string()),
  calls: z.array(z.object({ name: z.string(), ok: z.boolean() })),
});

const byteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const round1 = (value: number) => Math.round(value * 10) / 10;

const CHAIN_SCRIPT = [
  'const calc = await taxharness.call("taxharness_calculate", { workspace: "eval-2025" });',
  'const val = await taxharness.call("taxharness_validate", { workspace: "eval-2025" });',
  'const plan = await taxharness.call("taxharness_filing_plan", { workspace: "eval-2025" });',
  "return {",
  "  agiCents: calc.federal.agiCents,",
  "  taxableIncomeCents: calc.federal.taxableIncomeCents,",
  "  totalTaxCents: calc.federal.totalTaxCents,",
  "  totalPaymentsCents: calc.federal.totalPaymentsCents,",
  "  refundOrOwedCents: calc.federal.refundOrOwedCents,",
  "  validationOk: val.ok,",
  "  validationIssues: (val.issues ?? []).length,",
  "  invariants: (calc.invariants ?? []).map((item) => item.code),",
  "  warnings: (calc.warnings ?? []).map((item) => item.code),",
  "  filingReadiness: plan.readinessStatus ?? calc.filingReadiness ?? null,",
  "  blockingReasons: (plan.blockingReasons ?? []).map((item) => item.code),",
  "  optionCount: Array.isArray(plan.options) ? plan.options.length : 0,",
  "};",
].join("\n");

async function runBench(workDir: string) {
  const csvPath = join(workDir, "consolidated-1099.csv");
  const w2Path = join(workDir, "w2.pdf");
  const outDir = join(workDir, "packet");
  writeFileSync(csvPath, CONSOLIDATED_CSV);
  const child = spawn(process.execPath || "bun", [SERVER_PATH], {
    cwd: REPO_ROOT,
    env: { PATH: process.env.PATH, HOME: workDir, TMPDIR: workDir, TAXHARNESS_WORKSPACE_DIR: join(workDir, "workspaces") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  await new Promise<void>((done, fail) => child.once("error", fail).once("spawn", done));
  const lines = createInterface({ input: child.stdout });
  const reader = lines[Symbol.asyncIterator]();
  const closed = new Promise<void>((done) => child.once("close", () => done()));
  child.stderr.resume();
  let nextId = 0;

  async function rpc(method: string, params: Record<string, unknown>) {
    const id = ++nextId;
    const started = performance.now();
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const frame = await reader.next();
    if (frame.done) throw new Error(`MCP server closed during ${method}`);
    const parsed = rpcSchema.parse(JSON.parse(frame.value));
    if (parsed.id !== id) throw new Error(`Out-of-order response id ${parsed.id} != ${id}`);
    return { result: parsed.result, latencyMs: round1(performance.now() - started), bytes: byteLength(parsed.result) };
  }

  async function callMeta(name: string, args: Record<string, unknown>) {
    const res = await rpc("tools/call", { name, arguments: args });
    const toolRes = toolResultSchema.parse(res.result);
    return {
      isError: toolRes.isError === true,
      payload: z.unknown().parse(JSON.parse(toolRes.content[0]?.text ?? "null")),
      latencyMs: res.latencyMs,
      bytes: res.bytes,
    };
  }

  try {
    await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "clean-agent-bench", version: "1" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

    const listRes = await rpc("tools/list", {});
    const toolNames = toolsListSchema.parse(listRes.result).tools.map((tool) => tool.name);
    const toolsListBudget = {
      toolCount: toolNames.length,
      tools: toolNames,
      bytes: listRes.bytes,
      maxBytes: MAX_TOOLS_LIST_BYTES,
      latencyMs: listRes.latencyMs,
      ok:
        toolNames.length === META_TOOLS.length &&
        META_TOOLS.every((name, idx) => toolNames[idx] === name) &&
        listRes.bytes <= MAX_TOOLS_LIST_BYTES,
    };

    const intentResults = [];
    for (const intent of FROZEN_INTENTS) {
      const res = await callMeta("taxharness_tool_search", { query: intent.query });
      const parsed = searchSchema.parse(res.payload);
      const rank = parsed.matches.findIndex((match) => match.name === intent.expected) + 1;
      intentResults.push({
        id: intent.id,
        query: intent.query,
        expected: intent.expected,
        rank: rank === 0 ? null : rank,
        top1: rank === 1,
        top3: rank > 0 && rank <= 3,
        topMatch: parsed.matches[0]?.name ?? null,
        totalMatches: parsed.total,
        bytes: res.bytes,
        latencyMs: res.latencyMs,
      });
    }
    const top1Hits = intentResults.filter((item) => item.top1).length;
    const top3Hits = intentResults.filter((item) => item.top3).length;
    const discovery = {
      intents: FROZEN_INTENTS.length,
      top1Hits,
      top3Hits,
      top1Recall: round1((top1Hits / FROZEN_INTENTS.length) * 100),
      top3Recall: round1((top3Hits / FROZEN_INTENTS.length) * 100),
      totalBytes: intentResults.reduce((acc, item) => acc + item.bytes, 0),
      results: intentResults,
    };

    let errors = 0;
    const steps: { step: string; bytes: number; latencyMs: number; ok: boolean }[] = [];
    const record = (step: string, res: { isError: boolean; bytes: number; latencyMs: number }) => {
      if (res.isError) errors++;
      steps.push({ step, bytes: res.bytes, latencyMs: res.latencyMs, ok: !res.isError });
    };

    const callTool = (name: string, args: Record<string, unknown>) => callMeta("taxharness_tool_call", { name, arguments: args });
    const opened = await callTool("taxharness_workspace_open", {
      workspace: "eval-2025",
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
      },
    });
    record("workspace_open", opened);

    const ingested = await callTool("taxharness_ingest_files", {
      workspace: "eval-2025",
      expectedRevision: revisionSchema.parse(opened.payload).revision,
      paths: [csvPath],
      includeInput: false,
    });
    record("ingest_files", ingested);

    const w2 = {
      payerOrEmployerName: EMPLOYER,
      box1Wages: "150,000.00",
      box2FedWithheld: "30,000.00",
      box3SsWages: "150,000.00",
      box4SsWithheld: "9,300.00",
      box5MedicareWages: "150,000.00",
      box6MedicareWithheld: "2,175.00",
    };
    const submitted = await callTool("taxharness_submit_extraction", {
      workspace: "eval-2025",
      expectedRevision: revisionSchema.parse(ingested.payload).revision,
      documents: [{ sourcePath: w2Path, w2s: [w2] }],
    });
    record("submit_extraction", submitted);

    const chained = await callMeta("taxharness_code_execute", { code: CHAIN_SCRIPT });
    record("code_execute_chain", chained);
    const chainedParsed = codeExecuteSchema.parse(chained.payload);

    let packetSummary: { skipped: boolean; fileCount: number; reason?: string } = {
      skipped: true,
      fileCount: 0,
      reason: "templates_missing",
    };
    if (hasOfficialAcroFormTemplates(2025) && findLocalFormsDir(REPO_ROOT, 2025) !== null) {
      const packet = await callTool("taxharness_filing_packet", { workspace: "eval-2025", outputDir: outDir });
      record("filing_packet", packet);
      packetSummary = { skipped: false, fileCount: packetSchema.parse(packet.payload).files.length };
    }

    const rawCalc = await callTool("taxharness_calculate", { workspace: "eval-2025" });
    const rawVal = await callTool("taxharness_validate", { workspace: "eval-2025" });
    const rawPlan = await callTool("taxharness_filing_plan", { workspace: "eval-2025" });
    const rawDumpBytes = rawCalc.bytes + rawVal.bytes + rawPlan.bytes;
    const codeModeSummaryBytes = chained.bytes;
    const byteSavingsPct = round1(((rawDumpBytes - codeModeSummaryBytes) / rawDumpBytes) * 100);

    const expected = computeIndependentOracle();
    const s = chainedParsed.result;
    const exactOracleMatch =
      s.agiCents === expected.agiCents &&
      s.taxableIncomeCents === expected.taxableIncomeCents &&
      s.totalTaxCents === expected.totalTaxCents &&
      s.totalPaymentsCents === expected.totalPaymentsCents &&
      s.refundOrOwedCents === expected.refundOrOwedCents &&
      s.validationOk &&
      s.validationIssues === 0 &&
      s.invariants.length === 0 &&
      s.blockingReasons.length === 0 &&
      s.filingReadiness === "ready";

    const report = {
      toolsListBudget,
      discovery,
      workflow: {
        callCount: steps.length,
        errors,
        totalResponseBytes: steps.reduce((acc, item) => acc + item.bytes, 0),
        totalLatencyMs: round1(steps.reduce((acc, item) => acc + item.latencyMs, 0)),
        rawDumpBytes,
        codeModeSummaryBytes,
        byteSavingsPct,
        exactOracleMatch,
        oracle: expected,
        summary: s,
        chainedToolCalls: chainedParsed.calls.map((entry) => entry.name),
        packet: packetSummary,
        steps,
      },
      gates: {
        toolsListOk: toolsListBudget.ok,
        top3RecallOk: top3Hits === FROZEN_INTENTS.length,
        zeroErrors: errors === 0,
        exactOracleMatch,
        byteSavingsOk: byteSavingsPct >= MIN_SAVINGS_PCT,
      },
    };
    const passed = Object.values(report.gates).every(Boolean);
    if (process.argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ passed, ...report }, null, 2)}\n`);
    } else {
      const summary = [
        `tools/list: ${toolsListBudget.bytes} B (budget <= ${MAX_TOOLS_LIST_BYTES} B), ${toolsListBudget.toolCount} meta-tools`,
        `discovery: top1 ${top1Hits}/${FROZEN_INTENTS.length} (${discovery.top1Recall}%), top3 ${top3Hits}/${FROZEN_INTENTS.length} (${discovery.top3Recall}%)`,
        ...intentResults
          .filter((r) => !r.top1)
          .map((r) => `  miss top1 [${r.id}] "${r.query}" -> rank ${r.rank ?? "none"} (top: ${r.topMatch})`),
        `workflow: ${steps.length} calls, ${errors} errors, ${report.workflow.totalResponseBytes} B total, ${report.workflow.totalLatencyMs} ms`,
        `sandbox chaining: ${codeModeSummaryBytes} B vs ${rawDumpBytes} B raw (${byteSavingsPct}% saved, budget >= ${MIN_SAVINGS_PCT}%)`,
        `oracle: tax=${s.totalTaxCents}c refund=${s.refundOrOwedCents}c exact=${exactOracleMatch} packet=${packetSummary.skipped ? "skipped" : `${packetSummary.fileCount} files`}`,
        `result: ${passed ? "PASS" : "FAIL"}`,
      ];
      process.stdout.write(`${summary.join("\n")}\n`);
    }
    if (!passed) process.exitCode = 1;
  } finally {
    child.stdin.end();
    lines.close();
    await closed;
  }
}

const workDir = mkdtempSync(join(tmpdir(), "taxharness-clean-agent-bench-"));
try {
  await runBench(realpathSync(workDir));
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
