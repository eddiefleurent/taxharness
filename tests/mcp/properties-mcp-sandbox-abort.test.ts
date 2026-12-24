import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";
import { buildOpenRouterIngestDeps } from "../../src/pipeline/index.js";

const tempDirs: string[] = [];
const savedKey = process.env.OPENROUTER_API_KEY;

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-abort-test-"));
  tempDirs.push(dir);
  return dir;
}

async function createSamplePdf(filePath: string, text: string): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage();
  page.drawText(text, { x: 40, y: 700, size: 12, font });
  writeFileSync(filePath, await doc.save());
}

function runBunScript(script: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn("bun", ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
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
    child.on("error", fail);
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (savedKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = savedKey;
});

describe("sandbox AbortSignal propagation properties", () => {
  it("aborts in-flight host calls across timeout, normal completion, and discovery dispatch without unhandled rejections", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";
      import { resolveStdioTools } from "./src/mcp/server.ts";
      import { createDiscoveryDispatcher } from "./src/mcp/tool-discovery.ts";

      let unhandled = null;
      process.on("unhandledRejection", (reason) => { unhandled = String(reason); });

      const scenarios = [
        { name: "timeout", code: 'return await taxharness.call("taxharness_calculate", {});', timeoutMs: 500, hang: true },
        { name: "returnWithHungUnawaited", code: 'taxharness.call("taxharness_calculate", {}); return "ok";', timeoutMs: 500, hang: true },
        { name: "throwWithHungUnawaited", code: 'taxharness.call("taxharness_calculate", {}); throw new Error("boom");', timeoutMs: 500, hang: true },
        { name: "normalCompletion", code: 'return await taxharness.call("taxharness_calculate", {});', timeoutMs: 5_000, hang: false },
      ];

      const workerResults = [];
      for (const scenario of scenarios) {
        let seenSignal = null;
        let abortedEvent = false;
        const host = {
          call: (_name, _args, signal) => new Promise((resolve, reject) => {
            seenSignal = signal ?? null;
            if (!scenario.hang) {
              setTimeout(() => resolve({ ok: true, data: { done: true } }), 20);
              return;
            }
            if (signal?.aborted) {
              abortedEvent = true;
              reject(new Error("already aborted"));
              return;
            }
            signal?.addEventListener("abort", () => {
              abortedEvent = true;
              reject(new Error("aborted"));
            }, { once: true });
          }),
          search: async () => ({ ok: true, data: {} }),
        };
        const res = await runCodeInWorker(scenario.code, host, { ...CODE_LIMITS, timeoutMs: scenario.timeoutMs });
        workerResults.push({
          name: scenario.name,
          isError: Boolean(res.isError),
          hadSignal: seenSignal instanceof AbortSignal,
          abortedAtResolve: seenSignal?.aborted === true,
          abortedEvent: scenario.hang ? abortedEvent : true,
        });
      }

      let dispatchedSignal = null;
      let dispatchAborted = false;
      const registered = resolveStdioTools(true);
      const discovery = createDiscoveryDispatcher(
        registered,
        async (_name, _args, _params, signal) => {
          dispatchedSignal = signal ?? null;
          return await new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              dispatchAborted = true;
              reject(new Error("dispatch aborted"));
            }, { once: true });
          });
        },
        { ...CODE_LIMITS, timeoutMs: 500 },
      );

      const discoveryOutcome = await discovery("taxharness_code_execute", {
        code: 'return await taxharness.call("taxharness_ingest_files", { paths: ["/tmp/demo.pdf"] });',
      });
      await new Promise((done) => setTimeout(done, 50));

      console.log(JSON.stringify({
        workerResults,
        discoveryKind: discoveryOutcome.kind,
        discoveryHadSignal: dispatchedSignal instanceof AbortSignal,
        discoverySignalAborted: dispatchedSignal?.aborted === true,
        dispatchAborted,
        unhandled,
      }));
      process.exit(0);
    `;
    const run = await runBunScript(script);
    expect(run.code, run.stderr).toBe(0);
    const out = JSON.parse(run.stdout.trim());
    expect(out.unhandled).toBeNull();
    expect(out.workerResults).toEqual([
      { name: "timeout", isError: true, hadSignal: true, abortedAtResolve: true, abortedEvent: true },
      { name: "returnWithHungUnawaited", isError: true, hadSignal: true, abortedAtResolve: true, abortedEvent: true },
      { name: "throwWithHungUnawaited", isError: true, hadSignal: true, abortedAtResolve: true, abortedEvent: true },
      { name: "normalCompletion", isError: false, hadSignal: true, abortedAtResolve: true, abortedEvent: true },
    ]);
    expect(out.discoveryKind).toBe("result");
    expect(out.discoveryHadSignal).toBe(true);
    expect(out.discoverySignalAborted).toBe(true);
    expect(out.dispatchAborted).toBe(true);
  }, 30_000);

  it("threads AbortSignal through buildOpenRouterIngestDeps, dispatchLocalIngestFiles, and OpenRouter fetch", async () => {
    const controller = new AbortController();
    const deps = buildOpenRouterIngestDeps(
      { OPENROUTER_API_KEY: "sk-or-test-abort" },
      { filingStatus: "single", state: "CA", signal: controller.signal },
    );
    expect(deps.signal).toBe(controller.signal);
    expect(deps.decisionsConfig.signal).toBe(controller.signal);
    expect(deps.extractorConfig.signal).toBe(controller.signal);

    const dir = makeTempDir();
    const pdfPath = join(dir, "w2.pdf");
    const outputPath = join(dir, "out.json");
    await createSamplePdf(pdfPath, "Form W-2 Wage and Tax Statement 2025 Employer Wages 50000");
    process.env.OPENROUTER_API_KEY = "sk-or-test-abort";

    const abortController = new AbortController();
    let fetchSignalAborted = false;
    let fetchStarted!: () => void;
    const fetchStartedPromise = new Promise<void>((done) => {
      fetchStarted = done;
    });

    const fetchImpl: typeof fetch = (_input, init) => {
      fetchStarted();
      return new Promise((_resolve, reject) => {
        const reqSignal = init?.signal;
        if (reqSignal?.aborted) {
          fetchSignalAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        reqSignal?.addEventListener(
          "abort",
          () => {
            fetchSignalAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    };

    const ingestPromise = dispatchLocalIngestFiles(
      { paths: [pdfPath], useByokAi: true, outputPath },
      { byokTransport: { fetchImpl }, signal: abortController.signal },
    );

    await fetchStartedPromise;
    abortController.abort();
    const result = await ingestPromise;

    expect(result.isError).toBe(true);
    expect(fetchSignalAborted).toBe(true);
    expect(existsSync(outputPath)).toBe(false);
  }, 30_000);

  it("short-circuits stdio tool dispatch when invoked with an already-aborted signal", async () => {
    const registered = resolveStdioTools(true);
    const dispatcher = createStdioToolDispatcher(true, new Map(registered.map((tool) => [tool.name, tool])));
    const controller = new AbortController();
    controller.abort();

    const outcome = await dispatcher("taxharness_template", {}, undefined, controller.signal);
    expect(outcome.kind).toBe("result");
    if (outcome.kind === "result") {
      const res = outcome.result as { isError?: boolean; content: Array<{ text: string }> };
      expect(res.isError).toBe(true);
      expect(JSON.parse(res.content[0]?.text ?? "{}")).toEqual({ error: "Tool call aborted." });
    }
  });
});
