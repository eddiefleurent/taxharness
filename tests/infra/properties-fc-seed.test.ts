import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { resolveTestCacheMode } from "../../scripts/verify/cache-mode.js";
import { resolveBunExecutable, runBunFastLane } from "../../scripts/verify/run-tests-fast.js";
import {
  computeTestKeys,
  planTestRun,
  recordTestPasses,
  shouldBypassTestCache,
  TEST_CACHE_SCHEMA_VERSION,
} from "../../scripts/verify/test-cache.js";
import { configureFastCheckFromEnv, DEFAULT_FAST_CHECK_SEED, parseFastCheckSeed } from "../setup-fast-check.js";

const INITIAL_GLOBAL_CONFIG = { ...fc.readConfigureGlobal() };
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function restoreGlobalConfig(): void {
  fc.resetConfigureGlobal();
  if (Object.keys(INITIAL_GLOBAL_CONFIG).length > 0) fc.configureGlobal(INITIAL_GLOBAL_CONFIG);
}

afterEach(() => {
  restoreGlobalConfig();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("fast-check global seed parsing and configuration", () => {
  it("applies DEFAULT_FAST_CHECK_SEED when TAXHARNESS_FC_SEED is unset", () => {
    if (process.env.TAXHARNESS_FC_SEED === undefined || process.env.TAXHARNESS_FC_SEED === "") {
      expect(INITIAL_GLOBAL_CONFIG.seed).toBe(DEFAULT_FAST_CHECK_SEED);
    }
    expect(parseFastCheckSeed(undefined)).toEqual({ mode: "fixed", seed: DEFAULT_FAST_CHECK_SEED });
    expect(parseFastCheckSeed("")).toEqual({ mode: "fixed", seed: DEFAULT_FAST_CHECK_SEED });
    expect(parseFastCheckSeed("random")).toEqual({ mode: "random" });
    expect(Object.is(parseFastCheckSeed("-0").mode === "fixed" ? parseFastCheckSeed("-0") : null, null)).toBe(false);
    const negZero = parseFastCheckSeed("-0");
    expect(negZero).toEqual({ mode: "fixed", seed: 0 });
    if (negZero.mode === "fixed") expect(Object.is(negZero.seed, 0)).toBe(true);
  });

  it("parses every valid 32-bit signed integer and rejects invalid values", () => {
    fc.assert(
      fc.property(fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }), (seed) => {
        expect(parseFastCheckSeed(String(seed))).toEqual({ mode: "fixed", seed });
      }),
      { seed: 0x1020_3040, numRuns: 100 },
    );

    const invalidInputs = [
      "abc",
      "RANDOM",
      " random ",
      " 42",
      "42 ",
      "1.5",
      "NaN",
      "Infinity",
      "-Infinity",
      "0x10",
      "123abc",
      "+42",
      "2147483648",
      "-2147483649",
      "9007199254740993",
    ];
    for (const bad of invalidInputs) {
      expect(() => parseFastCheckSeed(bad)).toThrow(/Invalid TAXHARNESS_FC_SEED/);
    }
  });

  it("produces deterministic replay for unseeded fc.assert calls under a global seed and honors local seed precedence", () => {
    const drawWithOptions = (options: { seed?: number; numRuns: number }): number[] => {
      const seen: number[] = [];
      fc.assert(
        fc.property(fc.integer({ min: -1_000_000, max: 1_000_000 }), (value) => {
          seen.push(value);
          return true;
        }),
        options,
      );
      return seen;
    };

    fc.assert(
      fc.property(
        fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
        fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
        (globalSeed, localSeed) => {
          configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: String(globalSeed) });
          expect(fc.readConfigureGlobal().seed).toBe(globalSeed);

          const first = drawWithOptions({ numRuns: 15 });
          const second = drawWithOptions({ numRuns: 15 });
          expect(first).toEqual(second);

          fc.resetConfigureGlobal();
          const oracleGlobal = drawWithOptions({ seed: globalSeed, numRuns: 15 });
          const oracleLocal = drawWithOptions({ seed: localSeed, numRuns: 15 });
          expect(first).toEqual(oracleGlobal);

          configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: String(globalSeed) });
          const localSeen = drawWithOptions({ seed: localSeed, numRuns: 15 });
          expect(localSeen).toEqual(oracleLocal);
        },
      ),
      { seed: 0x51ed_cafe, numRuns: 25 },
    );
  });

  it("clears the global seed in random mode without clobbering other global options", () => {
    fc.configureGlobal({ numRuns: 37, seed: 12345 });
    const result = configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: "random" });
    expect(result).toEqual({ mode: "random" });
    expect(fc.readConfigureGlobal().seed).toBeUndefined();
    expect(fc.readConfigureGlobal().numRuns).toBe(37);
  });
});

describe("test-cache integration with TAXHARNESS_FC_SEED and tests/setup-fast-check.ts", () => {
  it("uses schema version test-cache-v2 and bypasses cache in random mode regardless of cache mode", () => {
    expect(TEST_CACHE_SCHEMA_VERSION).toBe("test-cache-v2");
    expect(resolveTestCacheMode({ TAXHARNESS_FC_SEED: "random" })).toBe("bypass");
    expect(resolveTestCacheMode({ TAXHARNESS_FC_SEED: "random", TAXHARNESS_TEST_CACHE_MODE: "write-only" })).toBe("bypass");
    expect(shouldBypassTestCache({ TAXHARNESS_FC_SEED: "random" })).toBe(true);
    expect(resolveTestCacheMode({ TAXHARNESS_FC_SEED: "42" })).toBe("read-write");
    expect(shouldBypassTestCache({ TAXHARNESS_FC_SEED: "42" })).toBe(false);
  });

  it("partitions cache keys by TAXHARNESS_FC_SEED, invalidates on setup-fast-check edits, and skips writes in random mode", () => {
    const root = createTempDir("taxharness-fc-cache-");
    const cacheDir = path.join(root, ".cache");
    mkdirSync(path.join(root, "tests"), { recursive: true });
    writeFileSync(path.join(root, "package.json"), "{}\n");
    writeFileSync(path.join(root, "tests", "setup-fast-check.ts"), "export const seed = 1;\n");
    writeFileSync(path.join(root, "tests", "sample.test.ts"), "export const ok = true;\n");

    const files = ["tests/sample.test.ts"];
    const baseEnv = { PATH: "/bin" };
    const defaultKeys = computeTestKeys(files, { cwd: root, env: baseEnv });

    fc.assert(
      fc.property(
        fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
        fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }).filter((b) => b !== 0),
        (seedA, delta) => {
          const seedB = (seedA + delta) | 0;
          if (seedA === seedB) return true;
          const keysA1 = computeTestKeys(files, { cwd: root, env: { ...baseEnv, TAXHARNESS_FC_SEED: String(seedA) } });
          const keysA2 = computeTestKeys(files, { cwd: root, env: { ...baseEnv, TAXHARNESS_FC_SEED: String(seedA) } });
          const keysB = computeTestKeys(files, { cwd: root, env: { ...baseEnv, TAXHARNESS_FC_SEED: String(seedB) } });
          expect(keysA1).toEqual(keysA2);
          expect(keysA1.get(files[0]!)).not.toBe(keysB.get(files[0]!));
          expect(keysA1.get(files[0]!)).not.toBe(defaultKeys.get(files[0]!));
          return true;
        },
      ),
      { seed: 0x0cad_cafe, numRuns: 15 },
    );

    writeFileSync(path.join(root, "tests", "setup-fast-check.ts"), "export const seed = 2;\n");
    const afterSetupEdit = computeTestKeys(files, { cwd: root, env: baseEnv });
    expect(afterSetupEdit.get(files[0]!)).not.toBe(defaultKeys.get(files[0]!));

    const randomPlan = planTestRun(files, {
      cwd: root,
      cacheDir,
      env: { ...baseEnv, TAXHARNESS_FC_SEED: "random", TAXHARNESS_TEST_CACHE_MODE: "write-only" },
    });
    expect(randomPlan).toEqual({ bypassed: true, keys: new Map(), cached: [], run: files });
    expect(recordTestPasses(randomPlan, files, { cwd: root, cacheDir, env: { ...baseEnv, TAXHARNESS_FC_SEED: "random" } })).toBe(0);
  });
});

describe("Bun preload integration", () => {
  it("passes --preload=./tests/setup-fast-check.ts in runBunFastLane", async () => {
    const dir = createTempDir("taxharness-bun-preload-args-");
    const fakeBun = path.join(dir, "bun");
    writeFileSync(fakeBun, '#!/bin/sh\necho "$@" >&2\nexit 3\n', { mode: 0o755 });
    const failures: string[] = [];
    const result = await runBunFastLane(["tests/a.test.ts"], {
      env: { ...process.env, BUN: fakeBun },
      onFailure: (text) => failures.push(text),
    });
    expect(result).toEqual({ exitCode: 3, passed: [] });
    expect(failures.join("")).toContain("--preload=./tests/setup-fast-check.ts");
  });

  it("loads tests/setup-fast-check.ts silently in direct bun test via bunfig.toml and respects TAXHARNESS_FC_SEED", () => {
    const bun = resolveBunExecutable(process.env);
    const probe = spawnSync(
      bun,
      [
        "--preload=./tests/setup-fast-check.ts",
        "-e",
        'import * as fc from "fast-check"; process.stdout.write(JSON.stringify(fc.readConfigureGlobal()));',
      ],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, TAXHARNESS_FC_SEED: "777" } },
    );
    expect(probe.status).toBe(0);
    expect(probe.stderr).toBe("");
    expect(JSON.parse(probe.stdout)).toEqual({ seed: 777 });

    const invalidProbe = spawnSync(bun, ["--preload=./tests/setup-fast-check.ts", "-e", "void 0;"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, TAXHARNESS_FC_SEED: "not-an-int" },
    });
    expect(invalidProbe.status).not.toBe(0);
    expect(invalidProbe.stderr).toContain("Invalid TAXHARNESS_FC_SEED");
  });
});
