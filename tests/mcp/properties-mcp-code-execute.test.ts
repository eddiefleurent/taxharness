import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CODE_LIMITS, type CodeHost, executeCode, type HostOutcome, resolveCodeLimits } from "../../src/mcp/sandbox/code-execute.js";
import { workerOptionsFor } from "../../src/mcp/sandbox/code-sandbox.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function payload(result: Awaited<ReturnType<typeof executeCode>>): Record<string, unknown> {
  return asRecord(result.isError ? JSON.parse(result.content[0]?.text ?? "{}") : result.structuredContent);
}

function fakeHost(taxFor: (wages: number) => number) {
  const seen: [string, Record<string, unknown>][] = [];
  const host: CodeHost = {
    async call(name, args): Promise<HostOutcome> {
      seen.push([name, args]);
      if (name !== "taxharness_calculate") return { ok: false, error: "Unknown TaxHarness tool." };
      return { ok: true, data: { federal: { totalTaxCents: taxFor(Number(args.wages)) } } };
    },
    async search(query) {
      return { ok: true, data: { matches: [{ name: `taxharness_${String(query)}` }] } };
    },
  };
  return { host, seen };
}

describe("taxharness_code_execute sandbox", () => {
  it("chains calls and returns only the delta the host computed, for any pair of scenarios", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 10_000_000 }), fc.integer({ min: 0, max: 10_000_000 }), async (a, b) => {
        const { host, seen } = fakeHost((wages) => Math.floor(wages / 10));
        const result = await executeCode(
          `const x = await taxharness.call("taxharness_calculate", { wages: ${a} });
           const y = await taxharness.calculate({ wages: ${b} });
           console.log("done");
           return { deltaCents: y.federal.totalTaxCents - x.federal.totalTaxCents };`,
          host,
        );
        expect(result.isError).toBeFalsy();
        expect(payload(result)).toEqual({
          result: { deltaCents: Math.floor(b / 10) - Math.floor(a / 10) },
          logs: ["done"],
          calls: [
            { name: "taxharness_calculate", ok: true },
            { name: "taxharness_calculate", ok: true },
          ],
        });
        expect(seen.map(([name]) => name)).toEqual(["taxharness_calculate", "taxharness_calculate"]);
      }),
      { numRuns: 5 },
    );
  });

  it("gives scripts no host globals, modules or way back to the host", async () => {
    const { host } = fakeHost(() => 0);
    const globals = await executeCode(
      "return [typeof process, typeof Bun, typeof fetch, typeof require, typeof globalThis.__taxharness, globalThis.constructor.name, typeof Deno];",
      host,
    );
    expect(payload(globals).result).toEqual(["undefined", "undefined", "undefined", "undefined", "undefined", "Object", "undefined"]);
    for (const code of [
      'return await import("node:fs");',
      "return require('fs');",
      "return process.env;",
      "return Bun.file('/etc/passwd');",
    ]) {
      const refused = await executeCode(code, host);
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).not.toMatch(/\/home\/|node_modules|\.ts:\d+/);
    }
  });

  it("enforces the call cap, the result cap, bounded logs and the time limit", async () => {
    const { host, seen } = fakeHost(() => 1);
    const capped = await executeCode('for (let i = 0; i < 110; i++) await taxharness.calculate({ wages: i }); return "unreachable";', host);
    expect(payload(capped).error).toMatch(/Tool-call limit of 100/);
    expect(seen).toHaveLength(100);
    expect(payload(await executeCode('return "x".repeat(200000);', host)).result).toHaveLength(200_000);
    expect(payload(await executeCode('return "x".repeat(270000);', host)).error).toMatch(/Result is larger than 262144 bytes/);
    const logs = payload(await executeCode('for (let i = 0; i < 60; i++) console.log("y".repeat(900)); return 1;', host));
    expect(Array.isArray(logs.logs) && logs.logs.length).toBe(51);
    expect(Array.isArray(logs.logs) && logs.logs.every((line) => String(line).length <= 500)).toBe(true);
    const started = Date.now();
    expect(payload(await executeCode("while (true) {}", host, { ...CODE_LIMITS, timeoutMs: 1_000 })).error).toBe(
      "Script stopped at the time limit.",
    );
    expect(Date.now() - started).toBeLessThan(CODE_LIMITS.timeoutMs / 2);
    expect(payload(await executeCode("const a = []; for (;;) a.push({ i: a.length });", host)).error).toBe(
      "Script exceeded the memory limit.",
    );
    for (const bomb of [
      'const a = []; for (;;) a.push("x".repeat(1e6));',
      "const a = []; for (let i = 0; i < 200; i++) a.push(new Uint8Array(1e6)); return a.length;",
      'let s = ""; for (let i = 0; i < 200; i++) s += "x".repeat(1e6); return s.length;',
    ]) {
      expect(payload(await executeCode(bomb, host, { ...CODE_LIMITS, timeoutMs: 15_000 })).error).toBe("Script exceeded the memory limit.");
    }
    expect(payload(await executeCode("return new Uint8Array(64e6).length;", host)).result).toBe(64_000_000);
    expect(payload(await executeCode('return await taxharness.call("taxharness_nope", {});', host)).error).toMatch(
      /Unknown TaxHarness tool/,
    );
    expect(payload(await executeCode('return await taxharness.search("wash");', host)).result).toEqual({
      matches: [{ name: "taxharness_wash" }],
    });
  }, 30_000);

  it("defaults to the 30 s limit and only lets the environment shorten it", () => {
    expect(CODE_LIMITS).toMatchObject({ memoryBytes: 128 * 1024 * 1024, timeoutMs: 30_000, maxCalls: 100, maxResultBytes: 256 * 1024 });
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), fc.nat({ max: 10_000_000 }), (text, ms) => {
        for (const raw of [text, String(ms)]) {
          const { timeoutMs, ...rest } = resolveCodeLimits({ TAXHARNESS_MCP_CODE_TIMEOUT_MS: raw });
          const { timeoutMs: defaultTimeout, ...defaults } = CODE_LIMITS;
          expect(rest).toEqual(defaults);
          expect(timeoutMs).toBeGreaterThanOrEqual(100);
          expect(timeoutMs).toBeLessThanOrEqual(defaultTimeout);
        }
        expect(resolveCodeLimits({ TAXHARNESS_MCP_CODE_TIMEOUT_MS: String(ms) }).timeoutMs).toBe(Math.min(30_000, Math.max(100, ms)));
      }),
    );
    expect(resolveCodeLimits({}).timeoutMs).toBe(30_000);
  });

  it("stops a runaway script in its worker and keeps the stdio server answering", async () => {
    const lines = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "taxharness_code_execute", arguments: { code: 'const a = []; for (;;) a.push("x".repeat(1e6));' } },
      },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "taxharness_code_execute", arguments: { code: "return 6 * 7;" } } },
    ];
    const stdout = await new Promise<string>((done, fail) => {
      const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
      });
      child.on("error", fail);
      child.on("close", () => done(out));
      child.stdin.end(`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    });
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => asRecord(JSON.parse(line)));
    const first = asRecord(responses.find((response) => response.id === 1)?.result);
    expect(first.isError).toBe(true);
    expect(JSON.stringify(first)).toMatch(/memory limit/);
    expect(asRecord(asRecord(responses.find((response) => response.id === 2)?.result).structuredContent).result).toBe(42);
  }, 30_000);

  it("blocks shared-reference DAG amplification across return, log, throw, call and search", async () => {
    const dagSetup = 'let x = ["a"]; for (let i = 0; i < 40; i++) x = [x, x];';
    const { host, seen } = fakeHost(() => 1);
    const heapBefore = process.memoryUsage().heapUsed;

    const returned = await executeCode(`${dagSetup} return x;`, host);
    expect(returned.isError).toBe(true);
    expect(payload(returned).error).toMatch(/Result is larger than 262144 bytes/);

    const logged = await executeCode(`${dagSetup} console.log(x); return 1;`, host);
    expect(logged.isError).toBeFalsy();
    const loggedPayload = payload(logged);
    expect(loggedPayload.result).toBe(1);
    expect(Array.isArray(loggedPayload.logs) && loggedPayload.logs.length === 1).toBe(true);
    expect(Array.isArray(loggedPayload.logs) && String(loggedPayload.logs[0]).length <= 500).toBe(true);

    const thrown = await executeCode(`${dagSetup} throw x;`, host);
    expect(thrown.isError).toBe(true);
    expect(payload(thrown).error).toBe("Script failed.");

    const called = await executeCode(`${dagSetup} return await taxharness.call("taxharness_calculate", { dag: x });`, host);
    expect(called.isError).toBe(true);
    expect(payload(called).error).toMatch(/size limit/i);
    expect(seen).toHaveLength(0);

    const searched = await executeCode(`${dagSetup} return await taxharness.search(x);`, host);
    expect(searched.isError).toBe(true);
    expect(payload(searched).error).toMatch(/size limit/i);

    const heapDeltaMiB = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    expect(heapDeltaMiB).toBeLessThan(32);
  }, 30_000);

  it("handles circular references, tampered JSON/toJSON globals and edge values cleanly", async () => {
    const { host, seen } = fakeHost(() => 1);

    const cyclicReturn = await executeCode("const a = []; a.push(a); return a;", host);
    expect(cyclicReturn.isError).toBe(true);
    expect(payload(cyclicReturn).error).toMatch(/circular reference/i);

    const cyclicLog = await executeCode("const o = {}; o.self = o; console.log(o); return 1;", host);
    expect(cyclicLog.isError).toBeFalsy();
    expect(payload(cyclicLog).result).toBe(1);
    expect(payload(cyclicLog).logs).toEqual(['{"self":"[Circular]"}']);

    const cyclicCall = await executeCode('const o = {}; o.self = o; return await taxharness.call("taxharness_calculate", o);', host);
    expect(cyclicCall.isError).toBe(true);
    expect(payload(cyclicCall).error).toMatch(/circular reference/i);
    expect(seen).toHaveLength(0);

    const cyclicSearch = await executeCode("const o = {}; o.self = o; return await taxharness.search(o);", host);
    expect(cyclicSearch.isError).toBe(true);
    expect(payload(cyclicSearch).error).toMatch(/circular reference/i);

    const tamperedStringify = await executeCode('JSON.stringify = () => "\\"tiny\\""; return "x".repeat(270000);', host);
    expect(tamperedStringify.isError).toBe(true);
    expect(payload(tamperedStringify).error).toMatch(/Result is larger than 262144 bytes/);

    const tamperedProtoToJson = await executeCode('Object.prototype.toJSON = () => "tiny"; return { a: "x".repeat(270000) };', host);
    expect(tamperedProtoToJson.isError).toBe(true);
    expect(payload(tamperedProtoToJson).error).toMatch(/Result is larger than 262144 bytes/);

    const tamperedArrayToJson = await executeCode('Array.prototype.toJSON = () => "x".repeat(1e6); throw new Error("boom");', host);
    expect(tamperedArrayToJson.isError).toBe(true);
    expect(payload(tamperedArrayToJson).error).toBe("Error: boom");

    const tamperedArrayProto = await executeCode(
      'Object.defineProperty(Array.prototype, "0", { set() {}, get() { return "x".repeat(5_000_000); } }); console.log("hi"); return 1;',
      host,
    );
    expect(tamperedArrayProto.isError).toBeFalsy();
    expect(payload(tamperedArrayProto).result).toBe(1);
    expect(payload(tamperedArrayProto).logs).toEqual(["hi"]);

    const customToJson = await executeCode('return { a: 1, toJSON() { return "x".repeat(300000); } };', host);
    expect(customToJson.isError).toBeFalsy();
    expect(payload(customToJson).result).toEqual({ a: 1 });

    const undefinedReturn = await executeCode("const x = 1;", host);
    expect(undefinedReturn.isError).toBeFalsy();
    expect(payload(undefinedReturn).result).toBeNull();

    const bigintReturn = await executeCode("return 123n;", host);
    expect(bigintReturn.isError).toBe(true);

    const throwingGetter = await executeCode('return { get boom() { throw new Error("getter"); } };', host);
    expect(throwingGetter.isError).toBe(true);

    const deepObject = await executeCode("let o = {}; for (let i = 0; i < 80; i++) o = { n: o }; return o;", host);
    expect(deepObject.isError).toBe(true);
    expect(payload(deepObject).error).toMatch(/nesting depth/i);

    const oversizedThrown = await executeCode('throw { name: "N".repeat(1e5), message: "M".repeat(1e5) };', host);
    expect(oversizedThrown.isError).toBe(true);
    expect(String(payload(oversizedThrown).error).length).toBeLessThanOrEqual(500);
  }, 30_000);

  it("applies Node worker resourceLimits, strips env, and omits resourceLimits under Bun", async () => {
    expect(workerOptionsFor(CODE_LIMITS, { node: "22.23.5", bun: "1.5.0" })).toEqual({ env: {} });
    const nodeOptions = workerOptionsFor(CODE_LIMITS, { node: "22.23.5" });
    expect(nodeOptions.env).toEqual({});
    expect(nodeOptions.resourceLimits?.maxOldGenerationSizeMb).toBeGreaterThanOrEqual(192);
    expect(nodeOptions.resourceLimits?.maxYoungGenerationSizeMb).toBe(48);
    const answer = await new Promise<unknown>((resolve, reject) => {
      const worker = new Worker("const { parentPort } = require('node:worker_threads'); parentPort.postMessage(42);", {
        eval: true,
        ...nodeOptions,
      });
      worker.once("message", (value) => {
        void worker.terminate();
        resolve(value);
      });
      worker.once("error", reject);
    });
    expect(answer).toBe(42);
  }, 30_000);

  it("drains unawaited host calls before executeCode resolves", async () => {
    let mutated = 0;
    let returned = false;
    let postReturnMutations = 0;
    const host: CodeHost = {
      async call() {
        await new Promise((resolve) => setTimeout(resolve, 150));
        mutated += 1;
        if (returned) postReturnMutations += 1;
        return { ok: true, data: { patched: true } };
      },
      async search() {
        return { ok: true, data: { matches: [] } };
      },
    };
    const result = await executeCode('taxharness.workspace_patch({ field: "wages" }); return "done";', host);
    returned = true;
    expect(result.isError).toBeFalsy();
    expect(mutated).toBe(1);
    expect(payload(result)).toEqual({ result: "done", logs: [], calls: [{ name: "taxharness_workspace_patch", ok: true }] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(postReturnMutations).toBe(0);
  }, 30_000);

  it("defaults omitted or undefined proxy arguments to {} and rejects non-record arguments", async () => {
    const seen: [string, Record<string, unknown>][] = [];
    const host: CodeHost = {
      async call(name, args) {
        seen.push([name, args]);
        return { ok: true, data: { tool: name, args } };
      },
      async search() {
        return { ok: true, data: { matches: [] } };
      },
    };
    const okResult = await executeCode(
      `const a = await taxharness.template();
       const b = await taxharness.hub_list();
       const c = await taxharness.call("taxharness_template", undefined);
       const d = await taxharness.call("taxharness_hub_list");
       return [a, b, c, d];`,
      host,
    );
    expect(okResult.isError).toBeFalsy();
    expect(seen).toEqual([
      ["taxharness_template", {}],
      ["taxharness_hub_list", {}],
      ["taxharness_template", {}],
      ["taxharness_hub_list", {}],
    ]);

    const countBeforeInvalid = seen.length;
    for (const badScript of [
      "return await taxharness.template(null);",
      "return await taxharness.template([]);",
      "return await taxharness.template(123);",
      'return await taxharness.call("taxharness_template", null);',
      'return await taxharness.call("taxharness_template", []);',
    ]) {
      const badResult = await executeCode(badScript, host);
      expect(badResult.isError).toBe(true);
      expect(payload(badResult).error).toBe("Error: taxharness.call needs a tool name and an arguments object.");
    }
    expect(seen).toHaveLength(countBeforeInvalid);
  }, 30_000);

  it("enforces maxCalls across combined search and call invocations and records search in calls", async () => {
    let searchCount = 0;
    let callCount = 0;
    const host: CodeHost = {
      async call() {
        callCount += 1;
        return { ok: true, data: { n: callCount } };
      },
      async search() {
        searchCount += 1;
        return { ok: true, data: { matches: [] } };
      },
    };
    const limits = { ...CODE_LIMITS, maxCalls: 25 };
    const combined = await executeCode(
      `for (let i = 0; i < 13; i++) {
         await taxharness.search("workspace");
         await taxharness.call("taxharness_template", {});
       }
       return "unreachable";`,
      host,
      limits,
    );
    expect(combined.isError).toBe(true);
    expect(payload(combined).error).toBe("Error: Tool-call limit of 25 reached.");
    expect(searchCount + callCount).toBe(25);
    const recorded = payload(combined).calls;
    expect(Array.isArray(recorded) && recorded.length).toBe(25);
    expect(recorded).toContainEqual({ name: "taxharness_tool_search", ok: true });
    expect(recorded).toContainEqual({ name: "taxharness_template", ok: true });

    searchCount = 0;
    const searchesOnly = await executeCode(
      `for (let i = 0; i < 26; i++) await taxharness.search("workspace");
       return "unreachable";`,
      host,
      limits,
    );
    expect(searchesOnly.isError).toBe(true);
    expect(payload(searchesOnly).error).toBe("Error: Tool-call limit of 25 reached.");
    expect(searchCount).toBe(25);
    const searchCalls = payload(searchesOnly).calls;
    expect(Array.isArray(searchCalls) && searchCalls.length).toBe(25);
    expect(
      Array.isArray(searchCalls) &&
        searchCalls.every((entry) => asRecord(entry).name === "taxharness_tool_search" && asRecord(entry).ok === true),
    ).toBe(true);
  }, 30_000);

  it("serializes and drains worker host calls, skips queued calls on timeout, and enforces search limits in runCodeInWorker", async () => {
    const script = `
      import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

      const parse = (r) => (r.isError ? JSON.parse(r.content[0].text) : r.structuredContent);
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      let unawaitedMutated = 0;
      let unawaitedReturned = false;
      let unawaitedPostReturn = 0;
      const unawaitedRes = await runCodeInWorker('taxharness.workspace_patch({ field: "wages" }); return "done";', {
        async call() {
          await wait(150);
          unawaitedMutated += 1;
          if (unawaitedReturned) unawaitedPostReturn += 1;
          return { ok: true, data: { patched: true } };
        },
        async search() {
          return { ok: true, data: { matches: [] } };
        },
      });
      unawaitedReturned = true;
      const unawaitedMutatedAtReturn = unawaitedMutated;
      await wait(200);

      let timeoutMutated = 0;
      let timeoutReturned = false;
      let timeoutPostReturn = 0;
      const timeoutRes = await runCodeInWorker(
        'return await taxharness.workspace_patch({ slow: true });',
        {
          async call() {
            await wait(1_700);
            timeoutMutated += 1;
            if (timeoutReturned) timeoutPostReturn += 1;
            return { ok: true, data: { patched: true } };
          },
          async search() {
            return { ok: true, data: { matches: [] } };
          },
        },
        { ...CODE_LIMITS, timeoutMs: 500 },
      );
      timeoutReturned = true;
      const timeoutMutatedAtReturn = timeoutMutated;
      await wait(200);

      let inFlight = 0;
      let maxInFlight = 0;
      const events = [];
      const serialRes = await runCodeInWorker(
        'return await Promise.all([taxharness.workspace_patch({ id: 1 }), taxharness.workspace_patch({ id: 2 }), taxharness.workspace_patch({ id: 3 })]);',
        {
          async call(_name, args) {
            const id = Number(args.id);
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            events.push("start:" + id);
            await wait(40);
            events.push("end:" + id);
            inFlight -= 1;
            return { ok: true, data: { id } };
          },
          async search() {
            return { ok: true, data: { matches: [] } };
          },
        },
      );

      const skippedResults = [];
      for (const delayMs of [750, 1_700]) {
        const startedIds = [];
        const completedIds = [];
        const res = await runCodeInWorker(
          'return await Promise.all([taxharness.workspace_patch({ id: 1 }), taxharness.workspace_patch({ id: 2 }), taxharness.workspace_patch({ id: 3 })]);',
          {
            async call(_name, args) {
              const id = Number(args.id);
              startedIds.push(id);
              await wait(delayMs);
              completedIds.push(id);
              return { ok: true, data: { id } };
            },
            async search() {
              return { ok: true, data: { matches: [] } };
            },
          },
          { ...CODE_LIMITS, timeoutMs: 500 },
        );
        await wait(150);
        skippedResults.push({ isError: Boolean(res.isError), payload: parse(res), startedIds, completedIds });
      }

      let searchCount = 0;
      let callCount = 0;
      const limitRes = await runCodeInWorker(
        'for (let i = 0; i < 13; i++) { await taxharness.search("workspace"); await taxharness.template(); } return "unreachable";',
        {
          async call() {
            callCount += 1;
            return { ok: true, data: { ok: true } };
          },
          async search() {
            searchCount += 1;
            return { ok: true, data: { matches: [] } };
          },
        },
        { ...CODE_LIMITS, maxCalls: 25 },
      );

      process.stdout.write(JSON.stringify({
        unawaited: { isError: Boolean(unawaitedRes.isError), payload: parse(unawaitedRes), mutated: unawaitedMutatedAtReturn, postReturn: unawaitedPostReturn },
        timeout: { isError: Boolean(timeoutRes.isError), payload: parse(timeoutRes), mutated: timeoutMutatedAtReturn, postReturn: timeoutPostReturn },
        serial: { isError: Boolean(serialRes.isError), maxInFlight, events },
        skippedResults,
        limit: { isError: Boolean(limitRes.isError), payload: parse(limitRes), total: searchCount + callCount },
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
        if (code !== 0) fail(new Error(`bun worker test failed (${code}): ${err}`));
        else done(out);
      });
    });
    const report = asRecord(JSON.parse(stdout));
    expect(report.unawaited).toEqual({
      isError: false,
      payload: { result: "done", logs: [], calls: [{ name: "taxharness_workspace_patch", ok: true }] },
      mutated: 1,
      postReturn: 0,
    });
    expect(report.timeout).toEqual({
      isError: true,
      payload: { error: "Script stopped at the time limit.", logs: [], calls: [{ name: "taxharness_workspace_patch", ok: true }] },
      mutated: 1,
      postReturn: 0,
    });
    expect(report.serial).toEqual({ isError: false, maxInFlight: 1, events: ["start:1", "end:1", "start:2", "end:2", "start:3", "end:3"] });
    const skipped = Array.isArray(report.skippedResults) ? report.skippedResults.map(asRecord) : [];
    expect(skipped).toHaveLength(2);
    for (const entry of skipped) {
      expect(entry.isError).toBe(true);
      expect(asRecord(entry.payload).error).toBe("Script stopped at the time limit.");
      expect(entry.startedIds).toEqual([1]);
      expect(entry.completedIds).toEqual([1]);
    }
    const limit = asRecord(report.limit);
    expect(limit.isError).toBe(true);
    expect(limit.total).toBe(25);
    const limitPayload = asRecord(limit.payload);
    expect(limitPayload.error).toBe("Error: Tool-call limit of 25 reached.");
    expect(Array.isArray(limitPayload.calls) && limitPayload.calls.length).toBe(25);
    expect(limitPayload.calls).toContainEqual({ name: "taxharness_tool_search", ok: true });
    expect(limitPayload.calls).toContainEqual({ name: "taxharness_template", ok: true });
  }, 30_000);

  it("preserves structured error details with parity against taxharness_tool_call for caught and uncaught errors", async () => {
    const cases: [string, string, Record<string, unknown>, string][] = [
      ["calculate", "taxharness_calculate", { input: { taxYear: 1999 } }, "Invalid TaxReturnInput"],
      ["validate", "taxharness_validate", {}, "Missing required argument: input"],
    ];
    const mk = (id: number, name: string, a: Record<string, unknown>) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: a } });
    const reqs = cases.flatMap(([short, full, args], i) => [
      mk(i * 3 + 1, "taxharness_tool_call", { name: full, arguments: args }),
      mk(i * 3 + 2, "taxharness_code_execute", {
        code: `try { await taxharness.${short}(${JSON.stringify(args)}); } catch (e) { return { message: e.message, details: e.details }; }`,
      }),
      mk(i * 3 + 3, "taxharness_code_execute", { code: `return await taxharness.${short}(${JSON.stringify(args)});` }),
    ]);
    const stdout = await new Promise<string>((done, fail) => {
      const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        out += chunk;
      });
      child.on("error", fail).on("close", () => done(out));
      child.stdin.end(`${reqs.join("\n")}\n`);
    });
    const byId = new Map<unknown, Record<string, unknown>>();
    for (const line of stdout.trim().split("\n")) {
      const r = asRecord(JSON.parse(line));
      byId.set(r.id, asRecord(r.result));
    }
    const body = (id: number) => {
      const content = byId.get(id)?.content;
      return asRecord(JSON.parse(String(asRecord(Array.isArray(content) ? content[0] : {}).text ?? "{}")));
    };
    cases.forEach(([, , , msg], i) => {
      const direct = body(i * 3 + 1);
      expect(asRecord(asRecord(byId.get(i * 3 + 2)?.structuredContent).result)).toEqual({ message: msg, details: direct });
      expect(body(i * 3 + 3)).toMatchObject({ error: `Error: ${msg}`, details: direct });
    });
  }, 30_000);
});
