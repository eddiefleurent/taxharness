#!/usr/bin/env bun
import { parseReturnJson } from "../security/json-guard.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../workspace/local-limits.js";
import { stopActiveUiBridge, UI_BRIDGE_TOOLS } from "./bridge/tools.js";
import { isRecord } from "./core/result.js";
import { handleMcpRequestAsync, INVALID_REQUEST, MCP_TOOLS, type McpToolDefinition, PARSE_ERROR } from "./core/server.js";
import { compactToolDefinitions } from "./core/tool-list.js";
import { LOCAL_INGEST_TOOL } from "./ingest/tool.js";
import { LOCAL_STDIO_MAX_BYTES, withLocalInputPathSchema } from "./io/local-input.js";
import { LOCAL_FILING_PACKET_TOOL } from "./packet/filing-packet.js";
import { withLocalOutputPathSchema } from "./packet/txf-output.js";
import { LOCAL_REASONING_TOOLS, REASONING_TOOL_NAMES } from "./reasoning/reasoning.js";
import { resolveCodeLimits } from "./sandbox/code-execute.js";
import { createStdioToolDispatcher } from "./stdio-dispatch.js";
import { createBoundedFrameQueue, createStdioLineFramer, DEFAULT_MAX_PENDING_BYTES, DEFAULT_MAX_PENDING_FRAMES } from "./stdio-framing.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "./submit/extraction.js";
import { createDiscoveryDispatcher, DISCOVERY_TOOLS, discoveryToolsFor, resolveToolMode } from "./tool-discovery.js";
import { LOCAL_WORKPAPER_VERIFY_TOOL } from "./workspace/hub.js";
import { WORKSPACE_TOOLS, withLocalWorkspaceSchema } from "./workspace/tools.js";

function localDefinition(tool: McpToolDefinition): McpToolDefinition {
  if (tool.name !== "taxharness_interview" && tool.name !== "taxharness_check_gaps") return tool;
  return {
    ...tool,
    description: `${tool.description}. Workspace saves review.`,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  };
}

const HEADLESS_STDIO_TOOLS: readonly McpToolDefinition[] = [
  ...MCP_TOOLS.filter((tool) => !REASONING_TOOL_NAMES.has(tool.name)).map((tool) =>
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

const CONTROL_PLANE_METHODS = new Set([
  "ping",
  "initialize",
  "server/discover",
  "tools/list",
  "resources/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
]);

type RequestCancelKey = string | number;

interface QueuedFrame {
  parsed: unknown;
  requestId: RequestCancelKey | undefined;
  controller: AbortController;
  cancelled: boolean;
}

function extractCancelKey(value: unknown): RequestCancelKey | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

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
  let shuttingDown = false;
  let stdinEnded = false;
  let controlChain: Promise<void> = Promise.resolve();
  const pendingFrames = new WeakMap<Buffer, QueuedFrame>();
  const activeControllers = new Map<RequestCancelKey, QueuedFrame>();
  let activeEntry: QueuedFrame | undefined;
  const runControl = (task: () => Promise<void> | void): void => {
    controlChain = controlChain.then(task).catch(() => undefined);
  };
  const dispatchControl = (parsed: unknown): void => {
    runControl(async () => {
      const response = await handleMcpRequestAsync(parsed, requestContext);
      if (response !== null) writeResponse(response);
    });
  };
  const processQueuedFrame = async (frame: Buffer): Promise<void> => {
    const entry = pendingFrames.get(frame);
    pendingFrames.delete(frame);
    if (!entry) return;
    if (entry.cancelled) {
      if (entry.requestId !== undefined && activeControllers.get(entry.requestId) === entry) {
        activeControllers.delete(entry.requestId);
      }
      return;
    }
    activeEntry = entry;
    try {
      const response = await handleMcpRequestAsync(entry.parsed, { ...requestContext, signal: entry.controller.signal });
      if (!entry.cancelled && response !== null) writeResponse(response);
    } finally {
      if (activeEntry === entry) activeEntry = undefined;
      if (entry.requestId !== undefined && activeControllers.get(entry.requestId) === entry) {
        activeControllers.delete(entry.requestId);
      }
    }
  };
  const rejectOversized = (): void => {
    runControl(() => {
      writeResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: INVALID_REQUEST, message: "Invalid Request: message exceeds maximum size." },
      });
    });
  };
  const queue = createBoundedFrameQueue({
    onFrame: processQueuedFrame,
    maxPendingFrames: DEFAULT_MAX_PENDING_FRAMES,
    maxPendingBytes: DEFAULT_MAX_PENDING_BYTES,
    onPause: () => {
      process.stdin.pause();
    },
    onResume: () => {
      if (!shuttingDown && !stdinEnded) process.stdin.resume();
    },
  });
  const handleIncomingFrame = (frame: Buffer): void => {
    const bytes = frame.length > 0 && frame[frame.length - 1] === 13 ? frame.subarray(0, frame.length - 1) : frame;
    let line: string;
    try {
      line = decoder.decode(bytes);
    } catch {
      runControl(() => {
        writeResponse({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error: invalid UTF-8." } });
      });
      return;
    }
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = parseReturnJson(trimmed, LOCAL_STDIO_MAX_BYTES);
    } catch {
      runControl(() => {
        writeResponse({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error: invalid JSON." } });
      });
      return;
    }
    if (!isRecord(parsed) || parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string" || parsed.method.length === 0) {
      dispatchControl(parsed);
      return;
    }
    const hasId = "id" in parsed && parsed.id !== undefined;
    if (!hasId) {
      if (parsed.method === "notifications/cancelled") {
        const cancelId = isRecord(parsed.params) ? extractCancelKey(parsed.params.requestId) : undefined;
        if (cancelId !== undefined) {
          const target = activeControllers.get(cancelId);
          if (target) {
            target.cancelled = true;
            target.controller.abort();
          }
        }
      }
      return;
    }
    if (CONTROL_PLANE_METHODS.has(parsed.method)) {
      dispatchControl(parsed);
      return;
    }
    const requestId = extractCancelKey(parsed.id);
    const entry: QueuedFrame = { parsed, requestId, controller: new AbortController(), cancelled: false };
    pendingFrames.set(frame, entry);
    if (requestId !== undefined) activeControllers.set(requestId, entry);
    queue.enqueue(frame);
  };
  const framer = createStdioLineFramer({ maxBytes: LOCAL_STDIO_MAX_BYTES, onFrame: handleIncomingFrame, onOversized: rejectOversized });
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdin.pause();
    activeEntry?.controller.abort();
    void (async () => {
      await raceTimeout(Promise.all([queue.drain(), controlChain]), SHUTDOWN_DRAIN_MS);
      await raceTimeout(
        stopActiveUiBridge().catch(() => undefined),
        SHUTDOWN_BRIDGE_MS,
      );
      process.exit(0);
    })();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.stdin.on("data", (chunk: Buffer) => {
    if (!shuttingDown) framer.push(chunk);
  });
  process.stdin.on("end", () => {
    stdinEnded = true;
    if (!shuttingDown) framer.flush();
    void Promise.all([queue.drain(), controlChain]).then(async () => {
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
