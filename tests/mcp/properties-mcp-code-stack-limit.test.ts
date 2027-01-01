import { spawn } from "node:child_process";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const STACK_LIMIT_ERROR = "Script exceeded the stack limit.";
const GUEST_STACK_MESSAGE = /stack overflow|maximum call stack size exceeded/i;

const RECURSIONS = [
  "function f() { return f(); } f();",
  "function f() { g(); } function g() { f(); } f();",
  "async function f() { return await f(); } await f();",
  "const f = (n) => 1 + f(n + 1); f(0);",
  "let o = {}; for (let i = 0; i < 100000; i++) o = new Proxy(o, {}); o.x;",
  'JSON.parse("1", function revive() { return JSON.parse("1", revive); });',
] as const;

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

async function runScripts(scripts: readonly string[]): Promise<{ payloads: Record<string, unknown>[]; stderr: string }> {
  const frames = scripts.map((code, index) =>
    JSON.stringify({ jsonrpc: "2.0", id: index, method: "tools/call", params: { name: "taxharness_code_execute", arguments: { code } } }),
  );
  const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((done, fail) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      err += chunk;
    });
    child.on("error", fail);
    child.on("close", () => done({ stdout: out, stderr: err }));
    child.stdin.end(`${frames.join("\n")}\n`);
  });
  const byId = new Map<number, Record<string, unknown>>();
  for (const line of stdout.trim().split("\n")) {
    const response = asRecord(JSON.parse(line));
    const content = asRecord(response.result).content;
    const first = Array.isArray(content) ? asRecord(content[0]) : {};
    if (typeof response.id === "number") byId.set(response.id, asRecord(JSON.parse(String(first.text))));
  }
  return { payloads: scripts.map((_, index) => byId.get(index) ?? {}), stderr };
}

describe("QuickJS stack limit through the worker", () => {
  it("reports runaway guest recursion as a catchable stack error and keeps serving", async () => {
    await fc.assert(
      fc.asyncProperty(fc.shuffledSubarray([...RECURSIONS], { minLength: RECURSIONS.length }), async (shapes) => {
        const scripts = shapes.flatMap((body) => [body, `try { ${body} } catch (e) { return String(e); }`, "return 7;"]);
        const { payloads, stderr } = await runScripts(scripts);
        for (const [index, body] of shapes.entries()) {
          const [uncaught, caught, next] = payloads.slice(index * 3, index * 3 + 3);
          expect(uncaught?.error, body).toBe(STACK_LIMIT_ERROR);
          expect(caught?.error, body).toBeUndefined();
          expect(caught?.result, body).toMatch(GUEST_STACK_MESSAGE);
          expect(next?.result, body).toBe(7);
        }
        expect(stderr).not.toContain("Aborted(");
      }),
      { numRuns: 2 },
    );
  }, 60_000);

  it("preserves script errors whose message merely resembles a stack overflow", async () => {
    const recursion = "function f() { return f(); } f();";
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("maximum call stack size exceeded", "stack overflow", "Maximum call stack size exceeded"),
        async (message) => {
          const spoof = `throw new Error(${JSON.stringify(message)});`;
          const { payloads, stderr } = await runScripts([recursion, spoof, "return 7;"]);
          expect(payloads[0]?.error).toBe(STACK_LIMIT_ERROR);
          expect(payloads[1]?.error).toBe(`Error: ${message}`);
          expect(payloads[2]?.result).toBe(7);
          expect(stderr).not.toContain("Aborted(");
        },
      ),
      { numRuns: 2 },
    );
  }, 60_000);
});
