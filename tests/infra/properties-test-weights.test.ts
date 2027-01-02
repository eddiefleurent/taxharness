import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  balancedTestShard,
  classifyTestLane,
  estimateTestWeight,
  selectShardTests,
  type TestExecutionLane,
} from "../../scripts/verify/pr-check-lanes.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { allLanesPlan } from "../../scripts/verify/pr-plan.js";
import { defaultStatesTxfChecks, selectStatesTxfChecks } from "../../scripts/verify/run-formal-states-txf.js";
import { runCachedTests, shardTestFiles, testTimeLines } from "../../scripts/verify/run-tests-cached.js";
import { runBunFastLane } from "../../scripts/verify/run-tests-fast.js";
import { LONG_TEST_SECONDS, longestFirst, measuredTestWeight, WEIGHT_PER_SECOND } from "../../scripts/verify/test-weights.js";
import measured from "../../scripts/verify/test-weights.json" with { type: "json" };
import { mergeTestTimes, vitestTestFiles } from "../../scripts/verify/update-test-weights.js";
import { allTestFiles } from "../../vitest-projects.js";
import { runProperty } from "../helpers/property-harness.js";

const SECONDS = new Map<string, number>(Object.entries(measured.seconds));
const FILES = allTestFiles();

function testLaneCount(): number {
  return allLanesPlan().lanes.filter((lane) => lane.startsWith("tests:")).length;
}

describe("measured test weights", () => {
  it("only reorders: every file stays exactly once, long files lead, and the rest keep their order", () => {
    runProperty({
      name: "longest-first order is a permutation",
      runs: 80,
      baseSeed: 0x10e6_57f1,
      generate: (rng) => {
        const known = FILES.filter(() => rng.bool(0.1));
        const unknown = Array.from({ length: rng.int(0, 20) }, (_, index) => `tests/new-${index}.test.ts`);
        return { files: rng.bool(0.5) ? [...unknown, ...known] : [...known, ...unknown] };
      },
      check: ({ files }) => {
        const ordered = longestFirst(files, (file) => file);
        expect([...ordered].sort()).toEqual([...files].sort());
        const isLong = (file: string) => (SECONDS.get(file) ?? 0) >= LONG_TEST_SECONDS;
        const longCount = files.filter(isLong).length;
        const lead = ordered.slice(0, longCount).map((file) => SECONDS.get(file) ?? 0);
        expect(lead.every((seconds, index) => seconds >= LONG_TEST_SECONDS && seconds <= (lead[index - 1] ?? Infinity))).toBe(true);
        expect(ordered.slice(longCount)).toEqual(files.filter((file) => !isLong(file)));
      },
    });
  });

  it("splits the measured seconds evenly over the pull request test jobs", () => {
    const count = testLaneCount();
    const shards = Array.from({ length: count }, (_, index) =>
      balancedTestShard(FILES, { index: index + 1, count }, (file) => estimateTestWeight(file, process.cwd())),
    );
    expect(shards.flat().sort()).toEqual([...FILES].sort());
    const secondsOf = (shard: readonly string[]) => shard.reduce((total, file) => total + (SECONDS.get(file) ?? 0), 0);
    const loads = shards.map(secondsOf);
    const mean = loads.reduce((total, load) => total + load, 0) / count;
    expect(Math.max(...loads)).toBeLessThan(mean * 1.25);
  });

  it("weighs an unlisted file by its size, on the same scale", () => {
    const quick = FILES.filter((file) => !SECONDS.has(file));
    const seconds = quick.map((file) => estimateTestWeight(file, process.cwd()) / WEIGHT_PER_SECOND);
    expect(quick.length).toBeGreaterThan(0);
    expect(seconds.every((value) => value > 0)).toBe(true);
    const median = seconds.sort((a, b) => a - b)[Math.floor(seconds.length / 2)] ?? 0;
    expect(median).toBeLessThan(1);
  });

  it("prints the slow files of a run, slowest first", () => {
    const at = (name: string, ms: number) => ({ name: `/repo/${name}`, status: "passed", startTime: 1_000, endTime: 1_000 + ms });
    const report = {
      testResults: [at("tests/a.test.ts", 1_500), at("tests/b.test.ts", 400), at("tests/c.test.ts", 12_340), at("tests/d.test.ts", 50)],
    };
    expect(testTimeLines(report, "/repo")).toEqual([
      "[test-time] 12.3s tests/c.test.ts",
      "[test-time] 1.5s tests/a.test.ts",
      "[test-time] 0.4s tests/b.test.ts",
    ]);
    expect(testTimeLines(report, "/repo", 1)).toEqual(["[test-time] 12.3s tests/c.test.ts", "[test-time] 1.5s tests/a.test.ts"]);
  });
});

describe("per-lane test sharding and measured weight hygiene", () => {
  const LANES: readonly TestExecutionLane[] = ["vitest-isolated", "vitest-shared", "bun-fast"];

  it("partitions arbitrary subsets completely, disjointly, and order-independently across selectShardTests and shardTestFiles", () => {
    const root = process.cwd();
    runProperty({
      name: "per-lane sharding completeness and order invariance",
      runs: 30,
      baseSeed: 0x5a1d_1a4e,
      generate: (rng) => {
        const subset = FILES.filter(() => rng.bool(0.08));
        const shuffled = [...subset];
        for (let i = shuffled.length - 1; i > 0; i -= 1) {
          const j = rng.int(0, i);
          const tmp = shuffled[i];
          const swap = shuffled[j];
          if (tmp !== undefined && swap !== undefined) {
            shuffled[i] = swap;
            shuffled[j] = tmp;
          }
        }
        return { subset, shuffled, count: rng.int(1, 5) };
      },
      check: ({ subset, shuffled, count }) => {
        const selectShards = Array.from({ length: count }, (_, index) => selectShardTests(subset, { index: index + 1, count }, root));
        const cachedShards = Array.from({ length: count }, (_, index) => shardTestFiles(subset, { index: index + 1, count }, root));
        const shuffledShards = Array.from({ length: count }, (_, index) => selectShardTests(shuffled, { index: index + 1, count }, root));
        const flat = selectShards.flat();
        expect(flat.length).toBe(subset.length);
        expect(new Set(flat).size).toBe(subset.length);
        expect([...flat].sort()).toEqual([...subset].sort());
        if (count > 1) {
          expect(cachedShards).toEqual(selectShards);
          expect(shuffledShards).toEqual(selectShards);
        } else {
          expect(cachedShards[0]).toEqual([...subset].sort());
        }
      },
    });
  });

  it("rotates tie-breaking across execution lanes so single remainder files spread across shards", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "taxharness-lane-tie-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(dir, rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      };
      const isolated = "tests/isolated/one.test.ts";
      const shared = "tests/tax/one-shared.test.ts";
      const bunFast = "tests/tax/one-fast.test.ts";
      write(isolated, 'import { expect, it } from "vitest";\nit("a", () => { expect(Math.floor(1.5)).toBe(1); });\n');
      write(shared, 'import { expect, it, vi } from "vitest";\nit("a", () => { expect(typeof vi.fn()).toBe("function"); });\n');
      write(bunFast, 'import { expect, it } from "vitest";\nit("a", () => { expect(1 + 1).toBe(2); });\n');
      const files = [isolated, shared, bunFast];
      const shards = [1, 2, 3].map((index) => selectShardTests(files, { index, count: 3 }, dir));
      expect(shards.map((shard) => shard.length)).toEqual([1, 1, 1]);
      expect(shards.flat().sort()).toEqual([...files].sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores Vitest-measured entries in test-weights.json when estimating weight for Bun-fast files", () => {
    const heavyMeasuredShared = [...SECONDS.entries()].find(
      ([file, seconds]) => !file.startsWith("tests/isolated/") && file.endsWith(".test.ts") && seconds >= 5,
    );
    expect(heavyMeasuredShared).not.toBeUndefined();
    const [targetFile] = heavyMeasuredShared ?? ["", 0];
    const measuredWeight = measuredTestWeight(targetFile);
    expect(measuredWeight).not.toBeUndefined();
    const dir = mkdtempSync(path.join(tmpdir(), "taxharness-bun-ignore-"));
    try {
      const full = path.join(dir, targetFile);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, 'import { expect, it } from "vitest";\nit("fast", () => { expect(2 + 2).toBe(4); });\n');
      expect(classifyTestLane(targetFile, dir)).toBe("bun-fast");
      const estimated = estimateTestWeight(targetFile, dir);
      expect(estimated).toBeGreaterThan(0);
      expect(estimated).toBeLessThan(WEIGHT_PER_SECOND);
      expect(estimated).toBeLessThan(measuredWeight ?? 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps per-lane planned weight skew below 1.15x across both 3 PR shards and 4 main shards", () => {
    const root = process.cwd();
    const laneByFile = new Map(FILES.map((file) => [file, classifyTestLane(file, root)]));
    const weightByFile = new Map(FILES.map((file) => [file, estimateTestWeight(file, root)]));
    for (const count of [testLaneCount(), 4]) {
      const shards = Array.from({ length: count }, (_, index) => selectShardTests(FILES, { index: index + 1, count }, root));
      const cachedShards = Array.from({ length: count }, (_, index) => shardTestFiles(FILES, { index: index + 1, count }, root));
      expect(cachedShards).toEqual(shards);
      expect(shards.flat().sort()).toEqual([...FILES].sort());
      for (const lane of LANES) {
        const loads = shards.map((shard) =>
          shard.filter((file) => laneByFile.get(file) === lane).reduce((total, file) => total + (weightByFile.get(file) ?? 0), 0),
        );
        const minLoad = Math.min(...loads);
        const maxLoad = Math.max(...loads);
        expect(minLoad, `${lane} min load (${count} shards)`).toBeGreaterThan(0);
        expect(maxLoad / minLoad, `${lane} skew (${count} shards)`).toBeLessThan(1.15);
      }
    }
  });

  it("covers at least 95% of current Vitest files in test-weights.json with zero deleted or Bun-fast entries", () => {
    const root = process.cwd();
    const allSet = new Set(FILES);
    const vitestFiles = vitestTestFiles(root);
    const vitestSet = new Set(vitestFiles);
    const keys = [...SECONDS.keys()];
    const deletedKeys = keys.filter((file) => !allSet.has(file));
    const bunFastKeys = keys.filter((file) => allSet.has(file) && !vitestSet.has(file));
    const coveredVitest = vitestFiles.filter((file) => SECONDS.has(file));
    expect(deletedKeys).toEqual([]);
    expect(bunFastKeys).toEqual([]);
    expect(vitestFiles.length).toBeGreaterThan(0);
    expect(coveredVitest.length / vitestFiles.length).toBeGreaterThanOrEqual(0.95);
  });

  it("drops Bun-fast and deleted files when refreshing weights via vitestTestFiles and mergeTestTimes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "taxharness-refresh-filter-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(dir, rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      };
      const fastFile = "tests/tax/fast.test.ts";
      const sharedFile = "tests/tax/shared.test.ts";
      const isolatedFile = "tests/isolated/iso.test.ts";
      write(fastFile, 'import { expect, it } from "vitest";\nit("a", () => { expect(Math.floor(1.5)).toBe(1); });\n');
      write(sharedFile, 'import { expect, it, vi } from "vitest";\nit("a", () => { expect(typeof vi.fn()).toBe("function"); });\n');
      write(isolatedFile, 'import { expect, it } from "vitest";\nit("a", () => { expect(Math.floor(1.5)).toBe(1); });\n');
      const allowed = vitestTestFiles(dir);
      expect(allowed).toEqual([isolatedFile, sharedFile]);
      const known = { [fastFile]: 2.3, [sharedFile]: 1.2, "tests/tax/deleted.test.ts": 4.5 };
      const log = `[test-time] 0.4s ${sharedFile}\n[test-time] 0.3s ${isolatedFile}\n[test-time] 0.2s ${fastFile}\n`;
      const merged = mergeTestTimes(log, known, allowed);
      expect(merged.seconds).toEqual({ [isolatedFile]: 0.3, [sharedFile]: 0.4 });
      expect(merged.read).toBe(2);
      const rejectedOnly = mergeTestTimes(`[test-time] 0.2s ${fastFile}\n[test-time] 0.9s tests/tax/deleted.test.ts\n`, known, allowed);
      expect(rejectedOnly.read).toBe(0);
      expect(rejectedOnly.seconds).toEqual({ [sharedFile]: 1.2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aborts update-test-weights without reporting an update when only Bun-fast timings are on stdin", () => {
    const vitestSet = new Set(vitestTestFiles(process.cwd()));
    const bunFastFile = FILES.find((file) => !vitestSet.has(file));
    expect(bunFastFile).not.toBeUndefined();
    const weightsPath = path.join(process.cwd(), "scripts/verify/test-weights.json");
    const before = readFileSync(weightsPath, "utf8");
    const result = spawnSync(process.env.BUN ?? "bun", ["scripts/verify/update-test-weights.ts"], {
      cwd: process.cwd(),
      input: `[test-time] 0.4s ${bunFastFile}\n`,
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("no matching Vitest [test-time] lines");
    expect(result.stdout).not.toContain("Updated ");
    expect(readFileSync(weightsPath, "utf8")).toBe(before);
  });

  it("balances all files in one combined Vitest shard plan when Bun-fast execution is disabled", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "taxharness-no-bun-shard-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(dir, rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      };
      const heavyMeasured = [...SECONDS.entries()].find(
        ([file, seconds]) => !file.startsWith("tests/isolated/") && file.endsWith(".test.ts") && seconds >= 5,
      );
      expect(heavyMeasured).not.toBeUndefined();
      const [measuredFastFile] = heavyMeasured ?? ["", 0];
      const heavyShared = "tests/tax/heavy-shared.test.ts";
      const heavyIsolated = "tests/isolated/heavy-iso.test.ts";
      write(measuredFastFile, 'import { expect, it } from "vitest";\nit("a", () => { expect(2 + 2).toBe(4); });\n');
      write(
        heavyShared,
        `import { expect, it, vi } from "vitest";\nit("a", () => { expect(typeof vi.fn()).toBe("function"); });\n${"x".repeat(20_000)}`,
      );
      write(
        heavyIsolated,
        `import { expect, it } from "vitest";\nit("a", () => { expect(Math.floor(1.5)).toBe(1); });\n${"y".repeat(4_000)}`,
      );
      expect(classifyTestLane(measuredFastFile, dir)).toBe("bun-fast");
      const files = [measuredFastFile, heavyShared, heavyIsolated];
      const shard1 = selectShardTests(files, { index: 1, count: 2 }, dir, { allowBunFast: false });
      const shard2 = selectShardTests(files, { index: 2, count: 2 }, dir, { allowBunFast: false });
      expect(shardTestFiles(files, { index: 1, count: 2 }, dir, { allowBunFast: false })).toEqual(shard1);
      expect(shardTestFiles(files, { index: 2, count: 2 }, dir, { allowBunFast: false })).toEqual(shard2);
      const expected1 = balancedTestShard(files, { index: 1, count: 2 }, (file) =>
        file === measuredFastFile ? (measuredTestWeight(file) ?? 0) : estimateTestWeight(file, dir),
      );
      const expected2 = balancedTestShard(files, { index: 2, count: 2 }, (file) =>
        file === measuredFastFile ? (measuredTestWeight(file) ?? 0) : estimateTestWeight(file, dir),
      );
      expect(shard1).toEqual(expected1);
      expect(shard2).toEqual(expected2);
      expect(shard1.includes(measuredFastFile) && shard1.includes(heavyShared)).toBe(false);
      expect(shard2.includes(measuredFastFile) && shard2.includes(heavyShared)).toBe(false);
      const [firstSplit, secondSplit] = [
        selectShardTests([measuredFastFile, heavyIsolated], { index: 1, count: 2 }, dir, { allowBunFast: false }),
        selectShardTests([measuredFastFile, heavyIsolated], { index: 2, count: 2 }, dir, { allowBunFast: false }),
      ];
      expect(firstSplit).toHaveLength(1);
      expect(secondSplit).toHaveLength(1);
      expect([...firstSplit, ...secondSplit].sort()).toEqual([heavyIsolated, measuredFastFile].sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses combined Vitest sharding in runCachedTests when extraArgs disable Bun-fast", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "taxharness-cached-nobun-"));
    const cacheDir = mkdtempSync(path.join(tmpdir(), "taxharness-cached-nobun-cache-"));
    try {
      mkdirSync(path.join(root, "tests", "isolated"), { recursive: true });
      symlinkSync(path.join(process.cwd(), "tests", "setup-fast-check.ts"), path.join(root, "tests", "setup-fast-check.ts"));
      for (const entry of readdirSync(process.cwd())) {
        if (entry !== "tests" && entry !== ".git") symlinkSync(path.join(process.cwd(), entry), path.join(root, entry));
      }
      const fastA = "tests/tax/fast-a.test.ts";
      const fastB = "tests/tax/fast-b.test.ts";
      const sharedC = "tests/tax/shared-c.test.ts";
      const write = (rel: string, content: string) => {
        const full = path.join(root, rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      };
      write(fastA, 'import { expect, it } from "vitest";\nit("a", () => { expect(1 + 1).toBe(2); });\n');
      write(fastB, 'import { expect, it } from "vitest";\nit("b", () => { expect(2 + 2).toBe(4); });\n');
      write(sharedC, 'import { expect, it, vi } from "vitest";\nit("c", () => { expect(typeof vi.fn()).toBe("function"); });\n');
      const all = [fastA, fastB, sharedC];
      const expected = shardTestFiles(all, { index: 1, count: 2 }, root, { allowBunFast: false });
      const env: NodeJS.ProcessEnv = { ...process.env, TAXHARNESS_TEST_NOCACHE: "1", TAXHARNESS_TEST_WORKERS: "1" };
      const result = await runCachedTests({
        cwd: root,
        cacheDir,
        env,
        files: all,
        shard: { index: 1, count: 2 },
        extraArgs: ["--testTimeout=60000"],
        partition: { isolated: [], shared: all },
      });
      expect(result.exitCode).toBe(0);
      expect(result.bunFast).toEqual([]);
      expect(result.vitestFallback.sort()).toEqual(expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("the bun fast lane", () => {
  it("gives a test as long as Vitest does and hands a failure to its caller", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "taxharness-bun-args-"));
    try {
      const bun = path.join(dir, "bun");
      writeFileSync(bun, '#!/bin/sh\necho "$@" >&2\nexit 3\n', { mode: 0o755 });
      const failures: string[] = [];
      const result = await runBunFastLane(["tests/a.test.ts"], {
        env: { ...process.env, BUN: bun },
        onFailure: (text) => failures.push(text),
      });
      expect(result).toEqual({ exitCode: 3, passed: [] });
      const limit = /--timeout=(\d+)/.exec(failures.join(""))?.[1];
      expect(Number(limit)).toBe(30_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("choosing state and TXF checks", () => {
  const options = { formalDir: "formal", bunPath: "bun" };
  const names = defaultStatesTxfChecks(options).map((check) => check.name);

  it("covers every check across the pull request steps", () => {
    const plan = planPrCheck({ base: "origin/main", changed: [], diffFailed: true, root: process.cwd() });
    const picked = plan.steps
      .flatMap((step) => step.commands)
      .filter((command) => command.args[0] === "verify-formal-states-txf")
      .flatMap((command) => selectStatesTxfChecks({ ...options, specs: command.args.slice(1).map((arg) => arg.replace(/^SPECS=/, "")) }));
    expect(picked.map((check) => check.name).sort()).toEqual([...names].sort());
  });

  it("runs all of them unless some are named, and refuses a name it does not know", () => {
    expect(selectStatesTxfChecks(options).map((check) => check.name)).toEqual(names);
    runProperty({
      name: "named checks",
      runs: 40,
      baseSeed: 0x57a7_e5ec,
      generate: (rng) => ({ wanted: names.filter(() => rng.bool(0.5)), joined: rng.bool(0.5) }),
      check: ({ wanted, joined }) => {
        if (wanted.length === 0) return;
        const specs = joined ? [wanted.join(",")] : wanted;
        expect(selectStatesTxfChecks({ ...options, specs }).map((check) => check.name)).toEqual(wanted);
        expect(() => selectStatesTxfChecks({ ...options, specs: [...specs, "state-cliff"] })).toThrow(/unknown formal check: state-cliff/);
      },
    });
    for (const specs of [[""], ["state-tax,"]]) expect(() => selectStatesTxfChecks({ ...options, specs })).toThrow(/unknown formal check/);
  });
});

describe("refreshing the weights from CI logs", () => {
  it("takes the longest time seen for each file, keeps the rest and drops deleted files", () => {
    runProperty({
      name: "merged weights",
      runs: 60,
      baseSeed: 0x3e16_4751,
      generate: (rng) => {
        const files = Array.from({ length: rng.int(1, 12) }, (_, index) => `tests/f${index}.test.ts`);
        const known = Object.fromEntries(files.filter(() => rng.bool(0.5)).map((file) => [file, rng.int(1, 90)]));
        const lines = Array.from({ length: rng.int(0, 20) }, () => ({ file: rng.pick(files), seconds: rng.int(10, 900) / 10 }));
        return { files, known, lines, present: files.filter(() => rng.bool(0.8)) };
      },
      check: ({ known, lines, present }) => {
        const log = lines.map(({ file, seconds }) => `2026-01-01T00:00:00Z [test-time] ${seconds.toFixed(1)}s ${file}`).join("\n");
        const merged = mergeTestTimes(log, known, present);
        const expected: Record<string, number> = {};
        for (const file of present) {
          const seen = lines.filter((line) => line.file === file).map((line) => line.seconds);
          const value = seen.length > 0 ? Math.max(...seen) : known[file];
          if (value !== undefined) expected[file] = value;
        }
        expect(merged.seconds).toEqual(expected);
        const presentSet = new Set(present);
        expect(merged.read).toBe(new Set(lines.filter((line) => presentSet.has(line.file)).map((line) => line.file)).size);
      },
    });
  });
});
