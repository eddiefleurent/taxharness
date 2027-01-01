import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { MCP_LOCAL_SERVER } from "./mcp-server.js";

const record = z.record(z.string(), z.unknown());
const resultSchema = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })).min(1) });
const toolsSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });

type Args = Record<string, unknown>;
export type HeadlessClient = Awaited<ReturnType<typeof startHeadless>>;

export interface StartHeadlessOptions {
  readonly cwd?: string;
  readonly toolMode?: "compact" | "full";
}

export async function startHeadless(dir: string, calls: string[], options: StartHeadlessOptions = {}) {
  const serverScript = MCP_LOCAL_SERVER;
  const child = spawn("bun", [serverScript], {
    cwd: options.cwd ?? process.cwd(),
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      TAXHARNESS_WORKSPACE_DIR: join(dir, "workspaces"),
      TAXHARNESS_MCP_HEADLESS: "1",
      TAXHARNESS_MCP_TOOL_MODE: options.toolMode ?? "full",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  const reader = lines[Symbol.asyncIterator]();
  const closed = new Promise<void>((done) => child.once("close", () => done()));
  let startupError = "";
  child.on("error", (error) => {
    startupError = error.message;
  });
  child.stdin.on("error", (error) => {
    startupError = error.message;
  });
  child.stderr.resume();
  let lastId = 0;
  async function request(method: string, params: Args) {
    const id = ++lastId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const timeout = setTimeout(() => child.kill("SIGKILL"), 45_000);
    try {
      const next = await reader.next();
      if (next.done) throw new Error(startupError || "MCP server closed before replying");
      const response = z.object({ jsonrpc: z.literal("2.0"), id: z.literal(id), result: record }).parse(JSON.parse(next.value));
      return response.result;
    } finally {
      clearTimeout(timeout);
    }
  }
  const stop = async () => {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try {
      await closed;
    } finally {
      clearTimeout(timeout);
      lines.close();
    }
  };
  const kill = async () => {
    child.kill("SIGKILL");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try {
      await closed;
    } finally {
      clearTimeout(timeout);
      lines.close();
    }
  };
  try {
    await request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "headless-tests", version: "1" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const { tools } = toolsSchema.parse(await request("tools/list", {}));
    const toolNames = tools.map((tool) => tool.name);
    const advertisedBridgeTools = toolNames.filter(
      (name) => name === "taxharness_ui_bridge_start" || name === "taxharness_ui_bridge_stop" || name.startsWith("taxharness_ui_bridge_"),
    );
    if (advertisedBridgeTools.length > 0) {
      throw new Error(`Headless tools/list advertised UI bridge tools: ${advertisedBridgeTools.join(", ")}`);
    }
    const available = new Set(toolNames);
    async function rawToolCall(name: string, args: Args) {
      const result = resultSchema.parse(await request("tools/call", { name, arguments: args }));
      const payload = record.parse(JSON.parse(result.content[0]?.text ?? "null"));
      return { isError: Boolean(result.isError), payload };
    }
    async function tool(name: string, args: Args, expectError: boolean) {
      calls.push(name);
      if (name.startsWith("taxharness_ui_bridge_")) throw new Error("UI bridge is forbidden in headless journeys");
      if (!available.has(name)) throw new Error(`Unadvertised stdio tool: ${name}`);
      const { isError, payload } = await rawToolCall(name, args);
      if (isError !== expectError) throw new Error(`${name}: unexpected outcome ${JSON.stringify(payload)}`);
      return payload;
    }
    async function listResources() {
      const result = z
        .object({
          resources: z.array(
            z.object({
              uri: z.string(),
              name: z.string(),
              title: z.string().optional(),
              description: z.string().optional(),
              mimeType: z.string().optional(),
            }),
          ),
        })
        .parse(await request("resources/list", {}));
      return result.resources;
    }
    async function readResource(uri: string) {
      const result = z
        .object({ contents: z.array(z.object({ uri: z.string(), mimeType: z.string().optional(), text: z.string() })).min(1) })
        .parse(await request("resources/read", { uri }));
      const first = result.contents[0];
      if (!first) throw new Error(`Empty resource response for ${uri}`);
      return first;
    }
    return {
      call: (name: string, args: Args) => tool(name, args, false),
      error: (name: string, args: Args) => tool(name, args, true),
      rawToolCall,
      listResources,
      readResource,
      stop,
      kill,
      calls,
      advertisedBridgeTools,
      availableTools: toolNames,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
