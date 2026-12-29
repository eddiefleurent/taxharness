#!/usr/bin/env bun
import { parseReturnJson } from "../security/json-guard.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../workspace/local-limits.js";
import { stopActiveUiBridge, UI_BRIDGE_TOOLS } from "./bridge/tools.js";
import { handleMcpRequestAsync, INVALID_REQUEST, MCP_TOOLS, type McpToolDefinition, PARSE_ERROR } from "./core/server.js";
import { compactToolDefinitions } from "./core/tool-list.js";
import { LOCAL_INGEST_TOOL } from "./ingest/tool.js";
import { LOCAL_STDIO_MAX_BYTES, withLocalInputPathSchema } from "./io/local-input.js";
import { LOCAL_FILING_PACKET_TOOL } from "./packet/filing-packet.js";
import { withLocalOutputPathSchema } from "./packet/txf-output.js";
import { LOCAL_REASONING_TOOLS } from "./reasoning/reasoning.js";
import { resolveCodeLimits } from "./sandbox/code-execute.js";
import { createStdioToolDispatcher } from "./stdio-dispatch.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "./submit/extraction.js";
import { createDiscoveryDispatcher, DISCOVERY_TOOLS, discoveryToolsFor, resolveToolMode } from "./tool-discovery.js";
import { LOCAL_WORKPAPER_VERIFY_TOOL } from "./workspace/hub.js";
import { WORKSPACE_TOOLS, withLocalWorkspaceSchema } from "./workspace/tools.js";

function localDefinition(tool: McpToolDefinition): McpToolDefinition {
  if (tool.name !== "taxharness_interview" && tool.name !== "taxharness_check_gaps") return tool;
  return {
    ...tool,
    description: `${tool.description}. Workspace mode saves review data.`,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  };
}

const HEADLESS_STDIO_TOOLS: readonly McpToolDefinition[] = [
  ...MCP_TOOLS.map((tool) =>
    tool.name === LOCAL_WORKPAPER_VERIFY_TOOL.name
      ? LOCAL_WORKPAPER_VERIFY_TOOL
      : withLocalWorkspaceSchema(withLocalInputPathSchema(withLocalOutputPathSchema(tool))),
  ),
  withLocalWorkspaceSchema(withLocalInputPathSchema(LOCAL_FILING_PACKET_TOOL)),
  LOCAL_INGEST_TOOL,
  LOCAL_SUBMIT_EXTRACTION_TOOL,
  ...WORKSPACE_TOOLS,
  ...LOCAL_REASONING_TOOLS,
].map(localDefinition);
const STDIO_TOOLS: readonly McpToolDefinition[] = [...HEADLESS_STDIO_TOOLS, ...UI_BRIDGE_TOOLS];

export function isHeadlessMode(
  env: Readonly<Record<string, string | undefined>> = process.env,
  argv: readonly string[] = process.argv.slice(2),
): boolean {
  if (argv.includes("--no-ui-bridge")) return true;
  const headlessFlag = env.TAXHARNESS_MCP_HEADLESS?.trim().toLowerCase();
  const disableFlag = env.TAXHARNESS_DISABLE_UI_BRIDGE?.trim().toLowerCase();
  return headlessFlag === "1" || headlessFlag === "true" || disableFlag === "1" || disableFlag === "true";
}

export function resolveStdioTools(headless: boolean): readonly McpToolDefinition[] {
  return headless ? HEADLESS_STDIO_TOOLS : STDIO_TOOLS;
}

function writeResponse(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

const SHUTDOWN_DRAIN_MS = 2_000;
const SHUTDOWN_BRIDGE_MS = 1_000;

function raceTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolveTimeout) => {
    const timer = setTimeout(resolveTimeout, ms);
    timer.unref?.();
    const finish = () => {
      clearTimeout(timer);
      resolveTimeout();
    };
    void work.then(finish, finish);
  });
}

export function runStdioServer(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const headless = isHeadlessMode(env, argv);
  const toolMode = resolveToolMode(env, argv);
  if (!toolMode.ok) {
    process.stderr.write(`${toolMode.error}\n`);
    process.exit(2);
  }
  const registered = resolveStdioTools(headless);
  const compact = toolMode.mode === "compact";
  const base = createStdioToolDispatcher(headless, new Map(registered.map((tool) => [tool.name, tool])));
  const dispatch = compact ? createDiscoveryDispatcher(registered, base, resolveCodeLimits(env)) : base;
  const discoveryTools = headless ? discoveryToolsFor(registered) : DISCOVERY_TOOLS;
  const listedTools = compactToolDefinitions(compact ? discoveryTools : registered);
  const requestContext = {
    complexityLimits: LOCAL_COMPLEXITY_LIMITS,
    localStdio: true,
    headless,
    compact,
    listedTools,
    dispatchTool: dispatch,
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer: Buffer = Buffer.alloc(0);
  let scanFrom = 0;
  let discarding = false;
  let shuttingDown = false;
  let chain = Promise.resolve();
  const enqueue = (fn: () => Promise<void>): void => {
    chain = chain.then(fn, fn);
  };
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdin.pause();
    void (async () => {
      await raceTimeout(chain, SHUTDOWN_DRAIN_MS);
      await raceTimeout(
        stopActiveUiBridge().catch(() => undefined),
        SHUTDOWN_BRIDGE_MS,
      );
      process.exit(0);
    })();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  const processFrame = async (frame: Buffer): Promise<void> => {
    const bytes = frame.length > 0 && frame[frame.length - 1] === 13 ? frame.subarray(0, frame.length - 1) : frame;
    let line: string;
    try {
      line = decoder.decode(bytes);
    } catch {
      writeResponse({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error: invalid UTF-8." } });
      return;
    }
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = parseReturnJson(trimmed, LOCAL_STDIO_MAX_BYTES);
    } catch {
      writeResponse({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error: invalid JSON." } });
      return;
    }
    const response = await handleMcpRequestAsync(parsed, requestContext);
    if (response !== null) writeResponse(response);
  };
  const rejectOversized = (): void => {
    writeResponse({
      jsonrpc: "2.0",
      id: null,
      error: { code: INVALID_REQUEST, message: "Invalid Request: message exceeds maximum size." },
    });
  };
  const feed = (incoming: Buffer): void => {
    if (shuttingDown) return;
    let chunk = incoming;
    if (discarding) {
      const newlineIndex = chunk.indexOf(10);
      if (newlineIndex === -1) return;
      discarding = false;
      chunk = chunk.subarray(newlineIndex + 1);
      if (chunk.length === 0) return;
    }
    buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);
    for (;;) {
      const newlineIndex = buffer.indexOf(10, scanFrom);
      if (newlineIndex === -1) {
        scanFrom = buffer.length;
        if (buffer.length > LOCAL_STDIO_MAX_BYTES) {
          discarding = true;
          buffer = Buffer.alloc(0);
          scanFrom = 0;
          rejectOversized();
        }
        return;
      }
      const frame = buffer.subarray(0, newlineIndex);
      const rest = buffer.subarray(newlineIndex + 1);
      buffer = rest.length === 0 ? Buffer.alloc(0) : Buffer.from(rest);
      scanFrom = 0;
      if (frame.length > LOCAL_STDIO_MAX_BYTES) {
        rejectOversized();
        continue;
      }
      enqueue(() => processFrame(frame));
    }
  };
  process.stdin.on("data", (chunk: Buffer) => {
    feed(chunk);
  });
  process.stdin.on("end", () => {
    if (discarding) {
      discarding = false;
      buffer = Buffer.alloc(0);
    } else if (buffer.length > LOCAL_STDIO_MAX_BYTES) {
      rejectOversized();
    } else if (buffer.length > 0) {
      const remaining = buffer;
      enqueue(() => processFrame(remaining));
    }
    buffer = Buffer.alloc(0);
    enqueue(async () => {
      await stopActiveUiBridge();
    });
  });
  process.stdin.on("error", () => {
    process.exitCode = 1;
  });
  process.stdin.resume();
}

if (import.meta.main) {
  runStdioServer();
}
