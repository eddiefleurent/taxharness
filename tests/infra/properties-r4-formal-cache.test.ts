import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeFormalCacheKey } from "../../scripts/verify/formal-cache.js";
import { formalZ3CacheMap } from "../../scripts/verify/formal-cache-specs.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const tempDirs: string[] = [];

function makeRoot(files: readonly string[]): string {
  const root = mkdtempSync(path.join(tmpdir(), "taxharness-r4-cache-"));
  tempDirs.push(root);
  for (const file of files) {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, "", "utf8");
  }
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
  }
});

describe("Round 4 formal cache and PR trigger paths", () => {
  it("invalidates the tax-z3 cache when anchored pipeline and AI replay inputs change", async () => {
    const root = makeRoot([
      "tsconfig.json",
      "package.json",
      "bun.lock",
      "formal/z3/check-tax.py",
      "formal/z3/model.py",
      "src/tax/engine.ts",
      "src/tax/core/params.ts",
      "src/pipeline/crossfoot.ts",
      "src/pipeline/dedupe.ts",
      "src/pipeline/dedupe-w2.ts",
      "src/ai/native-pdf/native-pdf-crossfoot.ts",
      "src/ai/native-pdf/native-pdf-statement-payers.ts",
    ]);
    const spec = formalZ3CacheMap("formal", "python3")["tax-z3"];
    if (!spec) throw new Error("Missing tax-z3 cache spec");
    expect(spec.extraInputs).toContain("src/pipeline/**");
    expect(spec.extraInputs).toContain("src/ai/**");
    const baseKey = await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec });

    writeFileSync(path.join(root, "src/pipeline/dedupe.ts"), "export const pipelineProbe = 1;\n", "utf8");
    const pipelineKey = await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec });
    expect(pipelineKey).not.toBe(baseKey);

    writeFileSync(path.join(root, "src/ai/native-pdf/native-pdf-statement-payers.ts"), "export const aiProbe = 1;\n", "utf8");
    const aiKey = await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec });
    expect(aiKey).not.toBe(pipelineKey);
  });

  it("excludes __pycache__, *.pyc, and *.pyo from formal cache keys while tracking Python and JS sources", async () => {
    const root = makeRoot([
      "tsconfig.json",
      "package.json",
      "bun.lock",
      "formal/z3/check-tax.py",
      "formal/z3/model.py",
      "formal/z3/bun_sync_runner.js",
      "src/tax/engine.ts",
    ]);
    const spec = formalZ3CacheMap("formal", "python3")["tax-z3"];
    if (!spec) throw new Error("Missing tax-z3 cache spec");
    expect(spec.extraInputs).toContain("formal/z3/**/*.py");
    expect(spec.extraInputs).not.toContain("formal/z3/**");

    const baseKey = await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec });
    const broadSpec = { name: "tax-z3-broad", cwd: root, extraInputs: ["formal/z3/**", "formal/z3"] };
    const broadBaseKey = await computeFormalCacheKey(broadSpec);

    mkdirSync(path.join(root, "formal/z3/__pycache__"), { recursive: true });
    writeFileSync(path.join(root, "formal/z3/__pycache__/model.cpython-312.pyc"), "bytecode-v1", "utf8");
    writeFileSync(path.join(root, "formal/z3/stale.pyc"), "pyc-v1", "utf8");
    writeFileSync(path.join(root, "formal/z3/stale.pyo"), "pyo-v1", "utf8");

    expect(await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec })).toBe(baseKey);
    expect(await computeFormalCacheKey(broadSpec)).toBe(broadBaseKey);

    writeFileSync(path.join(root, "formal/z3/__pycache__/model.cpython-312.pyc"), "bytecode-v2", "utf8");
    expect(await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec })).toBe(baseKey);
    expect(await computeFormalCacheKey(broadSpec)).toBe(broadBaseKey);

    writeFileSync(path.join(root, "formal/z3/model.py"), "x = 1\n", "utf8");
    const afterPy = await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec });
    expect(afterPy).not.toBe(baseKey);

    writeFileSync(path.join(root, "formal/z3/bun_sync_runner.js"), "export const v = 2;\n", "utf8");
    expect(await computeFormalCacheKey({ name: "tax-z3", cwd: root, ...spec })).not.toBe(afterPy);
  });

  it("triggers formal-z3 on anchored pipeline and native-pdf paths but not unrelated paths", () => {
    const anchored = [
      "src/pipeline/crossfoot.ts",
      "src/pipeline/dedupe.ts",
      "src/pipeline/dedupe-info-returns.ts",
      "src/pipeline/dedupe-lots.ts",
      "src/ai/native-pdf/native-pdf-crossfoot.ts",
      "src/ai/native-pdf/native-pdf-statement.ts",
    ];
    for (const file of anchored) {
      const root = makeRoot([file]);
      const plan = planPrCheck({ base: "origin/main", changed: [file], root });
      const step = plan.steps.find((candidate) => candidate.name === "formal-z3");
      expect(step?.skipped, file).toBe(false);
    }
    for (const file of ["src/pipeline/return-merge.ts", "src/ai/gateway.ts", "src/export/reader.ts"]) {
      const root = makeRoot([file]);
      const plan = planPrCheck({ base: "origin/main", changed: [file], root });
      const step = plan.steps.find((candidate) => candidate.name === "formal-z3");
      expect(step?.skipped, file).toBe(true);
    }
  });
});
