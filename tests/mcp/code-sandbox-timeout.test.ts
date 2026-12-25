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
      import { Worker } from "node:worker_threads";
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

      let clockOffsetMs = 0;
      const realDateNow = Date.now;
      Date.now = () => realDateNow() + clockOffsetMs;

      let releaseRun;
      const runHeld = new Promise((resolve) => { releaseRun = resolve; });
      const origPostMessage = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message && typeof message === "object" && message.type === "run") {
          runHeld.then(() => origPostMessage.call(this, message, ...rest));
          return;
        }
        return origPostMessage.call(this, message, ...rest);
      };

      let called = 0;
      const host = {
        call: async () => { called += 1; return { ok: true, data: {} }; },
        search: async () => ({ ok: true, data: {} }),
      };
      const pending = runCodeInWorker('return await taxharness.call("taxharness_calculate", {});', host, { ...CODE_LIMITS, timeoutMs: 500 });
      clockOffsetMs = 2_000;
      releaseRun();
      const result = await pending;
      Date.now = realDateNow;
      Worker.prototype.postMessage = origPostMessage;
      console.log(JSON.stringify({ called, isError: Boolean(result.isError) }));
      process.exit(0);
    `;
    const run = await runBunScript(script);
    expect(run.code, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({ called: 1, isError: false });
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

  it("queues sandbox searches and calls serially, enforces deadline and abort cleanup, recovers from throws, and enforces 2048-byte search args", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

      let unhandled = null;
      process.on("unhandledRejection", (reason) => { unhandled = String(reason); });

      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const parse = (r) => (r.isError ? JSON.parse(r.content[0]?.text ?? "{}") : r.structuredContent);

      let inFlight = 0;
      let maxInFlight = 0;
      const serialEvents = [];
      const serialRes = await runCodeInWorker(
        'return await Promise.all([taxharness.search("a"), taxharness.call("taxharness_template", {}), taxharness.search("b"), taxharness.search("c")]);',
        {
          call: async (name) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            serialEvents.push("start:call:" + name);
            await wait(30);
            serialEvents.push("end:call:" + name);
            inFlight -= 1;
            return { ok: true, data: { name } };
          },
          search: async (query) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            serialEvents.push("start:search:" + String(query));
            await wait(30);
            serialEvents.push("end:search:" + String(query));
            inFlight -= 1;
            return { ok: true, data: { query } };
          },
        },
      );

      const startedQueries = [];
      const deadlineRes = await runCodeInWorker(
        'return await Promise.all([taxharness.search("first"), taxharness.search("second"), taxharness.search("third")]);',
        {
          call: async () => ({ ok: true, data: {} }),
          search: async (query) => {
            startedQueries.push(String(query));
            await wait(750);
            return { ok: true, data: { query } };
          },
        },
        { ...CODE_LIMITS, timeoutMs: 500 },
      );
      await wait(150);

      let observedSignal = null;
      let abortEventFired = false;
      const hungSearchRes = await runCodeInWorker(
        'return await taxharness.search("hang");',
        {
          call: async () => ({ ok: true, data: {} }),
          search: (_query, _category, signal) => new Promise((_resolve, reject) => {
            observedSignal = signal ?? null;
            signal?.addEventListener("abort", () => {
              abortEventFired = true;
              reject(new DOMException("Aborted", "AbortError"));
            }, { once: true });
          }),
        },
        { ...CODE_LIMITS, timeoutMs: 500 },
      );
      const abortedBeforeResolve = observedSignal?.aborted === true;

      const recoveryEvents = [];
      const recoveryRes = await runCodeInWorker(
        'const settled = await Promise.allSettled([taxharness.search("syncThrow"), taxharness.call("taxharness_template", { fail: true }), taxharness.search("afterErrors")]); return settled.map((s) => s.status === "fulfilled" ? s.value : { rejected: s.reason.message });',
        {
          call: async (_name, args) => {
            recoveryEvents.push("call");
            if (args.fail) return Promise.reject(new Error("async fail"));
            return { ok: true, data: { ok: true } };
          },
          search: (query) => {
            recoveryEvents.push("search:" + String(query));
            if (query === "syncThrow") throw new Error("sync boom");
            return Promise.resolve({ ok: true, data: { ok: String(query) } });
          },
        },
      );

      const parentAbort = new AbortController();
      const parentStarted = [];
      let childSignalAborted = false;
      const parentAbortRes = await runCodeInWorker(
        'return await Promise.all([taxharness.search("one"), taxharness.search("two")]);',
        {
          call: async () => ({ ok: true, data: {} }),
          search: (query, _category, signal) => new Promise((_resolve, reject) => {
            parentStarted.push(String(query));
            signal?.addEventListener("abort", () => {
              childSignalAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            }, { once: true });
            setTimeout(() => parentAbort.abort(), 50);
          }),
        },
        CODE_LIMITS,
        parentAbort.signal,
      );

      const preAborted = new AbortController();
      preAborted.abort();
      let preAbortedCalls = 0;
      const preAbortedRes = await runCodeInWorker(
        'return await taxharness.search("never");',
        {
          call: async () => { preAbortedCalls += 1; return { ok: true, data: {} }; },
          search: async () => { preAbortedCalls += 1; return { ok: true, data: {} }; },
        },
        CODE_LIMITS,
        preAborted.signal,
      );

      let zeroLimitCalls = 0;
      const zeroLimitRes = await runCodeInWorker(
        'return await taxharness.search("blocked");',
        {
          call: async () => { zeroLimitCalls += 1; return { ok: true, data: {} }; },
          search: async () => { zeroLimitCalls += 1; return { ok: true, data: {} }; },
        },
        { ...CODE_LIMITS, maxCalls: 0 },
      );

      const receivedQueries = [];
      const sizeHost = {
        call: async () => ({ ok: true, data: {} }),
        search: async (query) => {
          receivedQueries.push(String(query));
          return { ok: true, data: { len: String(query).length } };
        },
      };
      const oversizedRes = await runCodeInWorker('return await taxharness.search("x".repeat(2049));', sizeHost);
      const utf8ValidRes = await runCodeInWorker('return await taxharness.search("€".repeat(200));', sizeHost);
      const escapedValidRes = await runCodeInWorker('return await taxharness.search("\\u0001".repeat(200));', sizeHost);

      await wait(50);

      console.log(JSON.stringify({
        serial: { isError: Boolean(serialRes.isError), maxInFlight, serialEvents },
        deadline: { isError: Boolean(deadlineRes.isError), error: parse(deadlineRes).error, startedQueries },
        hungSearch: {
          isError: Boolean(hungSearchRes.isError),
          error: parse(hungSearchRes).error,
          hasSignal: observedSignal instanceof AbortSignal,
          abortedBeforeResolve,
          abortEventFired,
        },
        recovery: { isError: Boolean(recoveryRes.isError), result: parse(recoveryRes).result, recoveryEvents },
        parentAbort: {
          isError: Boolean(parentAbortRes.isError),
          error: parse(parentAbortRes).error,
          parentStarted,
          childSignalAborted,
        },
        preAborted: {
          isError: Boolean(preAbortedRes.isError),
          error: parse(preAbortedRes).error,
          preAbortedCalls,
        },
        zeroLimit: {
          isError: Boolean(zeroLimitRes.isError),
          error: parse(zeroLimitRes).error,
          zeroLimitCalls,
        },
        oversized: { isError: Boolean(oversizedRes.isError), error: parse(oversizedRes).error },
        utf8Valid: { isError: Boolean(utf8ValidRes.isError), result: parse(utf8ValidRes).result },
        escapedValid: { isError: Boolean(escapedValidRes.isError), result: parse(escapedValidRes).result },
        receivedCount: receivedQueries.length,
        unhandled,
      }));
      process.exit(0);
    `;
    const run = await runBunScript(script);
    expect(run.code, run.stderr).toBe(0);
    const out = JSON.parse(run.stdout.trim());
    expect(out.unhandled).toBeNull();
    expect(out.serial).toEqual({
      isError: false,
      maxInFlight: 1,
      serialEvents: [
        "start:search:a",
        "end:search:a",
        "start:call:taxharness_template",
        "end:call:taxharness_template",
        "start:search:b",
        "end:search:b",
        "start:search:c",
        "end:search:c",
      ],
    });
    expect(out.deadline).toEqual({ isError: true, error: "Script stopped at the time limit.", startedQueries: ["first"] });
    expect(out.hungSearch).toEqual({
      isError: true,
      error: "Script stopped at the time limit.",
      hasSignal: true,
      abortedBeforeResolve: true,
      abortEventFired: true,
    });
    expect(out.recovery).toEqual({
      isError: false,
      result: [{ rejected: "Tool search failed." }, { rejected: "Tool call failed." }, { ok: "afterErrors" }],
      recoveryEvents: ["search:syncThrow", "call", "search:afterErrors"],
    });
    expect(out.parentAbort).toEqual({ isError: true, error: "Tool call aborted.", parentStarted: ["one"], childSignalAborted: true });
    expect(out.preAborted).toEqual({ isError: true, error: "Tool call aborted.", preAbortedCalls: 0 });
    expect(out.zeroLimit).toEqual({ isError: true, error: "Error: Tool-call limit of 0 reached.", zeroLimitCalls: 0 });
    expect(out.oversized.isError).toBe(true);
    expect(out.oversized.error).toMatch(/2048-byte size limit/);
    expect(out.utf8Valid).toEqual({ isError: false, result: { len: 200 } });
    expect(out.escapedValid).toEqual({ isError: false, result: { len: 200 } });
    expect(out.receivedCount).toBe(2);
  }, 30_000);
});
