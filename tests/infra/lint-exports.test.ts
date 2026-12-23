import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AstParseReason,
  analyzeExports,
  checkExportRatchet,
  createResolver,
  updateExportRatchet,
} from "../../scripts/lint/lint-exports.js";

function withFixture(files: Record<string, string>, fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "taxharness-exports-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(root, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("AST export linter", () => {
  it("detects dead value and type exports and distinguishes internal-only exports", () => {
    withFixture(
      {
        "src/math.ts": [
          "export const deadConst = 1;",
          "export type DeadType = { a: number };",
          "export function internalHelper(x: number): number { return x + 1; }",
          "export type InternalType = { v: number };",
          "export function usedExternally(t: InternalType): number { return internalHelper(t.v); }",
        ].join("\n"),
        "tests/math.test.ts": 'import { usedExternally } from "../src/math.js";\nconsole.log(usedExternally({ v: 2 }));\n',
      },
      (root) => {
        const result = analyzeExports(root);
        expect(result.deadExports).toEqual([
          { file: "src/math.ts", name: "deadConst", line: 1, kind: "value" },
          { file: "src/math.ts", name: "DeadType", line: 2, kind: "type" },
        ]);
        expect(result.unreferencedCounts).toEqual({ "src/math.ts": 2 });
        expect(result.unreferencedExternal["src/math.ts"]?.map((s) => s.name)).toEqual(["internalHelper", "InternalType"]);
      },
    );
  });

  it("enforces ratchet ceilings, shrinks on update, and requires allowIncrease to grow", () => {
    const counts = { "src/grown.ts": 4, "src/new.ts": 1, "src/shrunk.ts": 2 };
    const ratchet = { files: { "src/grown.ts": 3, "src/shrunk.ts": 5, "src/deleted.ts": 2 } };
    const shrunk = updateExportRatchet(counts, ratchet, false);
    expect(shrunk).toEqual({ files: { "src/grown.ts": 3, "src/shrunk.ts": 2 } });
    expect(checkExportRatchet(counts, shrunk)).toEqual([
      { file: "src/grown.ts", count: 4, ceiling: 3 },
      { file: "src/new.ts", count: 1, ceiling: 0 },
    ]);
    const grown = updateExportRatchet(counts, ratchet, true);
    expect(grown).toEqual({ files: { "src/grown.ts": 4, "src/new.ts": 1, "src/shrunk.ts": 2 } });
    expect(checkExportRatchet(counts, grown)).toEqual([]);
  });

  it("propagates barrel star re-exports only for symbols actually imported", () => {
    withFixture(
      {
        "src/core/leaf.ts": "export const usedViaBarrel = 1;\nexport const unusedViaBarrel = 2;\nexport type DeadBarrelType = string;\n",
        "src/core/index.ts": 'export * from "./leaf.js";\n',
        "src/consumer.ts": 'import { usedViaBarrel } from "./core/index.js";\nexport const out = usedViaBarrel;\n',
        "tests/consumer.test.ts": 'import { out } from "../src/consumer.js";\nconsole.log(out);\n',
      },
      (root) => {
        const result = analyzeExports(root);
        expect(result.deadExports).toEqual([
          { file: "src/core/leaf.ts", name: "unusedViaBarrel", line: 2, kind: "value" },
          { file: "src/core/leaf.ts", name: "DeadBarrelType", line: 3, kind: "type" },
        ]);
        expect(result.unreferencedCounts).toEqual({});
      },
    );
  });

  it("preserves exports imported via file-relative and repo-root-relative formal scripts", () => {
    withFixture(
      {
        "src/tax/states/index.ts": "export function calculateStateReturn(): number { return 1; }\n",
        "src/tax/core/form-2441.ts": "export function calculateForm2441(): number { return 2; }\n",
        "src/tax/core/form-8962.ts": "export function calculateForm8962(): number { return 3; }\n",
        "formal/states/cliff-catalog.ts":
          'import { calculateStateReturn } from "../../src/tax/states/index.js";\nconsole.log(calculateStateReturn());\n',
        "formal/z3/bun_sync_2441.js":
          'import { calculateForm2441 } from "./src/tax/core/form-2441.ts";\nconsole.log(calculateForm2441());\n',
        "formal/z3/bun_sync_runner.js":
          'import { calculateForm8962 } from "./src/tax/core/form-8962.ts";\nconsole.log(calculateForm8962());\n',
      },
      (root) => {
        const result = analyzeExports(root);
        expect(result.deadExports).toEqual([]);
        expect(result.unreferencedCounts).toEqual({});
      },
    );
  });

  it("exempts runtime entrypoints and handles dynamic imports without hiding dead types", () => {
    withFixture(
      {
        "src/index.ts":
          'export const app = 1;\nexport async function run() { const m = await import("./export/mod.js"); return m.fill(); }\n',
        "src/server/local-server.ts": "export const port = 3000;\n",
        "src/ui/main.tsx": "export const rootEl = null;\n",
        "src/export/mod.ts": "export function fill(): number { return 1; }\nexport type DeadModType = number;\n",
      },
      (root) => {
        const result = analyzeExports(root);
        expect(result.deadExports).toEqual([{ file: "src/export/mod.ts", name: "DeadModType", line: 2, kind: "type" }]);
        expect(result.unreferencedCounts).toEqual({});
      },
    );
  });

  it("ignores commented-out and string-literal import/export statements", () => {
    withFixture(
      {
        "src/mod.ts": [
          "export const dead = 1;",
          "// export const commentedLine = 2;",
          "/*\nexport const commentedBlock = 3;\n*/",
          "const tpl = `\nexport const inTemplate = 4;\n`;",
          'const inline = "; export const inString = 5;";',
          "export const live = tpl.length + inline.length;",
        ].join("\n"),
        "tests/mod.test.ts": [
          'import { live } from "../src/mod.js";',
          '// import { dead } from "../src/mod.js";',
          '/* import { dead } from "../src/mod.js"; */',
          'const s = `; import { dead } from "../src/mod.js";\nimport { dead } from "../src/mod.js";`;',
          "console.log(live, s);",
        ].join("\n"),
      },
      (root) => {
        const hybrid = analyzeExports(root);
        const full = analyzeExports(root, { forceFullAst: true });
        expect(hybrid).toEqual(full);
        expect(hybrid.deadExports).toEqual([{ file: "src/mod.ts", name: "dead", line: 1, kind: "value" }]);
        expect(hybrid.totalExports).toBe(2);
      },
    );
  });

  it("resolves specifiers purely from the in-memory knownFiles set without filesystem probes", () => {
    const known = new Set(["src/a.ts", "src/sub/index.tsx", "formal/run.js"]);
    const resolveSpec = createResolver("/nonexistent-taxharness-root", known);
    expect(resolveSpec("src/consumer.ts", "./a.js")).toBe("src/a.ts");
    expect(resolveSpec("src/consumer.ts", "./sub")).toBe("src/sub/index.tsx");
    expect(resolveSpec("formal/run.js", "./src/a.ts")).toBe("src/a.ts");
    expect(resolveSpec("tests/t.ts", "/src/a.js")).toBe("src/a.ts");
    expect(resolveSpec("src/consumer.ts", "./missing.js")).toBeNull();
  });

  it("only invokes typescript5 AST parsing for dynamic imports, uncertain syntax, and unreferenced exports", () => {
    withFixture(
      { "src/clean.ts": "export const ok = 1;\n", "tests/clean.test.ts": 'import { ok } from "../src/clean.js";\nconsole.log(ok);\n' },
      (root) => {
        const parsed: Array<{ file: string; reason: AstParseReason }> = [];
        const result = analyzeExports(root, { onAstParse: (file, reason) => parsed.push({ file, reason }) });
        expect(result.deadExports).toEqual([]);
        expect(parsed).toEqual([]);
      },
    );

    withFixture(
      {
        "src/clean.ts": "export const ok = 1;\n",
        "src/dynamic.ts": 'export async function load() { const { ok } = await import("./clean.js"); return ok; }\n',
        "src/destructured.ts": "export const { a, b } = { a: 1, b: 2 };\n",
        "src/unref.ts": "export const internal = 1;\nexport const used = internal + 1;\n",
        "tests/all.test.ts": [
          'import { load } from "../src/dynamic.js";',
          'import { a, b } from "../src/destructured.js";',
          'import { used } from "../src/unref.js";',
          "console.log(load, a, b, used);",
        ].join("\n"),
      },
      (root) => {
        const parsed: Array<{ file: string; reason: AstParseReason }> = [];
        const hybrid = analyzeExports(root, { onAstParse: (file, reason) => parsed.push({ file, reason }) });
        const full = analyzeExports(root, { forceFullAst: true });
        expect(hybrid).toEqual(full);
        expect(parsed).toEqual([
          { file: "src/destructured.ts", reason: "uncertain" },
          { file: "src/dynamic.ts", reason: "dynamic-import" },
          { file: "src/unref.ts", reason: "unreferenced-export" },
        ]);
      },
    );
  });

  it("matches full typescript5 AST across complex export syntax forms", () => {
    withFixture(
      {
        "src/complex.ts": [
          "const localVal = 1;",
          "type LocalType = string;",
          "type TypeOnly = number;",
          "export { localVal as renamedVal, type LocalType as RenamedType };",
          "export type { TypeOnly };",
          "export const enum Mode { A = 1 }",
          "export abstract class Base {}",
          "export async function* gen() { yield 1; }",
          "export const m1 = 1, m2 = 2;",
          "export default function ignoredDefault() { return 0; }",
        ].join("\n"),
        "tests/complex.test.ts": [
          'import { renamedVal, Mode, Base, gen, m1 } from "../src/complex.js";',
          "console.log(renamedVal, Mode.A, Base, gen, m1);",
        ].join("\n"),
      },
      (root) => {
        const hybrid = analyzeExports(root);
        const full = analyzeExports(root, { forceFullAst: true });
        expect(hybrid).toEqual(full);
        expect(hybrid.deadExports.map((e) => `${e.name}:${e.kind}:${e.line}`)).toEqual(["m2:value:9"]);
        expect(hybrid.unreferencedExternal["src/complex.ts"]?.map((e) => `${e.name}:${e.kind}:${e.line}`)).toEqual([
          "RenamedType:type:4",
          "TypeOnly:type:5",
        ]);
      },
    );
  });

  it("falls back to AST for regex literals containing /* and backslash-continued strings", () => {
    withFixture(
      {
        "src/regex.ts": ["const re = /\\/*/; // comment", "export const real = 1;", "const re2 = /[*/]/;", "console.log(re, re2);"].join(
          "\n",
        ),
        "src/continued.ts": ['const s = "foo \\', "export const fake = 1;\\", 'bar";', "export const real = s.length;"].join("\n"),
        "tests/edge.test.ts": [
          'import { real as r1 } from "../src/regex.js";',
          'import { real as r2 } from "../src/continued.js";',
          "console.log(r1, r2);",
        ].join("\n"),
      },
      (root) => {
        const parsed: Array<{ file: string; reason: AstParseReason }> = [];
        const hybrid = analyzeExports(root, { onAstParse: (file, reason) => parsed.push({ file, reason }) });
        const full = analyzeExports(root, { forceFullAst: true });
        expect(hybrid).toEqual(full);
        expect(hybrid.deadExports).toEqual([]);
        expect(hybrid.totalExports).toBe(2);
        expect(parsed).toEqual([
          { file: "src/continued.ts", reason: "uncertain" },
          { file: "src/regex.ts", reason: "uncertain" },
        ]);
      },
    );
  });

  it("matches full typescript5 AST parsing across the entire repository", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const hybrid = analyzeExports(repoRoot);
    const full = analyzeExports(repoRoot, { forceFullAst: true });
    expect(hybrid.srcFiles).toEqual(full.srcFiles);
    expect(hybrid.totalExports).toBe(full.totalExports);
    expect(hybrid.deadExports).toEqual(full.deadExports);
    expect(hybrid.unreferencedExternal).toEqual(full.unreferencedExternal);
    expect(hybrid.unreferencedCounts).toEqual(full.unreferencedCounts);
  }, 30_000);
});
