import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { analyzeEagerly, analyzeInParallel } from "../../scripts/verify/affected-analyze.js";
import { type AffectedResult, computeAffectedTests, createAffectedResolver } from "../../scripts/verify/affected-tests.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const workspaces: string[] = [];

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "taxharness-affected-"));
  workspaces.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

type ReExportStyle = "named" | "alias" | "star" | "nested-star";

interface ModuleSpec {
  file: string;
  style: ReExportStyle;
  symbols: Array<{ local: string; exported: string }>;
}

interface BarrelWorld {
  modules: ModuleSpec[];
  changedModule: number;
}

const STYLES: readonly ReExportStyle[] = ["named", "alias", "star", "nested-star"];

function generateWorld(rng: SeededRng): BarrelWorld {
  const count = rng.int(2, 5);
  const modules: ModuleSpec[] = [];
  for (let i = 0; i < count; i++) {
    const style = STYLES[rng.int(0, STYLES.length - 1)] ?? "named";
    const symbols = Array.from({ length: rng.int(1, 3) }, (_, j) => {
      const local = `m${i}Symbol${j}`;
      return { local, exported: style === "alias" ? `${local}Renamed` : local };
    });
    modules.push({ file: style === "nested-star" ? `src/lib/deep/m${i}.ts` : `src/lib/m${i}.ts`, style, symbols });
  }
  return { modules, changedModule: rng.int(0, count - 1) };
}

function moduleSource(spec: ModuleSpec, index: number): string {
  const lines = spec.symbols.map((symbol, j) =>
    j % 2 === 0
      ? `export function ${symbol.local}(): number {\n  return ${index * 10 + j};\n}`
      : `export const ${symbol.local} = ${index * 10 + j};`,
  );
  return `${lines.join("\n")}\nexport type M${index}Shape = { value: number };\n`;
}

function barrelFiles(world: BarrelWorld): Record<string, string> {
  const files: Record<string, string> = { "package.json": "{}\n" };
  const barrel: string[] = [];
  const deep: string[] = [];
  world.modules.forEach((spec, index) => {
    files[spec.file] = moduleSource(spec, index);
    const base = path.posix.basename(spec.file, ".ts");
    const shape = `type M${index}Shape`;
    if (spec.style === "named") barrel.push(`export { ${[...spec.symbols.map((s) => s.local), shape].join(", ")} } from "./${base}.js";`);
    if (spec.style === "alias")
      barrel.push(`export { ${[...spec.symbols.map((s) => `${s.local} as ${s.exported}`), shape].join(", ")} } from "./${base}.js";`);
    if (spec.style === "star") barrel.push(`export * from "./${base}.js";`);
    if (spec.style === "nested-star") deep.push(`export * from "./${base}.js";`);
  });
  if (deep.length > 0) {
    files["src/lib/deep/index.ts"] = `${deep.join("\n")}\n`;
    barrel.push(`export * from "./deep/index.js";`);
  }
  files["src/lib/index.ts"] = `${barrel.join("\n")}\n`;
  world.modules.forEach((spec, index) => {
    spec.symbols.forEach((symbol, j) => {
      files[`tests/named-${index}-${j}.test.ts`] =
        `import { ${symbol.exported}, type M${index}Shape } from "../src/lib/index.js";\nexport const probe: M${index}Shape = { value: Number(${symbol.exported}) };\n`;
    });
  });
  files["tests/namespace.test.ts"] = `import * as lib from "../src/lib/index.js";\nexport const keys = Object.keys(lib);\n`;
  files["tests/side-effect.test.ts"] = `import "../src/lib/index.js";\nexport const loaded = true;\n`;
  files["tests/dynamic.test.ts"] = `export async function load(): Promise<unknown> {\n  return import("../src/lib/index.js");\n}\n`;
  files["tests/unrelated.test.ts"] = `export const unrelated = 1;\n`;
  return files;
}

function generateWorldModules(): ModuleSpec[] {
  return STYLES.map((style, index) => ({
    file: style === "nested-star" ? `src/lib/deep/m${index}.ts` : `src/lib/m${index}.ts`,
    style,
    symbols: [{ local: `m${index}Symbol0`, exported: style === "alias" ? `m${index}Symbol0Renamed` : `m${index}Symbol0` }],
  }));
}

function namedTests(world: BarrelWorld, moduleIndex: number): string[] {
  return (world.modules[moduleIndex]?.symbols ?? []).map((_, j) => `tests/named-${moduleIndex}-${j}.test.ts`);
}

const FAIL_CLOSED_TESTS = ["tests/dynamic.test.ts", "tests/namespace.test.ts", "tests/side-effect.test.ts"];

describe("affected-tests barrel resolution", () => {
  it("selects a named barrel import only when the module defining that symbol changes", () => {
    runProperty({
      name: "barrel named imports follow only the defining module",
      runs: 25,
      baseSeed: 0x5eed_a11,
      generate: generateWorld,
      check: (world) => {
        const root = workspace(barrelFiles(world));
        const changed = world.modules[world.changedModule]?.file ?? "";
        const result = computeAffectedTests(root, [changed]);
        const expected = [...namedTests(world, world.changedModule), ...FAIL_CLOSED_TESTS].sort();
        expect(result.fullSuite).toBe(false);
        expect(result.affected).toEqual(expected);
        for (let other = 0; other < world.modules.length; other++) {
          if (other === world.changedModule) continue;
          for (const test of namedTests(world, other)) expect(result.affected).not.toContain(test);
        }
        expect(result.affected).not.toContain("tests/unrelated.test.ts");
      },
    });
  });

  it("selects every barrel importer when the barrel itself changes", () => {
    runProperty({
      name: "barrel edits reach all importers",
      runs: 10,
      baseSeed: 0xba22e1,
      generate: generateWorld,
      check: (world) => {
        const root = workspace(barrelFiles(world));
        const result = computeAffectedTests(root, ["src/lib/index.ts"]);
        const everyNamed = world.modules.flatMap((_, index) => namedTests(world, index));
        expect(result.affected).toEqual([...everyNamed, ...FAIL_CLOSED_TESTS].sort());
      },
    });
  });

  it("resolves aliased and star re-exports to the exact defining module", () => {
    const root = workspace({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 2;\n",
      "src/c.ts": "export const c = 3;\n",
      "src/sub.ts": 'export * from "./c.js";\n',
      "src/index.ts": 'export { a as alpha } from "./a.js";\nexport * from "./b.js";\nexport * from "./sub.js";\n',
      "tests/alpha.test.ts": 'import { alpha } from "../src/index.js";\nexport const x = alpha;\n',
      "tests/b.test.ts": 'import { b } from "../src/index.js";\nexport const y = b;\n',
      "tests/c.test.ts": 'import { c } from "../src/index.js";\nexport const z = c;\n',
    });
    const select = createAffectedResolver(root);
    expect(select(["src/a.ts"]).affected).toEqual(["tests/alpha.test.ts"]);
    expect(select(["src/b.ts"]).affected).toEqual(["tests/b.test.ts"]);
    expect(select(["src/c.ts"]).affected).toEqual(["tests/c.test.ts"]);
    expect(select(["src/sub.ts"]).affected).toEqual(["tests/c.test.ts"]);
  });

  it("fails closed for namespace, side-effect, dynamic and require imports of a barrel", () => {
    const root = workspace({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 2;\n",
      "src/index.ts": 'export { a } from "./a.js";\nexport { b } from "./b.js";\n',
      "tests/ns.test.ts": 'import * as lib from "../src/index.js";\nexport const v = lib;\n',
      "tests/side.test.ts": 'import "../src/index.js";\n',
      "tests/dyn.test.ts": 'export const load = () => import("../src/index.js");\n',
      "tests/req.test.ts": 'export const load = () => require("../src/index.js");\n',
      "tests/a.test.ts": 'import { a } from "../src/index.js";\nexport const v = a;\n',
    });
    const all = ["tests/dyn.test.ts", "tests/ns.test.ts", "tests/req.test.ts", "tests/side.test.ts"];
    const select = createAffectedResolver(root);
    expect(select(["src/b.ts"]).affected).toEqual(all);
    expect(select(["src/a.ts"]).affected).toEqual(["tests/a.test.ts", ...all].sort());
  });

  it("fails closed when a requested name cannot be traced through the barrel", () => {
    const root = workspace({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 2;\n",
      "src/index.ts": 'import { a } from "./a.js";\nimport { b } from "./b.js";\nexport const { left, right } = { left: a, right: b };\n',
      "tests/left.test.ts": 'import { left } from "../src/index.js";\nexport const v = left;\n',
    });
    const select = createAffectedResolver(root);
    expect(select(["src/a.ts"]).affected).toEqual(["tests/left.test.ts"]);
    expect(select(["src/b.ts"]).affected).toEqual(["tests/left.test.ts"]);
  });
});

describe("affected-tests module slicing", () => {
  const files = {
    "src/dep-x.ts": "export const x = () => 1;\n",
    "src/dep-y.ts": "export const y = () => 2;\n",
    "src/dep-z.ts": "export const register = (value: number): number => value;\n",
    "src/dep-w.ts": "export const build = (): number => 4;\n",
    "src/mixed.ts": [
      'import { x } from "./dep-x.js";',
      'import { y } from "./dep-y.js";',
      'import { register } from "./dep-z.js";',
      'import { build } from "./dep-w.js";',
      "const helper = (): number => y() + 1;",
      "export function useX(): number {",
      "  return x();",
      "}",
      "export function useY(): number {",
      "  return helper();",
      "}",
      "export const TABLE = build();",
      "register(3);",
      "",
    ].join("\n"),
    "tests/use-y.test.ts": 'import { useY } from "../src/mixed.js";\nexport const v = useY();\n',
    "tests/use-x.test.ts": 'import { useX } from "../src/mixed.js";\nexport const v = useX();\n',
  };

  it("follows only the imports reachable from the imported declaration plus load-time code", () => {
    const select = createAffectedResolver(workspace(files));
    expect(select(["src/dep-x.ts"]).affected).toEqual(["tests/use-x.test.ts"]);
    expect(select(["src/dep-y.ts"]).affected).toEqual(["tests/use-y.test.ts"]);
    expect(select(["src/dep-z.ts"]).affected).toEqual(["tests/use-x.test.ts", "tests/use-y.test.ts"]);
    expect(select(["src/dep-w.ts"]).affected).toEqual(["tests/use-x.test.ts", "tests/use-y.test.ts"]);
    expect(select(["src/mixed.ts"]).affected).toEqual(["tests/use-x.test.ts", "tests/use-y.test.ts"]);
  });

  it("preserves load-time writes through local exports and nested barrels", () => {
    for (const statement of [
      "const saved = state.value = x;",
      "export default state.value = x;",
      "export default class Init { static { state.value = x; } }",
    ]) {
      const root = workspace({
        "src/input.ts": "export const x = 1;",
        "src/state.ts": "export const state = { value: 0 };",
        "src/init.ts": [
          'import { x } from "./input.js";',
          'import { state } from "./state.js";',
          statement,
          "export const other = 0;",
          "export const read = () => state.value;",
        ].join("\n"),
        "src/barrel.ts": 'export * from "./init.js";',
        "src/index.ts": 'export { other } from "./barrel.js";\nexport { state as current } from "./state.js";',
        "tests/local.test.ts": 'import { read } from "../src/init.js"; read();',
        "tests/barrel.test.ts": 'import { current } from "../src/index.js"; export const result = current.value;',
      });
      expect(computeAffectedTests(root, ["src/input.ts"]).affected).toEqual(["tests/barrel.test.ts", "tests/local.test.ts"]);
    }
  });

  it("keeps computed loads and deleted dynamic targets reachable", () => {
    const select = createAffectedResolver(
      workspace({
        "tests/computed.test.ts": "export const load = (specifier: string) => import(specifier);",
        "tests/deleted.test.ts": 'export const load = () => require("../src/gone.js");',
      }),
    );
    expect(select(["src/gone.ts"]).affected).toEqual(["tests/computed.test.ts", "tests/deleted.test.ts"]);
  });

  it("folds constant external dynamic imports while keeping relative and non-constant loads sound", () => {
    const select = createAffectedResolver(
      workspace({
        "README.md": "# readme\n",
        "data/config.json": "{}\n",
        "src/unrelated.ts": "export const u = 1;\n",
        "src/rel-target.ts": "export const value = 1;\n",
        "src/ext-join.ts": 'export const load = () => { const mod = ["node", "zlib"].join(":"); return import(mod); };\n',
        "src/ext-pkg.ts":
          'export const load = () => { const spec = ["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/"); return import(spec); };\n',
        "src/ext-lit.ts": 'export const load = () => { const spec = "node:path"; return import(spec); };\n',
        "src/rel-join.ts": 'export const load = () => { const spec = [".", "rel-target.js"].join("/"); return import(spec); };\n',
        "src/non-const-let.ts": 'export const load = () => { let spec = "node:zlib"; spec = "other"; return import(spec); };\n',
        "src/param-dyn.ts": "export const load = (specifier: string) => import(specifier);\n",
        "tests/ext-join.test.ts": 'import { load } from "../src/ext-join.js";\nexport const v = load;\n',
        "tests/ext-pkg.test.ts": 'import { load } from "../src/ext-pkg.js";\nexport const v = load;\n',
        "tests/ext-lit.test.ts": 'import { load } from "../src/ext-lit.js";\nexport const v = load;\n',
        "tests/rel-join.test.ts": 'import { load } from "../src/rel-join.js";\nexport const v = load;\n',
        "tests/non-const-let.test.ts": 'import { load } from "../src/non-const-let.js";\nexport const v = load;\n',
        "tests/param-dyn.test.ts": 'import { load } from "../src/param-dyn.js";\nexport const v = load;\n',
        "tests/readme.test.ts": 'import { readFileSync } from "node:fs";\nexport const doc = () => readFileSync("README.md", "utf8");\n',
      }),
    );
    expect(select(["src/unrelated.ts"]).affected).toEqual(["tests/non-const-let.test.ts", "tests/param-dyn.test.ts"]);
    expect(select(["data/config.json"]).affected).toEqual(["tests/non-const-let.test.ts", "tests/param-dyn.test.ts"]);
    expect(select(["src/rel-target.ts"]).affected).toEqual([
      "tests/non-const-let.test.ts",
      "tests/param-dyn.test.ts",
      "tests/rel-join.test.ts",
    ]);
    expect(select(["README.md"]).affected).toEqual(["tests/readme.test.ts"]);
  });

  it("keeps shadowed or concatenated dynamic load bindings fail-closed for code files only", () => {
    const select = createAffectedResolver(
      workspace({
        "src/other.ts": "export const x = 1;\n",
        "docs/note.md": "# note\n",
        "tests/shadowed.test.ts":
          'export const a = () => { const spec = "node:zlib"; return spec; };\nexport const b = (spec: string) => import(spec);\n',
        "tests/destructured.test.ts":
          'export const a = () => { const spec = "node:zlib"; return spec; };\nexport const b = (obj: { spec: string }) => { const { spec } = obj; return import(spec); };\n',
        "tests/multiline-param.test.ts":
          'export const a = () => { const spec = "node:zlib"; return spec; };\nexport function b(\n  first,\n  spec,\n) {\n  return import(spec);\n}\n',
        "tests/concat.test.ts": 'export const a = (s: string) => { const spec = "node:zlib" + s; return import(spec); };\n',
      }),
    );
    expect(select(["src/other.ts"]).affected).toEqual([
      "tests/concat.test.ts",
      "tests/destructured.test.ts",
      "tests/multiline-param.test.ts",
      "tests/shadowed.test.ts",
    ]);
    expect(select(["docs/note.md"]).affected).toEqual([]);
  });

  it("treats type-only imports as dependencies", () => {
    const root = workspace({
      "src/shape.ts": "export interface Shape {\n  side: number;\n}\n",
      "tests/shape.test.ts": 'import type { Shape } from "../src/shape.js";\nexport const s: Shape = { side: 1 };\n',
    });
    expect(computeAffectedTests(root, ["src/shape.ts"]).affected).toEqual(["tests/shape.test.ts"]);
  });

  it("maps .js specifiers to .ts and .tsx sources and directory specifiers to index files", () => {
    const root = workspace({
      "src/view.tsx": "export const View = () => null;\n",
      "src/pkg/index.ts": "export const pkg = 1;\n",
      "tests/view.test.tsx": 'import { View } from "../src/view.js";\nexport const v = View;\n',
      "tests/pkg.test.ts": 'import { pkg } from "../src/pkg";\nexport const p = pkg;\n',
    });
    const select = createAffectedResolver(root);
    expect(select(["src/view.tsx"]).affected).toEqual(["tests/view.test.tsx"]);
    expect(select(["src/pkg/index.ts"]).affected).toEqual(["tests/pkg.test.ts"]);
  });
});

describe("affected-tests global triggers and meta tests", () => {
  const files = {
    "package.json": "{}\n",
    "vitest.config.ts": "export default {};\n",
    "tsconfig.json": "{}\n",
    "src/a.ts": "export const a = 1;\n",
    "docs/guide.md": "# guide\n",
    "tests/a.test.ts": 'import { a } from "../src/a.js";\nexport const v = a;\n',
    "tests/other.test.ts": "export const v = 2;\n",
    "tests/scan-src.test.ts":
      'import { readdirSync } from "node:fs";\nexport const listed = () => readdirSync("src", { recursive: true });\n',
    "tests/docs.test.ts": 'import { readFileSync } from "node:fs";\nexport const text = () => readFileSync("docs/guide.md", "utf8");\n',
    "tests/gone.test.ts": 'import { gone } from "../src/gone.js";\nexport const g = gone;\n',
  };

  it("returns the full suite whenever a global config file changes", () => {
    runProperty({
      name: "global triggers force a full suite",
      runs: 12,
      baseSeed: 0x61_0ba1,
      generate: (rng) => {
        const triggers = ["package.json", "bun.lock", "tsconfig.json", "vitest.config.ts", "vite.config.ts", ".bun-version"];
        const noise = ["src/a.ts", "docs/guide.md", "tests/other.test.ts"];
        return [triggers[rng.int(0, triggers.length - 1)] ?? "package.json", ...noise.filter(() => rng.bool())];
      },
      check: (changed) => {
        const root = workspace(files);
        const result = computeAffectedTests(root, changed);
        expect(result.fullSuite).toBe(true);
        expect(result.affected).toEqual([
          "tests/a.test.ts",
          "tests/docs.test.ts",
          "tests/gone.test.ts",
          "tests/other.test.ts",
          "tests/scan-src.test.ts",
        ]);
        expect(result.total).toBe(5);
      },
    });
  });

  it("triggers a full suite when the fast-check seed setup file changes", () => {
    const root = workspace({ ...files, "tests/setup-fast-check.ts": "export const DEFAULT_FC_SEED = 1;\n" });
    for (const changed of ["tests/setup-fast-check.ts", "./tests/setup-fast-check.ts"]) {
      const result = computeAffectedTests(root, [changed]);
      expect(result.fullSuite).toBe(true);
      expect(result.affected).toEqual([
        "tests/a.test.ts",
        "tests/docs.test.ts",
        "tests/gone.test.ts",
        "tests/other.test.ts",
        "tests/scan-src.test.ts",
      ]);
      expect(result.total).toBe(5);
    }
    const repoResult = repoResolver()(["tests/setup-fast-check.ts"]);
    expect(repoResult.fullSuite).toBe(true);
    expect(repoResult.affected.length).toBe(repoResult.total);
  });

  it("includes repo-scanning tests for added files under their roots and directly changed tests", () => {
    const select = createAffectedResolver(workspace(files));
    expect(select(["src/brand-new.ts"]).affected).toEqual(["tests/scan-src.test.ts"]);
    expect(select(["src/a.ts"]).affected).toEqual(["tests/a.test.ts", "tests/scan-src.test.ts"]);
    expect(select(["docs/guide.md"]).affected).toEqual(["tests/docs.test.ts"]);
    expect(select(["tests/other.test.ts"]).affected).toEqual(["tests/other.test.ts"]);
    expect(select(["src/gone.ts"]).affected).toEqual(["tests/gone.test.ts", "tests/scan-src.test.ts"]);
    expect(select([]).affected).toEqual([]);
  });
});

const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
const REPO_ROOT = process.cwd();

let cachedRepoResolver: ((changedInput: readonly string[]) => AffectedResult) | undefined;

function repoResolver(): (changedInput: readonly string[]) => AffectedResult {
  cachedRepoResolver ??= createAffectedResolver(REPO_ROOT);
  return cachedRepoResolver;
}

function listFiles(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory() && entry.name !== "node_modules") out.push(...listFiles(rel, keep));
    else if (entry.isFile() && keep(rel)) out.push(rel);
  }
  return out;
}

function directImporters(testFiles: readonly string[], sources: ReadonlySet<string>): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const test of testFiles) {
    const text = readFileSync(path.join(REPO_ROOT, test), "utf8");
    for (const match of text.matchAll(IMPORT_SPECIFIER)) {
      const spec = match[1] ?? "";
      if (!spec.startsWith(".")) continue;
      const joined = path.posix.normalize(path.posix.join(path.posix.dirname(test), spec));
      const stem = joined.replace(/\.(?:js|ts|tsx|jsx)$/, "");
      const target = [joined, `${stem}.ts`, `${stem}.tsx`, `${joined}/index.ts`].find((candidate) => sources.has(candidate));
      if (target) importers.set(target, [...(importers.get(target) ?? []), test]);
    }
  }
  return importers;
}

describe("affected-tests soundness on this repository", () => {
  it("always selects every test that directly imports a changed src file", () => {
    const sources = new Set(listFiles("src", (name) => /\.tsx?$/.test(name)));
    const tests = listFiles("tests", (name) => /\.test\.tsx?$/.test(name));
    const importers = directImporters(tests, sources);
    const select = repoResolver();
    const imported = [...importers.keys()].sort();
    expect(imported.length).toBeGreaterThan(20);
    runProperty({
      name: "direct importers are always affected",
      runs: 40,
      baseSeed: 0x50_0d,
      generate: (rng) => imported[rng.int(0, imported.length - 1)] ?? "",
      check: (changed) => {
        const result = select([changed]);
        expect(result.fullSuite).toBe(false);
        for (const test of importers.get(changed) ?? []) expect(result.affected).toContain(test);
      },
    });
  }, 15_000);

  it("narrows barrel fan-out for a leaf module re-exported by src/ai/index.ts", () => {
    const select = repoResolver();
    const leaf = select(["src/ai/decisions.ts"]);
    const barrel = select(["src/ai/index.ts"]);
    expect(leaf.fullSuite).toBe(false);
    expect(leaf.affected.length).toBeLessThan(barrel.affected.length);
    expect(barrel.affected.length).toBeLessThan(barrel.total);
  });

  it("keeps doc-only README.md edits narrow without pulling in external dynamic loaders", () => {
    const select = repoResolver();
    const readme = select(["README.md"]);
    expect(readme.fullSuite).toBe(false);
    expect(readme.affected.length).toBeLessThan(20);
  });

  it("keeps unrelated leaf src edits below the dynamic-loader fan-out floor", () => {
    const select = repoResolver();
    const leaf = select(["src/export/pdf-font-sanitize.ts"]);
    expect(leaf.fullSuite).toBe(false);
    expect(leaf.affected.length).toBeLessThan(100);
  });

  it("does not treat biome.json as a full-suite trigger", () => {
    const select = repoResolver();
    const result = select(["biome.json"]);
    expect(result.fullSuite).toBe(false);
  });
});

const CliOutput = z.object({ fullSuite: z.boolean(), affected: z.array(z.string()), total: z.number(), elapsedMs: z.number() });

function runCli(root: string, changed: readonly string[]): z.infer<typeof CliOutput> {
  const script = path.join(REPO_ROOT, "scripts/verify/affected-tests.ts");
  const run = spawnSync("bun", [script, "--root", root, "--files", changed.join(","), "--json"], { encoding: "utf8" });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  return CliOutput.parse(JSON.parse(run.stdout));
}

describe("affected-tests CLI", () => {
  it("matches the in-process resolver for fixture change sets", () => {
    const fixture = workspace(barrelFiles({ modules: generateWorldModules(), changedModule: 0 }));
    const select = createAffectedResolver(fixture);
    for (const changed of [["src/lib/m0.ts"], ["src/lib/index.ts", "tests/unrelated.test.ts"]] as const) {
      const expected = select(changed);
      const cli = runCli(fixture, changed);
      expect(cli.affected).toEqual(expected.affected);
      expect(cli.fullSuite).toBe(expected.fullSuite);
    }
    expect(runCli(fixture, ["package.json"]).fullSuite).toBe(true);
  }, 20_000);

  it("matches the in-process resolver for repository change sets", () => {
    const select = repoResolver();
    for (const changed of [["src/security/pdf-tree.ts", "src/export/pdf-font-sanitize.ts"], ["src/ai/decisions.ts"]] as const) {
      const expected = select(changed);
      const cli = runCli(REPO_ROOT, changed);
      expect(cli.affected).toEqual(expected.affected);
      expect(cli.fullSuite).toBe(expected.fullSuite);
    }
  }, 20_000);

  it("falls back to eager analysis for empty and small file sets in analyzeInParallel", async () => {
    const fixture = workspace({
      "src/a.ts": "export const a = 1;\n",
      "tests/a.test.ts": 'import { a } from "../src/a.js";\nexport const v = a;\n',
    });
    const empty = await analyzeInParallel(fixture, [], new Set());
    expect(empty.size).toBe(0);
    const files = ["src/a.ts", "tests/a.test.ts"];
    const topNames = new Set(["src", "tests"]);
    const parallel = await analyzeInParallel(fixture, files, topNames);
    const eager = new Map(analyzeEagerly({ root: fixture, files, topNames: [...topNames] }));
    expect(parallel).toEqual(eager);
  });
});
