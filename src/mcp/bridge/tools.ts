import { defaultWorkspaceRoot, resolveWorkspaceRef } from "../../workspace/store.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { isRecord, toolResult } from "../core/result.js";
import { WORKSPACE_PROPERTY } from "../workspace/defs.js";
import { bridgeLaunchUrl, configuredUiOrigins, normalizeUiOrigin, startUiBridge, type UiBridge } from "./ui-bridge.js";

const DEFAULT_LAUNCH_ORIGIN = "http://127.0.0.1:8787";
const LOCAL_ONLY = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const UI_BRIDGE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "taxharness_ui_bridge_start",
    title: "Start UI bridge",
    description: "Serve workspace on 127.0.0.1; token/uiUrl",
    inputSchema: {
      type: "object",
      properties: { workspace: WORKSPACE_PROPERTY, port: { type: "integer", minimum: 0, maximum: 65535 }, uiOrigin: { type: "string" } },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: LOCAL_ONLY,
  },
  {
    name: "taxharness_ui_bridge_stop",
    title: "Stop UI bridge",
    description: "Stop UI bridge; revoke token",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: LOCAL_ONLY,
  },
];

export const UI_BRIDGE_TOOL_NAMES: ReadonlySet<string> = new Set(UI_BRIDGE_TOOLS.map((tool) => tool.name));

let active: UiBridge | null = null;

function describe(bridge: UiBridge, uiOrigin: string, started: boolean) {
  return {
    started,
    workspace: bridge.workspace,
    bridgeUrl: bridge.url,
    uiUrl: bridgeLaunchUrl(bridge, uiOrigin),
    allowedOrigins: bridge.origins,
    note: "uiUrl carries the bridge token after #, which browsers never send to a server. Share it only with the user on this machine.",
  };
}

export async function stopActiveUiBridge(): Promise<void> {
  if (!active) return;
  const closing = active;
  await closing.close();
  if (active === closing) active = null;
}

export async function dispatchUiBridgeTool(name: string, rawArgs: unknown, root = defaultWorkspaceRoot()): Promise<McpToolCallResult> {
  const args = isRecord(rawArgs) ? rawArgs : {};
  if (name === "taxharness_ui_bridge_stop") {
    if (!active) return toolResult({ stopped: false, note: "No UI bridge is running." });
    const closing = active;
    await stopActiveUiBridge();
    return toolResult({ stopped: true, workspace: closing.workspace });
  }
  if (name !== "taxharness_ui_bridge_start") return toolResult({ error: "Unknown UI bridge tool." }, true);
  const origins = configuredUiOrigins();
  const uiOrigin = args.uiOrigin === undefined ? DEFAULT_LAUNCH_ORIGIN : normalizeUiOrigin(args.uiOrigin);
  if (!uiOrigin || !origins.includes(uiOrigin))
    return toolResult({ error: "uiOrigin must be an allowed loopback origin.", allowedOrigins: origins }, true);
  if (active) {
    const requested = resolveWorkspaceRef(args.workspace, root);
    if (!requested.ok) return toolResult({ error: requested.error }, true);
    if (requested.value.dir === active.dir) {
      if (args.port !== undefined && args.port !== 0 && args.port !== active.port)
        return toolResult({ error: "The UI bridge is already running on another port; stop it first.", port: active.port }, true);
      return toolResult(describe(active, uiOrigin, false));
    }
    return toolResult({ error: "A UI bridge is already running for another workspace; stop it first.", workspace: active.workspace }, true);
  }
  const started = await startUiBridge({ workspace: args.workspace, root, port: args.port, origins });
  if (!started.ok) return toolResult({ error: started.error }, true);
  active = started.bridge;
  return toolResult(describe(started.bridge, uiOrigin, true));
}
