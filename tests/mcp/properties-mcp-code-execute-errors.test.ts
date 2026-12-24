import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CodeHost, executeCode } from "../../src/mcp/sandbox/code-execute.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function payload(result: Awaited<ReturnType<typeof executeCode>>): Record<string, unknown> {
  return asRecord(result.isError ? JSON.parse(result.content[0]?.text ?? "{}") : result.structuredContent);
}

interface StdioCall {
  id: number;
  name: string;
  arguments: Record<string, unknown>;
}

async function runStdioCalls(calls: readonly StdioCall[], env: Record<string, string> = {}): Promise<Map<number, Record<string, unknown>>> {
  const stdout = await new Promise<string>((done, fail) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", fail);
    child.on("close", () => done(out));
    child.stdin.end(
      `${calls
        .map((call) =>
          JSON.stringify({ jsonrpc: "2.0", id: call.id, method: "tools/call", params: { name: call.name, arguments: call.arguments } }),
        )
        .join("\n")}\n`,
    );
  });
  const map = new Map<number, Record<string, unknown>>();
  for (const line of stdout.trim().split("\n")) {
    const parsed = asRecord(JSON.parse(line));
    if (typeof parsed.id === "number") map.set(parsed.id, asRecord(parsed.result));
  }
  return map;
}

function parseErrorBody(result: Record<string, unknown> | undefined): Record<string, unknown> {
  const first = Array.isArray(result?.content) ? asRecord(result.content[0]) : {};
  return asRecord(JSON.parse(String(first.text ?? "{}")));
}

const VALID_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
};

describe("taxharness_code_execute structured error details", () => {
  it("preserves hint, scope, available, invalidFields, activeConfirmableWarnings, revision and code across caught and uncaught errors", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "taxharness-code-err-"));
    try {
      const badPdfPath = join(workDir, "not-a-pdf.pdf");
      writeFileSync(badPdfPath, "not-valid-pdf-bytes");
      const calls: StdioCall[] = [
        {
          id: 1,
          name: "taxharness_tool_call",
          arguments: { name: "taxharness_workspace_open", arguments: { workspace: "err-parity", input: VALID_INPUT } },
        },
        {
          id: 2,
          name: "taxharness_tool_call",
          arguments: { name: "taxharness_cross_check", arguments: { input: VALID_INPUT, filedText: "no form lines here" } },
        },
        {
          id: 3,
          name: "taxharness_code_execute",
          arguments: {
            code: `try { await taxharness.cross_check(${JSON.stringify({ input: VALID_INPUT, filedText: "no form lines here" })}); } catch (e) { return { message: e.message, details: e.details }; }`,
          },
        },
        {
          id: 4,
          name: "taxharness_code_execute",
          arguments: {
            code: `return await taxharness.cross_check(${JSON.stringify({ input: VALID_INPUT, filedText: "no form lines here" })});`,
          },
        },
        {
          id: 5,
          name: "taxharness_tool_call",
          arguments: { name: "taxharness_explain_line", arguments: { input: VALID_INPUT, line: "999z" } },
        },
        {
          id: 6,
          name: "taxharness_code_execute",
          arguments: {
            code: `try { await taxharness.explain_line(${JSON.stringify({ input: VALID_INPUT, line: "999z" })}); } catch (e) { return { message: e.message, details: e.details }; }`,
          },
        },
        {
          id: 7,
          name: "taxharness_code_execute",
          arguments: { code: `return await taxharness.explain_line(${JSON.stringify({ input: VALID_INPUT, line: "999z" })});` },
        },
        {
          id: 8,
          name: "taxharness_tool_call",
          arguments: { name: "taxharness_workspace_confirm", arguments: { workspace: "err-parity", confirmWarnings: 123 } },
        },
        {
          id: 9,
          name: "taxharness_code_execute",
          arguments: {
            code: 'try { await taxharness.workspace_confirm({ workspace: "err-parity", confirmWarnings: 123 }); } catch (e) { return { message: e.message, details: e.details }; }',
          },
        },
        {
          id: 10,
          name: "taxharness_code_execute",
          arguments: { code: 'return await taxharness.workspace_confirm({ workspace: "err-parity", confirmWarnings: 123 });' },
        },
        {
          id: 11,
          name: "taxharness_tool_call",
          arguments: { name: "taxharness_workspace_confirm", arguments: { workspace: "err-parity", confirmWarnings: ["NO_SUCH_WARNING"] } },
        },
        {
          id: 12,
          name: "taxharness_code_execute",
          arguments: {
            code: 'try { await taxharness.workspace_confirm({ workspace: "err-parity", confirmWarnings: ["NO_SUCH_WARNING"] }); } catch (e) { return { message: e.message, details: e.details }; }',
          },
        },
        {
          id: 13,
          name: "taxharness_code_execute",
          arguments: {
            code: 'return await taxharness.workspace_confirm({ workspace: "err-parity", confirmWarnings: ["NO_SUCH_WARNING"] });',
          },
        },
        {
          id: 14,
          name: "taxharness_tool_call",
          arguments: {
            name: "taxharness_workspace_confirm",
            arguments: { workspace: "err-parity", unconfirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] },
          },
        },
        {
          id: 15,
          name: "taxharness_code_execute",
          arguments: {
            code: 'try { await taxharness.workspace_confirm({ workspace: "err-parity", unconfirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] }); } catch (e) { return { message: e.message, details: e.details }; }',
          },
        },
        {
          id: 16,
          name: "taxharness_code_execute",
          arguments: {
            code: 'return await taxharness.workspace_confirm({ workspace: "err-parity", unconfirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] });',
          },
        },
        {
          id: 17,
          name: "taxharness_tool_call",
          arguments: { name: "taxharness_second_opinion", arguments: { input: VALID_INPUT, packetPdfPath: badPdfPath } },
        },
        {
          id: 18,
          name: "taxharness_code_execute",
          arguments: {
            code: `try { await taxharness.second_opinion(${JSON.stringify({ input: VALID_INPUT, packetPdfPath: badPdfPath })}); } catch (e) { return { message: e.message, details: e.details }; }`,
          },
        },
        {
          id: 19,
          name: "taxharness_code_execute",
          arguments: {
            code: `return await taxharness.second_opinion(${JSON.stringify({ input: VALID_INPUT, packetPdfPath: badPdfPath })});`,
          },
        },
      ];
      const results = await runStdioCalls(calls, { TAXHARNESS_WORKSPACE_DIR: workDir });
      expect(results.get(1)?.isError).toBeFalsy();

      const readOnlyCases: [number, number, number, string[]][] = [
        [2, 3, 4, ["hint"]],
        [5, 6, 7, ["scope", "available"]],
        [17, 18, 19, ["code"]],
      ];
      for (const [directId, caughtId, uncaughtId, expectedKeys] of readOnlyCases) {
        const direct = parseErrorBody(results.get(directId));
        const caught = asRecord(asRecord(results.get(caughtId)?.structuredContent).result);
        const uncaught = parseErrorBody(results.get(uncaughtId));
        expect(results.get(directId)?.isError).toBe(true);
        expect(results.get(caughtId)?.isError).toBeFalsy();
        expect(results.get(uncaughtId)?.isError).toBe(true);
        for (const key of expectedKeys) expect(direct).toHaveProperty(key);
        expect(caught.message).toBe(direct.error);
        expect(caught.details).toEqual(direct);
        expect(uncaught.error).toBe(`Error: ${String(direct.error)}`);
        expect(uncaught.details).toEqual(direct);
      }

      const mutatingCases: [number, number, number, string[]][] = [
        [8, 9, 10, ["invalidFields"]],
        [11, 12, 13, ["activeConfirmableWarnings"]],
        [14, 15, 16, ["revision"]],
      ];
      for (const [directId, caughtId, uncaughtId, expectedKeys] of mutatingCases) {
        const direct = parseErrorBody(results.get(directId));
        const caught = asRecord(asRecord(results.get(caughtId)?.structuredContent).result);
        const uncaught = parseErrorBody(results.get(uncaughtId));
        expect(results.get(directId)?.isError).toBe(true);
        for (const key of expectedKeys) expect(direct).toHaveProperty(key);
        expect(results.get(caughtId)?.isError).toBeFalsy();
        expect(String(caught.message)).toMatch(/read-only local tools only.*taxharness_tool_call/);
        expect(results.get(uncaughtId)?.isError).toBe(true);
        expect(String(uncaught.error)).toMatch(/read-only local tools only.*taxharness_tool_call/);
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("round-trips arbitrary bounded structured error details on caught and uncaught rejections", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 60 }),
        fc.record({
          code: fc.string({ minLength: 1, maxLength: 20 }),
          revision: fc.nat({ max: 1000 }),
          hint: fc.string({ minLength: 1, maxLength: 40 }),
          issues: fc.array(
            fc.record({ path: fc.string({ minLength: 1, maxLength: 20 }), message: fc.string({ minLength: 1, maxLength: 40 }) }),
            { maxLength: 4 },
          ),
        }),
        async (message, details) => {
          const host: CodeHost = {
            async call() {
              return { ok: false, error: message, details };
            },
            async search() {
              return { ok: true, data: { matches: [] } };
            },
          };
          const caught = await executeCode(
            "try { await taxharness.calculate({}); } catch (e) { return { message: e.message, details: e.details }; }",
            host,
          );
          expect(caught.isError).toBeFalsy();
          expect(payload(caught).result).toEqual({ message, details });

          const uncaught = await executeCode("return await taxharness.calculate({});", host);
          expect(uncaught.isError).toBe(true);
          expect(payload(uncaught).error).toBe(`Error: ${message}`);
          expect(payload(uncaught).details).toEqual(details);
        },
      ),
      { numRuns: 10 },
    );
  }, 30_000);

  it("degrades safely for circular, oversized, deep, DAG, tampered and throwing guest Error.details and oversized host details", async () => {
    const oversizedDetails = { blob: "x".repeat(32 * 1024) };
    const host: CodeHost = {
      async call(name) {
        if (name === "taxharness_oversized") return { ok: false, error: "Too large", details: oversizedDetails };
        return { ok: true, data: {} };
      },
      async search() {
        return { ok: true, data: { matches: [] } };
      },
    };
    const oversizedCaught = await executeCode(
      'try { await taxharness.oversized({}); } catch (e) { return { message: e.message, hasDetails: "details" in e }; }',
      host,
    );
    expect(oversizedCaught.isError).toBeFalsy();
    expect(payload(oversizedCaught).result).toEqual({ message: "Too large", hasDetails: false });

    const heapBefore = process.memoryUsage().heapUsed;
    const hostileScripts = [
      'const e = new Error("cycle"); const d = {}; d.self = d; e.details = d; throw e;',
      'const e = new Error("big"); e.details = { s: "x".repeat(32768) }; throw e;',
      'let x = ["a"]; for (let i = 0; i < 40; i++) x = [x, x]; const e = new Error("dag"); e.details = { x }; throw e;',
      'let o = {}; for (let i = 0; i < 80; i++) o = { n: o }; const e = new Error("deep"); e.details = o; throw e;',
      'const e = new Error("outer-getter"); Object.defineProperty(e, "details", { get() { throw new Error("boom"); } }); throw e;',
      'const e = new Error("inner-getter"); e.details = { get boom() { throw new Error("trap"); } }; throw e;',
      'JSON.stringify = () => "\\"tiny\\""; const e = new Error("tampered"); e.details = { s: "x".repeat(32768) }; throw e;',
      'Object.prototype.toJSON = () => "tiny"; const e = new Error("proto"); e.details = { s: "x".repeat(32768) }; throw e;',
    ];
    for (const code of hostileScripts) {
      const res = await executeCode(code, host);
      expect(res.isError).toBe(true);
      const body = payload(res);
      expect(String(body.error)).toMatch(/^Error: /);
      expect(body).not.toHaveProperty("details");
    }
    const heapDeltaMiB = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    expect(heapDeltaMiB).toBeLessThan(32);
  }, 30_000);

  it("synthesizes error messages from issues payloads, plain string payloads, and falls back when empty", async () => {
    const script = `
      import { toolResult } from "./src/mcp/core/result.ts";
      import { resolveStdioTools } from "./src/mcp/server.ts";
      import { createDiscoveryDispatcher } from "./src/mcp/tool-discovery.ts";

      const registered = resolveStdioTools(false);
      const dispatch = createDiscoveryDispatcher(registered, async (name) => {
        if (name === "taxharness_validate") {
          return { kind: "result", result: toolResult({ ok: false, issues: [{ path: "x", message: "First issue message" }] }, true) };
        }
        if (name === "taxharness_calculate") {
          return { kind: "result", result: { isError: true, content: [{ type: "text", text: "Plain text failure" }] } };
        }
        return { kind: "result", result: toolResult({ ok: false }, true) };
      });
      const run = async (code) => {
        const out = await dispatch("taxharness_code_execute", { code });
        return out.kind === "result" ? out.result : {};
      };
      const issuesRes = await run('try { await taxharness.validate({}); } catch (e) { return { message: e.message, details: e.details }; }');
      const plainRes = await run('try { await taxharness.calculate({}); } catch (e) { return { message: e.message, hasDetails: "details" in e }; }');
      const fallbackRes = await run('try { await taxharness.template({}); } catch (e) { return { message: e.message, details: e.details }; }');
      process.stdout.write(JSON.stringify({
        issues: issuesRes.structuredContent?.result,
        plain: plainRes.structuredContent?.result,
        fallback: fallbackRes.structuredContent?.result,
      }));
    `;
    const stdout = await new Promise<string>((done, fail) => {
      const child = spawn("bun", ["-e", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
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
      child.on("close", (code) => {
        if (code !== 0) fail(new Error(`bun dispatch test failed (${code}): ${err}`));
        else done(out);
      });
    });
    const report = asRecord(JSON.parse(stdout));
    expect(report.issues).toEqual({
      message: "First issue message",
      details: { ok: false, issues: [{ path: "x", message: "First issue message" }] },
    });
    expect(report.plain).toEqual({ message: "Plain text failure", hasDetails: false });
    expect(report.fallback).toEqual({ message: "Tool call failed.", details: { ok: false } });
  }, 30_000);
});
