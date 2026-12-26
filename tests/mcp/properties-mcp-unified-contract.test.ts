import { describe, expect, it } from "vitest";
import { mcpRoutes } from "../../src/mcp/core/http.js";
import { isRecord } from "../../src/mcp/core/result.js";
import { dispatchToolCall, handleMcpRequest, MCP_TOOLS } from "../../src/mcp/core/server.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { validateStdioToolArgs } from "../../src/mcp/io/stdio-envelope.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";

describe("unified MCP contracts", () => {
  it("advertises the enforced intent boundary and marks local writes in both catalogs", () => {
    for (const headless of [false, true]) {
      const tools = resolveStdioTools(headless);
      expect(new Set(tools.map((t) => t.name)).size).toBe(headless ? 36 : 38);
      for (const tool of tools) {
        const { properties, additionalProperties } = tool.inputSchema;
        expect(additionalProperties, tool.name).toBe(false);
        if (!isRecord(properties)) throw new Error(tool.name);
        if ("intent" in properties) {
          expect(properties.intent).toEqual({ type: "string", maxLength: 200 });
          for (const n of [199, 200, 201]) expect(validateStdioToolArgs(tool, { intent: "a".repeat(n) }).ok).toBe(n <= 200);
        }
        if (["taxharness_interview", "taxharness_check_gaps", "taxharness_txf"].includes(tool.name))
          expect(tool.annotations.readOnlyHint).toBe(false);
      }
    }
  });
  it.each(["before", "after"])("rejects unknown %s fields without reflecting them", async (side) => {
    const data = { input: {} };
    const result = await dispatchLocalReasoningTool("taxharness_diff_returns", {
      before: data,
      after: data,
      [side]: { ...data, "private-key": "sensitive" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain(`${side} accepts only`);
    expect(JSON.stringify(result)).not.toMatch(/private-key|sensitive/);
  });
  it.each(["https://example.org/path", "https://user@example.org", "https://example.org?query", "https://example.org#fragment"])(
    "rejects non-origin URL %s",
    async (origin) => {
      for (const method of ["OPTIONS", "POST"]) {
        const res = await mcpRoutes.request("https://example.org/", { method, headers: { origin } });
        expect(res.status).toBe(403);
        expect(res.headers.has("access-control-allow-origin")).toBe(false);
      }
    },
  );
  it("handles a failed stream without exposing its exception", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("private body"));
      },
    });
    const init = { method: "POST", headers: { "Content-Type": "application/json" }, body, duplex: "half" };
    const res = await mcpRoutes.request(new Request("https://example.org/", init));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("private body");
  });
});

it.each([null, false, 0, "false", []])("rejects malformed tool envelopes and ingest flags (%j)", async (value) => {
  expect(
    handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "taxharness_template", arguments: value } }),
  ).toMatchObject({ error: { code: -32602 } });
  if (typeof value === "boolean") return;
  const reply = await dispatchLocalIngestFiles({ includeInput: value });
  expect(reply.isError).toBe(true);
  expect(JSON.stringify(reply)).toContain("Invalid includeInput");
});

it("rejects undeclared core arguments without echoing keys or values", () => {
  for (const tool of MCP_TOOLS) {
    const reply = dispatchToolCall(tool.name, { "private-key": "private-value" });
    expect(reply.isError, tool.name).toBe(true);
    expect(JSON.stringify(reply)).toContain("Unexpected tool argument");
    expect(JSON.stringify(reply)).not.toMatch(/private-key|private-value/);
  }
});

it("marks deleting, non-replayable and dispatching tools by the strongest effect they can cause", () => {
  const tools = resolveStdioTools(false);
  const hints = (name: string) => [...tools, ...DISCOVERY_TOOLS].find((tool) => tool.name === name)?.annotations;
  expect(hints("taxharness_hub_manage")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  expect(hints("taxharness_submit_extraction")?.idempotentHint).toBe(false);
  expect(tools.some((tool) => tool.annotations.destructiveHint === true)).toBe(true);
  expect(tools.every((tool) => tool.annotations.openWorldHint === false)).toBe(true);
  expect(hints("taxharness_tool_call")).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
  expect(hints("taxharness_code_execute")).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
});

it("names the allowed arguments identically over the core and stdio paths", () => {
  for (const tool of MCP_TOOLS) {
    const core = dispatchToolCall(tool.name, { nope: 1 });
    const stdio = validateStdioToolArgs(tool, { nope: 1 });
    if (stdio.ok) throw new Error(tool.name);
    expect(core).toEqual(stdio.result);
    for (const key of Object.keys(tool.inputSchema.properties ?? {})) expect(JSON.stringify(core)).toContain(key);
  }
});

it("documents the defaults the parser applies", () => {
  const reply = dispatchToolCall("taxharness_calculate", { input: { taxYear: 2025 } });
  expect(reply.structuredContent).toMatchObject({ filingStatus: "mfj", roundingMode: "cents", states: [] });
  const template = dispatchToolCall("taxharness_template", {});
  expect(template.structuredContent).toMatchObject({ filingStatus: "single", state: "none", roundingMode: "wholeDollar" });
});

it("accepts each loopback origin only on its own host and port", async () => {
  const hosts = ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787", "http://localhost:5173"];
  for (const server of hosts) {
    for (const origin of hosts) {
      const res = await mcpRoutes.request(`${server}/`, { method: "OPTIONS", headers: { origin } });
      expect(res.status, `${origin} -> ${server}`).toBe(origin === server ? 204 : 403);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin === server ? origin : null);
    }
    for (const origin of ["null", "", `${server}/`, ` ${server}.evil.example`])
      expect((await mcpRoutes.request(`${server}/`, { method: "OPTIONS", headers: { origin } })).status, origin).toBe(403);
  }
});

it("reports an oversized stream as too large even when cancelling it fails", async () => {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(300 * 1024));
    },
    cancel() {
      throw new Error("cancel failed");
    },
  });
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body, duplex: "half" };
  expect((await mcpRoutes.request(new Request("https://example.org/", init))).status).toBe(413);
});
