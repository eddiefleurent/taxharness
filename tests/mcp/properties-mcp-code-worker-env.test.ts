import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SHARE_ENV } from "node:worker_threads";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CODE_LIMITS, type CodeLimits } from "../../src/mcp/sandbox/code-execute.js";
import { workerOptionsFor } from "../../src/mcp/sandbox/code-sandbox.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function runRuntimeJson(
  executable: string,
  args: readonly string[],
  extraEnv: Record<string, string>,
  cwd: string = process.cwd(),
): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const child = spawn(executable, [...args], { cwd, env: { ...process.env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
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
      if (code !== 0) fail(new Error(`${executable} worker env test failed (${String(code)}): ${err}`));
      else done(asRecord(JSON.parse(out)));
    });
  });
}

describe("QuickJS worker environment isolation", () => {
  it("always returns a fresh empty env object and never SHARE_ENV across arbitrary limits and versions", () => {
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
        expect(bunOptions.env).not.toBe(SHARE_ENV);
        expect(bunOptions.resourceLimits).toBeUndefined();

        const nodeOptions = workerOptionsFor(limits, { node: nodeVer });
        expect(nodeOptions.env).toEqual({});
        expect(nodeOptions.env).not.toBe(SHARE_ENV);
        expect(nodeOptions.resourceLimits?.maxOldGenerationSizeMb).toBeGreaterThanOrEqual(192);
        expect(nodeOptions.resourceLimits?.maxYoungGenerationSizeMb).toBe(48);

        const nodeWithUndefinedBun = workerOptionsFor(limits, { node: nodeVer, bun: undefined });
        expect(nodeWithUndefinedBun).toEqual(nodeOptions);

        expect(bunOptions.env).not.toBe(nodeOptions.env);
        const firstEnv = workerOptionsFor(limits, { node: nodeVer }).env;
        if (firstEnv && typeof firstEnv === "object") firstEnv.LEAKED_TEST_VAR = "mutated";
        expect(workerOptionsFor(limits, { node: nodeVer }).env).toEqual({});
      }),
    );
  });

  it("strips parent secrets and arbitrary env vars from Node workers while keeping QuickJS WASM functional", async () => {
    const nodeOptions = workerOptionsFor(CODE_LIMITS, { node: process.versions.node });
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^TAXHARNESS_RANDOM_SECRET_[A-Z0-9]{6,12}$/),
        fc.stringMatching(/^[a-zA-Z0-9_-]{12,24}$/),
        async (randomKey, randomValue) => {
          const script = `
      const { Worker } = require("node:worker_threads");
      const options = ${JSON.stringify(nodeOptions)};
      new Promise((resolve, reject) => {
        let settled = false;
        const worker = new Worker(
          \`const { parentPort } = require("node:worker_threads");
           (async () => {
             const mod = await import("@jitl/quickjs-ng-wasmfile-release-sync");
             const core = await import("quickjs-emscripten-core");
             const memory = new WebAssembly.Memory({ initial: 256, maximum: 2048 });
             const wasm = await core.newQuickJSWASMModuleFromVariant(core.newVariant(mod.default, { wasmMemory: memory }));
             const runtime = wasm.newRuntime();
             const ctx = runtime.newContext();
             const handle = ctx.unwrapResult(ctx.evalCode("20 + 22"));
             const quickjsResult = ctx.getNumber(handle);
             handle.dispose();
             ctx.dispose();
             runtime.dispose();
             parentPort.postMessage({
               keys: Object.keys(process.env),
               openRouter: process.env.OPENROUTER_API_KEY ?? null,
               pdfPassword: process.env.TAXHARNESS_PDF_PASSWORD ?? null,
               digestSecret: process.env.TAXHARNESS_PATH_DIGEST_SECRET ?? null,
               randomSecret: process.env[${JSON.stringify(randomKey)}] ?? null,
               home: process.env.HOME ?? null,
               path: process.env.PATH ?? null,
               quickjsResult,
             });
           })().catch((err) => {
             process.stderr.write(String(err));
             process.exit(1);
           });\`,
          { eval: true, ...options },
        );
        worker.once("message", (value) => {
          settled = true;
          void worker.terminate();
          resolve(value);
        });
        worker.once("error", (err) => {
          settled = true;
          reject(err);
        });
        worker.once("exit", (code) => {
          if (!settled) reject(new Error("worker exited without message: " + String(code)));
        });
      }).then((snapshot) => {
        process.stdout.write(JSON.stringify(snapshot));
      }).catch((err) => {
        process.stderr.write(String(err));
        process.exit(1);
      });
    `;
          const snapshot = await runRuntimeJson(process.execPath, ["-e", script], {
            OPENROUTER_API_KEY: "dummy-openrouter-value",
            TAXHARNESS_PDF_PASSWORD: "dummy-pdf-password-value",
            TAXHARNESS_PATH_DIGEST_SECRET: "dummy-digest-secret-value",
            [randomKey]: randomValue,
          });
          expect(snapshot).toEqual({
            keys: [],
            openRouter: null,
            pdfPassword: null,
            digestSecret: null,
            randomSecret: null,
            home: null,
            path: null,
            quickjsResult: 42,
          });
        },
      ),
      { numRuns: 2 },
    );
  }, 30_000);

  it("strips parent and dotenv secrets across Bun eval and file-URL workers and keeps runCodeInWorker working", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^TAXHARNESS_BUN_SECRET_[A-Z0-9]{6,12}$/),
        fc.stringMatching(/^[a-zA-Z0-9_-]{12,24}$/),
        async (randomKey, randomValue) => {
          const scratchDir = mkdtempSync(join(tmpdir(), "taxharness-worker-env-"));
          try {
            writeFileSync(
              join(scratchDir, ".env"),
              "OPENROUTER_API_KEY=dotenv-openrouter-value\nTAXHARNESS_DOTENV_SECRET=dotenv-only-secret\n",
            );
            const probeFile = join(scratchDir, "env-probe-worker.ts");
            writeFileSync(
              probeFile,
              `import { parentPort } from "node:worker_threads";
         parentPort?.postMessage({
           processKeys: Object.keys(process.env),
           bunKeys: Object.keys(Bun.env),
           metaKeys: Object.keys(import.meta.env ?? {}),
           openRouter: process.env.OPENROUTER_API_KEY ?? null,
           bunOpenRouter: Bun.env.OPENROUTER_API_KEY ?? null,
           pdfPassword: Bun.env.TAXHARNESS_PDF_PASSWORD ?? null,
           digestSecret: Bun.env.TAXHARNESS_PATH_DIGEST_SECRET ?? null,
           dotenvSecret: Bun.env.TAXHARNESS_DOTENV_SECRET ?? null,
           randomSecret: Bun.env[${JSON.stringify(randomKey)}] ?? null,
         });
        `,
            );
            const codeExecuteUrl = pathToFileURL(join(process.cwd(), "src/mcp/sandbox/code-execute.ts")).href;
            const codeSandboxUrl = pathToFileURL(join(process.cwd(), "src/mcp/sandbox/code-sandbox.ts")).href;
            const probeFileUrl = pathToFileURL(probeFile).href;
            const script = `
        import { Worker } from "node:worker_threads";
        import { CODE_LIMITS } from ${JSON.stringify(codeExecuteUrl)};
        import { runCodeInWorker, workerOptionsFor } from ${JSON.stringify(codeSandboxUrl)};

        const workerOptions = workerOptionsFor(CODE_LIMITS);
        const runProbe = (worker) => new Promise((resolve, reject) => {
          let settled = false;
          worker.once("message", (value) => {
            settled = true;
            void worker.terminate();
            resolve(value);
          });
          worker.once("error", (err) => {
            settled = true;
            reject(err);
          });
          worker.once("exit", (code) => {
            if (!settled) reject(new Error("worker exited without message: " + String(code)));
          });
        });

        const evalSnapshot = await runProbe(new Worker(
          \`const { parentPort } = require("node:worker_threads");
           parentPort.postMessage({
             processKeys: Object.keys(process.env),
             bunKeys: Object.keys(Bun.env),
             metaKeys: Object.keys(import.meta.env ?? {}),
             openRouter: process.env.OPENROUTER_API_KEY ?? null,
             bunOpenRouter: Bun.env.OPENROUTER_API_KEY ?? null,
             pdfPassword: Bun.env.TAXHARNESS_PDF_PASSWORD ?? null,
             digestSecret: Bun.env.TAXHARNESS_PATH_DIGEST_SECRET ?? null,
             dotenvSecret: Bun.env.TAXHARNESS_DOTENV_SECRET ?? null,
             randomSecret: Bun.env[${JSON.stringify(randomKey)}] ?? null,
           });\`,
          { eval: true, ...workerOptions },
        ));

        const fileUrlSnapshot = await runProbe(new Worker(new URL(${JSON.stringify(probeFileUrl)}), workerOptions));

        const execResult = await runCodeInWorker(
          'const r = await taxharness.call("taxharness_calculate", { wages: 21 }); return { value: r.value * 2, hasProcess: typeof process !== "undefined", hasBun: typeof Bun !== "undefined" };',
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
          evalSnapshot,
          fileUrlSnapshot,
          execIsError: Boolean(execResult.isError),
          execResult: execResult.structuredContent,
        }));
      `;
            const report = await runRuntimeJson(
              "bun",
              ["-e", script],
              {
                OPENROUTER_API_KEY: "dummy-openrouter-value",
                TAXHARNESS_PDF_PASSWORD: "dummy-pdf-password-value",
                TAXHARNESS_PATH_DIGEST_SECRET: "dummy-digest-secret-value",
                [randomKey]: randomValue,
              },
              scratchDir,
            );
            const expectedCleanEnv = {
              processKeys: [],
              bunKeys: [],
              metaKeys: [],
              openRouter: null,
              bunOpenRouter: null,
              pdfPassword: null,
              digestSecret: null,
              dotenvSecret: null,
              randomSecret: null,
            };
            expect(report.workerOptions).toEqual({ env: {} });
            expect(report.evalSnapshot).toEqual(expectedCleanEnv);
            expect(report.fileUrlSnapshot).toEqual(expectedCleanEnv);
            expect(report.execIsError).toBe(false);
            expect(report.execResult).toEqual({
              result: { value: 42, hasProcess: false, hasBun: false },
              logs: [],
              calls: [{ name: "taxharness_calculate", ok: true }],
            });
          } finally {
            rmSync(scratchDir, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 2 },
    );
  }, 30_000);
});
