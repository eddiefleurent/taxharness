import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";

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
        code: 'return await taxharness.call("taxharness_calculate", {});',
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

describe("native recursion isolation", () => {
  const nested = "let a = 1; for (let i = 0; i < 20000; i++) a = [a];";
  const nativeGetter = 'const o = { get x() { return eval("(".repeat(4000) + "1" + ")".repeat(4000)); } };';
  const cases = {
    stringify: nested + "return JSON.stringify(a);",
    parse: 'return JSON.parse("[".repeat(20000) + "1" + "]".repeat(20000));',
    syntax: "return " + "(".repeat(4000) + "1" + ")".repeat(4000),
    dynamicSyntax: 'return eval("(".repeat(4000) + "1" + ")".repeat(4000));',
    resumedSyntax: 'await taxharness.search("test"); return eval("(".repeat(4000) + "1" + ")".repeat(4000));',
    toString: "return String({ toString() { return String(this); } });",
    valueOf: "return +{ valueOf() { return +this; } };",
    primitive: "return +{ [Symbol.toPrimitive]() { return +this; } };",
    flat: nested + "return a.flat(Infinity);",
    getter: "return { get x() { return this.x; } }.x;",
    proxy: "let a = {}; for (let i = 0; i < 20000; i++) a = new Proxy(a, {}); return a.x;",
    proxyConstruct: "let F = function () {}; for (let i = 0; i < 20000; i++) F = new Proxy(F, {}); return new F();",
    logGetter: nativeGetter + "console.log(o); return 1;",
    logGetterCatch: nativeGetter + 'try { console.log(o); } catch {} console.log("after"); return 1;',
    callGetter: nativeGetter + 'return await taxharness.call("taxharness_calculate", o);',
    callGetterCatch: nativeGetter + 'try { await taxharness.call("taxharness_calculate", o); } catch {} return 1;',
    searchGetter: nativeGetter + "return await taxharness.search(o);",
    searchGetterCatch: nativeGetter + "try { await taxharness.search(o); } catch {} return 1;",
    searchCategoryGetter: nativeGetter + 'return await taxharness.search("test", o);',
    resumedLogGetterCatch:
      'await taxharness.search("test"); ' + nativeGetter + 'try { console.log(o); } catch {} console.log("after"); return 1;',
    resumedCallGetterCatch:
      'await taxharness.search("test"); ' + nativeGetter + 'try { await taxharness.call("taxharness_calculate", o); } catch {} return 1;',
    resumedSearchGetterCatch: 'await taxharness.search("test"); ' + nativeGetter + "try { await taxharness.search(o); } catch {} return 1;",
  };
  const resumedCases = new Set(["resumedSyntax", "resumedLogGetterCatch", "resumedCallGetterCatch", "resumedSearchGetterCatch"]);

  it.each(["executeCode", "runCodeInWorker"])(
    "bounds failures and recovers after every shape in %s",
    async (entry) => {
      const run = await runBunScript(`
      import { CODE_LIMITS, executeCode } from "./src/mcp/sandbox/code-execute.ts";
      import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";
      const invoke = async code => {
        const response = await ${entry}(
          code,
          { call: async () => ({ ok: true, data: {} }), search: async () => ({ ok: true, data: {} }) },
          CODE_LIMITS,
        );
        return { failed: Boolean(response.isError), ...JSON.parse(response.content[0].text) };
      };
      for (const [name, code] of Object.entries(${JSON.stringify(cases)})) {
        console.log(JSON.stringify([name, await invoke(code), await invoke("return 42;")]));
      }
    `);
      expect(run.code, run.stderr).toBe(0);
      const rows = run.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(rows.map(([name]) => name)).toEqual(Object.keys(cases));
      for (const [name, failure, recovery] of rows) {
        const calls = resumedCases.has(name) ? [{ name: "taxharness_tool_search", ok: true }] : [];
        expect.soft(failure, name).toEqual({ failed: true, error: "Script exceeded the stack limit.", calls, logs: [] });
        expect.soft(recovery, name).toEqual({ failed: false, result: 42, calls: [], logs: [] });
      }
      expect(run.stderr).toBe("");
    },
    30_000,
  );

  it.each(["executeCode", "runCodeInWorker"])(
    "preserves stack-limit failure when a nested callback discards the runtime during bridge handling in %s",
    async (entry) => {
      const evil = 'const evil = { get y() { return eval("(".repeat(4000) + "1" + ")".repeat(4000)); } };';
      const innerTriggers = {
        log: "try { console.log(evil); } catch {}",
        call: 'try { taxharness.call("taxharness_calculate", evil); } catch {}',
        search: "try { taxharness.search(evil); } catch {}",
      };
      const outerShapes: Array<[string, (trigger: string) => string]> = [
        ["returnGetter", (t) => `${evil} return { get x() { ${t} return 1; } };`],
        ["throwNameGetter", (t) => `${evil} throw { get name() { ${t} return "CustomError"; }, message: "benign" };`],
        ["throwMessageGetter", (t) => `${evil} throw { name: "CustomError", get message() { ${t} return "benign"; } };`],
        [
          "throwDetailsGetter",
          (t) =>
            `${evil} const e = new Error("benign"); Object.defineProperty(e, "details", { get() { ${t} return { ok: true }; } }); throw e;`,
        ],
        ["logGetter", (t) => `${evil} console.log({ get x() { ${t} return "ok"; } }); return 1;`],
        ["callArgsGetter", (t) => `${evil} await taxharness.call("taxharness_calculate", { get x() { ${t} return 1; } }); return 1;`],
        ["searchQueryGetter", (t) => `${evil} await taxharness.search({ get x() { ${t} return 1; } }); return 1;`],
      ];
      const nestedCases = Object.fromEntries(
        outerShapes.flatMap(([outerName, build]) =>
          Object.entries(innerTriggers).map(([innerName, trigger]) => [`${outerName}:${innerName}`, build(trigger)]),
        ),
      );
      const run = await runBunScript(`
        import { CODE_LIMITS, executeCode } from "./src/mcp/sandbox/code-execute.ts";
        import { runCodeInWorker } from "./src/mcp/sandbox/code-sandbox.ts";
        const invoke = async (code) => {
          const response = await ${entry}(
            code,
            { call: async () => ({ ok: true, data: {} }), search: async () => ({ ok: true, data: {} }) },
            CODE_LIMITS,
          );
          return { failed: Boolean(response.isError), ...JSON.parse(response.content[0].text) };
        };
        for (const [name, code] of Object.entries(${JSON.stringify(nestedCases)})) {
          console.log(JSON.stringify([name, await invoke(code), await invoke("return 42;")]));
        }
      `);
      expect(run.code, run.stderr).toBe(0);
      const rows = run.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(rows.map(([name]) => name)).toEqual(Object.keys(nestedCases));
      for (const [name, failure, recovery] of rows) {
        expect.soft(failure, name).toEqual({ failed: true, error: "Script exceeded the stack limit.", calls: [], logs: [] });
        expect.soft(recovery, name).toEqual({ failed: false, result: 42, calls: [], logs: [] });
      }
      expect(run.stderr).toBe("");
    },
    30_000,
  );
});
