import { UI_BRIDGE_TOOL_NAMES } from "./bridge/tools.js";
import type { McpToolCallResult, McpToolDefinition } from "./core/protocol.js";
import { toolResult } from "./core/result.js";
import { compactToolDefinitions, SCHEMA_DESCRIPTION_TOOLS } from "./core/tool-list.js";
import { MAX_TOOL_NAME_LENGTH, unknownTaxharnessToolError } from "./core/unknown-tool.js";
import { validateStdioToolArgs } from "./io/stdio-envelope.js";
import type { HostOutcome } from "./sandbox/code-execute.js";
import { CODE_LIMITS, type CodeLimits } from "./sandbox/code-execute.js";
import { CODE_EXECUTE_TOOL, runCodeInWorker } from "./sandbox/code-sandbox.js";
import { argumentSummary, compactSearchSchema } from "./search-compact.js";
import type { StdioToolDispatcher, StdioToolOutcome } from "./stdio-dispatch.js";
import { lookupToolsByName, rankTools } from "./tool-search.js";

export const TOOL_CATEGORIES = [
  "calculate",
  "workspace",
  "ingest",
  "export",
  "filing-packet",
  "amend",
  "hub",
  "workpaper",
  "reasoning",
  "investor",
  "ui",
] as const;
type ToolCategory = (typeof TOOL_CATEGORIES)[number];

const CATEGORY_TOOLS: Readonly<Record<ToolCategory, readonly string[]>> = {
  calculate: ["template", "validate", "calculate", "receipts"],
  workspace: [
    "workspace_open",
    "workspace_patch",
    "workspace_undo",
    "workspace_redo",
    "workspace_status",
    "workspace_confirm",
    "workspace_export_snapshot",
    "workspace_export_carryforward",
    "roll_forward",
  ],
  ingest: ["ingest_files", "submit_extraction"],
  export: ["transfer_sheet", "txf", "filing_plan"],
  "filing-packet": ["filing_packet"],
  amend: ["amend_return"],
  hub: ["hub_list", "hub_manage", "hub_archive", "hub_lineage"],
  workpaper: ["workspace_export_workpaper", "workpaper_verify"],
  reasoning: ["interview", "cross_check", "reconcile_external", "explain_line", "diff_returns", "check_gaps", "second_opinion"],
  investor: ["reconcile_equity_comp", "fill_wallet_basis", "inspect_wash_sales"],
  ui: ["ui_bridge_start", "ui_bridge_stop"],
};

export function toolCategory(name: string): ToolCategory | undefined {
  return TOOL_CATEGORIES.find((category) => CATEGORY_TOOLS[category].some((short) => `taxharness_${short}` === name));
}

function activeCategories(registered: readonly McpToolDefinition[]): readonly ToolCategory[] {
  const present = new Set(registered.map((tool) => toolCategory(tool.name)));
  return TOOL_CATEGORIES.filter((category) => present.has(category));
}

const ANY_TOOL = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const MAX_SEARCH_QUERY_LENGTH = 200;
const MAX_NAMES_ITEMS = 20;

function buildToolSearchTool(categories: readonly ToolCategory[]): McpToolDefinition {
  return {
    name: "taxharness_tool_search",
    title: "Search TaxHarness tools",
    description: `Search TaxHarness tools by question or keyword. Areas: ${categories.join(", ")}. No query: browse every tool by area. Gives compact argKeys; pass detail: "full" or includeSchema: true for nested JSON Schema. Run one with taxharness_tool_call; batch reads in taxharness_code_execute.`,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: MAX_SEARCH_QUERY_LENGTH },
        names: { type: "array", items: { type: "string", maxLength: MAX_TOOL_NAME_LENGTH }, maxItems: MAX_NAMES_ITEMS },
        category: { type: "string", enum: [...categories] },
        includeSchema: { type: "boolean" },
        detail: { type: "string", enum: ["compact", "full"], default: "compact" },
        verbose: { type: "boolean" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}

const TOOL_SEARCH_TOOL: McpToolDefinition = buildToolSearchTool(TOOL_CATEGORIES);

const TOOL_CALL_TOOL: McpToolDefinition = {
  name: "taxharness_tool_call",
  title: "Call a TaxHarness tool",
  description:
    "Run a TaxHarness tool by exact name with its arguments. Same validation, path guards and result as a direct call. Get names and args from taxharness_tool_search.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", maxLength: MAX_TOOL_NAME_LENGTH }, arguments: { type: "object" } },
    required: ["name"],
    additionalProperties: false,
  },
  annotations: ANY_TOOL,
};

export const DISCOVERY_TOOLS: readonly McpToolDefinition[] = [TOOL_SEARCH_TOOL, TOOL_CALL_TOOL, CODE_EXECUTE_TOOL];

export function discoveryToolsFor(registered: readonly McpToolDefinition[]): readonly McpToolDefinition[] {
  return [buildToolSearchTool(activeCategories(registered)), TOOL_CALL_TOOL, CODE_EXECUTE_TOOL];
}

const META_NAMES = new Set(DISCOVERY_TOOLS.map((tool) => tool.name));
const MAX_MATCHES = 10;
const SCHEMA_MATCH_LIMIT = 3;
const ARG_KEYS_NOTE = 'argKeys gives argument types; pass detail: "full" for full JSON Schema.';
const BARE_NOTE = 'Pass names: [...] for argKeys; add detail: "full" for full JSON Schema.';

type SchemaView = "none" | "args" | "schema";
type ToolMode = "compact" | "full";

export function resolveToolMode(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
): { ok: true; mode: ToolMode } | { ok: false; error: string } {
  let flag: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--tool-mode") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-") || value.trim().length === 0) {
        return { ok: false, error: "Missing value for --tool-mode (expected compact or full)." };
      }
      flag = value;
      index++;
      continue;
    }
    if (arg.startsWith("--tool-mode=")) {
      flag = arg.slice("--tool-mode=".length);
    }
  }
  const raw = (flag ?? env.TAXHARNESS_MCP_TOOL_MODE ?? "compact").trim().toLowerCase();
  if (raw === "compact" || raw === "full") return { ok: true, mode: raw };
  return { ok: false, error: "Tool mode must be compact or full (--tool-mode or TAXHARNESS_MCP_TOOL_MODE)." };
}

const fail = (error: string): McpToolCallResult => toolResult({ error }, true);

function browse(tools: readonly McpToolDefinition[]): McpToolCallResult {
  const areas: Record<string, Record<string, string>> = {};
  for (const tool of tools) {
    const area = toolCategory(tool.name) ?? "other";
    areas[area] = { ...areas[area], [tool.name]: tool.title ? `${tool.title}: ${tool.description}` : tool.description };
  }
  return toolResult({
    total: tools.length,
    areas,
    next: 'Search with query, names or category for argKeys; add detail: "full" for full JSON Schema, then run a tool with taxharness_tool_call.',
  });
}

function formatSearchMatch(tool: McpToolDefinition, view: SchemaView, detail: ToolMode) {
  const full = detail === "full";
  return {
    name: tool.name,
    area: toolCategory(tool.name) ?? "other",
    ...(full && tool.title && { title: tool.title }),
    description: tool.description,
    ...(full && { annotations: tool.annotations }),
    ...(view === "args" && argumentSummary(tool.inputSchema)),
    ...(view === "schema" && {
      inputSchema: full ? tool.inputSchema : compactSearchSchema(tool.inputSchema, SCHEMA_DESCRIPTION_TOOLS.has(tool.name)),
    }),
    ...(full && view === "schema" && tool.outputSchema && { outputSchema: tool.outputSchema }),
  };
}

function searchNote(mode: ToolMode, includeSchema: boolean, shown: number, detailedCount: number): string | undefined {
  if (shown === 0) return "No tools matched. Omit query to browse every tool by area.";
  if (includeSchema) return undefined;
  if (mode === "compact") return detailedCount > 0 ? ARG_KEYS_NOTE : BARE_NOTE;
  if (shown <= detailedCount) return undefined;
  return detailedCount > 0
    ? "Pass names: [...] or includeSchema: true for input schemas on remaining matches."
    : "Pass names: [...] or includeSchema: true for input schemas.";
}

export function searchTools(registered: readonly McpToolDefinition[], args: Record<string, unknown>): McpToolCallResult {
  const { query, names, category, includeSchema, detail, verbose } = args;
  if (query !== undefined && typeof query !== "string") return fail("query must be a string.");
  if (query !== undefined && query.length > MAX_SEARCH_QUERY_LENGTH) {
    return fail(`query must be at most ${MAX_SEARCH_QUERY_LENGTH} characters.`);
  }
  const categories = activeCategories(registered);
  if (category !== undefined && !categories.some((known) => known === category)) {
    return fail(`Unknown category. Allowed: ${categories.join(", ")}.`);
  }
  if (includeSchema !== undefined && typeof includeSchema !== "boolean") return fail("includeSchema must be a boolean.");
  if (detail !== undefined && detail !== "compact" && detail !== "full") return fail('detail must be "compact" or "full".');
  if (verbose !== undefined && typeof verbose !== "boolean") return fail("verbose must be a boolean.");
  const mode = detail === "full" || verbose === true ? "full" : "compact";
  const defaultView: SchemaView = mode === "full" || includeSchema === true ? "schema" : "args";
  const tools = mode === "full" ? registered : compactToolDefinitions(registered);
  if (names !== undefined) {
    if (
      !Array.isArray(names) ||
      names.length > MAX_NAMES_ITEMS ||
      !names.every((item) => typeof item === "string" && item.length <= MAX_TOOL_NAME_LENGTH)
    ) {
      return fail("names must be an array of up to 20 tool name strings.");
    }
    const { found, notFound } = lookupToolsByName(tools, names);
    const view = includeSchema === false ? "none" : defaultView;
    return toolResult({
      total: found.length,
      matches: found.map((tool) => formatSearchMatch(tool, view, mode)),
      ...(notFound.length > 0 && { notFound }),
      ...(view === "args" && found.length > 0 && { next: ARG_KEYS_NOTE }),
    });
  }
  const text = (query ?? "").trim();
  if (text.length === 0 && category === undefined) return browse(tools);
  const inArea = tools.filter((tool) => category === undefined || toolCategory(tool.name) === category);
  const ranked = rankTools(inArea, text, toolCategory);
  const shown = ranked.slice(0, MAX_MATCHES);
  const detailedCount =
    includeSchema === false
      ? 0
      : includeSchema === true || (mode === "compact" && text.length > 0)
        ? shown.length
        : text.length > 0 || ranked.length <= SCHEMA_MATCH_LIMIT
          ? SCHEMA_MATCH_LIMIT
          : 0;
  const next = searchNote(mode, includeSchema === true, shown.length, detailedCount);
  return toolResult({
    total: ranked.length,
    matches: shown.map((tool, index) => formatSearchMatch(tool, index < detailedCount ? defaultView : "none", mode)),
    ...(next && { next }),
  });
}

function outcomeResult(outcome: StdioToolOutcome): unknown {
  return outcome.kind === "result" ? outcome.result : fail(outcome.error.message);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstText(result: Record<string, unknown>): unknown {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  if (!isPlainRecord(first) || typeof first.text !== "string") return null;
  try {
    return JSON.parse(first.text);
  } catch {
    return first.text;
  }
}

function firstIssueMessage(issues: unknown): string | undefined {
  if (!Array.isArray(issues)) return undefined;
  for (const issue of issues) {
    if (isPlainRecord(issue) && typeof issue.message === "string" && issue.message.length > 0) return issue.message;
  }
  return undefined;
}

function errorMessageFromPayload(payload: unknown): string {
  if (isPlainRecord(payload)) {
    if (typeof payload.error === "string" && payload.error.length > 0) return payload.error;
    return firstIssueMessage(payload.issues) ?? "Tool call failed.";
  }
  if (typeof payload === "string" && payload.length > 0) return payload;
  return "Tool call failed.";
}

function hostOutcome(result: unknown): HostOutcome {
  if (!isPlainRecord(result)) return { ok: false, error: "Tool call failed." };
  if (result.isError === true) {
    const payload = result.structuredContent ?? firstText(result);
    const error = errorMessageFromPayload(payload);
    return typeof payload === "object" && payload !== null ? { ok: false, error, details: payload } : { ok: false, error };
  }
  return { ok: true, data: result.structuredContent ?? firstText(result) };
}

function isSandboxCallableTool(tool: McpToolDefinition, args: Record<string, unknown>): boolean {
  if (tool.annotations?.openWorldHint !== false) return false;
  if (tool.annotations?.readOnlyHint === true) return true;
  if (tool.name === "taxharness_check_gaps") {
    return (
      args.workspace === undefined || (args.priorSummary === undefined && args.prior1040Text === undefined && args.inventory === undefined)
    );
  }
  if (tool.name === "taxharness_interview") {
    return (
      args.workspace === undefined ||
      (args.answers === undefined &&
        args.inventory === undefined &&
        args.expected === undefined &&
        args.prior === undefined &&
        args.prior1040Text === undefined)
    );
  }
  if (tool.name === "taxharness_reconcile_equity_comp" || tool.name === "taxharness_fill_wallet_basis") {
    return args.apply !== true && args.expectedRevision === undefined;
  }
  if (tool.name === "taxharness_txf") {
    return args.outputPath === undefined;
  }
  return false;
}

function hasFileWriteArgs(args: Record<string, unknown>): boolean {
  return args.outputPath !== undefined || args.outputDir !== undefined;
}

export function createDiscoveryDispatcher(
  registered: readonly McpToolDefinition[],
  dispatch: StdioToolDispatcher,
  codeLimits: CodeLimits = CODE_LIMITS,
): StdioToolDispatcher {
  const discoveryTools = discoveryToolsFor(registered);
  const toolSearch = discoveryTools[0];
  const byName = new Map(registered.map((tool) => [tool.name, tool]));
  const registeredNames = registered.map((tool) => tool.name);
  const directNames = [...registeredNames, ...discoveryTools.map((tool) => tool.name)];
  const unknownToolError = (target: unknown, toolNames: readonly string[] = registeredNames): McpToolCallResult =>
    unknownTaxharnessToolError(target, toolNames, "Use taxharness_tool_search to find tool names.");
  const runTool = async (target: unknown, args: unknown, signal?: AbortSignal): Promise<unknown> => {
    if (signal?.aborted) return fail("Tool call aborted.");
    if (typeof target !== "string" || target.length > MAX_TOOL_NAME_LENGTH || META_NAMES.has(target)) {
      return unknownToolError(target);
    }
    if (!byName.has(target) && !UI_BRIDGE_TOOL_NAMES.has(target)) return unknownToolError(target);
    if (!isPlainRecord(args)) return fail("arguments must be an object.");
    return outcomeResult(await dispatch(target, args, undefined, signal));
  };
  const codeHost = {
    call: async (target: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      if (signal?.aborted) return hostOutcome(fail("Tool call aborted."));
      if (typeof target !== "string" || target.length > MAX_TOOL_NAME_LENGTH || META_NAMES.has(target)) {
        return hostOutcome(unknownToolError(target));
      }
      const tool = byName.get(target);
      if (!tool) {
        return hostOutcome(unknownToolError(target));
      }
      if (!isPlainRecord(args)) return hostOutcome(fail("arguments must be an object."));
      if (!isSandboxCallableTool(tool, args)) {
        return hostOutcome(
          fail(
            `${target} is not allowed in taxharness_code_execute (read-only local tools only). Call mutating or network tools directly via taxharness_tool_call.`,
          ),
        );
      }
      if (hasFileWriteArgs(args)) {
        return hostOutcome(
          fail(
            "File-writing arguments (outputPath, outputDir) are not allowed in taxharness_code_execute. Call the tool directly via taxharness_tool_call.",
          ),
        );
      }
      return hostOutcome(await runTool(target, args, signal));
    },
    search: async (query: unknown, category: unknown, signal?: AbortSignal) => {
      if (signal?.aborted) return hostOutcome(fail("Tool call aborted."));
      if (isPlainRecord(query)) {
        if (category !== undefined) {
          return hostOutcome(fail("Pass either (query, category) or a single search options object."));
        }
        const envelope = toolSearch ? validateStdioToolArgs(toolSearch, query) : { ok: true as const, args: query };
        if (!envelope.ok) return hostOutcome(envelope.result);
        return hostOutcome(searchTools(registered, envelope.args));
      }
      return hostOutcome(searchTools(registered, { ...(query !== undefined && { query }), ...(category !== undefined && { category }) }));
    },
  };
  return async (name, rawArgs, requestParams, signal) => {
    const meta = discoveryTools.find((tool) => tool.name === name);
    if (!meta) {
      if (!byName.has(name) && !UI_BRIDGE_TOOL_NAMES.has(name)) return { kind: "result", result: unknownToolError(name, directNames) };
      return dispatch(name, rawArgs, requestParams, signal);
    }
    const envelope = validateStdioToolArgs(meta, rawArgs);
    if (!envelope.ok) return { kind: "result", result: envelope.result };
    if (meta === toolSearch) return { kind: "result", result: searchTools(registered, envelope.args) };
    if (meta === CODE_EXECUTE_TOOL) {
      const { code } = envelope.args;
      if (typeof code !== "string" || code.length === 0 || code.length > 20_000) {
        return { kind: "result", result: fail("code must be a script body of up to 20,000 characters.") };
      }
      return { kind: "result", result: await runCodeInWorker(code, codeHost, codeLimits, signal) };
    }
    return {
      kind: "result",
      result: await runTool(envelope.args.name, envelope.args.arguments === undefined ? {} : envelope.args.arguments, signal),
    };
  };
}
