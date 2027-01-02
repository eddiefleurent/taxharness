import { deepStrictEqual } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { z } from "zod";
import { handleMcpRequest, readMcpResource } from "../../src/mcp/core/server.js";

function compareNames(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

const portable = [
  "template",
  "validate",
  "calculate",
  "receipts",
  "interview",
  "cross_check",
  "transfer_sheet",
  "txf",
  "filing_plan",
  "reconcile_external",
  "workpaper_verify",
  "explain_line",
  "diff_returns",
  "scenario_plan",
  "check_gaps",
  "second_opinion",
  "reconcile_equity_comp",
  "fill_wallet_basis",
  "inspect_wash_sales",
].map((name) => `taxharness_${name}`);
const localOnly = [
  "filing_packet",
  "ingest_files",
  "submit_extraction",
  "workspace_open",
  "workspace_patch",
  "workspace_confirm",
  "workspace_undo",
  "workspace_redo",
  "workspace_status",
  "workspace_export_snapshot",
  "workspace_export_carryforward",
  "roll_forward",
  "amend_return",
  "ui_bridge_start",
  "ui_bridge_stop",
  "hub_list",
  "hub_manage",
  "hub_archive",
  "hub_lineage",
  "workspace_export_workpaper",
].map((name) => `taxharness_${name}`);

export function checkModes(http: string[], stdio: string[]) {
  deepStrictEqual([...http].sort(compareNames), [...portable].sort(compareNames));
  deepStrictEqual([...stdio].sort(compareNames), [...portable, ...localOnly].sort(compareNames));
}

function stdio(requests: readonly unknown[], args: readonly string[]): unknown[] {
  const raw = execFileSync(process.execPath, ["src/mcp/server.ts", ...args], {
    input: `${requests.map((request) => JSON.stringify(request)).join("\n")}\n`,
    encoding: "utf8",
    timeout: 15000,
  });
  return raw
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
}

const DISCOVERY = ["taxharness_tool_search", "taxharness_tool_call", "taxharness_code_execute"];

function checkCompact(stdioNames: readonly string[]) {
  const [list, browse] = stdio(
    [
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "taxharness_tool_search", arguments: {} } },
    ],
    [],
  );
  const listed = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) }).parse(list);
  deepStrictEqual(
    listed.result.tools.map((tool) => tool.name),
    DISCOVERY,
  );
  const areas = z
    .object({ result: z.object({ structuredContent: z.object({ areas: z.record(z.string(), z.record(z.string(), z.string())) }) }) })
    .parse(browse).result.structuredContent.areas;
  const browsed = Object.values(areas).flatMap((area) => Object.keys(area));
  deepStrictEqual(browsed.sort(compareNames), [...stdioNames].sort(compareNames));
}

function capabilities() {
  const toolsRequest = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const resourcesRequest = { jsonrpc: "2.0", id: 2, method: "resources/list" };
  const [localToolsRaw, localResourcesRaw] = stdio([toolsRequest, resourcesRequest], ["--tool-mode=full"]);
  const toolsSchema = z.object({ id: z.literal(1), result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
  const resourcesSchema = z.object({ id: z.literal(2), result: z.object({ resources: z.array(z.object({ uri: z.string() })) }) });
  const tools = { local: toolsSchema.parse(localToolsRaw).result, http: toolsSchema.parse(handleMcpRequest(toolsRequest)).result };
  const resources = {
    local: resourcesSchema.parse(localResourcesRaw).result,
    http: resourcesSchema.parse(handleMcpRequest(resourcesRequest)).result,
  };
  const stdioNames = tools.local.tools.map((t) => t.name).sort(compareNames);
  const http = tools.http.tools.map((t) => t.name).sort(compareNames);
  checkModes(http, stdioNames);
  checkCompact(stdioNames);
  const catalog = readMcpResource("taxharness://catalog");
  if (!catalog.ok) throw new Error("Missing MCP catalog");
  const names = z.array(z.string());
  const listed = z.object({ httpTools: names, tools: names }).parse(JSON.parse(catalog.content.text));
  deepStrictEqual(listed.httpTools.sort(compareNames), http);
  deepStrictEqual(listed.tools.sort(compareNames), stdioNames);
  const shared = resources.http.resources.map((r) => r.uri).sort(compareNames);
  const local = resources.local.resources.map((r) => r.uri).sort(compareNames);
  deepStrictEqual([...shared].sort(compareNames), [
    "taxharness://catalog",
    "taxharness://guides/filing",
    "taxharness://guides/interview",
    "taxharness://schema/tax-return-input",
  ]);
  deepStrictEqual(
    [...local].sort(compareNames),
    [...shared, "taxharness://guides/extraction-records", "taxharness://guides/workspace"].sort(compareNames),
  );
  return [
    `Local stdio starts in compact mode: \`tools/list\` shows only ${DISCOVERY.map((name) => `\`${name}\``).join(", ")}. Every tool below is found with the first, run with the second, and can still be called directly; read-only local tools can also be chained in the sandboxed third. Start it with \`--tool-mode=full\` (\`bun run mcp:full\`) to list all ${stdioNames.length} tools up front.`,
    "",
    `| Tool | Local stdio (${stdioNames.length}) | Local HTTP (${http.length}) |`,
    "| :--- | :---: | :---: |",
    ...stdioNames.map((name) => `| \`${name}\` | Yes | ${http.includes(name) ? "Yes" : "No"} |`),
    "",
    "Read these [MCP resources](../src/mcp/core/resources.ts) with `resources/read`:",
    "",
    ...local.map((uri) => `- \`${uri}\` (${shared.includes(uri) ? "both modes" : "local stdio only"})`),
  ].join("\n");
}

export function missingPaths(file: string, text: string, tracked: ReadonlySet<string>) {
  const issues: string[] = [];
  const paths =
    /(\]\(\/?|(?:^|[\s`"'(<[=])(?=(?:\.{1,2}\/)*(?:src|scripts|tests|skills|formal|docs)\/))([\w./-]+\.(?:[cm]?[jt]sx?|md|py|sh|css|sql|json|toml|ya?ml))(?=$|[\s`"'#:,;?!>)\]|]|\.(?:\s|$))/g;
  for (const [i, line] of text.split("\n").entries()) {
    for (const [, prefix, raw] of line.matchAll(paths)) {
      if (!raw) continue;
      const target = raw.startsWith(".") || prefix === "](" ? posix.join(posix.dirname(file), raw) : posix.normalize(raw);
      if (!tracked.has(target)) issues.push(`${file}:${i + 1}: missing ${target}`);
    }
  }
  return issues;
}

const first = "<!-- BEGIN generated MCP capabilities -->";
const last = "<!-- END generated MCP capabilities -->";
export function render(text: string, table: string) {
  const [head, rest, ...extra] = text.split(first);
  const [old, tail, ...more] = rest?.split(last) ?? [];
  if (head === undefined || old === undefined || tail === undefined || extra.length || more.length || head.includes(last))
    throw new Error("Expected one MCP capabilities block");
  return [head + first, table, last + tail].join("\n");
}

if (import.meta.main) {
  const path = "skills/README.md";
  const current = readFileSync(path, "utf8");
  const expected = render(current, capabilities());
  if (process.argv.includes("--write")) writeFileSync(path, expected);
  else if (current !== expected) {
    console.error("Stale MCP capabilities. Run bun scripts/verify/check-active-docs.ts --write");
    process.exitCode = 1;
  }
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
      .split("\0")
      .filter((file) => existsSync(file)),
  );
  for (const file of tracked) {
    if (!file.endsWith(".md")) continue;
    const issues = missingPaths(file, readFileSync(file, "utf8"), tracked);
    if (issues.length) {
      console.error(issues.join("\n"));
      process.exitCode = 1;
    }
  }
}
