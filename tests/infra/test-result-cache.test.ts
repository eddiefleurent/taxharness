import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultWorkerArgs,
  filesForGroups,
  parseRunnerArgs,
  parseShardSpec,
  passedFiles,
  resolveVitestExitCode,
  runCachedTests,
  shardTestFiles,
} from "../../scripts/verify/run-tests-cached.js";
import {
  evaluateVitestStderr,
  formatStderrExcerpt,
  formatUnexpectedStderrAnnotation,
  isFailOnStderrEnabled,
} from "../../scripts/verify/stderr-policy.js";
import { computeTestKeys, listTestFiles, planTestRun, recordTestPasses } from "../../scripts/verify/test-cache.js";
import { runGraph } from "../../scripts/verify/verify-all.js";
import { isIsolatedTest, partitionTestFiles } from "../../vitest-projects.js";

const workspaces: string[] = [];

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "taxharness-test-cache-"));
  workspaces.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

function write(root: string, name: string, text: string): void {
  writeFileSync(path.join(root, name), text);
}

const BASE = {
  "package.json": "{}\n",
  "src/a.ts": "export const a = 1;\n",
  "src/b.ts": "export const b = 2;\n",
  "src/server.ts": 'export const entry = "dist/index.html";\n',
  "tests/helpers/h.ts": "export const helper = 1;\n",
  "tests/a.test.ts": 'import { a } from "../src/a.js";\nexport const x = a;\n',
  "tests/b.test.ts": 'import { b } from "../src/b.js";\nexport const y = b;\n',
  "tests/server.test.ts": 'import { entry } from "../src/server.js";\nexport const z = entry;\n',
  "dist/index.html": "<html></html>\n",
  "docs/guide.md": "# Guide\n",
  "tests/docs.test.ts": 'export const ref = "docs/guide.md";\n',
};

afterEach(() => {
  for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("content-hashed test result cache", () => {
  it("re-keys exactly the tests whose import graph, shared inputs, or referenced build output changed", () => {
    const root = workspace(BASE);
    const files = listTestFiles(root);
    expect(files).toEqual(["tests/a.test.ts", "tests/b.test.ts", "tests/docs.test.ts", "tests/server.test.ts"]);
    const env = { PATH: "/bin" };
    const before = computeTestKeys(files, { cwd: root, env });
    expect(computeTestKeys(files, { cwd: root, env })).toEqual(before);

    write(root, "src/a.ts", "export const a = 3;\n");
    const afterSource = computeTestKeys(files, { cwd: root, env });
    expect(afterSource.get("tests/a.test.ts")).not.toBe(before.get("tests/a.test.ts"));
    expect(afterSource.get("tests/b.test.ts")).toBe(before.get("tests/b.test.ts"));
    expect(afterSource.get("tests/server.test.ts")).toBe(before.get("tests/server.test.ts"));

    write(root, "dist/index.html", "<html>changed</html>\n");
    const afterDist = computeTestKeys(files, { cwd: root, env });
    expect(afterDist.get("tests/server.test.ts")).not.toBe(afterSource.get("tests/server.test.ts"));
    expect(afterDist.get("tests/b.test.ts")).toBe(afterSource.get("tests/b.test.ts"));

    write(root, "docs/guide.md", "# Updated Guide\n");
    const afterDocs = computeTestKeys(files, { cwd: root, env });
    expect(afterDocs.get("tests/docs.test.ts")).not.toBe(afterDist.get("tests/docs.test.ts"));
    expect(afterDocs.get("tests/b.test.ts")).toBe(afterDist.get("tests/b.test.ts"));
    expect(afterDocs.get("tests/a.test.ts")).toBe(afterDist.get("tests/a.test.ts"));

    write(root, "package.json", '{"changed":true}\n');
    const afterGlobal = computeTestKeys(files, { cwd: root, env });
    for (const file of files) expect(afterGlobal.get(file)).not.toBe(afterDocs.get(file));

    const afterEnv = computeTestKeys(files, { cwd: root, env: { ...env, TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" } });
    for (const file of files) expect(afterEnv.get(file)).not.toBe(afterGlobal.get(file));
  });

  it("isolates root documentation edits from unrelated tests while re-keying referencing tests", () => {
    const root = workspace({
      "package.json": "{}\n",
      "README.md": "# v1\n",
      "AGENTS.md": "# agents v1\n",
      LICENSE: "MIT v1\n",
      "src/a.ts": "export const a = 1;\n",
      "tests/unrelated.test.ts": 'import { a } from "../src/a.js";\nexport const x = a;\n',
      "tests/readme.test.ts": 'export const ref = "README.md";\n',
      "tests/agents.test.ts": 'export const ref = "./AGENTS.md";\n',
      "tests/license.test.ts": 'export const ref = "LICENSE";\n',
    });
    const files = listTestFiles(root);
    const env = { PATH: "/bin" };
    const initial = computeTestKeys(files, { cwd: root, env });

    write(root, "README.md", "# v2\n");
    const afterReadme = computeTestKeys(files, { cwd: root, env });
    expect(afterReadme.get("tests/readme.test.ts")).not.toBe(initial.get("tests/readme.test.ts"));
    expect(afterReadme.get("tests/unrelated.test.ts")).toBe(initial.get("tests/unrelated.test.ts"));
    expect(afterReadme.get("tests/agents.test.ts")).toBe(initial.get("tests/agents.test.ts"));
    expect(afterReadme.get("tests/license.test.ts")).toBe(initial.get("tests/license.test.ts"));

    write(root, "AGENTS.md", "# agents v2\n");
    const afterAgents = computeTestKeys(files, { cwd: root, env });
    expect(afterAgents.get("tests/agents.test.ts")).not.toBe(afterReadme.get("tests/agents.test.ts"));
    expect(afterAgents.get("tests/unrelated.test.ts")).toBe(afterReadme.get("tests/unrelated.test.ts"));
    expect(afterAgents.get("tests/readme.test.ts")).toBe(afterReadme.get("tests/readme.test.ts"));
    expect(afterAgents.get("tests/license.test.ts")).toBe(afterReadme.get("tests/license.test.ts"));

    write(root, "LICENSE", "MIT v2\n");
    const afterLicense = computeTestKeys(files, { cwd: root, env });
    expect(afterLicense.get("tests/license.test.ts")).not.toBe(afterAgents.get("tests/license.test.ts"));
    expect(afterLicense.get("tests/unrelated.test.ts")).toBe(afterAgents.get("tests/unrelated.test.ts"));
    expect(afterLicense.get("tests/readme.test.ts")).toBe(afterAgents.get("tests/readme.test.ts"));
    expect(afterLicense.get("tests/agents.test.ts")).toBe(afterAgents.get("tests/agents.test.ts"));

    write(root, "package.json", '{"changed":true}\n');
    const afterConfig = computeTestKeys(files, { cwd: root, env });
    for (const file of files) expect(afterConfig.get(file)).not.toBe(afterLicense.get(file));
  });

  it("reuses only recorded passes that are fresh, and bypasses the cache when asked", () => {
    const root = workspace(BASE);
    const cacheDir = path.join(root, ".cache");
    const files = listTestFiles(root);
    const now = Date.parse("2026-12-01T00:00:00Z");
    const options = { cwd: root, cacheDir, env: { PATH: "/bin" }, now };
    const cold = planTestRun(files, options);
    expect(cold.cached).toEqual([]);
    expect(recordTestPasses(cold, ["tests/a.test.ts", "tests/b.test.ts"], options)).toBe(2);

    const warm = planTestRun(files, options);
    expect(warm.cached).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(warm.run).toEqual(["tests/docs.test.ts", "tests/server.test.ts"]);

    write(root, "src/b.ts", "export const b = 4;\n");
    expect(planTestRun(files, options).run).toEqual(["tests/b.test.ts", "tests/docs.test.ts", "tests/server.test.ts"]);
    expect(planTestRun(files, { ...options, now: now + 25 * 60 * 60 * 1000 }).cached).toEqual([]);
    const bypassed = planTestRun(files, { ...options, env: { PATH: "/bin", TAXHARNESS_TEST_NOCACHE: "1" } });
    expect(bypassed).toMatchObject({ bypassed: true, cached: [], run: files });
    expect(recordTestPasses(bypassed, files, options)).toBe(0);
  });

  it.each(["push", "schedule"])(
    "runs all tests in write-only mode on %s, seeds verdicts for PR reads, and keeps bypass precedence",
    (event) => {
      const root = workspace(BASE);
      const cacheDir = path.join(root, ".cache");
      const files = listTestFiles(root);
      const now = Date.parse("2026-12-01T00:00:00Z");
      const writeOnlyEnv = { PATH: "/bin", GITHUB_EVENT_NAME: event, TAXHARNESS_TEST_CACHE_MODE: "write-only" };
      const prEnv = { PATH: "/bin", GITHUB_EVENT_NAME: "pull_request" };

      const seedPlan = planTestRun(files, { cwd: root, cacheDir, env: writeOnlyEnv, now });
      expect(seedPlan.bypassed).toBe(false);
      expect(seedPlan.cached).toEqual([]);
      expect(seedPlan.run).toEqual(files);
      expect(recordTestPasses(seedPlan, ["tests/a.test.ts", "tests/b.test.ts"], { cwd: root, cacheDir, env: writeOnlyEnv, now })).toBe(2);

      const warmWriteOnly = planTestRun(files, { cwd: root, cacheDir, env: writeOnlyEnv, now });
      expect(warmWriteOnly.bypassed).toBe(false);
      expect(warmWriteOnly.cached).toEqual([]);
      expect(warmWriteOnly.run).toEqual(files);

      const prPlan = planTestRun(files, { cwd: root, cacheDir, env: prEnv, now });
      expect(prPlan.keys).toEqual(seedPlan.keys);
      expect(prPlan.cached).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
      expect(prPlan.run).toEqual(["tests/docs.test.ts", "tests/server.test.ts"]);

      for (const bypassEnv of [
        { PATH: "/bin", TAXHARNESS_TEST_NOCACHE: "1", TAXHARNESS_TEST_CACHE_MODE: "write-only" },
        { PATH: "/bin", TAXHARNESS_FORMAL_NOCACHE: "1", TAXHARNESS_TEST_CACHE_MODE: "write-only" },
        { PATH: "/bin", GITHUB_EVENT_NAME: "schedule" },
        { PATH: "/bin", GITHUB_EVENT_NAME: "push" },
      ]) {
        const plan = planTestRun(files, { cwd: root, cacheDir, env: bypassEnv, now });
        expect(plan).toMatchObject({ bypassed: true, cached: [], run: files });
        expect(recordTestPasses(plan, files, { cwd: root, cacheDir, env: bypassEnv, now })).toBe(0);
      }
    },
  );

  it("maps vitest JSON results to repo-relative passing files and parses runner groups", () => {
    const root = workspace(BASE);
    const report = {
      testResults: [
        { name: path.join(root, "tests/a.test.ts"), status: "passed" },
        { name: path.join(root, "tests/b.test.ts"), status: "failed" },
      ],
    };
    expect(passedFiles(report, root)).toEqual(["tests/a.test.ts"]);
    expect(parseRunnerArgs(["--group=shared", "--testTimeout=9", "--group=isolated"])).toEqual({
      groups: ["shared", "isolated"],
      extraArgs: ["--testTimeout=9"],
    });
    expect(parseRunnerArgs(["--shard=2/3", "--maxWorkers=4"])).toEqual({
      groups: [],
      shard: { index: 2, count: 3 },
      extraArgs: ["--maxWorkers=4"],
    });
    expect(parseRunnerArgs(["--shard", "1/3"])).toEqual({ groups: [], shard: { index: 1, count: 3 }, extraArgs: [] });
    expect(() => parseShardSpec("0/3")).toThrow(/Invalid --shard/);
    expect(() => parseShardSpec("4/3")).toThrow(/Invalid --shard/);
    expect(() => parseShardSpec("bad")).toThrow(/Invalid --shard/);
    expect(filesForGroups([], root)).toEqual(listTestFiles(root));

    const allFiles = ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", "tests/d.test.ts", "tests/e.test.ts"];
    const shards = [1, 2, 3].map((index) => shardTestFiles(allFiles, { index, count: 3 }));
    expect(shards.flat().sort()).toEqual(allFiles);
    expect(new Set(shards.flat()).size).toBe(allFiles.length);
    expect(shardTestFiles([...allFiles].reverse(), { index: 2, count: 3 })).toEqual(shards[1]);
    expect(resolveVitestExitCode(0, "", true)).toBe(0);
    expect(resolveVitestExitCode(0, "   \n", true)).toBe(0);
    expect(resolveVitestExitCode(0, "Warning: noisy stderr\n", true)).toBe(1);
    expect(resolveVitestExitCode(0, "Warning: noisy stderr\n", false)).toBe(0);
    expect(resolveVitestExitCode(2, "Warning: noisy stderr\n", true)).toBe(2);
  });

  it("memoizes CONDITIONAL_TREES matches across shared transitive dependencies", () => {
    const root = workspace({
      "package.json": "{}\n",
      "src/shared-ref.ts": 'export const assets = ["dist/app.js", "docs/readme.md"];\n',
      "src/plain.ts": "export const value = 1;\n",
      "src/extra.ts": "export const extra = 2;\n",
      "dist/app.js": "console.log(1);\n",
      "docs/readme.md": "# v1\n",
      "tests/t1.test.ts": 'import { assets } from "../src/shared-ref.js";\nexport const a = assets;\n',
      "tests/t2.test.ts": 'import { assets } from "../src/shared-ref.js";\nexport const b = assets;\n',
      "tests/t3.test.ts": 'import { assets } from "../src/shared-ref.js";\nexport const c = assets;\n',
      "tests/plain.test.ts": 'import { value } from "../src/plain.js";\nexport const d = value;\n',
    });
    const files = listTestFiles(root);
    const env = { PATH: "/bin" };
    const initial = computeTestKeys(files, { cwd: root, env });

    write(root, "dist/app.js", "console.log(2);\n");
    const afterDist = computeTestKeys(files, { cwd: root, env });
    for (const file of ["tests/t1.test.ts", "tests/t2.test.ts", "tests/t3.test.ts"]) {
      expect(afterDist.get(file)).not.toBe(initial.get(file));
    }
    expect(afterDist.get("tests/plain.test.ts")).toBe(initial.get("tests/plain.test.ts"));

    write(root, "docs/readme.md", "# v2\n");
    const afterDocs = computeTestKeys(files, { cwd: root, env });
    for (const file of ["tests/t1.test.ts", "tests/t2.test.ts", "tests/t3.test.ts"]) {
      expect(afterDocs.get(file)).not.toBe(afterDist.get(file));
    }
    expect(afterDocs.get("tests/plain.test.ts")).toBe(afterDist.get("tests/plain.test.ts"));

    write(root, "src/extra.ts", "export const extra = 3;\n");
    const afterUnusedSrc = computeTestKeys(files, { cwd: root, env });
    expect(afterUnusedSrc).toEqual(afterDocs);
  });

  it("returns immediately on full cache hits without running Vitest", async () => {
    const root = workspace(BASE);
    const cacheDir = path.join(root, ".cache");
    const files = listTestFiles(root);
    const now = Date.parse("2026-12-01T00:00:00Z");
    const env = { PATH: "/bin" };
    const cold = planTestRun(files, { cwd: root, cacheDir, env, now });
    expect(recordTestPasses(cold, files, { cwd: root, cacheDir, env, now })).toBe(files.length);

    const result = await runCachedTests({ cwd: root, cacheDir, env, now, shard: { index: 1, count: 2 } });
    expect(result.exitCode).toBe(0);
    expect(result.recorded).toBe(0);
    expect(result.plan.run).toEqual([]);
    expect(result.plan.cached.length).toBe(2);
  });
});

describe("default vitest workers", () => {
  it("scales bounded defaults by host CPUs, honors TAXHARNESS_TEST_WORKERS, and yields to explicit --maxWorkers", () => {
    expect(defaultWorkerArgs([], {}, 1)).toEqual(["--maxWorkers=1"]);
    expect(defaultWorkerArgs([], {}, 2)).toEqual(["--maxWorkers=2"]);
    expect(defaultWorkerArgs(["--testTimeout=9"], {}, 4)).toEqual(["--maxWorkers=4"]);
    expect(defaultWorkerArgs([], {}, 16)).toEqual(["--maxWorkers=4"]);
    expect(defaultWorkerArgs([], { TAXHARNESS_TEST_WORKERS: "3" }, 16)).toEqual(["--maxWorkers=3"]);
    expect(defaultWorkerArgs(["--maxWorkers=16"], {}, 4)).toEqual([]);
    expect(defaultWorkerArgs(["--maxWorkers", "16"], { TAXHARNESS_TEST_WORKERS: "2" }, 4)).toEqual([]);
  });
});

describe("weighted LPT shardTestFiles and Bun fast-lane routing in runCachedTests", () => {
  it("balances heavy suites across shards with weighted LPT regardless of input order", () => {
    const heavyBody = 'import { expect, it } from "vitest";\nimport { PDFDocument } from "pdf-lib";\n'.padEnd(8_000, " ");
    const lightBody = 'import { expect, it } from "vitest";\nit("ok", () => { expect(Math.floor(1.5)).toBe(1); });\n';
    const root = workspace({
      "tests/export/heavy-a.test.ts": heavyBody,
      "tests/export/heavy-b.test.ts": heavyBody,
      "tests/tax/light-1.test.ts": lightBody,
      "tests/tax/light-2.test.ts": lightBody,
      "tests/tax/light-3.test.ts": lightBody,
      "tests/tax/light-4.test.ts": lightBody,
    });
    const files = listTestFiles(root);
    const shards = [1, 2].map((index) => shardTestFiles(files, { index, count: 2 }, root));
    expect(shards.flat().sort()).toEqual(files);
    expect(new Set(shards.flat()).size).toBe(files.length);
    expect(shardTestFiles([...files].reverse(), { index: 1, count: 2 }, root)).toEqual(shards[0]);
    const heavyPerShard = shards.map((shard) => shard.filter((file) => file.includes("heavy-")).length);
    expect(heavyPerShard).toEqual([1, 1]);
  });

  it("executes Bun-eligible files in Bun and ineligible files in Vitest, enforcing stderr and recording both lanes", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "taxharness-dual-lane-"));
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), "taxharness-dual-cache-"));
    workspaces.push(root, cacheDir);
    mkdirSync(path.join(root, "tests", "isolated"), { recursive: true });
    symlinkSync(path.join(process.cwd(), "tests", "setup-fast-check.ts"), path.join(root, "tests", "setup-fast-check.ts"));
    for (const entry of readdirSync(process.cwd())) {
      if (entry !== "tests" && entry !== ".git") symlinkSync(path.join(process.cwd(), entry), path.join(root, entry));
    }
    const pureFile = "tests/pure-fast.test.ts";
    const fallbackFile = "tests/fallback-vi.test.ts";
    const noisyFile = "tests/noisy-fast.test.ts";
    write(root, pureFile, 'import { expect, it } from "vitest";\nit("pure", () => { expect(2 + 2).toBe(4); });\n');
    write(
      root,
      fallbackFile,
      'import { expect, it, vi } from "vitest";\nit("fallback", () => { expect(typeof vi.fn()).toBe("function"); });\n',
    );
    write(
      root,
      noisyFile,
      'import { expect, it } from "vitest";\nit("noisy", () => { console.error("unexpected-bun-stderr"); expect(Math.floor(1.5)).toBe(1); });\n',
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TAXHARNESS_FAIL_ON_STDERR: "1",
      TAXHARNESS_TEST_NOCACHE: "0",
      TAXHARNESS_FORMAL_NOCACHE: "0",
      GITHUB_EVENT_NAME: "pull_request",
      TAXHARNESS_TEST_WORKERS: "2",
    };
    delete env.TAXHARNESS_TEST_CACHE_MODE;
    delete env.TAXHARNESS_FC_SEED;
    const first = await runCachedTests({ cwd: root, cacheDir, env, files: [pureFile, fallbackFile] });
    expect(first.exitCode).toBe(0);
    expect(first.bunFast).toEqual([pureFile]);
    expect(first.vitestFallback).toEqual([fallbackFile]);
    expect(first.recorded).toBe(2);

    const second = await runCachedTests({ cwd: root, cacheDir, env, files: [pureFile, fallbackFile] });
    expect(second.exitCode).toBe(0);
    expect(second.plan.cached.sort()).toEqual([fallbackFile, pureFile]);
    expect(second.plan.run).toEqual([]);

    const noisyRun = spawnSync("bun", ["scripts/verify/run-tests-cached.ts"], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, TAXHARNESS_TEST_CACHE_DIR: cacheDir },
    });
    expect(noisyRun.status).not.toBe(0);
    expect(noisyRun.stderr).toContain("unexpected-bun-stderr");
    for (const runner of ["bun-test", "vitest"] as const) {
      const afterNoisy = planTestRun([noisyFile], { cwd: root, cacheDir, env, runner });
      expect(afterNoisy.cached).toEqual([]);
      expect(afterNoisy.run).toEqual([noisyFile]);
    }
    const bunLane = planTestRun([pureFile, fallbackFile], { cwd: root, cacheDir, env, runner: "bun-test" });
    expect(bunLane.cached).toEqual([pureFile]);
    const vitestLane = planTestRun([pureFile, fallbackFile], { cwd: root, cacheDir, env, runner: "vitest" });
    expect(vitestLane.cached).toEqual([fallbackFile]);
  }, 60000);
});

describe("vitest isolation partition", () => {
  it("partitions tests declaratively by directory: tests/isolated/ is isolated and all other subdirectories are shared", () => {
    const root = workspace({
      "tests/helpers/dom.ts": 'import { Window } from "happy-dom";\nexport const make = () => new Window();\n',
      "tests/isolated/dom.test.ts": 'import { make } from "../helpers/dom.js";\nexport const w = make;\n',
      "tests/isolated/env-mutate.test.ts": 'process.env.FLAG = "1";\n',
      "tests/tax/pure.test.ts": "export const t = 4;\n",
      "tests/export/pdf.test.ts": "export const p = 1;\n",
    });
    expect(isIsolatedTest("tests/isolated/dom.test.ts")).toBe(true);
    expect(isIsolatedTest("./tests/isolated/env-mutate.test.ts")).toBe(true);
    expect(isIsolatedTest("tests/tax/pure.test.ts")).toBe(false);
    expect(isIsolatedTest("tests/export/pdf.test.ts")).toBe(false);
    expect(partitionTestFiles(root)).toEqual({
      isolated: ["tests/isolated/dom.test.ts", "tests/isolated/env-mutate.test.ts"],
      shared: ["tests/export/pdf.test.ts", "tests/tax/pure.test.ts"],
    });
    expect(filesForGroups(["shared"], root)).toEqual(["tests/export/pdf.test.ts", "tests/tax/pure.test.ts"]);
    expect(filesForGroups(["isolated"], root)).toEqual(["tests/isolated/dom.test.ts", "tests/isolated/env-mutate.test.ts"]);
  });

  it("keeps the repository tests that fail without module isolation in the isolated project", () => {
    const { isolated, shared } = partitionTestFiles();
    const leakSensitive = [
      "ui-a11y-errors-and-live-announcer",
      "ui-cross-check-panel",
      "ui-quick-check-e2e",
      "ui-review-help-and-focus",
    ].map((name) => `tests/isolated/${name}.test.ts`);
    expect(leakSensitive.filter((file) => !isolated.includes(file))).toEqual([]);
    expect(shared).toContain("tests/export/properties-pdf-visual-integrity.test.ts");
    expect(new Set([...isolated, ...shared]).size).toBe(listTestFiles().length);
  });

  it("forbids happy-dom and react-dom/client imports in shared tests directly or via tests/helpers", () => {
    const { shared } = partitionTestFiles();
    const domPackages = new Set(["happy-dom", "react-dom/client"]);
    const importRe = /(?:^|\n)(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;
    const resolveHelper = (fromFile: string, specifier: string): string | null => {
      if (!specifier.startsWith(".")) return null;
      const base = path.resolve(path.dirname(fromFile), specifier.replace(/\.(?:js|ts|tsx)$/, ""));
      const candidate = [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find((file) =>
        existsSync(file),
      );
      if (!candidate) return null;
      const rel = path.relative(process.cwd(), candidate).replace(/\\/g, "/");
      return rel.startsWith("tests/helpers/") ? rel : null;
    };
    const offenders: string[] = [];
    for (const testFile of shared) {
      const queue = [testFile];
      const visited = new Set<string>();
      while (queue.length > 0) {
        const current = queue.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        const source = readFileSync(current, "utf8");
        for (const match of source.matchAll(importRe)) {
          const specifier = match[1] ?? match[2];
          if (!specifier) continue;
          if (domPackages.has(specifier)) {
            offenders.push(current === testFile ? `${testFile} -> ${specifier}` : `${testFile} -> ${current} -> ${specifier}`);
            continue;
          }
          const helper = resolveHelper(current, specifier);
          if (helper) queue.push(helper);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("shared stderr policy and CI annotation formatting", () => {
  it("evaluates exit codes and unexpectedStderr consistently across flags and inputs", () => {
    expect(isFailOnStderrEnabled({ TAXHARNESS_FAIL_ON_STDERR: "1" })).toBe(true);
    expect(isFailOnStderrEnabled({ TAXHARNESS_FAIL_ON_STDERR: "0" })).toBe(false);
    expect(isFailOnStderrEnabled({})).toBe(false);

    expect(evaluateVitestStderr(0, "", true)).toEqual({ exitCode: 0, unexpectedStderr: false });
    expect(evaluateVitestStderr(0, " \t\r\n ", true)).toEqual({ exitCode: 0, unexpectedStderr: false });
    expect(evaluateVitestStderr(0, "stderr warning\n", true)).toEqual({ exitCode: 1, unexpectedStderr: true });
    expect(evaluateVitestStderr(0, "stderr warning\n", false)).toEqual({ exitCode: 0, unexpectedStderr: false });
    expect(evaluateVitestStderr(2, "stderr warning\n", true)).toEqual({ exitCode: 2, unexpectedStderr: false });
  });

  it("formats bounded single-line stderr excerpts while redacting paths, tokens, and control escapes", () => {
    const rawStderr = [
      "",
      "   ",
      "\u001b[31mError at /Users/alice/private/repo/src/app.ts:42\u001b[0m",
      "Authorization: Bearer super_secret_token_12345 SSN 123-45-6789%0Ainjected",
      "Windows path C:\\Users\\alice\\docs\\return.pdf",
      "Line 4 detail",
      "Line 5 detail",
      "Line 6 overflow",
    ].join("\n");

    const excerpt = formatStderrExcerpt(rawStderr, { cwd: "/Users/alice/private/repo", maxLines: 3, maxChars: 240 });
    expect(excerpt).not.toContain("\n");
    expect(excerpt).not.toContain("\r");
    expect(excerpt).not.toContain("/Users/alice");
    expect(excerpt).not.toContain("C:\\Users\\alice");
    expect(excerpt).not.toContain("super_secret_token_12345");
    expect(excerpt).not.toContain("123-45-6789");
    expect(excerpt).not.toContain("%0A");
    expect(excerpt).toContain("<repo>/src/app.ts:42");
    expect(excerpt).toContain("Bearer <redacted>");
    expect(excerpt.length).toBeLessThanOrEqual(240);

    const annotation = formatUnexpectedStderrAnnotation(rawStderr, { cwd: "/Users/alice/private/repo", maxLines: 2, maxChars: 120 });
    expect(annotation.startsWith("::error::Unexpected stderr output during Vitest run: ")).toBe(true);
    expect(annotation).not.toContain("\n");
    expect(annotation.length).toBeLessThanOrEqual("::error::Unexpected stderr output during Vitest run: ".length + 120);

    expect(formatUnexpectedStderrAnnotation("   \n\t\n")).toBe("::error::Unexpected stderr output during Vitest run");
  });
});

describe("verify-all dependency graph", () => {
  it("runs dependents after their prerequisites and skips them when a prerequisite fails", async () => {
    const results = await runGraph(
      [
        { name: "slow", cmd: ["sh", "-c", "sleep 0.2"] },
        { name: "after-slow", cmd: ["true"], after: ["slow"] },
        { name: "env", cmd: ["sh", "-c", 'test "$GRAPH_FLAG" = on'], env: { GRAPH_FLAG: "on" } },
      ],
      { failFast: false },
    );
    const byName = new Map(results.map((result) => [result.name, result]));
    expect(results.map((result) => result.code)).toEqual([0, 0, 0]);
    expect(byName.get("after-slow")!.startMs).toBeGreaterThanOrEqual(byName.get("slow")!.startMs + byName.get("slow")!.ms);

    const failing = await runGraph([
      { name: "broken", cmd: ["false"] },
      { name: "blocked", cmd: ["true"], after: ["broken"] },
      { name: "long", cmd: ["sh", "-c", "sleep 5"] },
    ]);
    const outcome = new Map(failing.map((result) => [result.name, result]));
    expect(outcome.get("broken")!.code).not.toBe(0);
    expect(outcome.get("blocked")!.skipped).toBe(true);
    expect(outcome.get("long")!.code).not.toBe(0);
    expect(outcome.get("long")!.ms).toBeLessThan(4_000);
  });

  it("caps concurrent steps when maxConcurrency is specified", async () => {
    const dir = workspace({});
    const logPath = path.join(dir, "events.log");
    const releaseWave1 = path.join(dir, "release-wave-1");
    const stepScript = `
      const fs = require("node:fs");
      const [name, logPath, markerPath, releasePath] = process.argv.slice(1);
      fs.appendFileSync(logPath, "+" + name + "\\n");
      fs.writeFileSync(markerPath, "started");
      const timer = setInterval(() => {
        if (!fs.existsSync(releasePath)) return;
        clearInterval(timer);
        fs.appendFileSync(logPath, "-" + name + "\\n");
        process.exit(0);
      }, 10);
    `;
    const names = ["a", "b", "c", "d"] as const;
    const runPromise = runGraph(
      names.map((name) => ({ name, cmd: ["bun", "-e", stepScript, name, logPath, path.join(dir, `${name}.started`), releaseWave1] })),
      { maxConcurrency: 2 },
    );

    const waitStarted = async (expected: number) => {
      for (let i = 0; i < 200; i += 1) {
        const count = names.filter((name) => existsSync(path.join(dir, `${name}.started`))).length;
        if (count >= expected) return count;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return names.filter((name) => existsSync(path.join(dir, `${name}.started`))).length;
    };

    expect(await waitStarted(2)).toBe(2);
    writeFileSync(releaseWave1, "go");

    const results = await runPromise;
    expect(results.map((r) => r.code)).toEqual([0, 0, 0, 0]);
    const events = readFileSync(logPath, "utf8").trim().split("\n");
    expect(events).toHaveLength(8);
    let active = 0;
    let peak = 0;
    for (const entry of events) {
      active += entry.startsWith("+") ? 1 : -1;
      peak = Math.max(peak, active);
    }
    expect(active).toBe(0);
    expect(peak).toBe(2);
  });
});
