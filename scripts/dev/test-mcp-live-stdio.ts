import { spawn } from "node:child_process";
import { resolve } from "node:path";
import {
  COMPACT_TOOLS_LIST_MAX_BYTES,
  call,
  EXPECTED_STDIO_RESOURCE_COUNT,
  EXPECTED_STDIO_TOOL_COUNT,
  EXPORT_INPUT,
  type LiveCheckContext,
  parseJsonRpc,
  readArray,
  readFirstContentText,
  readRecord,
  readToolNames,
  rpc,
  STDIO_TOOLS_LIST_MAX_BYTES,
} from "./test-mcp-live-shared.js";

type ServerRun = { stdout: string; stderr: string; exitCode: number | null };

function runServer(payload: string, args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<ServerRun> {
  return new Promise<ServerRun>((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [resolve(process.cwd(), "src/mcp/server.ts"), ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error("stdio MCP server timed out"));
    }, 30000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, exitCode });
    });
    child.stdin.write(payload);
    child.stdin.end();
  });
}

export async function runStdio(ctx: LiveCheckContext): Promise<void> {
  const { check, noPii } = ctx;
  const lines = [
    rpc("initialize", 1, { protocolVersion: "2025-11-25" }),
    rpc("initialize", 2, { protocolVersion: "2024-11-05" }),
    rpc("notifications/initialized"),
    rpc("server/discover", 3, { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }),
    rpc("tools/list", 4),
    call("taxharness_template", { taxYear: 2025 }, 5),
    call("taxharness_validate", { input: EXPORT_INPUT }, 6),
    call("taxharness_calculate", { input: EXPORT_INPUT, intent: "live smoke check" }, 7),
    call("taxharness_receipts", { input: EXPORT_INPUT }, 8),
    call(
      "taxharness_interview",
      {
        input: { taxYear: 2025, filingStatus: "single", state: "NC", w2s: [] },
        answers: { states: "no", household: "no", jobs: "0", spouseJobs: "0" },
      },
      9,
    ),
    call("taxharness_cross_check", { input: EXPORT_INPUT, filedLines: { taxYear: 2025, line1zWagesCents: 9500000 } }, 10),
    call("taxharness_transfer_sheet", { input: EXPORT_INPUT }, 11),
    call("taxharness_txf", { input: EXPORT_INPUT }, 12),
    rpc("resources/list", 13),
    ...["taxharness://catalog", "taxharness://schema/tax-return-input", "taxharness://guides/interview"].map((uri, i) =>
      rpc("resources/read", 14 + i, { uri }),
    ),
    rpc("resources/read", 22, { uri: "taxharness://guides/extraction-records" }),
    rpc("prompts/list", 17),
    rpc("prompts/get", 18, { name: "tax_interview", arguments: { taxYear: "2025", filingStatus: "single", state: "NC" } }),
    rpc("prompts/get", 19, { name: "cross_check_1040", arguments: { taxYear: "2025" } }),
    JSON.stringify([{ jsonrpc: "2.0", id: 20, method: "ping" }]),
    rpc("notifications/foo", 21),
  ];
  const payload = `${lines.slice(0, 2).join("\n")}\n${lines[2]}\r\n${lines.slice(3).join("\n")}\n`;
  const result = await runServer(payload, ["--tool-mode=full"]);
  check("stdio exit code 0", result.exitCode === 0, String(result.exitCode));
  check("stdio stderr empty", result.stderr === "", result.stderr.slice(0, 200));
  noPii("stdio stdout", result.stdout);
  const responses = result.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => parseJsonRpc(line));
  const byId = (id: number) => responses.find((response) => response.id === id);
  const textOf = (id: number) => JSON.stringify(byId(id)?.result ?? {});
  check("stdio initialize 2025-11-25", byId(1)?.result?.protocolVersion === "2025-11-25");
  check("stdio initialize 2024-11-05", byId(2)?.result?.protocolVersion === "2024-11-05");
  check(
    "stdio server/discover 2026-07-28",
    byId(3)?.result?.resultType === "complete" && Array.isArray(byId(3)?.result?.supportedVersions),
  );
  const tools = readArray(byId(4)?.result, "tools");
  const names = readToolNames(tools);
  check(
    `stdio tools/list has ${EXPECTED_STDIO_TOOL_COUNT} tools`,
    tools.length === EXPECTED_STDIO_TOOL_COUNT,
    `${tools.length}: ${names.join(",")}`,
  );
  const stdioBytes = Buffer.byteLength(JSON.stringify(byId(4)?.result ?? {}));
  check(`stdio tools/list under ${STDIO_TOOLS_LIST_MAX_BYTES} bytes`, stdioBytes < STDIO_TOOLS_LIST_MAX_BYTES, String(stdioBytes));
  check(
    "stdio tools include exports",
    ["taxharness_transfer_sheet", "taxharness_txf"].every((n) => names.includes(n)),
  );
  for (const id of [5, 6, 7, 8, 9, 10, 11, 12]) check(`stdio tool call ${id} succeeds`, !byId(id)?.error && Boolean(byId(id)?.result));
  check("stdio intent not echoed", !textOf(7).includes("live smoke check"));
  const sheetResult = byId(11)?.result;
  const sheetStructured = readRecord(sheetResult, "structuredContent");
  const sheetParity = JSON.stringify(sheetStructured) === JSON.stringify(JSON.parse(readFirstContentText(sheetResult)));
  check("stdio transfer sheet parity", sheetParity);
  check("stdio transfer sheet markdown", String(sheetStructured?.markdown ?? "").includes("| Form 1040 | 11a |"));
  const txfText = String(readRecord(byId(12)?.result, "structuredContent")?.txf ?? "");
  check("stdio txf anonymized + V042", txfText.includes("PPayer 1") && txfText.startsWith("V042"));
  const resList = readArray(byId(13)?.result, "resources");
  check(
    `stdio resources/list has ${EXPECTED_STDIO_RESOURCE_COUNT} resources`,
    Array.isArray(byId(13)?.result?.resources) && resList.length === EXPECTED_STDIO_RESOURCE_COUNT,
    String(resList.length),
  );
  check("stdio catalog lists txf tool", textOf(14).includes("taxharness_txf"));
  check("stdio schema resource", textOf(15).includes("TaxReturnInput") || textOf(15).length > 1000);
  check("stdio interview guide mentions exports", textOf(16).includes("taxharness_transfer_sheet"));
  check("stdio extraction records guide lists capitalLots", textOf(22).includes("capitalLots"));
  check("stdio prompts listed", Array.isArray(byId(17)?.result?.prompts));
  check("stdio tax_interview string taxYear + step 4", textOf(18).includes("Tax year: 2025") && textOf(18).includes("Step 4"));
  check("stdio cross_check prompt string taxYear", textOf(19).includes("Tax year: 2025"));
  check(
    "stdio batch rejected -32600",
    responses.some((response) => response.error?.code === -32600),
  );
  check("stdio id notifications/foo -32601", byId(21)?.error?.code === -32601);
  await runCompactStdio(ctx);
}

async function runCompactStdio(ctx: LiveCheckContext): Promise<void> {
  const { check, noPii } = ctx;
  const payload = [
    rpc("initialize", 1, { protocolVersion: "2025-11-25" }),
    rpc("tools/list", 2),
    call("taxharness_tool_search", {}, 3),
    call("taxharness_tool_search", { query: "wash sale" }, 4),
    call("taxharness_tool_search", { category: "export", includeSchema: true }, 5),
    call("taxharness_tool_call", { name: "taxharness_calculate", arguments: { input: EXPORT_INPUT } }, 6),
    call("taxharness_calculate", { input: EXPORT_INPUT }, 7),
    call("taxharness_tool_call", { name: "taxharness_calculate", arguments: { input: EXPORT_INPUT, bogus: 1 } }, 8),
    call("taxharness_tool_call", { name: "taxharness_tool_call", arguments: {} }, 9),
    ...CODE_CASES.map(([, code], index) => call("taxharness_code_execute", { code }, 20 + index)),
    call("taxharness_calculate", { input: EXPORT_INPUT }, 40),
  ].join("\n");
  const run = await runServer(`${payload}\n`, [], { TAXHARNESS_MCP_CODE_TIMEOUT_MS: "2000" });
  check("compact exit code 0", run.exitCode === 0, String(run.exitCode));
  check("compact stderr empty", run.stderr === "", run.stderr.slice(0, 200));
  noPii("compact stdout", run.stdout);
  const responses = run.stdout.trim().split("\n").filter(Boolean).map(parseJsonRpc);
  const byId = (id: number) => responses.find((response) => response.id === id);
  const structured = (id: number) => readRecord(byId(id)?.result, "structuredContent");
  const tools = readArray(byId(2)?.result, "tools");
  const names = readToolNames(tools);
  check(
    "compact tools/list has the meta-tools",
    names.join(",") === "taxharness_tool_search,taxharness_tool_call,taxharness_code_execute",
    names.join(","),
  );
  check("compact code tool lists its limits", JSON.stringify(tools).includes("30 s, 128 MB, 100 calls, 256 KB result"));
  const bytes = Buffer.byteLength(JSON.stringify(byId(2)?.result ?? {}));
  check(`compact tools/list under ${COMPACT_TOOLS_LIST_MAX_BYTES} bytes`, bytes <= COMPACT_TOOLS_LIST_MAX_BYTES, String(bytes));
  const areas = readRecord(structured(3), "areas") ?? {};
  const browsed = Object.values(areas).flatMap((area) => (area && typeof area === "object" ? Object.keys(area) : []));
  check(`compact browse lists ${EXPECTED_STDIO_TOOL_COUNT} tools`, browsed.length === EXPECTED_STDIO_TOOL_COUNT, String(browsed.length));
  const wash = readArray(structured(4), "matches");
  check(
    "compact keyword search finds wash sales with argument keys",
    JSON.stringify(wash).includes("taxharness_inspect_wash_sales") && JSON.stringify(wash).includes("argKeys"),
  );
  const exports = readToolNames(readArray(structured(5), "matches")).sort();
  check(
    "compact category search",
    exports.join(",") === "taxharness_filing_plan,taxharness_transfer_sheet,taxharness_txf",
    exports.join(","),
  );
  check(
    "compact includeSchema returns schemas",
    readArray(structured(5), "matches").every((m) => JSON.stringify(m).includes('"inputSchema"')),
  );
  const viaCall = JSON.stringify(structured(6));
  check("compact taxharness_tool_call runs calculate", viaCall.includes('"agiCents"') && !byId(6)?.result?.isError);
  check("compact direct tools/call still works", JSON.stringify(structured(7)) === viaCall);
  check("compact tool_call keeps argument validation", byId(8)?.result?.isError === true);
  check("compact tool_call refuses meta-tools", byId(9)?.result?.isError === true);
  CODE_CASES.forEach(([label, , expectation], index) => {
    const response = byId(20 + index)?.result;
    const text = JSON.stringify(response?.isError ? readFirstContentText(response) : readRecord(response, "structuredContent"));
    check(`code execute ${label}`, expectation(response?.isError === true, text), text.slice(0, 200));
  });
  check("code execute leaves the server answering", JSON.stringify(structured(40)) === viaCall);
}

type CodeCase = [string, string, (isError: boolean, text: string) => boolean];
const SECOND_INPUT = { ...EXPORT_INPUT, w2s: EXPORT_INPUT.w2s.map((w2) => ({ ...w2, box1WagesCents: w2.box1WagesCents + 1_000_000 })) };
const CODE_CASES: readonly CodeCase[] = [
  [
    "chains two scenarios into a delta",
    `const a = await taxharness.call("taxharness_calculate", { input: ${JSON.stringify(EXPORT_INPUT)} });
const b = await taxharness.calculate({ input: ${JSON.stringify(SECOND_INPUT)} });
console.log("scenarios", 2);
return { deltaCents: b.federal.totalTaxCents - a.federal.totalTaxCents };`,
    (isError, text) => !isError && /"deltaCents":[1-9]\d*/.test(text) && text.includes('"scenarios 2"'),
  ],
  [
    "hides host globals",
    "return [typeof process, typeof Bun, typeof fetch, typeof require, typeof globalThis.__taxharness, globalThis.constructor.name];",
    (isError, text) => !isError && text.includes('["undefined","undefined","undefined","undefined","undefined","Object"]'),
  ],
  ["refuses imports", 'return await import("node:fs");', (isError) => isError],
  ["stops an infinite loop", "while (true) {}", (isError, text) => isError && text.includes("time limit")],
  ["stops a memory bomb", 'const a = []; for (;;) a.push("x".repeat(1e6));', (isError, text) => isError && text.includes("memory limit")],
  [
    "caps tool calls",
    'for (let i = 0; i < 101; i++) await taxharness.call("taxharness_template", {}); return "no";',
    (isError, text) => isError && text.includes("Tool-call limit of 100"),
  ],
  ["caps the result size", 'return "x".repeat(270000);', (isError, text) => isError && text.includes("Result is larger")],
  ["refuses meta-tools", 'return await taxharness.call("taxharness_code_execute", { code: "1" });', (isError) => isError],
];
