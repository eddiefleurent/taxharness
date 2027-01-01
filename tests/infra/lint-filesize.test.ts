import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkRatchet, countLines, findNearCeiling, listSourceFiles, updateRatchet } from "../../scripts/lint/lint-filesize";

describe("file-size ratchet", () => {
  it.each([
    ["", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\r\nb\r\n", 2],
    ["a\rb", 2],
    ["a\n\nb", 3],
    ["\n\n", 2],
  ])("counts physical lines in %j", (source, lines) => {
    expect(countLines(source)).toBe(lines);
  });

  it("lists sorted TypeScript and JavaScript files under the scan roots", () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-filesize-"));
    try {
      for (const file of [
        "src/ui/view.tsx",
        "src/types.d.ts",
        "scripts/run.ts",
        "scripts/generate.py",
        "scripts/reports/generated.py",
        "scripts/.venv/lib/hidden.py",
        "formal/z3/proof.py",
        "formal/z3/runner.js",
        "formal/.venv/lib/hidden.py",
        "formal/example.ts",
        "src/ignored.py",
        "tests/unit.test.ts",
        "tests/fixtures/private/data.ts",
        "src/dist/bundle.ts",
        "scripts/node_modules/pkg/index.ts",
        "src/ui/styles.css",
        "docs/example.ts",
      ]) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "");
      }
      expect(listSourceFiles(root)).toEqual([
        "formal/example.ts",
        "formal/z3/proof.py",
        "formal/z3/runner.js",
        "scripts/generate.py",
        "scripts/run.ts",
        "src/types.d.ts",
        "src/ui/styles.css",
        "src/ui/view.tsx",
        "tests/unit.test.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["scripts/example.py", "formal/z3/example.py"])("enforces 400 lines without ratchet exceptions for %s", (file) => {
    expect(checkRatchet({ [file]: 400 }, { files: { [file]: 500 } })).toEqual([]);
    expect(checkRatchet({ [file]: 401 }, { files: { [file]: 500 } })).toEqual([{ file, count: 401, ceiling: 400 }]);
    expect(updateRatchet({ [file]: 401 }, { files: {} }, true)).toEqual({ files: {} });
  });

  it.each([
    ["src", 400],
    ["scripts", 350],
    ["tests", 600],
    ["formal", 600],
  ])("enforces the %s default at its boundary", (dir, limit) => {
    const file = `${dir}/file.ts`;
    expect(checkRatchet({ [file]: limit }, { files: {} })).toEqual([]);
    expect(checkRatchet({ [file]: limit + 1 }, { files: {} })).toEqual([{ file, count: limit + 1, ceiling: limit }]);
  });

  it("enforces the formal 600-line ceiling on JavaScript files", () => {
    const file = "formal/z3/runner.js";
    expect(checkRatchet({ [file]: 600 }, { files: {} })).toEqual([]);
    expect(checkRatchet({ [file]: 601 }, { files: {} })).toEqual([{ file, count: 601, ceiling: 600 }]);
  });

  it("enforces the 600-line ceiling on CSS files under src/", () => {
    const file = "src/ui/workbench/workspace.css";
    expect(checkRatchet({ [file]: 600 }, { files: {} })).toEqual([]);
    expect(checkRatchet({ [file]: 601 }, { files: {} })).toEqual([{ file, count: 601, ceiling: 600 }]);
  });

  it("reports all overages after lowering ceilings without permitting increases", () => {
    const counts = { "tests/new.ts": 601, "src/shrunk.ts": 420, "src/grown.tsx": 451 };
    const ratchet = { files: { "src/shrunk.ts": 450, "src/grown.tsx": 450 } };
    const updated = updateRatchet(counts, ratchet);
    expect(updated).toEqual({ files: { "src/grown.tsx": 450, "src/shrunk.ts": 420 } });
    expect(checkRatchet(counts, updated)).toEqual([
      { file: "src/grown.tsx", count: 451, ceiling: 450 },
      { file: "tests/new.ts", count: 601, ceiling: 600 },
    ]);
  });

  it("drops ceilings for missing files and files at or below their defaults", () => {
    const counts = { "src/a.ts": 400, "src/b.ts": 390 };
    const ratchet = { files: { "src/a.ts": 420, "src/b.ts": 430, "src/deleted.ts": 500 } };
    expect(updateRatchet(counts, ratchet)).toEqual({ files: {} });
  });

  it("records current ceilings for existing and new overages with explicit permission", () => {
    const counts = { "src/a.ts": 451, "tests/new.ts": 601, "scripts/small.ts": 349 };
    const ratchet = { files: { "src/a.ts": 450 } };
    const updated = updateRatchet(counts, ratchet, true);
    expect(updated).toEqual({ files: { "src/a.ts": 451, "tests/new.ts": 601 } });
    expect(checkRatchet(counts, updated)).toEqual([]);
  });

  it("finds files within the requested headroom margin sorted by tightest headroom", () => {
    const counts = { "src/exact.ts": 400, "src/tight.ts": 395, "src/roomy.ts": 350, "scripts/over.ts": 352, "formal/z3/a.py": 391 };
    expect(findNearCeiling(counts, { files: {} }, 10)).toEqual([
      { file: "scripts/over.ts", count: 352, ceiling: 350, headroom: -2 },
      { file: "src/exact.ts", count: 400, ceiling: 400, headroom: 0 },
      { file: "src/tight.ts", count: 395, ceiling: 400, headroom: 5 },
      { file: "formal/z3/a.py", count: 391, ceiling: 400, headroom: 9 },
    ]);
  });
});
