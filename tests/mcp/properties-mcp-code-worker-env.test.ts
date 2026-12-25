import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CODE_LIMITS, type CodeLimits } from "../../src/mcp/sandbox/code-execute.js";
import { workerOptionsFor } from "../../src/mcp/sandbox/code-sandbox.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function runBunWithEnv(script: string, extraEnv: Record<string, string>): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const child = spawn("bun", ["-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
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
      if (code !== 0) fail(new Error(`bun worker env test failed (${code}): ${err}`));
      else done(asRecord(JSON.parse(out)));
    });
  });
}

describe("QuickJS worker environment isolation", () => {
  it("always returns an empty env object for both Bun and Node version maps across arbitrary limits", () => {
    const limitsArb: fc.Arbitrary<CodeLimits> = fc
      .record({
        timeoutMs: fc.integer({ min: 100, max: 30_000 }),
        memoryBytes: fc.integer({ min: 1024 * 1024, max: 512 * 1024 * 1024 }),
        maxCalls: fc.integer({ min: 1, max: 100 }),
        maxResultBytes: fc.integer({ min: 1024, max: 256 * 1024 }),
      })
      .map((overrides) => ({ ...CODE_LIMITS, ...overrides }));
    const versionArb = fc.stringMatching(/^[0-9]+\.[0-9]+\.[0-9]+$/);
    fc.assert(
      fc.property(limitsArb, versionArb, versionArb, (limits, nodeVer, bunVer) => {
        const bunOptions = workerOptionsFor(limits, { node: nodeVer, bun: bunVer });
        expect(bunOptions).toEqual({ env: {} });
        expect(bunOptions.resourceLimits).toBeUndefined();

        const nodeOptions = workerOptionsFor(limits, { node: nodeVer });
        expect(nodeOptions.env).toEqual({});
        expect(nodeOptions.resourceLimits?.maxOldGenerationSizeMb).toBeGreaterThanOrEqual(192);
        expect(nodeOptions.resourceLimits?.maxYoungGenerationSizeMb).toBe(48);
        expect(bunOptions.env).not.toBe(nodeOptions.env);
      }),
    );
  });

  it("strips parent secret environment variables from Node worker threads", async () => {
    const prevOpenRouter = process.env.OPENROUTER_API_KEY;
    const prevPdfPassword = process.env.TAXHARNESS_PDF_PASSWORD;
    process.env.OPENROUTER_API_KEY = "dummy-openrouter-value";
    process.env.TAXHARNESS_PDF_PASSWORD = "dummy-pdf-password-value";
    try {
      const options = workerOptionsFor(CODE_LIMITS, { node: process.versions.node });
      const snapshot = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const worker = new Worker(
          `const { parentPort } = require("node:worker_threads");
           parentPort.postMessage({
             keys: Object.keys(process.env),
             openRouter: process.env.OPENROUTER_API_KEY ?? null,
             pdfPassword: process.env.TAXHARNESS_PDF_PASSWORD ?? null,
           });`,
          { eval: true, ...options },
        );
        worker.once("message", (value) => {
          void worker.terminate();
          resolve(asRecord(value));
        });
        worker.once("error", reject);
      });
      expect(snapshot).toEqual({ keys: [], openRouter: null, pdfPassword: null });
    } finally {
      if (prevOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevOpenRouter;
      if (prevPdfPassword === undefined) delete process.env.TAXHARNESS_PDF_PASSWORD;
      else process.env.TAXHARNESS_PDF_PASSWORD = prevPdfPassword;
    }
  }, 30_000);

  it("strips parent secret environment variables in Bun workers and keeps runCodeInWorker working", async () => {
    const script = `
      import { Worker } from "node:worker_threads";
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker, workerOptionsFor } from "./src/mcp/sandbox/code-sandbox.ts";

      const workerOptions = workerOptionsFor(CODE_LIMITS);
      const envSnapshot = await new Promise((resolve, reject) => {
        const worker = new Worker(
          \`const { parentPort } = require("node:worker_threads");
           parentPort.postMessage({
             keys: Object.keys(process.env),
             bunOpenRouter: Bun.env.OPENROUTER_API_KEY ?? null,
             bunPdfPassword: Bun.env.TAXHARNESS_PDF_PASSWORD ?? null,
           });\`,
          { eval: true, ...workerOptions },
        );
        worker.once("message", (value) => {
          void worker.terminate();
          resolve(value);
        });
        worker.once("error", reject);
      });

      const execResult = await runCodeInWorker(
        'const r = await taxharness.call("taxharness_calculate", { wages: 21 }); return r.value * 2;',
        {
          async call() {
            return { ok: true, data: { value: 21 } };
          },
          async search() {
            return { ok: true, data: { matches: [] } };
          },
        },
      );

      process.stdout.write(JSON.stringify({
        workerOptions,
        envSnapshot,
        execIsError: Boolean(execResult.isError),
        execResult: execResult.structuredContent,
      }));
    `;
    const report = await runBunWithEnv(script, {
      OPENROUTER_API_KEY: "dummy-openrouter-value",
      TAXHARNESS_PDF_PASSWORD: "dummy-pdf-password-value",
    });
    expect(report.workerOptions).toEqual({ env: {} });
    expect(report.envSnapshot).toEqual({ keys: [], bunOpenRouter: null, bunPdfPassword: null });
    expect(report.execIsError).toBe(false);
    expect(report.execResult).toEqual({ result: 42, logs: [], calls: [{ name: "taxharness_calculate", ok: true }] });
  }, 30_000);
});
