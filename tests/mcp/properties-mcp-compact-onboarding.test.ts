import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";
import { getMcpPrompt, MCP_PROMPTS } from "../../src/mcp/core/prompts.js";
import { readMcpResource, WORKSPACE_GUIDE_URI } from "../../src/mcp/core/resources.js";
import type { JsonRpcSuccessResponse } from "../../src/mcp/core/server.js";
import { app } from "../../src/server/app.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const ALL_PROMPT_NAMES = [
  "tax_interview",
  "cross_check_1040",
  "file_return",
  "folder_to_filed",
  "roll_forward_review",
  "second_opinion_reconcile",
] as const;

const DISCOVERY_TOOL_NAMES = ["taxharness_tool_search", "taxharness_tool_call", "taxharness_code_execute"] as const;

function rpc(id: number, method: string, params?: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
}

function runStdio(
  lines: readonly string[],
  options: { args?: readonly string[]; env?: Record<string, string> } = {},
): Promise<{ responses: JsonRpcSuccessResponse[]; stderr: string; exitCode: number | null }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, ...(options.args ?? [])], {
      cwd: process.cwd(),
      env: options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", (exitCode) => {
      const responses = stdout
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as JsonRpcSuccessResponse);
      resolvePromise({ responses, stderr, exitCode });
    });
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}

async function postHttpMcp(body: Record<string, unknown>): Promise<JsonRpcSuccessResponse> {
  const response = await app.fetch(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }),
    {},
  );
  expect(response.status).toBe(200);
  return (await response.json()) as JsonRpcSuccessResponse;
}

function resourceText(response: JsonRpcSuccessResponse): string {
  const result = response.result as { contents: Array<{ text: string }> };
  return result.contents[0]?.text ?? "";
}

function promptText(response: JsonRpcSuccessResponse): string {
  const result = response.result as { messages: Array<{ content: { text: string } }> };
  return result.messages.map((message) => message.content.text).join("\n");
}

function instructionsText(response: JsonRpcSuccessResponse): string {
  return String((response.result as { instructions?: unknown }).instructions ?? "");
}

function expectCompactGuidance(text: string): void {
  for (const toolName of DISCOVERY_TOOL_NAMES) {
    expect(text).toContain(toolName);
  }
  expect(text).toContain("names: [...]");
  expect(text).toContain("argKeys");
  expect(text).toContain('detail: "full"');
  expect(text).toContain("includeSchema: true");
  expect(text).toContain("taxharness_workspace_patch");
}

function expectNoCompactGuidance(text: string): void {
  for (const toolName of DISCOVERY_TOOL_NAMES) {
    expect(text).not.toContain(toolName);
  }
}

describe("compact-mode onboarding alignment", () => {
  it("aligns initialize, server/discover, guides, and all six prompts in default compact stdio mode", async () => {
    expect(MCP_PROMPTS.map((prompt) => prompt.name)).toEqual([...ALL_PROMPT_NAMES]);

    const lines = [
      rpc(1, "initialize", { protocolVersion: "2025-11-25" }),
      rpc(2, "server/discover"),
      rpc(3, "tools/list"),
      rpc(4, "resources/read", { uri: WORKSPACE_GUIDE_URI }),
      rpc(5, "resources/read", { uri: "taxharness://guides/interview" }),
      rpc(6, "resources/read", { uri: "taxharness://guides/filing" }),
      rpc(7, "resources/read", { uri: "taxharness://catalog" }),
      ...ALL_PROMPT_NAMES.map((name, index) => rpc(10 + index, "prompts/get", { name, arguments: { taxYear: 2025 } })),
    ];

    const { responses, stderr, exitCode } = await runStdio(lines);
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    const byId = new Map(responses.map((response) => [response.id, response]));

    const initInstructions = instructionsText(byId.get(1)!);
    const discoverInstructions = instructionsText(byId.get(2)!);
    expectCompactGuidance(initInstructions);
    expect(initInstructions).toContain(WORKSPACE_GUIDE_URI);
    expect(discoverInstructions).toBe(initInstructions);

    const listedTools = (byId.get(3)!.result as { tools: Array<{ name: string }> }).tools;
    expect(listedTools.map((tool) => tool.name)).toEqual([...DISCOVERY_TOOL_NAMES]);
    expect(Buffer.byteLength(JSON.stringify(listedTools))).toBeLessThanOrEqual(4_500);

    const workspaceGuide = resourceText(byId.get(4)!);
    expectCompactGuidance(workspaceGuide);
    expect(workspaceGuide.indexOf("taxharness_tool_call")).toBeLessThan(workspaceGuide.indexOf("taxharness_workspace_patch"));
    expect(workspaceGuide).toContain("taxharness_ui_bridge_start");

    const interviewGuide = resourceText(byId.get(5)!);
    expectCompactGuidance(interviewGuide);
    expect(interviewGuide.indexOf("taxharness_tool_call")).toBeLessThan(interviewGuide.indexOf("taxharness_template"));

    const filingGuide = resourceText(byId.get(6)!);
    expectCompactGuidance(filingGuide);
    expect(filingGuide.indexOf("taxharness_tool_call")).toBeLessThan(filingGuide.indexOf("taxharness_validate"));

    const catalogJson = JSON.parse(resourceText(byId.get(7)!)) as { tools: string[] };
    expect(catalogJson.tools).toContain("taxharness_calculate");

    for (const [index, name] of ALL_PROMPT_NAMES.entries()) {
      const text = promptText(byId.get(10 + index)!);
      expectCompactGuidance(text);
      expect(text, name).not.toContain("If tools/list shows");
      expect(text.indexOf("taxharness_tool_call"), name).toBeLessThan(text.indexOf("Step 1"));
    }
  });

  it("omits compact-mode boilerplate across all onboarding surfaces in --tool-mode=full stdio sessions", async () => {
    const lines = [
      rpc(1, "initialize", { protocolVersion: "2025-11-25" }),
      rpc(2, "server/discover"),
      rpc(3, "resources/read", { uri: WORKSPACE_GUIDE_URI }),
      rpc(4, "resources/read", { uri: "taxharness://guides/interview" }),
      rpc(5, "resources/read", { uri: "taxharness://guides/filing" }),
      ...ALL_PROMPT_NAMES.map((name, index) => rpc(10 + index, "prompts/get", { name, arguments: { taxYear: 2025 } })),
    ];

    const { responses, stderr, exitCode } = await runStdio(lines, { args: ["--tool-mode=full"] });
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    const byId = new Map(responses.map((response) => [response.id, response]));

    const initInstructions = instructionsText(byId.get(1)!);
    const discoverInstructions = instructionsText(byId.get(2)!);
    expect(initInstructions).toContain(WORKSPACE_GUIDE_URI);
    expect(initInstructions).toContain("taxharness_workspace_open");
    expectNoCompactGuidance(initInstructions);
    expect(discoverInstructions).toBe(initInstructions);

    for (const id of [3, 4, 5]) {
      expectNoCompactGuidance(resourceText(byId.get(id)!));
    }

    for (const [index, name] of ALL_PROMPT_NAMES.entries()) {
      const text = promptText(byId.get(10 + index)!);
      expectNoCompactGuidance(text);
      expect(text, name).toContain("Step 1");
    }
  });

  it("prepends compact dispatch guidance in headless compact stdio without leaking UI bridge instructions", async () => {
    const lines = [
      rpc(1, "initialize", { protocolVersion: "2025-11-25" }),
      rpc(2, "server/discover"),
      rpc(3, "resources/read", { uri: WORKSPACE_GUIDE_URI }),
      ...ALL_PROMPT_NAMES.map((name, index) => rpc(10 + index, "prompts/get", { name, arguments: { taxYear: 2025 } })),
    ];

    const { responses, stderr, exitCode } = await runStdio(lines, { args: ["--no-ui-bridge"] });
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    const byId = new Map(responses.map((response) => [response.id, response]));

    expectCompactGuidance(instructionsText(byId.get(1)!));
    expectCompactGuidance(instructionsText(byId.get(2)!));

    const workspaceGuide = resourceText(byId.get(3)!);
    expectCompactGuidance(workspaceGuide);
    expect(workspaceGuide.indexOf("taxharness_tool_call")).toBeLessThan(workspaceGuide.indexOf("taxharness_workspace_patch"));
    expect(workspaceGuide).not.toMatch(/ui bridge|taxharness_ui_bridge_|browser review/i);

    for (const [index, name] of ALL_PROMPT_NAMES.entries()) {
      const text = promptText(byId.get(10 + index)!);
      expectCompactGuidance(text);
      expect(text, name).not.toContain("If tools/list shows");
    }
  });

  it("omits compact-mode notes across initialize, server/discover, guides, and all six prompts over HTTP MCP", async () => {
    const init = await postHttpMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    const discover = await postHttpMcp({ jsonrpc: "2.0", id: 2, method: "server/discover" });
    expectNoCompactGuidance(instructionsText(init));
    expect(instructionsText(init)).not.toContain(WORKSPACE_GUIDE_URI);
    expect(instructionsText(discover)).toBe(instructionsText(init));

    for (const uri of ["taxharness://guides/interview", "taxharness://guides/filing"]) {
      const res = await postHttpMcp({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri } });
      expectNoCompactGuidance(resourceText(res));
    }

    for (const name of ALL_PROMPT_NAMES) {
      const res = await postHttpMcp({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name, arguments: { taxYear: 2025 } } });
      expectNoCompactGuidance(promptText(res));
    }
  });

  it("documents both Second Opinion PDF years in the local workspace guide", () => {
    const guide = readMcpResource(WORKSPACE_GUIDE_URI, true);
    expect(guide.ok).toBe(true);
    if (guide.ok) expect(guide.content.text).toMatch(/packetPdfPath[^.]*2025 or 2026 AcroForm PDF/);
  });

  it("preserves backward-compatible defaults for direct readMcpResource and getMcpPrompt callers", () => {
    const defaultWorkspace = readMcpResource(WORKSPACE_GUIDE_URI, true, false);
    expect(defaultWorkspace.ok).toBe(true);
    if (defaultWorkspace.ok) expectNoCompactGuidance(defaultWorkspace.content.text);

    const compactHeadlessWorkspace = readMcpResource(WORKSPACE_GUIDE_URI, true, true, true);
    expect(compactHeadlessWorkspace.ok).toBe(true);
    if (compactHeadlessWorkspace.ok) {
      expectCompactGuidance(compactHeadlessWorkspace.content.text);
      expect(compactHeadlessWorkspace.content.text).not.toContain("taxharness_ui_bridge_");
    }

    for (const name of ALL_PROMPT_NAMES) {
      const omitted = getMcpPrompt(name, { taxYear: 2025 });
      const active = getMcpPrompt(name, { taxYear: 2025 }, true);
      const disabled = getMcpPrompt(name, { taxYear: 2025 }, false);
      expect(omitted.ok && active.ok && disabled.ok).toBe(true);
      if (!omitted.ok || !active.ok || !disabled.ok) continue;

      const omittedText = omitted.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
      const activeText = active.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
      const disabledText = disabled.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");

      expect(omittedText, name).toContain("If tools/list shows");
      expectCompactGuidance(omittedText);
      expect(activeText, name).not.toContain("If tools/list shows");
      expectCompactGuidance(activeText);
      expectNoCompactGuidance(disabledText);
    }
  });
});
