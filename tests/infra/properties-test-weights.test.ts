import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { balancedTestShard, estimateTestWeight } from "../../scripts/verify/pr-check-lanes.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { defaultStatesTxfChecks, selectStatesTxfChecks } from "../../scripts/verify/run-formal-states-txf.js";
import { testTimeLines } from "../../scripts/verify/run-tests-cached.js";
import { runBunFastLane } from "../../scripts/verify/run-tests-fast.js";
import { LONG_TEST_SECONDS, longestFirst, WEIGHT_PER_SECOND } from "../../scripts/verify/test-weights.js";
import measured from "../../scripts/verify/test-weights.json" with { type: "json" };
import { mergeTestTimes } from "../../scripts/verify/update-test-weights.js";
import { allTestFiles } from "../../vitest-projects.js";
import { runProperty } from "../helpers/property-harness.js";

const SECONDS = new Map<string, number>(Object.entries(measured.seconds));
const FILES = allTestFiles();

function testLaneCount(): number {
  const workflow = z
    .object({ jobs: z.object({ "pr-check": z.object({ strategy: z.object({ matrix: z.object({ lane: z.array(z.string()) }) }) }) }) })
    .parse(parse(readFileSync(".github/workflows/ci.yml", "utf8")));
  return workflow.jobs["pr-check"].strategy.matrix.lane.filter((lane) => lane.startsWith("tests:")).length;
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
    const report = { testResults: [at("tests/a.test.ts", 1_500), at("tests/b.test.ts", 400), at("tests/c.test.ts", 12_340)] };
    expect(testTimeLines(report, "/repo")).toEqual(["[test-time] 12.3s tests/c.test.ts", "[test-time] 1.5s tests/a.test.ts"]);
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
        expect(merged.read).toBe(new Set(lines.map((line) => line.file)).size);
      },
    });
  });
});
