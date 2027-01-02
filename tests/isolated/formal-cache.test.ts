import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { resolveFormalCacheMode } from "../../scripts/verify/cache-mode.js";
import {
  computeFormalCacheKey,
  readFormalCache,
  resolveFormalCacheDir,
  shouldBypassFormalCache,
  withFormalCache,
} from "../../scripts/verify/formal-cache.js";
import { formalZ3CacheMap } from "../../scripts/verify/formal-cache-specs.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function setupFixtureRepo(): { repoDir: string; cacheDir: string; entryFile: string; leafFile: string; extraFile: string } {
  const repoDir = makeTempDir("taxharness-cache-repo-");
  const cacheDir = makeTempDir("taxharness-cache-store-");
  mkdirSync(path.join(repoDir, "sub"), { recursive: true });
  mkdirSync(path.join(repoDir, "specs"), { recursive: true });
  writeFileSync(path.join(repoDir, ".bun-version"), "1.4.5\n", "utf8");
  writeFileSync(path.join(repoDir, "bun.lock"), '{ "lockfileVersion": 1 }\n', "utf8");
  const leafFile = path.join(repoDir, "sub", "leaf.ts");
  writeFileSync(leafFile, "export const TAX_YEAR = 2025;\n", "utf8");
  const midFile = path.join(repoDir, "mid.ts");
  writeFileSync(midFile, 'export { TAX_YEAR } from "./sub/leaf.js";\n', "utf8");
  const entryFile = path.join(repoDir, "check.ts");
  writeFileSync(entryFile, 'import { TAX_YEAR } from "./mid.js";\nexport const ok = TAX_YEAR === 2025;\n', "utf8");
  const extraFile = path.join(repoDir, "specs", "model.tla");
  writeFileSync(extraFile, "---- MODULE model ----\n====\n", "utf8");
  return { repoDir, cacheDir, entryFile, leafFile, extraFile };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("formal verdict cache: content-addressed key & PASS-only caching", () => {
  it("hits on identical inputs without invoking the runner a second time", async () => {
    const { repoDir, cacheDir } = setupFixtureRepo();
    const spec = {
      name: "state-tax",
      entrypoints: ["check.ts"],
      extraInputs: ["specs/*.tla"],
      toolPins: { z3Version: "5.4.1.0" },
      cwd: repoDir,
      cacheDir,
      env: {},
    };

    let runs = 0;
    const first = await withFormalCache(spec, async () => {
      runs += 1;
      return { passed: true, summary: { cases: 42 }, value: "ok-1" };
    });
    expect(first.hit).toBe(false);
    expect(first.bypassed).toBe(false);
    expect(first.value).toBe("ok-1");
    expect(first.key).toMatch(/^[0-9a-f]{64}$/);
    expect(runs).toBe(1);

    const stored = readFormalCache(cacheDir, "state-tax", first.key!);
    expect(stored?.check).toBe("state-tax");
    expect(stored?.summary).toEqual({ cases: 42 });

    const second = await withFormalCache(spec, async () => {
      runs += 1;
      return { passed: true, summary: { cases: 42 }, value: "ok-2" };
    });
    expect(second.hit).toBe(true);
    expect(second.bypassed).toBe(false);
    expect(second.key).toBe(first.key);
    expect(second.value).toBeNull();
    expect(second.entry?.summary).toEqual({ cases: 42 });
    expect(runs).toBe(1);
  });

  it("changes the cache key and misses when any traced TS import, extra input, or tool pin mutates", async () => {
    const { repoDir, cacheDir, leafFile, extraFile } = setupFixtureRepo();
    const baseSpec = {
      name: "txf-export",
      entrypoints: ["check.ts"],
      extraInputs: ["specs/*.tla"],
      toolPins: { z3Version: "5.4.1.0" },
      cwd: repoDir,
      cacheDir,
      env: {},
    };

    const key0 = await computeFormalCacheKey(baseSpec);

    writeFileSync(leafFile, "export const TAX_YEAR = 2026;\n", "utf8");
    const keyAfterImportEdit = await computeFormalCacheKey(baseSpec);
    expect(keyAfterImportEdit).not.toBe(key0);

    writeFileSync(extraFile, "---- MODULE model ----\nVARIABLE x\n====\n", "utf8");
    const keyAfterExtraEdit = await computeFormalCacheKey(baseSpec);
    expect(keyAfterExtraEdit).not.toBe(keyAfterImportEdit);

    writeFileSync(path.join(repoDir, ".bun-version"), "1.4.6\n", "utf8");
    const keyAfterBunPinEdit = await computeFormalCacheKey(baseSpec);
    expect(keyAfterBunPinEdit).not.toBe(keyAfterExtraEdit);

    writeFileSync(path.join(repoDir, "bun.lock"), '{ "lockfileVersion": 2 }\n', "utf8");
    const keyAfterLockEdit = await computeFormalCacheKey(baseSpec);
    expect(keyAfterLockEdit).not.toBe(keyAfterBunPinEdit);

    const keyAfterToolPinEdit = await computeFormalCacheKey({ ...baseSpec, toolPins: { z3Version: "5.4.2.0" } });
    expect(keyAfterToolPinEdit).not.toBe(keyAfterLockEdit);

    const keyAfterCheckRename = await computeFormalCacheKey({ ...baseSpec, name: "federal-forms", toolPins: { z3Version: "5.4.2.0" } });
    expect(keyAfterCheckRename).not.toBe(keyAfterToolPinEdit);
  });

  it("never caches failing runs and re-runs on the next invocation", async () => {
    const { repoDir, cacheDir } = setupFixtureRepo();
    const spec = { name: "federal-forms", entrypoints: ["check.ts"], cwd: repoDir, cacheDir, env: {} };

    let runs = 0;
    const failed = await withFormalCache(spec, async () => {
      runs += 1;
      return { passed: false, summary: { exitCode: 1 }, value: "fail" };
    });
    expect(failed.hit).toBe(false);
    expect(failed.entry).toBeNull();
    expect(failed.value).toBe("fail");
    expect(readdirSync(cacheDir)).toEqual([]);

    const passed = await withFormalCache(spec, async () => {
      runs += 1;
      return { passed: true, summary: { exitCode: 0 }, value: "pass" };
    });
    expect(passed.hit).toBe(false);
    expect(passed.entry).not.toBeNull();
    expect(passed.value).toBe("pass");
    expect(runs).toBe(2);
    expect(readdirSync(cacheDir)).toHaveLength(1);
  });

  it.each([
    { label: "TAXHARNESS_FORMAL_NOCACHE=1", env: { TAXHARNESS_FORMAL_NOCACHE: "1" } },
    {
      label: "TAXHARNESS_FORMAL_NOCACHE=1 over write-only",
      env: { TAXHARNESS_FORMAL_NOCACHE: "1", TAXHARNESS_FORMAL_CACHE_MODE: "write-only" },
    },
    {
      label: "TAXHARNESS_FORMAL_NOCACHE=1 over read-write",
      env: { TAXHARNESS_FORMAL_NOCACHE: "1", TAXHARNESS_FORMAL_CACHE_MODE: "read-write" },
    },
    {
      label: "TAXHARNESS_FORMAL_NOCACHE=1 over read-write on schedule",
      env: { GITHUB_EVENT_NAME: "schedule", TAXHARNESS_FORMAL_NOCACHE: "1", TAXHARNESS_FORMAL_CACHE_MODE: "read-write" },
    },
    { label: "GITHUB_EVENT_NAME=push without cache mode", env: { GITHUB_EVENT_NAME: "push" } },
    { label: "GITHUB_EVENT_NAME=schedule without cache mode", env: { GITHUB_EVENT_NAME: "schedule" } },
  ])("bypasses cache completely when $label is set", async ({ env }) => {
    const { repoDir, cacheDir } = setupFixtureRepo();
    expect(resolveFormalCacheMode(env)).toBe("bypass");
    expect(shouldBypassFormalCache(env)).toBe(true);
    expect(shouldBypassFormalCache({ GITHUB_EVENT_NAME: "pull_request", TAXHARNESS_FORMAL_NOCACHE: "0" })).toBe(false);

    const emptyDir = makeTempDir("taxharness-cache-bypass-");
    let bypassWrites = 0;
    const coldBypass = await withFormalCache(
      { name: "state-tax", entrypoints: ["check.ts"], cwd: repoDir, cacheDir: emptyDir, env },
      async () => {
        bypassWrites += 1;
        return { passed: true, value: "no-write" };
      },
    );
    expect(coldBypass.bypassed).toBe(true);
    expect(bypassWrites).toBe(1);
    expect(readdirSync(emptyDir)).toEqual([]);

    const warmSpec = { name: "state-tax", entrypoints: ["check.ts"], cwd: repoDir, cacheDir, env: {} };
    let runs = 0;
    await withFormalCache(warmSpec, async () => {
      runs += 1;
      return { passed: true, value: "warm" };
    });
    expect(runs).toBe(1);

    const bypassResult = await withFormalCache({ ...warmSpec, env }, async () => {
      runs += 1;
      return { passed: true, value: "cold" };
    });
    expect(bypassResult.hit).toBe(false);
    expect(bypassResult.bypassed).toBe(true);
    expect(bypassResult.value).toBe("cold");
    expect(runs).toBe(2);
  });

  it.each(["push", "schedule"])("always executes checks in write-only mode on %s and writes passing verdicts only", async (event) => {
    const { repoDir, cacheDir } = setupFixtureRepo();
    const writeOnlyEnv = { GITHUB_EVENT_NAME: event, TAXHARNESS_FORMAL_CACHE_MODE: "write-only" };
    expect(shouldBypassFormalCache(writeOnlyEnv)).toBe(false);
    const baseSpec = { name: "state-tax", entrypoints: ["check.ts"], cwd: repoDir, cacheDir };

    let runs = 0;
    const failed = await withFormalCache({ ...baseSpec, env: writeOnlyEnv }, async () => {
      runs += 1;
      return { passed: false, summary: { exitCode: 1 }, value: "fail" };
    });
    expect(failed.hit).toBe(false);
    expect(failed.bypassed).toBe(false);
    expect(failed.entry).toBeNull();
    expect(readdirSync(cacheDir)).toEqual([]);

    const seeded = await withFormalCache({ ...baseSpec, env: writeOnlyEnv }, async () => {
      runs += 1;
      return { passed: true, summary: { cases: 7 }, value: "seeded" };
    });
    expect(seeded.hit).toBe(false);
    expect(seeded.bypassed).toBe(false);
    expect(seeded.entry?.summary).toEqual({ cases: 7 });
    expect(readdirSync(cacheDir)).toHaveLength(1);

    const rerunWriteOnly = await withFormalCache({ ...baseSpec, env: writeOnlyEnv }, async () => {
      runs += 1;
      return { passed: true, summary: { cases: 8 }, value: "reseeded" };
    });
    expect(rerunWriteOnly.hit).toBe(false);
    expect(rerunWriteOnly.bypassed).toBe(false);
    expect(rerunWriteOnly.value).toBe("reseeded");
    expect(runs).toBe(3);

    const prHit = await withFormalCache({ ...baseSpec, env: { GITHUB_EVENT_NAME: "pull_request" } }, async () => {
      runs += 1;
      return { passed: true, value: "should-not-run" };
    });
    expect(prHit.hit).toBe(true);
    expect(prHit.entry?.summary).toEqual({ cases: 8 });
    expect(runs).toBe(3);
  });

  it.each(["push", "schedule"])("reuses cached verdicts in explicit read-write mode on %s", async (event) => {
    const { repoDir, cacheDir } = setupFixtureRepo();
    const readWriteEnv = { GITHUB_EVENT_NAME: event, TAXHARNESS_FORMAL_CACHE_MODE: "read-write" };
    expect(resolveFormalCacheMode(readWriteEnv)).toBe("read-write");
    expect(shouldBypassFormalCache(readWriteEnv)).toBe(false);
    const spec = { name: "state-tax", entrypoints: ["check.ts"], cwd: repoDir, cacheDir, env: readWriteEnv };

    let runs = 0;
    const seeded = await withFormalCache(spec, async () => {
      runs += 1;
      return { passed: true, summary: { cases: 11 }, value: "seeded" };
    });
    expect(seeded.hit).toBe(false);
    expect(seeded.bypassed).toBe(false);
    expect(seeded.entry?.summary).toEqual({ cases: 11 });
    expect(runs).toBe(1);

    const hit = await withFormalCache(spec, async () => {
      runs += 1;
      return { passed: true, summary: { cases: 12 }, value: "should-not-run" };
    });
    expect(hit.hit).toBe(true);
    expect(hit.bypassed).toBe(false);
    expect(hit.value).toBeNull();
    expect(hit.entry?.summary).toEqual({ cases: 11 });
    expect(runs).toBe(1);
  });

  it("tracks local tax, merge, and conservation proofs and normalizes pythonPath parity", () => {
    const relMap = formalZ3CacheMap("formal", "formal/.venv/bin/python");
    const absMap = formalZ3CacheMap("formal", path.resolve(process.cwd(), "formal/.venv/bin/python"));
    expect(Object.keys(formalZ3CacheMap("formal", "python3")).sort()).toEqual(["return-merge", "source-conservation", "tax-z3"]);
    expect(relMap["tax-z3"]?.toolPins?.pythonPath).toBe("formal/.venv/bin/python");
    expect(absMap["tax-z3"]?.toolPins?.pythonPath).toBe("formal/.venv/bin/python");
    expect(relMap["tax-z3"]?.toolPins?.pythonVersion).toBe(absMap["tax-z3"]?.toolPins?.pythonVersion);
  });

  it("invalidates the tax-z3 verdict cache when the Python interpreter version changes", async () => {
    const { repoDir, cacheDir } = setupFixtureRepo();
    const binDir = makeTempDir("taxharness-fake-py-");
    const fakePython = path.join(binDir, "python");
    writeFileSync(fakePython, '#!/bin/sh\necho "3.12.3 (main, Dec 15 2026) [GCC 13.3.0]"\n', "utf8");
    chmodSync(fakePython, 0o755);

    const specV1 = formalZ3CacheMap("formal", fakePython)["tax-z3"];
    if (!specV1) throw new Error("Missing tax-z3 cache spec");
    expect(specV1.toolPins?.pythonVersion).toBe("3.12.3 (main, Dec 15 2026) [GCC 13.3.0]");

    let runs = 0;
    const keyV1 = await computeFormalCacheKey({ name: "tax-z3", cwd: repoDir, cacheDir, env: {}, ...specV1 });
    const seeded = await withFormalCache({ name: "tax-z3", cwd: repoDir, cacheDir, env: {}, ...specV1 }, async () => {
      runs += 1;
      return { passed: true, summary: { python: "3.12.3" }, value: "py312" };
    });
    expect(seeded.hit).toBe(false);
    expect(seeded.key).toBe(keyV1);
    expect(runs).toBe(1);

    const hitV1 = await withFormalCache({ name: "tax-z3", cwd: repoDir, cacheDir, env: {}, ...specV1 }, async () => {
      runs += 1;
      return { passed: true, value: "should-hit" };
    });
    expect(hitV1.hit).toBe(true);
    expect(runs).toBe(1);

    writeFileSync(fakePython, '#!/bin/sh\necho "3.13.0 (main, Jan 01 2027) [GCC 13.3.0]"\n', "utf8");
    chmodSync(fakePython, 0o755);
    const specV2 = formalZ3CacheMap("formal", fakePython)["tax-z3"];
    if (!specV2) throw new Error("Missing tax-z3 cache spec");
    expect(specV2.toolPins?.pythonVersion).toBe("3.13.0 (main, Jan 01 2027) [GCC 13.3.0]");

    const keyV2 = await computeFormalCacheKey({ name: "tax-z3", cwd: repoDir, cacheDir, env: {}, ...specV2 });
    expect(keyV2).not.toBe(keyV1);

    const missV2 = await withFormalCache({ name: "tax-z3", cwd: repoDir, cacheDir, env: {}, ...specV2 }, async () => {
      runs += 1;
      return { passed: true, summary: { python: "3.13.0" }, value: "py313" };
    });
    expect(missV2.hit).toBe(false);
    expect(missV2.key).toBe(keyV2);
    expect(missV2.value).toBe("py313");
    expect(runs).toBe(2);
  });

  it("resolves cache dir from TAXHARNESS_FORMAL_CACHE_DIR when explicit cacheDir is omitted", () => {
    const customDir = resolveFormalCacheDir(undefined, { TAXHARNESS_FORMAL_CACHE_DIR: "/tmp/custom-formal-cache" });
    expect(customDir).toBe("/tmp/custom-formal-cache");
  });

  it("traces TS imports via Bun.build metafile even with a decoy cwd/cwd collision and fails closed on unresolved inputs", async () => {
    const parentDir = makeTempDir("taxharness-cache-parent-");
    const repoDir = path.join(parentDir, "repo");
    const decoyDir = path.join(repoDir, "repo");
    const cacheDir = makeTempDir("taxharness-cache-store-");
    mkdirSync(decoyDir, { recursive: true });
    const realLeaf = path.join(repoDir, "leaf.ts");
    const decoyLeaf = path.join(decoyDir, "leaf.ts");
    writeFileSync(realLeaf, "export const TAX_YEAR = 2025;\n", "utf8");
    writeFileSync(decoyLeaf, "export const TAX_YEAR = 9999;\n", "utf8");
    writeFileSync(path.join(repoDir, "check.ts"), 'import { TAX_YEAR } from "./leaf";\nexport const out = TAX_YEAR;\n', "utf8");

    const cacheModule = path.resolve(process.cwd(), "scripts/verify/formal-cache.ts");
    const runScript = `
      import { computeFormalCacheKey } from ${JSON.stringify(cacheModule)};
      const key = await computeFormalCacheKey({
        name: "bun-trace",
        entrypoints: ["check.ts"],
        cwd: ${JSON.stringify(repoDir)},
        cacheDir: ${JSON.stringify(cacheDir)},
        env: {},
      });
      console.log(key);
    `;
    const runKey = () => {
      const res = spawnSync("bun", ["-e", runScript], { cwd: parentDir, encoding: "utf8" });
      expect(res.status, res.stderr).toBe(0);
      const key = res.stdout.trim();
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      return key;
    };

    const key1 = runKey();
    writeFileSync(decoyLeaf, "export const TAX_YEAR = 8888;\n", "utf8");
    expect(runKey()).toBe(key1);
    writeFileSync(realLeaf, "export const TAX_YEAR = 2027;\n", "utf8");
    expect(runKey()).not.toBe(key1);

    const globalWithBun = globalThis as { Bun?: unknown };
    const prevBun = globalWithBun.Bun;
    globalWithBun.Bun = {
      version: "1.4.5",
      build: async () => ({ success: true, metafile: { inputs: { "nonexistent/missing-dep.ts": {} } } }),
    };
    try {
      const spec = { name: "bun-unresolved", entrypoints: ["check.ts"], cwd: repoDir, cacheDir, env: {} };
      await expect(computeFormalCacheKey(spec)).rejects.toThrow("unresolved metafile input");
      let runs = 0;
      const bypassed = await withFormalCache(spec, async () => {
        runs += 1;
        return { passed: true, value: "fresh" };
      });
      expect(bypassed.bypassed).toBe(true);
      expect(bypassed.hit).toBe(false);
      expect(runs).toBe(1);
    } finally {
      if (prevBun === undefined) delete globalWithBun.Bun;
      else globalWithBun.Bun = prevBun;
    }
  });

  it("uses read-write formal verdict caching with job-scoped restore-keys and proof reuse while keeping formal-mutation uncached", () => {
    const expr = (value: string) => `\${{ ${value} }}`;
    const workflow = parse(readFileSync(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<
        string,
        {
          env?: Record<string, string>;
          steps?: Array<{ name?: string; if?: string; uses?: string; env?: Record<string, string>; with?: Record<string, string> }>;
        }
      >;
    };

    const restorePrefix = `formal-cache-${expr("github.job")}-${expr("runner.os")}-`;
    for (const jobId of ["formal-and-eval", "export-gates", "formal-verify"]) {
      const job = workflow.jobs[jobId];
      expect(job, `${jobId} job missing from ci.yml`).not.toBeUndefined();
      expect(job?.env?.TAXHARNESS_FORMAL_CACHE_MODE).toBe("read-write");
      expect(job?.env?.TAXHARNESS_FORMAL_NOCACHE).toBeUndefined();

      const cacheStep = job?.steps?.find((step) => step.name === "Cache formal verification verdicts");
      expect(cacheStep, `${jobId} missing formal cache step`).not.toBeUndefined();
      expect(cacheStep?.if).toBeUndefined();
      expect(cacheStep?.uses).toBe("actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9");
      expect(cacheStep?.with?.path).toBe("~/.cache/taxharness-formal");
      expect(cacheStep?.with?.key).toContain(restorePrefix);
      expect(cacheStep?.with?.key).toContain("hashFiles(");
      expect(cacheStep?.with?.key).not.toContain("github.run_id");
      expect(cacheStep?.with?.key).not.toContain("github.run_attempt");
      expect(cacheStep?.with?.["restore-keys"]).toBe(restorePrefix);
    }

    const formalVerifySteps = workflow.jobs["formal-verify"]?.steps ?? [];
    const pyDetectIdx = formalVerifySteps.findIndex((step) => step.name === "Detect Python version and patch level");
    const formalCacheIdx = formalVerifySteps.findIndex((step) => step.name === "Cache formal verification verdicts");
    expect(pyDetectIdx).toBeGreaterThanOrEqual(0);
    expect(formalCacheIdx).toBeGreaterThan(pyDetectIdx);
    expect(formalVerifySteps[formalCacheIdx]?.with?.key).toContain(`-py${expr("steps.python-version.outputs.version")}-`);

    const z3Step = formalVerifySteps.find((step) => step.name === "Verify Z3 and state-graph models");
    expect(z3Step, "formal-verify missing Z3 verification step").not.toBeUndefined();
    expect(z3Step?.env?.TAXHARNESS_PROOF_CACHE).toBe("read-write");

    expect(workflow.jobs["formal-mutation"]?.env?.TAXHARNESS_FORMAL_NOCACHE).toBe("1");
  });
});
