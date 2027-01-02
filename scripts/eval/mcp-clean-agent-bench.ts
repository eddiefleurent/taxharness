#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { hasOfficialAcroFormTemplates } from "../../src/export/index.js";
import { findLocalFormsDir } from "../../src/workspace/local-templates.js";
import {
  BENCH_W2,
  BENCH_WORKSPACE_INPUT,
  CHAIN_SCRIPT,
  CONSOLIDATED_CSV,
  FROZEN_INTENTS,
  MAX_TOOLS_LIST_BYTES,
  META_TOOLS,
  MIN_SAVINGS_PCT,
  MIN_TOP1_RECALL_PCT,
  RAW_BENCH_CALLS,
  verifyBenchOracles,
} from "./mcp-clean-agent-bench-cases.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER_PATH = join(REPO_ROOT, "src/mcp/server.ts");

const rpcSchema = z.object({ jsonrpc: z.literal("2.0"), id: z.number().int(), result: z.record(z.string(), z.unknown()) });
const toolResultSchema = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })).min(1) });
const toolsListSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });
const searchSchema = z.object({ total: z.number().int(), matches: z.array(z.object({ name: z.string() })) });
const revisionSchema = z.object({ revision: z.number().int() });
const packetSchema = z.object({ files: z.array(z.object({ kind: z.string(), path: z.string(), bytes: z.number().int() })) });
const codeExecuteSchema = z.object({
  result: z.object({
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
    scenarios: z.array(
      z.object({
        id: z.string(),
        agiDeltaCents: z.number().int(),
        federalTaxDeltaCents: z.number().int(),
        marginalEffectiveRateBps: z.number().int().nullable(),
        cliffsTriggered: z.array(z.string()),
      }),
    ),
    walletBasis: z.object({
      basisAddedCents: z.number().int(),
      assignmentCount: z.number().int(),
      shortfallCount: z.number().int(),
      shortfallMicroUnits: z.number().int(),
      shortfallProceedsCents: z.number().int(),
      shortfallWallet: z.string().nullable(),
      shortfallAssetKey: z.string().nullable(),
    }),
  }),
  logs: z.array(z.string()),
  calls: z.array(z.object({ name: z.string(), ok: z.boolean() })),
});

const byteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const round1 = (value: number) => Math.round(value * 10) / 10;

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
      ok: isDeepStrictEqual(toolNames, [...META_TOOLS]) && listRes.bytes <= MAX_TOOLS_LIST_BYTES,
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
    const opened = await callTool("taxharness_workspace_open", { workspace: "eval-2025", input: BENCH_WORKSPACE_INPUT });
    record("workspace_open", opened);

    const ingested = await callTool("taxharness_ingest_files", {
      workspace: "eval-2025",
      expectedRevision: revisionSchema.parse(opened.payload).revision,
      paths: [csvPath],
      includeInput: false,
    });
    record("ingest_files", ingested);

    const submitted = await callTool("taxharness_submit_extraction", {
      workspace: "eval-2025",
      expectedRevision: revisionSchema.parse(ingested.payload).revision,
      documents: [{ sourcePath: w2Path, w2s: [BENCH_W2] }],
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

    let rawDumpBytes = 0;
    for (const [name, args] of RAW_BENCH_CALLS) rawDumpBytes += (await callTool(name, args)).bytes;
    const byteSavingsPct = round1(((rawDumpBytes - chained.bytes) / rawDumpBytes) * 100);
    const { exactOracleMatch, oracle } = verifyBenchOracles(chainedParsed.result, chainedParsed.calls, JSON.stringify(chained.payload));
    const s = chainedParsed.result;
    const totalResponseBytes = steps.reduce((acc, item) => acc + item.bytes, 0);
    const totalLatencyMs = round1(steps.reduce((acc, item) => acc + item.latencyMs, 0));
    const gates = {
      toolsListOk: toolsListBudget.ok,
      top1RecallOk: discovery.top1Recall >= MIN_TOP1_RECALL_PCT,
      top3RecallOk: top3Hits === FROZEN_INTENTS.length,
      zeroErrors: errors === 0,
      exactOracleMatch,
      byteSavingsOk: byteSavingsPct >= MIN_SAVINGS_PCT,
    };
    const passed = Object.values(gates).every(Boolean);
    const workflow = {
      callCount: steps.length,
      errors,
      totalResponseBytes,
      totalLatencyMs,
      rawDumpBytes,
      codeModeSummaryBytes: chained.bytes,
      byteSavingsPct,
      exactOracleMatch,
      oracle,
      summary: s,
      chainedToolCalls: chainedParsed.calls.map((entry) => entry.name),
      packet: packetSummary,
      steps,
    };
    if (process.argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ passed, toolsListBudget, discovery, workflow, gates }, null, 2)}\n`);
    } else {
      const misses = intentResults
        .filter((r) => !r.top1)
        .map((r) => `  miss top1 [${r.id}] "${r.query}" -> rank ${r.rank ?? "none"} (top: ${r.topMatch})`);
      const linesOut = [
        `tools/list: ${toolsListBudget.bytes} B (budget <= ${MAX_TOOLS_LIST_BYTES} B), ${toolsListBudget.toolCount} meta-tools`,
        `discovery: top1 ${top1Hits}/${FROZEN_INTENTS.length} (${discovery.top1Recall}%), top3 ${top3Hits}/${FROZEN_INTENTS.length} (${discovery.top3Recall}%)`,
        ...misses,
        `workflow: ${steps.length} calls, ${errors} errors, ${totalResponseBytes} B total, ${totalLatencyMs} ms`,
        `sandbox chaining: ${chained.bytes} B vs ${rawDumpBytes} B raw (${byteSavingsPct}% saved, budget >= ${MIN_SAVINGS_PCT}%)`,
        `oracle: tax=${s.totalTaxCents}c refund=${s.refundOrOwedCents}c walletBasis=${s.walletBasis.basisAddedCents}c exact=${exactOracleMatch} packet=${packetSummary.skipped ? "skipped" : `${packetSummary.fileCount} files`}`,
        `result: ${passed ? "PASS" : "FAIL"}`,
      ];
      process.stdout.write(`${linesOut.join("\n")}\n`);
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
