import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { resolveTestCacheMode } from "../../scripts/verify/cache-mode.js";
import { computeTestKeys, planTestRun, recordTestPasses, TEST_CACHE_SCHEMA_VERSION } from "../../scripts/verify/test-cache.js";
import { configureFastCheckFromEnv, DEFAULT_FC_SEED, parseFastCheckSeed } from "../setup-fast-check.js";

const workspaces: string[] = [];

function createWorkspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "taxharness-fc-seed-"));
  workspaces.push(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

function captureDraws(params?: fc.Parameters<[number, string]>): Array<[number, string]> {
  const draws: Array<[number, string]> = [];
  fc.assert(
    fc.property(fc.integer(), fc.string(), (num, text) => {
      draws.push([num, text]);
    }),
    { numRuns: 20, ...params },
  );
  return draws;
}

function withRestoredGlobalConfig(fn: () => void): void {
  const saved = { ...fc.readConfigureGlobal() };
  try {
    fn();
  } finally {
    if (Object.keys(saved).length === 0) fc.resetConfigureGlobal();
    else fc.configureGlobal(saved);
  }
}

afterEach(() => {
  for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("fast-check global seed parsing", () => {
  it("uses the fixed 32-bit default seed when unset and accepts random", () => {
    expect(Number.isInteger(DEFAULT_FC_SEED)).toBe(true);
    expect(DEFAULT_FC_SEED).toBeGreaterThanOrEqual(-2_147_483_648);
    expect(DEFAULT_FC_SEED).toBeLessThanOrEqual(2_147_483_647);
    expect(parseFastCheckSeed(undefined)).toBe(DEFAULT_FC_SEED);
    expect(parseFastCheckSeed("random")).toBe("random");
    expect(parseFastCheckSeed("-2147483648")).toBe(-2_147_483_648);
    expect(parseFastCheckSeed("2147483647")).toBe(2_147_483_647);
    const zero = parseFastCheckSeed("-0");
    expect(zero).toBe(0);
    expect(Object.is(zero, -0)).toBe(false);
  });

  it("round-trips every valid 32-bit signed integer and rejects invalid values", () => {
    fc.assert(
      fc.property(fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }), (seed) => {
        expect(parseFastCheckSeed(String(seed))).toBe(seed);
      }),
      { numRuns: 100 },
    );
    for (const invalid of [
      "",
      " ",
      "abc",
      "1.5",
      "0x10",
      "1e3",
      "NaN",
      "Infinity",
      " 42",
      "42 ",
      "RANDOM",
      "random ",
      "-2147483649",
      "2147483648",
      "9999999999999",
    ]) {
      expect(() => parseFastCheckSeed(invalid)).toThrow(/Invalid TAXHARNESS_FC_SEED/);
    }
  });
});

describe("fast-check global seed application and precedence", () => {
  it("applies the configured global seed via preload", () => {
    const expected = parseFastCheckSeed(process.env.TAXHARNESS_FC_SEED);
    const globalConfig = fc.readConfigureGlobal();
    if (expected === "random") expect(globalConfig.seed).toBeUndefined();
    else expect(globalConfig.seed).toBe(expected);
  });

  it("replays unseeded fc.assert deterministically and matches an explicit-seed oracle", () => {
    withRestoredGlobalConfig(() => {
      fc.assert(
        fc.property(fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }), (seed) => {
          expect(configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: String(seed) })).toBe(seed);
          expect(fc.readConfigureGlobal().seed).toBe(seed);
          const first = captureDraws();
          const second = captureDraws();
          expect(second).toEqual(first);
          fc.resetConfigureGlobal();
          const oracle = captureDraws({ seed });
          expect(first).toEqual(oracle);
        }),
        { numRuns: 25, seed: 20260401 },
      );
    });
  });

  it("preserves explicit local seed precedence over the global seed", () => {
    withRestoredGlobalConfig(() => {
      fc.assert(
        fc.property(
          fc.integer({ min: -1_000_000, max: 1_000_000 }),
          fc.integer({ min: -1_000_000, max: 1_000_000 }),
          (globalSeed, localSeed) => {
            fc.pre(globalSeed !== localSeed);
            configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: String(globalSeed) });
            const globalDraws = captureDraws();
            const localDraws = captureDraws({ seed: localSeed });
            fc.resetConfigureGlobal();
            const localOracle = captureDraws({ seed: localSeed });
            expect(localDraws).toEqual(localOracle);
            expect(localDraws).not.toEqual(globalDraws);
          },
        ),
        { numRuns: 25, seed: 20260402 },
      );
    });
  });

  it("skips global seeding for random mode and throws immediately for invalid values", () => {
    withRestoredGlobalConfig(() => {
      configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: "12345" });
      expect(fc.readConfigureGlobal().seed).toBe(12345);
      expect(configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: "random" })).toBe("random");
      expect(fc.readConfigureGlobal().seed).toBeUndefined();
      expect(() => configureFastCheckFromEnv({ TAXHARNESS_FC_SEED: "not-a-seed" })).toThrow(/Invalid TAXHARNESS_FC_SEED/);
    });
  });
});

describe("test-cache fast-check seed partitioning and random bypass", () => {
  const BASE = {
    "package.json": "{}\n",
    "src/a.ts": "export const a = 1;\n",
    "tests/setup-fast-check.ts": "export const DEFAULT_FC_SEED = 1;\n",
    "tests/a.test.ts": 'import { a } from "../src/a.js";\nexport const x = a;\n',
    "tests/b.test.ts": "export const y = 2;\n",
  };
  const FILES = ["tests/a.test.ts", "tests/b.test.ts"];

  it("bumps the cache schema version and invalidates keys when tests/setup-fast-check.ts changes", () => {
    expect(TEST_CACHE_SCHEMA_VERSION).not.toBe("test-cache-v1");
    expect(TEST_CACHE_SCHEMA_VERSION).toBe("test-cache-v2");
    const root = createWorkspace(BASE);
    const env = { PATH: "/bin" };
    const before = computeTestKeys(FILES, { cwd: root, env });
    writeFileSync(path.join(root, "tests/setup-fast-check.ts"), "export const DEFAULT_FC_SEED = 2;\n");
    const after = computeTestKeys(FILES, { cwd: root, env });
    for (const file of FILES) expect(after.get(file)).not.toBe(before.get(file));
  });

  it("partitions cache keys by integer TAXHARNESS_FC_SEED values", () => {
    const root = createWorkspace(BASE);
    fc.assert(
      fc.property(
        fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
        fc.integer({ min: -2_147_483_648, max: 2_147_483_647 }),
        (seedA, seedB) => {
          fc.pre(seedA !== seedB);
          const keysA = computeTestKeys(FILES, { cwd: root, env: { TAXHARNESS_FC_SEED: String(seedA) } });
          const keysARepeat = computeTestKeys(FILES, { cwd: root, env: { TAXHARNESS_FC_SEED: String(seedA) } });
          const keysB = computeTestKeys(FILES, { cwd: root, env: { TAXHARNESS_FC_SEED: String(seedB) } });
          expect(keysARepeat).toEqual(keysA);
          for (const file of FILES) expect(keysB.get(file)).not.toBe(keysA.get(file));
        },
      ),
      { numRuns: 20, seed: 20260403 },
    );
  });

  it("bypasses caching when TAXHARNESS_FC_SEED=random and caches deterministic integer seeds", () => {
    const root = createWorkspace(BASE);
    const cacheDir = path.join(root, ".cache");
    const now = Date.parse("2026-12-01T00:00:00Z");

    for (const randomEnv of [
      { PATH: "/bin", TAXHARNESS_FC_SEED: "random" },
      { PATH: "/bin", TAXHARNESS_FC_SEED: "random", TAXHARNESS_TEST_CACHE_MODE: "write-only" },
    ]) {
      expect(resolveTestCacheMode(randomEnv)).toBe("bypass");
      const plan = planTestRun(FILES, { cwd: root, cacheDir, env: randomEnv, now });
      expect(plan).toMatchObject({ bypassed: true, cached: [], run: FILES });
      expect(recordTestPasses(plan, FILES, { cwd: root, cacheDir, env: randomEnv, now })).toBe(0);
    }
    expect(existsSync(cacheDir)).toBe(false);

    const seededEnv = { PATH: "/bin", TAXHARNESS_FC_SEED: "777" };
    expect(resolveTestCacheMode(seededEnv)).toBe("read-write");
    const cold = planTestRun(FILES, { cwd: root, cacheDir, env: seededEnv, now });
    expect(cold.bypassed).toBe(false);
    expect(cold.run).toEqual(FILES);
    expect(recordTestPasses(cold, FILES, { cwd: root, cacheDir, env: seededEnv, now })).toBe(FILES.length);

    const warm = planTestRun(FILES, { cwd: root, cacheDir, env: seededEnv, now });
    expect(warm.cached).toEqual(FILES);
    expect(warm.run).toEqual([]);

    const differentSeed = planTestRun(FILES, { cwd: root, cacheDir, env: { PATH: "/bin", TAXHARNESS_FC_SEED: "778" }, now });
    expect(differentSeed.cached).toEqual([]);
    expect(differentSeed.run).toEqual(FILES);
  });
});
