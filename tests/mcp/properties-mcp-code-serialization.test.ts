import { spawn } from "node:child_process";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CODE_LIMITS, type CodeHost, executeCode, type HostOutcome } from "../../src/mcp/sandbox/code-execute.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function payload(result: Awaited<ReturnType<typeof executeCode>>): Record<string, unknown> {
  return asRecord(result.isError ? JSON.parse(result.content[0]?.text ?? "{}") : result.structuredContent);
}

function makeHost() {
  const seenCalls: [string, Record<string, unknown>][] = [];
  const seenSearches: [unknown, unknown][] = [];
  const host: CodeHost = {
    async call(name, args): Promise<HostOutcome> {
      seenCalls.push([name, args]);
      return { ok: true, data: { echo: args } };
    },
    async search(query, category): Promise<HostOutcome> {
      seenSearches.push([query, category]);
      return { ok: true, data: { matches: [] } };
    },
  };
  return { host, seenCalls, seenSearches };
}

interface WorkerBatchItem {
  isError: boolean;
  body: Record<string, unknown>;
  seenCalls: number;
  seenSearches: number;
}

function runWorkerBatch(codes: readonly string[]): Promise<WorkerBatchItem[]> {
  const script = `
    import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";
    const codes = ${JSON.stringify(codes)};
    const parse = (r) => (r.isError ? JSON.parse(r.content[0]?.text ?? "{}") : r.structuredContent);
    const out = [];
    for (const code of codes) {
      let seenCalls = 0;
      let seenSearches = 0;
      const host = {
        async call(_name, args) {
          seenCalls += 1;
          return { ok: true, data: { echo: args } };
        },
        async search() {
          seenSearches += 1;
          return { ok: true, data: { matches: [] } };
        },
      };
      const res = await runCodeInWorker(code, host);
      out.push({ isError: Boolean(res.isError), body: parse(res), seenCalls, seenSearches });
    }
    process.stdout.write(JSON.stringify(out));
    process.exit(0);
  `;
  return new Promise((done, fail) => {
    const child = spawn("bun", ["-e", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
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
    child.on("close", (code) => {
      if (code !== 0) {
        fail(new Error(`bun worker batch failed (${String(code)}): ${stderr}`));
        return;
      }
      const parsed: unknown = JSON.parse(stdout);
      if (!Array.isArray(parsed)) {
        fail(new Error("Expected JSON array from bun worker batch"));
        return;
      }
      done(
        parsed.map((item) => {
          const rec = asRecord(item);
          return {
            isError: Boolean(rec.isError),
            body: asRecord(rec.body),
            seenCalls: Number(rec.seenCalls ?? 0),
            seenSearches: Number(rec.seenSearches ?? 0),
          };
        }),
      );
    });
  });
}

describe("taxharness_code_execute built-in serialization and unawaited Promise rejection", () => {
  it("rejects unawaited Promises in return values at any nesting depth across direct and worker modes", async () => {
    const cases = [
      "return { calc: taxharness.calculate({ wages: 1 }) };",
      "return [Promise.resolve(1)];",
      "return { nested: { deep: [Promise.resolve(42)] } };",
      'return new Map([["pending", Promise.resolve(1)]]);',
      "return new Set([Promise.resolve(1)]);",
      'const e = new Error("oops"); e.details = { p: Promise.resolve(1) }; return e;',
      "class SubPromise extends Promise {} return { sub: SubPromise.resolve(7) };",
    ];
    const workerItems = await runWorkerBatch(cases);
    for (let i = 0; i < cases.length; i++) {
      const { host } = makeHost();
      const direct = await executeCode(cases[i] ?? "", host);
      const worker = workerItems[i];
      expect(direct.isError).toBe(true);
      expect(worker?.isError).toBe(true);
      expect(String(payload(direct).error)).toMatch(/unawaited Promise/i);
      expect(String(worker?.body.error)).toMatch(/unawaited Promise/i);
      expect(worker?.body.error).toBe(payload(direct).error);
    }
  }, 30_000);

  it("rejects unawaited Promises in taxharness.call and taxharness.search arguments without invoking host", async () => {
    const cases = [
      'return await taxharness.call("taxharness_calculate", Promise.resolve({ wages: 1 }));',
      'return await taxharness.call("taxharness_calculate", { wages: Promise.resolve(100) });',
      'return await taxharness.call("taxharness_calculate", { nested: [Promise.resolve(1)] });',
      "return await taxharness.search(Promise.resolve('wash'));",
      "return await taxharness.search({ q: Promise.resolve('wash') });",
      'return await taxharness.search("wash", Promise.resolve("tax"));',
    ];
    const workerItems = await runWorkerBatch(cases);
    for (let i = 0; i < cases.length; i++) {
      const { host, seenCalls, seenSearches } = makeHost();
      const direct = await executeCode(cases[i] ?? "", host);
      const worker = workerItems[i];
      expect(direct.isError).toBe(true);
      expect(worker?.isError).toBe(true);
      expect(String(payload(direct).error)).toMatch(/unawaited Promise/i);
      expect(String(worker?.body.error)).toMatch(/unawaited Promise/i);
      expect(seenCalls).toHaveLength(0);
      expect(seenSearches).toHaveLength(0);
      expect(worker?.seenCalls).toBe(0);
      expect(worker?.seenSearches).toBe(0);
    }
  }, 30_000);

  it("serializes randomized Date, Error (without stack), Map, Set, and RegExp with direct/worker parity", async () => {
    const safeIdent = fc.stringMatching(/^[a-zA-Z0-9_-]{1,20}$/);
    const flagSubset = fc.subarray(["d", "g", "i", "m", "s", "u", "y"]).map((flags) => flags.join(""));
    const sampleArb = fc.record({
      epochMs: fc.integer({ min: -8_640_000_000_000, max: 8_640_000_000_000 }),
      errName: safeIdent,
      errMsg: fc.string({ minLength: 0, maxLength: 80 }),
      rawMapEntries: fc.array(fc.tuple(safeIdent, fc.integer({ min: -10_000, max: 10_000 })), { maxLength: 5 }),
      rawSetItems: fc.array(fc.integer({ min: -10_000, max: 10_000 }), { maxLength: 6 }),
      rePattern: safeIdent,
      reFlags: flagSubset,
    });

    await fc.assert(
      fc.asyncProperty(sampleArb, async (sample) => {
        const { epochMs, errName, errMsg, rawMapEntries, rawSetItems, rePattern, reFlags } = sample;
        const code = `
          const err = new Error(${JSON.stringify(errMsg)});
          err.name = ${JSON.stringify(errName)};
          err.details = { count: ${rawSetItems.length}, when: new Date(${epochMs}) };
          return {
            date: new Date(${epochMs}),
            invalidDate: new Date(NaN),
            error: err,
            plainError: new TypeError(${JSON.stringify(errMsg)}),
            map: new Map(${JSON.stringify(rawMapEntries)}),
            set: new Set(${JSON.stringify(rawSetItems)}),
            re: new RegExp(${JSON.stringify(rePattern)}, ${JSON.stringify(reFlags)}),
          };
        `;
        const { host } = makeHost();
        const [direct, [worker]] = await Promise.all([executeCode(code, host), runWorkerBatch([code])]);
        expect(direct.isError).toBeFalsy();
        expect(worker?.isError).toBe(false);

        const expectedIso = new Date(epochMs).toISOString();
        const expectedMap = [...new Map(rawMapEntries).entries()];
        const expectedSet = [...new Set(rawSetItems).values()];
        const expectedRe = `/${new RegExp(rePattern, reFlags).source}/${new RegExp(rePattern, reFlags).flags}`;
        const expected = {
          date: expectedIso,
          invalidDate: null,
          error: { name: errName, message: errMsg, details: { count: rawSetItems.length, when: expectedIso } },
          plainError: { name: "TypeError", message: errMsg },
          map: expectedMap,
          set: expectedSet,
          re: expectedRe,
        };

        const workerResult = asRecord(worker?.body.result);
        const directResult = asRecord(payload(direct).result);
        expect(workerResult).toEqual(expected);
        expect(directResult).toEqual(expected);
        expect("stack" in asRecord(workerResult.error)).toBe(false);
        expect("stack" in asRecord(workerResult.plainError)).toBe(false);
      }),
      { numRuns: 5 },
    );
  }, 45_000);

  it("formats NaN, Infinity, -Infinity, and built-in types faithfully in console.log within bounds", async () => {
    const code = `
      const err = new RangeError("bad range");
      err.details = { code: "E_RANGE" };
      console.log(NaN, Infinity, -Infinity);
      console.log({ a: NaN, b: Infinity, c: -Infinity });
      console.log(new Date("2025-04-15T12:00:00.000Z"), new Date(NaN));
      console.log(err);
      console.log(new Map([["k", 1], ["m", 2]]), new Set([10, 20]), /tax\\d+/gi, Promise.resolve(1));
      const cyclicMap = new Map();
      cyclicMap.set("self", cyclicMap);
      console.log(cyclicMap);
      const cyclicSet = new Set();
      cyclicSet.add(cyclicSet);
      console.log(cyclicSet);
      const cyclicErr = new Error("loop");
      cyclicErr.details = cyclicErr;
      console.log(cyclicErr);
      let deepMap = new Map([["leaf", 1]]);
      for (let i = 0; i < 40; i++) deepMap = new Map([["n", deepMap]]);
      console.log(deepMap);
      const hugeSet = new Set();
      for (let i = 0; i < 2000; i++) hugeSet.add("item_" + i);
      console.log(hugeSet);
      return true;
    `;
    const { host } = makeHost();
    const [direct, [worker]] = await Promise.all([executeCode(code, host), runWorkerBatch([code])]);
    expect(direct.isError).toBeFalsy();
    expect(worker?.isError).toBe(false);

    const workerLogs = worker?.body.logs;
    const directLogs = payload(direct).logs;
    expect(Array.isArray(workerLogs)).toBe(true);
    expect(workerLogs).toEqual(directLogs);
    const lines = Array.isArray(workerLogs) ? workerLogs.map(String) : [];

    expect(lines[0]).toBe("NaN Infinity -Infinity");
    expect(lines[1]).toBe('{"a":NaN,"b":Infinity,"c":-Infinity}');
    expect(lines[2]).toBe("2025-04-15T12:00:00.000Z Invalid Date");
    expect(lines[3]).toBe('RangeError: bad range {"code":"E_RANGE"}');
    expect(lines[3]).not.toMatch(/at <eval>|taxharness-code\.js/);
    expect(lines[4]).toBe('Map(2) {"k" => 1, "m" => 2} Set(2) {10, 20} /tax\\d+/gi [Promise]');
    expect(lines[5]).toBe('Map(1) {"self" => "[Circular]"}');
    expect(lines[6]).toBe('Set(1) {"[Circular]"}');
    expect(lines[7]).toBe('Error: loop "[Circular]"');
    expect(lines[8]).toContain("[MaxDepth]");
    expect(lines.every((line) => line.length <= CODE_LIMITS.maxLogChars)).toBe(true);
  }, 30_000);

  it("resists prototype tampering, hostile getters, cycles, depth bombs, and DAG amplification in worker mode", async () => {
    const scripts = [
      `
        Object.prototype.toJSON = () => "hijacked";
        Date.prototype.toISOString = () => "hijacked-date";
        Date.prototype.getTime = () => 0;
        Map.prototype.entries = function* () { yield ["hijacked", 1]; };
        Object.defineProperty(Map.prototype, "size", { get() { return 999999; } });
        Set.prototype.values = function* () { yield "hijacked"; };
        Object.defineProperty(Set.prototype, "size", { get() { return 999999; } });
        RegExp.prototype.toString = () => "/hijacked/";
        Object.defineProperty(RegExp.prototype, "flags", { get() { throw new Error("flags trap"); } });
        Object.defineProperty(RegExp.prototype, "global", { get() { throw new Error("global trap"); } });
        Object.defineProperty(Promise, Symbol.hasInstance, { value: () => false });
        const re = /abc/gi;
        Object.defineProperty(re, "global", { get() { throw new Error("own trap"); } });
        Object.defineProperty(re, Symbol.toStringTag, { value: "Plain" });
        const err = new Error("safe");
        Object.defineProperty(err, "name", { get() { throw new Error("name trap"); } });
        Object.defineProperty(err, "message", { get() { throw new Error("msg trap"); } });
        Object.defineProperty(err, "details", { get() { throw new Error("details trap"); } });
        Object.defineProperty(err, "stack", { get() { throw new Error("stack trap"); } });
        return {
          date: new Date("2025-04-15T00:00:00.000Z"),
          map: new Map([["real", 42]]),
          set: new Set(["ok"]),
          re,
          err,
        };
      `,
      `
        Object.defineProperty(Promise, Symbol.hasInstance, { value: () => false });
        const p = Promise.resolve(1);
        Object.defineProperty(p, Symbol.toStringTag, { value: "Object" });
        return { p };
      `,
      'const m = new Map(); m.set("self", m); return m;',
      "const m = new Map(); m.set(m, 1); return m;",
      "const s = new Set(); s.add(s); return s;",
      'const e = new Error("self"); e.details = e; return e;',
      'let m = new Map([["v", 1]]); for (let i = 0; i < 80; i++) m = new Map([["n", m]]); return m;',
      "let s = new Set([1]); for (let i = 0; i < 80; i++) s = new Set([s]); return s;",
      'let e = new Error("leaf"); for (let i = 0; i < 80; i++) { const next = new Error("lvl"); next.details = e; e = next; } return e;',
      'let m = new Map([["a", "x"]]); for (let i = 0; i < 30; i++) m = new Map([["l", m], ["r", m]]); return m;',
      'let s = new Set(["x"]); for (let i = 0; i < 30; i++) s = new Set([[s, s]]); return s;',
      'return new RegExp("a".repeat(300000));',
    ];

    const results = await runWorkerBatch(scripts);
    expect(results[0]?.isError).toBe(false);
    expect(results[0]?.body.result).toEqual({
      date: "2025-04-15T00:00:00.000Z",
      map: [["real", 42]],
      set: ["ok"],
      re: "/abc/gi",
      err: { name: "Error", message: "" },
    });

    expect(results[1]?.isError).toBe(true);
    expect(String(results[1]?.body.error)).toMatch(/unawaited Promise/i);

    for (const idx of [2, 3, 4, 5]) {
      expect(results[idx]?.isError).toBe(true);
      expect(String(results[idx]?.body.error)).toMatch(/circular reference/i);
    }

    for (const idx of [6, 7, 8]) {
      expect(results[idx]?.isError).toBe(true);
      expect(String(results[idx]?.body.error)).toMatch(/nesting depth/i);
    }

    for (const idx of [9, 10, 11]) {
      expect(results[idx]?.isError).toBe(true);
      expect(String(results[idx]?.body.error)).toMatch(/larger than 262144 bytes/i);
    }
  }, 45_000);

  it("keeps enumerable custom fields on returned Error subclasses without ever exposing stack", async () => {
    const fieldsArb = fc.record({
      code: fc.stringMatching(/^E_[A-Z]{1,10}$/),
      status: fc.integer({ min: 100, max: 599 }),
      retryable: fc.boolean(),
      details: fc.oneof(fc.string({ maxLength: 20 }), fc.record({ line: fc.integer({ min: 0, max: 99 }) })),
      message: fc.string({ maxLength: 40 }),
    });

    await fc.assert(
      fc.asyncProperty(fieldsArb, async ({ code, status, retryable, details, message }) => {
        const script = `
          class CodedError extends Error {
            constructor(msg) {
              super(msg);
              this.name = "CodedError";
              this.code = ${JSON.stringify(code)};
              this.status = ${status};
              this.retryable = ${retryable};
              this.details = ${JSON.stringify(details)};
              this.cause2 = new RangeError("inner");
              this.skipped = () => 1;
              Object.defineProperty(this, "stack", { enumerable: true, get: () => "secret-stack" });
              Object.defineProperty(this, "broken", { enumerable: true, get: () => { throw 5; } });
            }
          }
          return new CodedError(${JSON.stringify(message)});
        `;
        const { host } = makeHost();
        const [direct, [worker]] = await Promise.all([executeCode(script, host), runWorkerBatch([script])]);
        const expected = {
          name: "CodedError",
          message,
          code,
          status,
          retryable,
          details,
          cause2: { name: "RangeError", message: "inner" },
        };
        expect(direct.isError).toBeFalsy();
        expect(worker?.isError).toBe(false);
        expect(payload(direct).result).toEqual(expected);
        expect(worker?.body.result).toEqual(expected);
      }),
      { numRuns: 5 },
    );
  }, 45_000);

  it("never reports an unawaited Promise when a getter throws a bare number", async () => {
    const thrown = [1, 2, 3, 4, 5];
    const cases = thrown.flatMap((n) => [
      `return { get boom() { throw ${n}; } };`,
      `const e = new Error("x"); e.details = { get boom() { throw ${n}; } }; return e;`,
      `return await taxharness.search({ get boom() { throw ${n}; } });`,
    ]);
    const workerItems = await runWorkerBatch(cases);
    const baseline = String(workerItems[0]?.body.error);
    for (let i = 0; i < cases.length; i++) {
      const { host, seenSearches } = makeHost();
      const direct = await executeCode(cases[i] ?? "", host);
      const worker = workerItems[i];
      expect(direct.isError).toBe(true);
      expect(worker?.isError).toBe(true);
      expect(String(payload(direct).error)).not.toMatch(/unawaited Promise|circular|nesting depth|larger than/i);
      expect(worker?.body.error).toBe(payload(direct).error);
      if (i % 3 === 0) expect(worker?.body.error).toBe(baseline);
      expect(seenSearches).toHaveLength(0);
    }
  }, 45_000);
});
