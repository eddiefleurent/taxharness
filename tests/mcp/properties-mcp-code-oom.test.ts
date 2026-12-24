import { spawn } from "node:child_process";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CODE_LIMITS, type CodeHost, executeCode, type HostOutcome } from "../../src/mcp/sandbox/code-execute.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function payload(result: Awaited<ReturnType<typeof executeCode>>): Record<string, unknown> {
  return asRecord(result.isError ? JSON.parse(result.content[0]?.text ?? "{}") : result.structuredContent);
}

function delayedLargePayloadHost(delayMs: number, padBytes: number): CodeHost {
  return {
    async call(): Promise<HostOutcome> {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { ok: true, data: { pad: "x".repeat(padBytes) } };
    },
    async search(): Promise<HostOutcome> {
      return { ok: true, data: { matches: [] } };
    },
  };
}

function runBunScript(script: string): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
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
      if (code !== 0) fail(new Error(`bun worker test failed (${code}): ${err}`));
      else done(asRecord(JSON.parse(out)));
    });
  });
}

describe("taxharness_code_execute OOM settlement, teardown, and memory limit checks", () => {
  it("aborts immediately with memory error, preserved logs, and recorded calls when OOM hits during host-call settlement in executeCode", async () => {
    const host = delayedLargePayloadHost(30, 10_000_000);
    const script = `
      console.log("before-call");
      const pending = taxharness.call("taxharness_calculate", { wages: 100 });
      const chunks = [];
      for (let i = 0; i < 120; i++) chunks.push(new Uint8Array(1024 * 1024));
      console.log("awaiting-call");
      return (await pending).pad.length;
    `;
    const started = Date.now();
    const result = await executeCode(script, host, { ...CODE_LIMITS, timeoutMs: 15_000 });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(10_000);
    expect(result.isError).toBe(true);
    expect(payload(result)).toEqual({
      error: "Script exceeded the memory limit.",
      logs: ["before-call", "awaiting-call"],
      calls: [{ name: "taxharness_calculate", ok: true }],
    });
  }, 30_000);

  it("classifies empty errors from 20 MB to 64 MB scripts as Script failed rather than memory limit in executeCode", async () => {
    const host = delayedLargePayloadHost(0, 16);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20, max: 64 }), async (mb) => {
        const result = await executeCode(
          `const buf = new Uint8Array(${mb} * 1024 * 1024);
           console.log("allocated", buf.length);
           throw new Error("");`,
          host,
        );
        expect(result.isError).toBe(true);
        expect(payload(result)).toEqual({ error: "Script failed.", logs: [`allocated ${mb * 1024 * 1024}`], calls: [] });
      }),
      { numRuns: 3 },
    );
  }, 30_000);

  it("returns structured memory error with preserved logs and calls on settlement OOM and classifies 20 MB empty errors in runCodeInWorker", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

      const parse = (r) => (r.isError ? JSON.parse(r.content[0].text) : r.structuredContent);
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      const oomStart = Date.now();
      const oomRes = await runCodeInWorker(
        \`console.log("before-call");
         const pending = taxharness.call("taxharness_calculate", { wages: 100 });
         const chunks = [];
         for (let i = 0; i < 120; i++) chunks.push(new Uint8Array(1024 * 1024));
         console.log("awaiting-call");
         return (await pending).pad.length;\`,
        {
          async call() {
            await wait(30);
            return { ok: true, data: { pad: "x".repeat(10_000_000) } };
          },
          async search() {
            return { ok: true, data: { matches: [] } };
          },
        },
        { ...CODE_LIMITS, timeoutMs: 15_000 },
      );
      const oomElapsed = Date.now() - oomStart;

      const emptyErrRes = await runCodeInWorker(
        \`const buf = new Uint8Array(20 * 1024 * 1024);
         console.log("allocated", buf.length);
         throw new Error("");\`,
        {
          async call() {
            return { ok: true, data: {} };
          },
          async search() {
            return { ok: true, data: { matches: [] } };
          },
        },
      );

      process.stdout.write(JSON.stringify({
        oom: { elapsed: oomElapsed, isError: Boolean(oomRes.isError), payload: parse(oomRes) },
        emptyErr: { isError: Boolean(emptyErrRes.isError), payload: parse(emptyErrRes) },
      }));
    `;
    const report = await runBunScript(script);
    const oom = asRecord(report.oom);
    expect(Number(oom.elapsed)).toBeLessThan(10_000);
    expect(oom.isError).toBe(true);
    expect(oom.payload).toEqual({
      error: "Script exceeded the memory limit.",
      logs: ["before-call", "awaiting-call"],
      calls: [{ name: "taxharness_calculate", ok: true }],
    });

    const emptyErr = asRecord(report.emptyErr);
    expect(emptyErr.isError).toBe(true);
    expect(emptyErr.payload).toEqual({ error: "Script failed.", logs: [`allocated ${20 * 1024 * 1024}`], calls: [] });
  }, 30_000);
});
