import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { ALL_SCANNER_CATEGORIES, discoverTopLevelConstants, discoverTopLevelFunctions } from "../../formal/mutation/ast-mutants.ts";
import {
  generateMutants,
  MUTATION_TARGETS,
  resolveTargetCategories,
  selectTargetConstants,
  selectTargetFunctions,
} from "../../formal/mutation/mutants.ts";
import { syntaxErrorCount } from "../helpers/mutation-batch-check.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

const PARSE_BATCH_COUNT = 12;

interface BatchOutcome {
  totalMutants: number;
  invalid: string[];
  error?: string;
}

function runBatchPool(batches: readonly (readonly string[])[]): Promise<BatchOutcome[]> {
  const workerCount = Math.max(1, Math.min(6, availableParallelism()));
  const workers = Array.from(
    { length: workerCount },
    () =>
      new Worker(new URL("../helpers/mutation-batch-worker.ts", import.meta.url), { execArgv: ["--disable-warning=ExperimentalWarning"] }),
  );
  return new Promise((resolve, reject) => {
    const outcomes = new Array<BatchOutcome>(batches.length);
    let next = 0;
    let done = 0;
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      for (const worker of workers) void worker.terminate();
      if (error) reject(error);
      else resolve(outcomes);
    };
    const dispatch = (worker: Worker): void => {
      const id = next++;
      if (id >= batches.length) return;
      const rels = batches[id];
      if (rels === undefined) return;
      worker.postMessage({ id, rels, root: REPO_ROOT });
    };
    if (batches.length === 0) {
      finish();
      return;
    }
    for (const worker of workers) {
      worker.on("message", (message: BatchOutcome & { id: number }) => {
        if (settled) return;
        if (message.error !== undefined) {
          finish(new Error(message.error));
          return;
        }
        outcomes[message.id] = { totalMutants: message.totalMutants, invalid: message.invalid };
        done += 1;
        if (done === batches.length) finish();
        else dispatch(worker);
      });
      worker.on("error", (error) => finish(error instanceof Error ? error : new Error(String(error))));
      dispatch(worker);
    }
  });
}

let outcomesPromise: Promise<BatchOutcome[]> | undefined;
const batchOutcomes = (): Promise<BatchOutcome[]> => {
  outcomesPromise ??= runBatchPool(PARSE_BATCHES);
  return outcomesPromise;
};

function balancedBatches(rels: readonly string[], count: number): string[][] {
  const batches = Array.from({ length: count }, () => ({ rels: [] as string[], cost: 0 }));
  const sized = rels.map((rel) => ({ rel, cost: readFileSync(path.resolve(REPO_ROOT, rel), "utf8").length ** 2 }));
  for (const { rel, cost } of sized.sort((a, b) => b.cost - a.cost)) {
    const lightest = batches.reduce((best, batch) => (batch.cost < best.cost ? batch : best));
    lightest.rels.push(rel);
    lightest.cost += cost;
  }
  return batches.map((batch) => batch.rels);
}

const PARSE_BATCHES = balancedBatches(
  MUTATION_TARGETS.map((target) => target.rel),
  PARSE_BATCH_COUNT,
);

describe("AST mutation discovery and operators", () => {
  it("discovers both top-level function declarations and arrow functions", () => {
    const sample = [
      'import { something } from "./other.js";',
      "type Alias = number;",
      "export function declaredFn(x: number): number {",
      '  if (x < 0) throw new RangeError("bad");',
      "  return x + 1;",
      "}",
      "const arrowFn = (a: number, b: number): number => a * b;",
      "export const exportedArrow = (flag: boolean, v?: number) => (!flag ? (v ?? 5) : Math.abs(v ?? 2));",
    ].join("\n");

    const fns = discoverTopLevelFunctions("sample.ts", sample);
    expect(fns.map((f) => f.name)).toEqual(["declaredFn", "arrowFn", "exportedArrow"]);
  });

  it("enforces excludeFunctions validation", () => {
    const sample = "export function keep(x: number) { return x + 1; }\nexport function skip(x: number) { return x; }";

    const { selected, excluded } = selectTargetFunctions("sample.ts", sample, { skip: "non-computational helper" });
    expect(selected.map((f) => f.name)).toEqual(["keep"]);
    expect(excluded.map((f) => f.name)).toEqual(["skip"]);

    expect(() => selectTargetFunctions("sample.ts", sample, { missing: "typo" })).toThrow();
    expect(() => selectTargetFunctions("sample.ts", sample, { skip: "   " })).toThrow();
  });

  it("skips imports, type annotations, comments, and throw guards while generating all new operator kinds", () => {
    const sample = [
      'import type { Foo } from "./foo.js";',
      "type T = { a: number };",
      "export function ops(a: number, b: number, flag: boolean, opt?: number): number {",
      '  if (a < 0) throw new Error("guard");',
      "  let acc = opt ?? 10;",
      "  acc += Math.abs(a) * Math.trunc(b) / 2 % 3;",
      "  const chosen = !flag ? true : false;",
      "  for (let i = 0; i < 3; i += 1) { acc -= 2; }",
      "  return chosen ? acc : 0;",
      "}",
    ].join("\n");

    const mutants = generateMutants("sample.ts", sample);
    const ops = new Set(mutants.map((m) => m.operator));
    const binaryPairs = new Set(mutants.filter((m) => m.operator === "binary").map((m) => `${m.before}->${m.after}`));

    expect(ops.has("ternary-swap")).toBe(true);
    expect(ops.has("nullish")).toBe(true);
    expect(ops.has("unary-not")).toBe(true);
    expect(ops.has("boolean")).toBe(true);
    expect(ops.has("compound")).toBe(true);
    expect(ops.has("math-unwrap")).toBe(true);
    expect(ops.has("literal-1")).toBe(true);
    expect(binaryPairs.has("*->/")).toBe(true);
    expect(binaryPairs.has("/->*")).toBe(true);
    expect(binaryPairs.has("%->/")).toBe(true);
    expect(mutants.every((m) => !m.lineText.includes("throw new Error"))).toBe(true);
  });

  it("mutates unary-minus on non-literal operands with safe parenthesization while skipping negative literals", () => {
    const sample = [
      "export function negs(a: number, b: number, obj: { v: number }, fn: () => number): number {",
      "  const x = -a;",
      "  const y = -obj.v;",
      "  const z = -fn();",
      "  const w = -(a + b);",
      "  const lit = -5;",
      "  const big = -2n;",
      "  return x + y + z + w + lit + Number(big);",
      "}",
    ].join("\n");

    const mutants = generateMutants("sample.ts", sample);
    const unaryMinus = mutants.filter((m) => m.operator === "unary-minus");
    expect(unaryMinus.map((m) => `${m.before}->${m.after}`)).toEqual(["-a->a", "-obj.v->obj.v", "-fn()->fn()", "-(a + b)->(a + b)"]);
    expect(unaryMinus.some((m) => m.before === "-5" || m.before === "-2n")).toBe(false);

    const exprContext = "export function sub(a: number, b: number): number { return a + -b; }";
    const exprMutants = generateMutants("expr.ts", exprContext).filter((m) => m.operator === "unary-minus");
    expect(exprMutants).toHaveLength(1);
    expect(exprMutants[0]?.text).toContain("a + b");

    const tightReturn = "export function tight(a: number): number { return-a; }";
    const tightMutants = generateMutants("tight.ts", tightReturn).filter((m) => m.operator === "unary-minus");
    expect(tightMutants).toHaveLength(1);
    expect(tightMutants[0]?.text).toContain("return(a)");

    const plusUnary = "export function plusUnary(a: number, b: number): number { return a+-+b; }";
    const plusMutants = generateMutants("plus.ts", plusUnary).filter((m) => m.operator === "unary-minus");
    expect(plusMutants).toHaveLength(1);
    expect(plusMutants[0]?.text).toContain("a+(+b)");
  });

  it("perturbs decimal float literals with exact decimal steps", () => {
    const sample = [
      "export const RATES = { phaseIn: 0.15, fica: 0.0765, half: 0.5, whole: 2.0, zero: 0.0, nine: 0.09, exact: 1.000000000000000001 };",
      "export function calc(x: number): number { return x * 0.25; }",
    ].join("\n");

    const mutants = generateMutants("rates.ts", sample);
    const floatMutants = mutants.filter((m) => m.operator === "float+step" || m.operator === "float-step");
    const pairs = floatMutants.map((m) => `${m.fn}:${m.operator}:${m.before}->${m.after}`);
    expect(pairs).toContain("RATES:float+step:0.15->0.16");
    expect(pairs).toContain("RATES:float-step:0.15->0.14");
    expect(pairs).toContain("RATES:float+step:0.0765->0.0766");
    expect(pairs).toContain("RATES:float-step:0.0765->0.0764");
    expect(pairs).toContain("RATES:float+step:0.5->0.6");
    expect(pairs).toContain("RATES:float-step:0.5->0.4");
    expect(pairs).toContain("RATES:float+step:0.0->0.1");
    expect(pairs.some((p) => p.startsWith("RATES:float-step:0.0->"))).toBe(false);
    expect(pairs).toContain("RATES:float+step:0.09->0.1");
    expect(pairs).toContain("RATES:float-step:0.09->0.08");
    expect(pairs.some((p) => p.includes("1.000000000000000001"))).toBe(false);
    expect(pairs).toContain("calc:float+step:0.25->0.26");
    expect(pairs).toContain("calc:float-step:0.25->0.24");
    expect(floatMutants.every((m) => !/[eE]/.test(m.after))).toBe(true);
  });

  it("traverses function default parameter initializers under the enclosing function scope", () => {
    const sample = [
      "export function withDefaults(a: number, offset = 0, rate = 0.25, strict = false): number {",
      "  return strict ? a + offset : Math.round(a * rate);",
      "}",
    ].join("\n");

    const mutants = generateMutants("defaults.ts", sample);
    const paramMutants = mutants.filter((m) => m.line === 1);
    expect(paramMutants.every((m) => m.fn === "withDefaults")).toBe(true);
    expect(paramMutants.map((m) => `${m.operator}:${m.before}->${m.after}`)).toEqual([
      "literal+1:0->1",
      "float-step:0.25->0.24",
      "float+step:0.25->0.26",
      "boolean:false->true",
    ]);
  });

  it("discovers top-level non-function constants and enforces excludeConstants validation", () => {
    const sample = [
      "export const CAP = 200_000;",
      "const LABEL_ONLY = 'hello';",
      "export const TABLE = { rate: 0.15, active: true };",
      "export const fnConst = (x: number) => x + 1;",
    ].join("\n");

    const constants = discoverTopLevelConstants("consts.ts", sample);
    expect(constants.map((c) => c.name)).toEqual(["CAP", "LABEL_ONLY", "TABLE"]);

    const { selected, excluded } = selectTargetConstants("consts.ts", sample, { LABEL_ONLY: "display string metadata" });
    expect(selected.map((c) => c.name)).toEqual(["CAP", "TABLE"]);
    expect(excluded.map((c) => c.name)).toEqual(["LABEL_ONLY"]);

    expect(() => selectTargetConstants("consts.ts", sample, { missing: "typo" })).toThrow();
    expect(() => selectTargetConstants("consts.ts", sample, { CAP: "   " })).toThrow();
  });

  it("supports phased rollout filtering by scanner category", () => {
    const sample = ["export const RATE = 0.15;", "export function f(x: number, offset = 0): number { return -x + offset + RATE; }"].join(
      "\n",
    );

    const all = generateMutants("rollout.ts", sample);
    const noConstants = generateMutants("rollout.ts", sample, undefined, {
      categories: new Set(ALL_SCANNER_CATEGORIES.filter((c) => c !== "module-constants")),
    });
    const noUnaryMinus = generateMutants("rollout.ts", sample, undefined, {
      categories: new Set(ALL_SCANNER_CATEGORIES.filter((c) => c !== "unary-minus")),
    });
    const noDefaultParams = generateMutants("rollout.ts", sample, undefined, {
      categories: new Set(ALL_SCANNER_CATEGORIES.filter((c) => c !== "default-params")),
    });
    const noFloats = generateMutants("rollout.ts", sample, undefined, {
      categories: new Set(ALL_SCANNER_CATEGORIES.filter((c) => c !== "float-literal")),
    });

    expect(all.some((m) => m.fn === "RATE")).toBe(true);
    expect(noConstants.some((m) => m.fn === "RATE")).toBe(false);
    expect(noUnaryMinus.some((m) => m.operator === "unary-minus")).toBe(false);
    expect(noDefaultParams.some((m) => m.line === 2 && m.before === "0")).toBe(false);
    expect(noFloats.some((m) => m.operator === "float+step" || m.operator === "float-step")).toBe(false);

    const target = { disabledCategories: ["module-constants" as const] };
    expect(resolveTargetCategories(target)?.has("module-constants")).toBe(false);
    expect(resolveTargetCategories(target, new Set(["float-literal", "module-constants"]))?.has("unary-minus")).toBe(false);
  });

  it("produces unary-minus and constant/float mutants on required tax targets", () => {
    const unaryMinusSuffixes = [
      "/form-7203.ts",
      "/form-2555.ts",
      "/schedule-k1-routing.ts",
      "/form-8615-worksheet.ts",
      "/federal-other-taxes.ts",
      "/form-461.ts",
      "/form-6198.ts",
    ];
    for (const suffix of unaryMinusSuffixes) {
      const target = MUTATION_TARGETS.find((t) => t.rel.endsWith(suffix));
      expect(target?.rel.endsWith(suffix)).toBe(true);
      if (!target) continue;
      const source = readFileSync(path.resolve(REPO_ROOT, target.rel), "utf8");
      const mutants = generateMutants(target.rel, source, target.excludeFunctions, { excludeConstants: target.excludeConstants });
      expect(mutants.filter((m) => m.operator === "unary-minus").length).toBeGreaterThan(0);
    }

    const eicTarget = MUTATION_TARGETS.find((t) => t.rel.endsWith("/eic-params.ts"));
    expect(eicTarget?.rel.endsWith("/eic-params.ts")).toBe(true);
    if (eicTarget) {
      const eicSource = readFileSync(path.resolve(REPO_ROOT, eicTarget.rel), "utf8");
      const eicMutants = generateMutants(eicTarget.rel, eicSource, eicTarget.excludeFunctions, {
        excludeConstants: eicTarget.excludeConstants,
      });
      expect(eicMutants.filter((m) => m.fn === "CREDIT_RATE_BPS" || m.fn === "PHASEOUT_RATE_BPS").length).toBeGreaterThan(0);
    }

    for (const suffix of ["/core/params.ts", "/core/form-8863.ts", "/form-6251.ts"]) {
      const floatTarget = MUTATION_TARGETS.find((t) => t.rel.endsWith(suffix));
      expect(floatTarget?.rel.endsWith(suffix)).toBe(true);
      if (!floatTarget) continue;
      const floatSource = readFileSync(path.resolve(REPO_ROOT, floatTarget.rel), "utf8");
      const floatMutants = generateMutants(floatTarget.rel, floatSource, floatTarget.excludeFunctions, {
        excludeConstants: floatTarget.excludeConstants,
      });
      expect(floatMutants.filter((m) => m.operator === "float+step" || m.operator === "float-step").length).toBeGreaterThan(0);
    }
  });

  it("detects a syntax error in the parser used for the mutant scan", () => {
    expect(syntaxErrorCount("broken.ts", "function f( { return 1;")).toBeGreaterThan(0);
  });

  it("scans every mutation target once and keeps thousands of mutants in the scan", () => {
    expect(PARSE_BATCHES.flat().sort()).toEqual(MUTATION_TARGETS.map((target) => target.rel).sort());
    expect(PARSE_BATCHES.every((batch) => batch.length > 0)).toBe(true);
  });

  it.concurrent.each(PARSE_BATCHES.map((_, index) => ({ batch: index + 1, index })))(
    "generates zero unparsable mutants in target batch $batch",
    async ({ index }) => {
      const outcomes = await batchOutcomes();
      const outcome = outcomes[index];
      if (outcome === undefined) throw new Error(`missing outcome for batch ${index + 1}`);
      expect(outcome.invalid).toEqual([]);
      expect(outcome.totalMutants).toBeGreaterThan(6_000 / PARSE_BATCHES.length);
    },
    60_000,
  );
});
