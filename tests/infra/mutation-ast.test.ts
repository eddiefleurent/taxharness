import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import { describe, expect, it } from "vitest";
import { discoverTopLevelFunctions } from "../../formal/mutation/ast-mutants.ts";
import { generateMutants, MUTATION_TARGETS, selectTargetFunctions } from "../../formal/mutation/mutants.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const tsMod: typeof ts = createRequire(import.meta.url)("typescript5");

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

  it("generates zero unparsable mutants across all 41 MUTATION_TARGETS", () => {
    const broken = tsMod.createSourceFile(
      "broken.ts",
      "function f( { return 1;",
      tsMod.ScriptTarget.ESNext,
      false,
      tsMod.ScriptKind.TS,
    ) as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
    expect((broken.parseDiagnostics ?? []).length).toBeGreaterThan(0);

    let totalMutants = 0;
    let invalid = 0;
    for (const target of MUTATION_TARGETS) {
      const source = readFileSync(path.resolve(REPO_ROOT, target.rel), "utf8");
      const mutants = generateMutants(target.rel, source, target.excludeFunctions);
      totalMutants += mutants.length;
      for (const mutant of mutants) {
        const sf = tsMod.createSourceFile(
          target.rel,
          mutant.text,
          tsMod.ScriptTarget.ESNext,
          false,
          tsMod.ScriptKind.TS,
        ) as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
        const syntaxErrors = (sf.parseDiagnostics ?? []).filter((d) => d.category === tsMod.DiagnosticCategory.Error);
        if (syntaxErrors.length > 0) invalid++;
      }
    }
    expect(invalid).toBe(0);
    expect(totalMutants).toBeGreaterThan(3500);
  }, 60_000);
});
