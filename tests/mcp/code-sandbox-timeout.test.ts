import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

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

describe("QuickJS sandbox timeout with hung host calls", () => {
  it("resolves promptly at the deadline even when a host tool call hangs indefinitely or rejects late", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

      let unhandled = null;
      process.on("unhandledRejection", (reason) => { unhandled = String(reason); });

      const hungHost = {
        call: () => new Promise(() => undefined),
        search: () => new Promise(() => undefined),
      };
      const t0 = Date.now();
      const hungResult = await runCodeInWorker(
        'return await taxharness.call("taxharness_calculate", {});',
        hungHost,
        { ...CODE_LIMITS, timeoutMs: 500 },
      );
      const hungElapsedMs = Date.now() - t0;

      let rejectLater;
      const slowRejectHost = {
        call: () => new Promise((_, reject) => { rejectLater = reject; }),
        search: async () => ({ ok: true, data: {} }),
      };
      const rejectResult = await runCodeInWorker(
        'return await taxharness.call("taxharness_calculate", {});',
        slowRejectHost,
        { ...CODE_LIMITS, timeoutMs: 500 },
      );
      rejectLater(new Error("late host failure"));
      await new Promise((done) => setTimeout(done, 50));

      console.log(JSON.stringify({
        hungError: JSON.parse(hungResult.content[0]?.text ?? "{}").error,
        hungIsError: hungResult.isError,
        hungElapsedMs,
        rejectError: JSON.parse(rejectResult.content[0]?.text ?? "{}").error,
        rejectIsError: rejectResult.isError,
        unhandled,
      }));
      process.exit(0);
    `;
    const run = await runBunScript(script);
    expect(run.code, run.stderr).toBe(0);
    const out = JSON.parse(run.stdout.trim());
    expect(out.hungIsError).toBe(true);
    expect(out.hungError).toBe("Script stopped at the time limit.");
    expect(out.hungElapsedMs).toBeLessThan(10_000);
    expect(out.rejectIsError).toBe(true);
    expect(out.rejectError).toBe("Script stopped at the time limit.");
    expect(out.unhandled).toBeNull();
  }, 30_000);

  it("does not charge worker start-up against the script's time limit", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";
      let called = 0;
      const host = {
        call: async () => { called += 1; return { ok: true, data: {} }; },
        search: async () => ({ ok: true, data: {} }),
      };
      const pending = runCodeInWorker('return await taxharness.call("taxharness_calculate", {});', host, { ...CODE_LIMITS, timeoutMs: 500 });
      const until = Date.now() + 1_500;
      while (Date.now() < until);
      await pending;
      console.log(JSON.stringify({ called }));
      process.exit(0);
    `;
    const run = await runBunScript(script);
    expect(run.code, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({ called: 1 });
  }, 30_000);

  it("aborts the in-flight host.call signal before runCodeInWorker resolves on timeout", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

      let unhandled = null;
      process.on("unhandledRejection", (reason) => { unhandled = String(reason); });

      let observedSignal = null;
      let abortedBeforeResolve = false;
      let abortEventFired = false;
      const host = {
        call: (_name, _args, signal) => new Promise((_resolve, reject) => {
          observedSignal = signal ?? null;
          signal?.addEventListener("abort", () => {
            abortEventFired = true;
            reject(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        }),
        search: async () => ({ ok: true, data: {} }),
      };

      const result = await runCodeInWorker(
        'return await taxharness.call("taxharness_calculate", {});',
        host,
        { ...CODE_LIMITS, timeoutMs: 500 },
      );
      abortedBeforeResolve = observedSignal?.aborted === true;
      await new Promise((done) => setTimeout(done, 50));

      console.log(JSON.stringify({
        isError: Boolean(result.isError),
        error: JSON.parse(result.content[0]?.text ?? "{}").error,
        hasSignal: observedSignal instanceof AbortSignal,
        abortedBeforeResolve,
        abortEventFired,
        unhandled,
      }));
      process.exit(0);
    `;
    const run = await runBunScript(script);
    expect(run.code, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({
      isError: true,
      error: "Script stopped at the time limit.",
      hasSignal: true,
      abortedBeforeResolve: true,
      abortEventFired: true,
      unhandled: null,
    });
  }, 30_000);
});
