import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type CodeHost, executeCode } from "../../src/mcp/sandbox/code-execute.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { searchTools } from "../../src/mcp/tool-discovery.js";

const registered = resolveStdioTools(false);

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function parsePayload(result: { isError?: boolean; content: readonly { text: string }[]; structuredContent?: unknown }) {
  return asRecord(result.isError === true ? JSON.parse(result.content[0]?.text ?? "{}") : result.structuredContent);
}

const BUN_DRIVER_SCRIPT = `
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import { CODE_LIMITS } from "./src/mcp/sandbox/code-execute.ts";
import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";

let unhandled = null;
process.on("unhandledRejection", (reason) => { unhandled = String(reason); });

let workerBudgetMs = null;
const postToWorker = Worker.prototype.postMessage;
Worker.prototype.postMessage = function (message, ...rest) {
  if (message?.type === "run") workerBudgetMs = message.limits.timeoutMs;
  return postToWorker.call(this, message, ...rest);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const parse = (r) => (r.isError ? JSON.parse(r.content[0]?.text ?? "{}") : r.structuredContent);

async function runInterleaving(scenario) {
  let inFlight = 0;
  let maxInFlight = 0;
  const started = [];
  const events = [];
  const ops = scenario.ops;
  const maxCallsRaw = scenario.maxCalls === "NaN" ? Number.NaN : scenario.maxCalls === "Infinity" ? Number.POSITIVE_INFINITY : scenario.maxCalls;
  const timeoutRaw = scenario.timeoutMs === "NaN" ? Number.NaN : scenario.timeoutMs === "Infinity" ? Number.POSITIVE_INFINITY : scenario.timeoutMs;
  const limits = { ...CODE_LIMITS, maxCalls: maxCallsRaw, timeoutMs: timeoutRaw };
  const exprs = ops.map((op, index) =>
    op.kind === "search"
      ? \`taxharness.search(\${JSON.stringify("q" + index)})\`
      : \`taxharness.call("taxharness_template", \${JSON.stringify({ idx: index })})\`,
  );
  const code = \`const settled = await Promise.allSettled([\${exprs.join(", ")}]); return settled.map((s) => s.status === "fulfilled" ? { ok: true, v: s.value } : { ok: false, err: s.reason.message });\`;

  const host = {
    call: (_name, args) => {
      const idx = Number(args.idx);
      const op = ops[idx];
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      started.push("call:" + idx);
      events.push("start:call:" + idx);
      if (op.mode === "syncThrow") {
        events.push("end:call:" + idx);
        inFlight -= 1;
        throw new Error("sync call boom");
      }
      return (async () => {
        await wait(op.delayMs);
        events.push("end:call:" + idx);
        inFlight -= 1;
        if (op.mode === "asyncReject") throw new Error("async call boom");
        return { ok: true, data: { kind: "call", idx } };
      })();
    },
    search: (query) => {
      const idx = Number(String(query).slice(1));
      const op = ops[idx];
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      started.push("search:" + idx);
      events.push("start:search:" + idx);
      if (op.mode === "syncThrow") {
        events.push("end:search:" + idx);
        inFlight -= 1;
        throw new Error("sync search boom");
      }
      return (async () => {
        await wait(op.delayMs);
        events.push("end:search:" + idx);
        inFlight -= 1;
        if (op.mode === "asyncReject") throw new Error("async search boom");
        return { ok: true, data: { kind: "search", idx } };
      })();
    },
  };

  const res = await runCodeInWorker(code, host, limits);
  return {
    isError: Boolean(res.isError),
    payload: parse(res),
    maxInFlight,
    started,
    events,
    unhandled,
    workerBudgetMs,
  };
}

async function runAbortScenario(scenario) {
  const controller = new AbortController();
  if (scenario.preAborted) controller.abort();
  let childAborted = false;
  const started = [];
  const ops = scenario.ops;
  const exprs = ops.map((op, index) =>
    op.kind === "search"
      ? \`taxharness.search(\${JSON.stringify("q" + index)})\`
      : \`taxharness.call("taxharness_template", \${JSON.stringify({ idx: index })})\`,
  );
  const code = \`return await Promise.all([\${exprs.join(", ")}]);\`;
  const runOp = (label, idx, signal) => {
    started.push(label);
    if (idx === scenario.abortAtIndex) {
      return new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          childAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener("abort", () => {
          childAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
        setTimeout(() => controller.abort(), 15);
      });
    }
    return wait(5).then(() => ({ ok: true, data: { label } }));
  };
  const host = {
    call: (_name, args, signal) => runOp("call:" + Number(args.idx), Number(args.idx), signal),
    search: (query, _category, signal) => {
      const idx = Number(String(query).slice(1));
      return runOp("search:" + idx, idx, signal);
    },
  };
  const res = await runCodeInWorker(code, host, CODE_LIMITS, controller.signal);
  await wait(20);
  return {
    isError: Boolean(res.isError),
    payload: parse(res),
    started,
    childAborted,
    unhandled,
  };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  const req = JSON.parse(line);
  const out = req.type === "abort" ? await runAbortScenario(req) : await runInterleaving(req);
  process.stdout.write(JSON.stringify(out) + "\\n");
}
process.exit(0);
`;

class BunSandboxDriver {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private readonly waiters: ((line: string) => void)[] = [];

  constructor() {
    this.child = spawn("bun", ["-e", BUN_DRIVER_SCRIPT], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (;;) {
        const nl = this.buffer.indexOf("\n");
        if (nl < 0) break;
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        this.waiters.shift()?.(line);
      }
    });
  }

  request(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const onExit = (code: number | null) => reject(new Error(`Bun sandbox driver exited (${String(code)})`));
      this.child.once("exit", onExit);
      this.waiters.push((line) => {
        this.child.off("exit", onExit);
        resolve(asRecord(JSON.parse(line)));
      });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.child.once("close", () => resolve());
      this.child.stdin.end();
    });
  }
}

describe("MCP sandbox queueing and search arg properties", () => {
  const driver = new BunSandboxDriver();

  afterAll(async () => {
    await driver.close();
  });

  it("preserves exact sandbox/direct search parity across 200-char control-escaped and multibyte UTF-8 queries", async () => {
    const escapedControlArb = fc
      .array(fc.constantFrom("\u0001", "\u0007", "\u001b", "\u001f", "€", "w", "-", "2", " "), { minLength: 1, maxLength: 200 })
      .map((chars) => chars.join(""));

    const host: CodeHost = {
      call: async () => ({ ok: true, data: {} }),
      search: async (query, category) => {
        const res = searchTools(registered, { ...(query !== undefined && { query }), ...(category !== undefined && { category }) });
        return res.isError === true
          ? { ok: false, error: String(parsePayload(res).error ?? "Search failed.") }
          : { ok: true, data: res.structuredContent };
      },
    };

    const worstCaseEscaped = "\u0001".repeat(200);
    expect(Buffer.byteLength(JSON.stringify(worstCaseEscaped))).toBe(1202);
    const directWorst = searchTools(registered, { query: worstCaseEscaped });
    expect(directWorst.isError).not.toBe(true);
    const sandboxWorst = await executeCode(`return await taxharness.search(${JSON.stringify(worstCaseEscaped)});`, host);
    expect(sandboxWorst.isError).not.toBe(true);
    expect(parsePayload(sandboxWorst).result).toEqual(directWorst.structuredContent);

    await fc.assert(
      fc.asyncProperty(escapedControlArb, async (query) => {
        const direct = searchTools(registered, { query });
        const sandbox = await executeCode(`return await taxharness.search(${JSON.stringify(query)});`, host);
        expect(Boolean(sandbox.isError)).toBe(Boolean(direct.isError));
        if (direct.isError !== true) {
          expect(parsePayload(sandbox).result).toEqual(direct.structuredContent);
        }
      }),
      { numRuns: 15 },
    );

    let hostHits = 0;
    const countingHost: CodeHost = {
      call: async () => ({ ok: true, data: {} }),
      search: async () => {
        hostHits += 1;
        return { ok: true, data: {} };
      },
    };
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2049, max: 3000 }), async (len) => {
        const before = hostHits;
        const res = await executeCode(`return await taxharness.search("x".repeat(${len}));`, countingHost);
        expect(res.isError).toBe(true);
        expect(String(parsePayload(res).error)).toMatch(/2048-byte size limit/);
        expect(hostHits).toBe(before);
      }),
      { numRuns: 5 },
    );
  }, 30_000);

  it("serializes arbitrary search/call interleavings in FIFO order, recovers from throws, and clamps maxCalls and timeoutMs", async () => {
    const opArb = fc.record({
      kind: fc.constantFrom<"search" | "call">("search", "call"),
      mode: fc.constantFrom<"ok" | "syncThrow" | "asyncReject">("ok", "syncThrow", "asyncReject"),
      delayMs: fc.integer({ min: 0, max: 12 }),
    });
    const maxCallsCaseArb = fc.oneof(
      fc.integer({ min: -5, max: 0 }).map((n) => ({ rawMaxCalls: n as number | "NaN" | "Infinity", expectedLimit: 0 })),
      fc.integer({ min: 1, max: 6 }).map((k) => ({ rawMaxCalls: k as number | "NaN" | "Infinity", expectedLimit: k })),
      fc
        .tuple(fc.integer({ min: 0, max: 4 }), fc.constantFrom(0.1, 0.5, 0.9))
        .map(([k, frac]) => ({ rawMaxCalls: (k + frac) as number | "NaN" | "Infinity", expectedLimit: k })),
    );
    const timeoutArb = fc.oneof(
      fc.integer({ min: -100, max: 0 }),
      fc.constantFrom<number | "NaN" | "Infinity">(5_000, 120_000, "NaN", "Infinity"),
    );

    await fc.assert(
      fc.asyncProperty(
        fc.array(opArb, { minLength: 1, maxLength: 6 }),
        maxCallsCaseArb,
        timeoutArb,
        async (ops, { rawMaxCalls, expectedLimit }, timeoutMs) => {
          const out = await driver.request({ type: "interleave", ops, maxCalls: rawMaxCalls, timeoutMs });
          expect(out.unhandled).toBeNull();
          expect(out.isError).toBe(false);
          expect(Number(out.maxInFlight)).toBeLessThanOrEqual(1);

          const expectedStartedCount = Math.min(ops.length, expectedLimit);
          const started = Array.isArray(out.started) ? out.started.map(String) : [];
          const events = Array.isArray(out.events) ? out.events.map(String) : [];

          const expectedOrder = ops.slice(0, expectedStartedCount).map((op, idx) => `${op.kind}:${idx}`);
          expect(started).toEqual(expectedOrder);
          expect(events).toEqual(expectedOrder.flatMap((label) => [`start:${label}`, `end:${label}`]));

          const resultList = asRecord(out.payload).result;
          expect(Array.isArray(resultList)).toBe(true);
          const settled = Array.isArray(resultList) ? resultList.map(asRecord) : [];
          expect(settled).toHaveLength(ops.length);
          for (let i = 0; i < ops.length; i++) {
            const entry = settled[i] ?? {};
            const op = ops[i];
            if (i >= expectedStartedCount) {
              expect(entry.ok).toBe(false);
              expect(String(entry.err)).toContain(`Tool-call limit of ${expectedLimit} reached.`);
            } else if (op?.mode === "ok") {
              expect(entry.ok).toBe(true);
              expect(entry.v).toEqual({ kind: op.kind, idx: i });
            } else {
              expect(entry.ok).toBe(false);
              expect(entry.err).toBe(op?.kind === "search" ? "Tool search failed." : "Tool call failed.");
            }
          }
        },
      ),
      { numRuns: 10 },
    );

    const burstOps = Array.from({ length: 105 }, (_, i) => ({ kind: i % 2 === 0 ? "search" : "call", mode: "ok", delayMs: 0 }));
    for (const rawMaxCalls of [150, "NaN", "Infinity"] as const) {
      const out = await driver.request({ type: "interleave", ops: burstOps, maxCalls: rawMaxCalls, timeoutMs: 15_000 });
      expect(out.unhandled).toBeNull();
      expect(out.isError).toBe(false);
      expect(Number(out.maxInFlight)).toBe(1);
      const started = Array.isArray(out.started) ? out.started.map(String) : [];
      expect(started).toHaveLength(100);
      const resultList = asRecord(out.payload).result;
      const settled = Array.isArray(resultList) ? resultList.map(asRecord) : [];
      expect(settled).toHaveLength(105);
      expect(settled.slice(0, 100).every((entry) => entry.ok === true)).toBe(true);
      for (const overflow of settled.slice(100)) {
        expect(overflow.ok).toBe(false);
        expect(String(overflow.err)).toContain("Tool-call limit of 100 reached.");
      }
    }

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 20 }), async (tinyTimeoutMs) => {
        const out = await driver.request({
          type: "interleave",
          ops: [{ kind: "search", mode: "ok", delayMs: 25 }],
          maxCalls: 5,
          timeoutMs: tinyTimeoutMs,
        });
        expect(out.unhandled).toBeNull();
        expect(Number(out.workerBudgetMs)).toBeGreaterThanOrEqual(100);
        if (out.isError) expect(asRecord(out.payload).error).toBe("Script stopped at the time limit.");
        else expect(out.started).toEqual(["search:0"]);
      }),
      { numRuns: 4 },
    );
  }, 60_000);

  it("cancels queued operations and aborts the active host signal on parent AbortSignal cancellation across arbitrary queues", async () => {
    const opArb = fc.record({ kind: fc.constantFrom<"search" | "call">("search", "call") });

    await fc.assert(
      fc.asyncProperty(
        fc.array(opArb, { minLength: 1, maxLength: 5 }),
        fc.boolean(),
        fc.nat({ max: 10 }),
        async (ops, preAborted, pick) => {
          const abortAtIndex = pick % ops.length;
          const out = await driver.request({ type: "abort", ops, preAborted, abortAtIndex });
          expect(out.unhandled).toBeNull();
          expect(out.isError).toBe(true);
          expect(asRecord(out.payload).error).toBe("Tool call aborted.");
          const started = Array.isArray(out.started) ? out.started.map(String) : [];
          if (preAborted) {
            expect(started).toEqual([]);
            expect(out.childAborted).toBe(false);
          } else {
            const expectedStarted = ops.slice(0, abortAtIndex + 1).map((op, idx) => `${op.kind}:${idx}`);
            expect(started).toEqual(expectedStarted);
            expect(out.childAborted).toBe(true);
          }
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);
});
