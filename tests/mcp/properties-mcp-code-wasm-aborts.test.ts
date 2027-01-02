import { spawn } from "node:child_process";
import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import * as fc from "fast-check";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { describe, expect, it } from "vitest";
import { executeCode } from "../../src/mcp/sandbox/code-execute.js";
import { MAX_NATIVE_DEPTH, sourceExceedsDepth } from "../../src/mcp/sandbox/source-depth-guard.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const STACK_ERROR = "Script exceeded the stack limit.";
const rangeError = ["RangeError", true, "Maximum call stack size exceeded"];

async function runCases(codes: readonly string[]) {
  const frames = codes.map((code, id) =>
    JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "taxharness_code_execute", arguments: { code } } }),
  );
  const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdin.end(`${frames.join("\n")}\n`);
  expect(await exited).toBe(0);
  expect(stderr).not.toContain("Aborted(");
  const byId = new Map<number, Record<string, unknown>>();
  for (const line of stdout.trim().split("\n")) {
    const response = JSON.parse(line);
    if (typeof response.id === "number") byId.set(response.id, JSON.parse(response.result.content[0].text));
  }
  return codes.map((_, id) => byId.get(id));
}

const caught = (code: string) => `try { ${code} } catch (e) { return [e.name, e instanceof RangeError, e.message]; }`;

function nestedValue(depth: number, array: boolean): unknown {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = array ? [value] : { a: value };
  return value;
}

function validOperations(value: unknown, separator: string, depth: number, space: number) {
  const log: string[] = [];
  let reads = 0;
  const container = {
    get x() {
      reads++;
      return value;
    },
    toJSON(key: string) {
      log.push(key);
      return { z: this.x, skip: false };
    },
  };
  const json = JSON.stringify(
    container,
    (key, item) => {
      log.push(key);
      return key === "skip" ? undefined : item;
    },
    space,
  );
  const revived = JSON.parse(json, (key, item) => (key === "z" ? [item] : item));
  const listed = JSON.stringify(container, ["skip", "z", "z"], "·");
  const arr = [[null, undefined, [separator]], [true, value], []];
  const sparse = arr[1]!;
  delete sparse[0];
  return [
    json,
    revived,
    listed,
    log,
    reads,
    arr.flat(depth),
    arr.flatMap((item, index) => (index === 1 ? [item] : item)),
    arr.join(separator),
    arr.toString(),
    arr.toLocaleString(),
  ];
}

describe("QuickJS native-depth guards through the worker", () => {
  it("returns clean errors at the depth boundary for recursive data operations", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 132, max: 141 }), async (depth) => {
        const array = `let x = 1; for (let i = 0; i < ${depth}; i++) x = [x];`;
        const object = `let x = 1; for (let i = 0; i < ${depth}; i++) x = { a: x };`;
        const bodies = [
          `return JSON.parse(${JSON.stringify(`${"[".repeat(depth)}1${"]".repeat(depth)}`)});`,
          `return JSON.parse(${JSON.stringify(`${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`)});`,
          `${array} return JSON.stringify(x);`,
          `${object} return JSON.stringify(x);`,
          ...["flat(Infinity)", "join()", "toString()", "toLocaleString()"].map((method) => `${array} return x.${method};`),
        ];
        const responses = await runCases(bodies.flatMap((code) => [code, caught(code)]).concat("return 42;"));
        bodies.forEach((_, i) => {
          expect(responses[i * 2]?.error).toBe(STACK_ERROR);
          expect(responses[i * 2 + 1]?.result).toEqual(rangeError);
        });
        expect(responses.at(-1)?.result).toBe(42);
      }),
      { numRuns: 3 },
    );
  }, 60_000);

  it("guards source and all dynamic compiler entry points at the depth boundary", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 132, max: 141 }), async (depth) => {
        const expression = `${"(".repeat(depth)}1${")".repeat(depth)}`;
        const direct = [
          `return ${expression};`,
          `return ${"[".repeat(depth)}0${"]".repeat(depth)};`,
          `return ${"!".repeat(depth)}0;`,
          `return f${"()".repeat(depth)};`,
          "{".repeat(depth) + "}".repeat(depth),
        ];
        const body = JSON.stringify(`return ${expression};`);
        const dynamic = [
          `eval(${JSON.stringify(expression)});`,
          `Function(${body});`,
          `new Function(${body});`,
          `(async function () {}).constructor(${body});`,
          `(function* () {}).constructor(${body});`,
          `(async function* () {}).constructor(${body});`,
        ];
        const responses = await runCases([...direct, ...dynamic.flatMap((code) => [code, caught(code)]), "return 42;"]);
        for (const response of responses.slice(0, direct.length)) expect(response?.error).toBe(STACK_ERROR);
        dynamic.forEach((_, i) => {
          expect(responses[direct.length + i * 2]?.error).toBe(STACK_ERROR);
          expect(responses[direct.length + i * 2 + 1]?.result).toEqual(rangeError);
        });
        expect(responses.at(-1)?.result).toBe(42);
      }),
      { numRuns: 2 },
    );
  }, 60_000);

  it("allows flat semicolon-free statements without resetting multiline expression depth", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 101, max: 160 }),
        fc.constantFrom("\n", "\r\n", "\u2028", "\u2029", " /*\n*/ "),
        async (count, newline) => {
          const expected = Array.from({ length: count }, (_, i) => i);
          const source = ["const rows = []", ...expected.map((i) => `rows.push(${i})`), "return rows"].join(newline);
          const [direct, constructed] = await runCases([source, `return Function(${JSON.stringify(source)})();`]);
          expect(direct?.result).toEqual(expected);
          expect(constructed?.result).toEqual(expected);
          expect(sourceExceedsDepth(`return f${`${newline}()`.repeat(count)}`, count - 1)).toBe(true);
          expect(sourceExceedsDepth(`return x${`${newline}instanceof C`.repeat(count)}`, count - 1)).toBe(true);
        },
      ),
      { numRuns: 6 },
    );
  }, 60_000);

  it("matches native operations for bounded JSON, sparse arrays, and coercions", async () => {
    const wasm = await newQuickJSWASMModuleFromVariant(variant);
    await fc.assert(
      fc.asyncProperty(
        fc.jsonValue(),
        fc.string({ maxLength: 10 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 0, max: 12 }),
        async (value, separator, depth, space) => {
          const args = JSON.stringify([value, separator, depth, space]);
          const expression = `(${validOperations})(...JSON.parse(${JSON.stringify(args)}))`;
          const native = wasm.newContext();
          let expected: unknown;
          try {
            expected = native
              .unwrapResult(native.evalCode(`JSON.stringify(${expression})`))
              .consume((result) => JSON.parse(native.getString(result)));
          } finally {
            native.dispose();
          }
          const [response, lexical, edge] = await runCases([
            `return ${expression};`,
            `const text = ${JSON.stringify("[".repeat(145))}; /* ${"(".repeat(145)} */
            const template = \`${"{".repeat(145)}\${text.length}\`;
            if (text) /[(){}\\[\\]]/.test(template);
            return [eval("1 + 2"), Function("x", "return x / 2")(8), template.length];`,
            `const x = [1]; x.push(x, null, undefined);
            let reads = 0;
            const a = [];
            Object.defineProperty(a, "0", { get() { return ++reads; } });
            const n = [{ toLocaleString(...args) { return args.length; } }];
            const result = [x.join("|"), x.toString(), x.toLocaleString(), a.flat(), a.join(), reads, JSON.parse("[]"), JSON.stringify({}), n.toLocaleString("en")];
            const y = {}; y.y = y;
            for (const value of [y, 1n]) {
              try { JSON.stringify(value); } catch (e) { result.push(e.name); }
            }
            return result;`,
          ]);
          expect(response?.result).toEqual(expected);
          expect(lexical?.result).toEqual([3, 4, 148]);
          expect(edge?.result).toEqual(["1|||", "1,,,", "1,,,", [1], "2", 2, [], "{}", "0", "TypeError", "TypeError"]);
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);

  it("bounds host replies and error details before guest parsing", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 132, max: 141 }), fc.boolean(), async (depth, array) => {
        const value = nestedValue(depth, array);
        const host = {
          call: async () => ({ ok: true as const, data: value }),
          search: async () => ({ ok: false as const, error: "not found", details: value }),
        };
        const result = async (code: string) => JSON.parse((await executeCode(code, host)).content[0]?.text ?? "{}");
        expect((await result("return await taxharness.calculate({});")).error).toBe(STACK_ERROR);
        expect((await result(caught("return await taxharness.calculate({});"))).result).toEqual(rangeError);
        expect((await result("return await taxharness.search('q');")).error).toBe("Error: not found");
        expect((await result("return await taxharness.search('q');")).details).toBeUndefined();
        expect((await result("return 42;")).result).toBe(42);
      }),
      { numRuns: 4 },
    );
  }, 60_000);

  it("blocks division-vs-regex depth bypasses across direct, eval, and Function without discarding the runtime", async () => {
    const caughtWithAlive = (code: string) =>
      `let caught = null; try { ${code} } catch (e) { caught = [e.name, e instanceof RangeError, e.message]; } return { caught, alive: 40 + 2 };`;
    const buildBypasses = (depth: number, open: "(" | "[") => {
      const close = open === "(" ? ")" : "]";
      const deep = `${open.repeat(depth)}1${close.repeat(depth)}`;
      return {
        ofDiv: `const of = 10; return of / 2 + "[".length + ${deep} + "]".length / 1;`,
        fnExprDiv: `const x = function () {} / 2 + "[".length + ${deep} + "]".length / 1; return x;`,
        asyncFnExprDiv: `const x = async function () {} / 2 + "[".length + ${deep} + "]".length / 1; return x;`,
        classExprDiv: `const x = class {} / 2 + "[".length + ${deep} + "]".length / 1; return x;`,
        yieldDiv: `const yield = 10; return yield / 2 + "[".length + ${deep} + "]".length / 1;`,
        awaitDiv: `const await = 10; return await / 2 + "[".length + ${deep} + "]".length / 1;`,
        regexClass: `return /[${open.repeat(depth)}a${close.repeat(depth)}]/;`,
      };
    };
    const deep20k = buildBypasses(20_000, "(");
    for (const payload of Object.values(deep20k)) {
      expect(sourceExceedsDepth(payload, MAX_NATIVE_DEPTH)).toBe(true);
    }
    const host = { call: async () => ({ ok: true as const, data: {} }), search: async () => ({ ok: true as const, data: {} }) };
    const direct20kOf = JSON.parse((await executeCode(deep20k.ofDiv, host)).content[0]?.text ?? "{}");
    const direct20kFn = JSON.parse((await executeCode(deep20k.fnExprDiv, host)).content[0]?.text ?? "{}");
    expect(direct20kOf.error).toBe(STACK_ERROR);
    expect(direct20kFn.error).toBe(STACK_ERROR);
    const deep9k = buildBypasses(9_000, "(");
    const guest20k = (prefix: string) =>
      `const deep = "(".repeat(20000) + "1" + ")".repeat(20000); const payload = ${JSON.stringify(prefix)} + deep + ' + "]".length / 1;';`;
    const [directOf, directFn, evalOf, evalFn, ctorOf, ctorFn] = await runCases([
      deep9k.ofDiv,
      deep9k.fnExprDiv,
      `${guest20k('const of = 10; return of / 2 + "[".length + ')} ${caughtWithAlive('eval("(() => { " + payload + " })()");')}`,
      `${guest20k('const x = function () {} / 2 + "[".length + ')} ${caughtWithAlive('eval("(() => { " + payload + " })()");')}`,
      `${guest20k('const of = 10; return of / 2 + "[".length + ')} ${caughtWithAlive("Function(payload);")}`,
      `${guest20k('const x = function () {} / 2 + "[".length + ')} ${caughtWithAlive("Function(payload);")}`,
    ]);
    expect(directOf?.error).toBe(STACK_ERROR);
    expect(directFn?.error).toBe(STACK_ERROR);
    for (const response of [evalOf, evalFn, ctorOf, ctorFn]) {
      expect(response?.result).toEqual({ caught: rangeError, alive: 42 });
    }
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 132, max: 145 }), fc.constantFrom("(" as const, "[" as const), async (depth, open) => {
        const bypasses = buildBypasses(depth, open);
        const directPayloads = [bypasses.ofDiv, bypasses.fnExprDiv, bypasses.asyncFnExprDiv, bypasses.classExprDiv, bypasses.regexClass];
        const dynamicPayloads = Object.values(bypasses);
        for (const payload of dynamicPayloads) expect(sourceExceedsDepth(payload, MAX_NATIVE_DEPTH)).toBe(true);
        const cases = [
          ...directPayloads,
          ...dynamicPayloads.map((payload) => caughtWithAlive(`eval(${JSON.stringify(`(() => { ${payload} })()`)});`)),
          ...dynamicPayloads.map((payload) => caughtWithAlive(`Function(${JSON.stringify(payload)});`)),
          "return 42;",
        ];
        const responses = await runCases(cases);
        for (let i = 0; i < directPayloads.length; i++) {
          expect(responses[i]?.error).toBe(STACK_ERROR);
        }
        const offset = directPayloads.length;
        for (let i = 0; i < dynamicPayloads.length * 2; i++) {
          expect(responses[offset + i]?.result).toEqual({ caught: rangeError, alive: 42 });
        }
        expect(responses.at(-1)?.result).toBe(42);
      }),
      { numRuns: 2 },
    );
  }, 60_000);

  it("allows flat left-associative expressions and optional-chaining chains while still blocking recursive operators", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20, max: 35 }), fc.integer({ min: 130, max: 160 }), async (optCount, sumCount) => {
        const orCount = optCount + 2;
        const orChain = `const a = { b: ${orCount - 1} }; if (${Array.from({ length: orCount }, (_, i) => `a.b === ${i}`).join(" || ")}) return 1; return 0;`;
        const optionalChain = `const a = { b: ${optCount - 1} }; if (${Array.from({ length: optCount }, (_, i) => `a?.b === ${i}`).join(" || ")}) return 1; return 0;`;
        const filterCount = optCount + 6;
        const filterChain = `const arr = Array.from({ length: ${filterCount + 5} }, (_, i) => i); return arr.filter(i => ${Array.from({ length: filterCount }, (_, i) => `i === ${i}`).join(" || ")}).length;`;
        const addChain = `const a = 1; return ${Array.from({ length: sumCount }, () => "a").join(" + ")};`;
        const [rOr, rOpt, rFilter, rAdd] = await runCases([orChain, optionalChain, filterChain, addChain]);
        expect(rOr?.result).toBe(1);
        expect(rOpt?.result).toBe(1);
        expect(rFilter?.result).toBe(filterCount);
        expect(rAdd?.result).toBe(sumCount);
        expect(sourceExceedsDepth(`return ${Array.from({ length: sumCount }, () => "a").join(" = ")};`, MAX_NATIVE_DEPTH)).toBe(true);
        expect(sourceExceedsDepth(`return ${Array.from({ length: sumCount }, () => "a").join(" ** ")};`, MAX_NATIVE_DEPTH)).toBe(true);
        expect(sourceExceedsDepth(`return ${"a ? 1 + 1 : ".repeat(sumCount)}2;`, MAX_NATIVE_DEPTH)).toBe(true);
        expect(sourceExceedsDepth(`return ${"x => ".repeat(sumCount)}x;`, MAX_NATIVE_DEPTH)).toBe(true);
        expect(sourceExceedsDepth(`${"if (a) ".repeat(sumCount)}x = 1;`, MAX_NATIVE_DEPTH)).toBe(true);
        expect(sourceExceedsDepth(`${"if (a) x = 1; else ".repeat(sumCount)}x = 2;`, MAX_NATIVE_DEPTH)).toBe(true);
      }),
      { numRuns: 3 },
    );
  }, 60_000);

  it("prevents Object.prototype traps from intercepting guarded Function proxies", async () => {
    const [response] = await runCases([
      `let trapped = 0;
      Object.prototype.get = () => { trapped++; return "polluted"; };
      Object.prototype.has = () => { trapped++; return false; };
      try {
        return [Function.name, "length" in Function, Function("return 7")(), trapped];
      } finally {
        delete Object.prototype.get;
        delete Object.prototype.has;
      }`,
    ]);
    expect(response?.result).toEqual(["Function", true, 7, 0]);
  }, 30_000);
});
