import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { aggregateShardSummaries, parseShardSummary } from "../../formal/mutation/aggregate-shard-summaries.js";
import { EQUIVALENT_MUTANT_ENTRIES } from "../../formal/mutation/equivalent-mutants.js";
import { AST_CHECK_KILL_CEILINGS, MUTATION_COVERAGE_FLOORS } from "../../formal/mutation/manifest-allowlist.js";
import { MUTATION_TARGETS } from "../../formal/mutation/mutants.js";
import { buildShardSummary, evaluateReport, type MutationShardSummary, type Outcome } from "../../formal/mutation/report.js";
import { DEFAULT_HOT_MODULE_SPLIT_RATIO, mutantsForShard } from "../../formal/mutation/shard.js";
import { resolveFormalWorkers, viteBuildEnv } from "../../scripts/verify/pr-check-commands.js";
import {
  balancedTestShard,
  estimateTestWeight,
  filterPlanByLane,
  type PrCheckLane,
  parseLane,
  selectShardTests,
} from "../../scripts/verify/pr-check-lanes.js";
import { type PrCheckPlan, type PrCheckStepPlan, planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { executePlan } from "../../scripts/verify/pr-check-run.js";
import { allLanesPlan } from "../../scripts/verify/pr-plan.js";
import { parseShardSpec } from "../../scripts/verify/shard-spec.js";
import { runProperty } from "../helpers/property-harness.js";

const COVERAGE_MANIFEST = "formal/mutation/coverage-manifest.ts";
const FIDELITY = "formal/mutation/check-mutation-fidelity.ts";
const CHANGE_POOL = [
  "src/tax/engine.ts",
  "src/export/reader.ts",
  "src/mcp/server.ts",
  "src/pipeline/return-merge.ts",
  "src/ui/App.tsx",
  "formal/z3/check-tax.py",
  "formal/conservation/check-conservation.ts",
  "formal/states/check-state-tax.ts",
  "package.json",
  "pyproject.toml",
  "README.md",
] as const;

const workspaces: string[] = [];
afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function workflowLanes(): PrCheckLane[] {
  const j = z.object({ "fail-fast": z.literal(false), matrix: z.object({ lane: z.unknown() }) });
  const w = z.object({
    jobs: z.object({ "pr-check": z.object({ strategy: j }), "pr-mutation": z.object({ needs: z.array(z.string()), strategy: j }) }),
  });
  const { jobs } = w.parse(parse(readFileSync(".github/workflows/ci.yml", "utf8")));
  expect(jobs["pr-mutation"].needs).toEqual(["pr-mutation-oracles"]);
  expect(jobs["pr-check"].strategy.matrix.lane).toBe(
    `\${{ fromJSON(needs.pr-plan.outputs.lanes || '${JSON.stringify(allLanesPlan().lanes)}') }}`,
  );
  const mutationLanes = z.array(z.string()).parse(jobs["pr-mutation"].strategy.matrix.lane);
  return [...allLanesPlan().lanes, ...mutationLanes].map((raw) => {
    const lane = parseLane(raw);
    if (lane === null) throw new Error(`unparseable CI lane ${raw}`);
    return lane;
  });
}

function planFor(changed: readonly string[], diffFailed = false): PrCheckPlan {
  return planPrCheck({ base: "origin/main", changed, diffFailed, root: process.cwd(), allTests: ["tests/a.test.ts"] });
}

function onlyStep(kind: PrCheckStepPlan["kind"], commands: PrCheckStepPlan["commands"]): PrCheckPlan {
  return {
    base: "HEAD",
    changed: [],
    diffFailed: false,
    steps: [{ name: kind, kind, commands, after: [], skipped: false, skipReason: null }],
  };
}

function sortedIds(items: readonly { id: number }[]): number[] {
  return items.map((mutant) => mutant.id).sort((a, b) => a - b);
}

describe("CI lanes cover the whole pr-check plan", () => {
  it("lists every shard of every lane exactly once in the full pull_request matrix", () => {
    const all = workflowLanes();
    expect([...new Set(all.map((lane) => lane.name))].sort()).toEqual(["checks", "cliffs", "formal", "mutation", "tests"]);
    expect(all.filter((lane) => lane.name === "mutation").length).toBe(2);
    expect(all.filter((lane) => lane.name === "tests").length).toBe(3);
    for (const name of ["checks", "cliffs", "formal", "mutation", "tests"]) {
      const lanes = all.filter((lane) => lane.name === name);
      const count = lanes.length;
      expect(lanes.map((lane) => `${lane.shard.index}/${lane.shard.count}`).sort(), `${name} shards`).toEqual(
        Array.from({ length: count }, (_, index) => `${index + 1}/${count}`).sort(),
      );
    }
  });

  it("runs each planned step in exactly one lane and keeps every command, whatever changed", () => {
    const lanes = workflowLanes();
    runProperty({
      name: "lanes partition the plan",
      runs: 40,
      baseSeed: 0x1a9e_5eed,
      generate: (rng) => ({ changed: CHANGE_POOL.filter(() => rng.bool(0.3)), diffFailed: rng.bool(0.2) }),
      check: ({ changed, diffFailed }) => {
        const plan = planFor(changed, diffFailed);
        const laned = lanes.map((lane) => ({ lane, steps: filterPlanByLane(plan, lane).steps }));
        const firstShards = laned.filter(({ lane }) => lane.shard.index === 1).flatMap(({ steps }) => steps);
        expect(firstShards.map((step) => step.name).sort()).toEqual(plan.steps.map((step) => step.name).sort());
        for (const { lane, steps } of laned) {
          const names = new Set(steps.map((step) => step.name));
          for (const step of steps) {
            const original = plan.steps.find((candidate) => candidate.name === step.name);
            for (const dependency of step.after) expect(names.has(dependency), `${step.name} needs ${dependency}`).toBe(true);
            expect(step.skipped).toBe(original?.skipped);
            const shardArgs = ["--shard", `${lane.shard.index}/${lane.shard.count}`];
            const expected = original?.commands.map((command) =>
              command.args.includes(FIDELITY) ? { ...command, args: [...command.args, ...shardArgs] } : command,
            );
            const kept =
              step.kind === "formal-mutation" && !step.skipped && lane.shard.index !== 1
                ? expected?.filter((command) => !command.args.includes(COVERAGE_MANIFEST))
                : expected;
            expect([expected, kept]).toContainEqual(step.commands);
            if (step.kind === "tests" && !step.skipped) expect(step.shard).toEqual(lane.shard);
          }
        }
        const mutationShards = laned
          .filter(({ lane }) => lane.name === "mutation")
          .flatMap(({ lane, steps }) => steps.filter((step) => !step.skipped).map((step) => ({ index: lane.shard.index, step })));
        if (mutationShards.length > 0) {
          const indexes = lanes
            .filter((lane) => lane.name === "mutation")
            .map((lane) => lane.shard.index)
            .sort((a, b) => a - b);
          const covered = mutationShards
            .filter(({ step }) => step.commands.some((command) => command.args.includes(COVERAGE_MANIFEST)))
            .map(({ index }) => index);
          expect([[1], indexes]).toContainEqual(covered);
        }
      },
    });
  });

  it("refuses to shard a mutation step that no longer runs the fidelity script", () => {
    const plan = onlyStep("formal-mutation", [{ command: "bun", args: ["renamed.ts"] }]);
    expect(() => filterPlanByLane(plan, parseLane("mutation:1/3"))).toThrow(/lane sharding/);
  });

  it("exits 2 on an unknown, unsharded, or out-of-range lane instead of running a partial check", async () => {
    const invalidLanes = ["bogus", "tests", "tests:0/2", "tests:3/2", "mutation:1", "checks:1/2", "cliffs:1/2", "tests:1/2:3", ""];
    const results = await Promise.all(
      invalidLanes.map(
        (lane) =>
          new Promise<{ lane: string; status: number | null }>((resolve) => {
            execFile("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--dry-run", "--lane", lane], { encoding: "utf8" }, (err) => {
              const code = err && "code" in err && typeof err.code === "number" ? err.code : err ? 1 : 0;
              resolve({ lane, status: code });
            });
          }),
      ),
    );
    for (const { lane, status } of results) {
      expect(status, lane).toBe(2);
    }
  });
});

describe("shards partition their work", () => {
  it("gives every test file to exactly one shard regardless of input order", () => {
    runProperty({
      name: "test shards are disjoint, complete, and order independent",
      runs: 60,
      baseSeed: 0x5a4d_ed01,
      generate: (rng) => ({
        files: Array.from({ length: rng.int(0, 80) }, (_, index) => ({ name: `tests/f${index}.test.ts`, size: rng.int(0, 5_000) })),
        count: rng.int(1, 6),
      }),
      check: ({ files, count }) => {
        const sizes = new Map(files.map((file) => [file.name, file.size]));
        const names = files.map((file) => file.name);
        const sizeOf = (file: string) => sizes.get(file) ?? 0;
        const shards = Array.from({ length: count }, (_, index) => balancedTestShard(names, { index: index + 1, count }, sizeOf));
        expect(shards.flat().sort()).toEqual([...names].sort());
        const reversed = Array.from({ length: count }, (_, index) =>
          balancedTestShard([...names].reverse(), { index: index + 1, count }, sizeOf),
        );
        expect(reversed).toEqual(shards);
        const loads = shards.map((shard) => shard.reduce((total, file) => total + sizeOf(file), 0));
        expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(Math.max(0, ...sizes.values()));
      },
    });
  });

  it("gives every mutant to exactly one shard even when runners list mutants in different orders", () => {
    runProperty({
      name: "mutation shards are disjoint, complete, and balanced",
      runs: 60,
      baseSeed: 0x3a5d_4a11,
      generate: (rng) => ({
        mutants: Array.from({ length: rng.int(0, 200) }, (_, id) => ({ id, slow: rng.bool(0.1) })),
        count: rng.int(1, 6),
      }),
      check: ({ mutants, count }) => {
        const shards = Array.from({ length: count }, (_, index) => {
          const cut = Math.floor((mutants.length * index) / count);
          const runnerOrder = [...mutants.slice(cut), ...mutants.slice(0, cut)];
          const spec = parseShardSpec(`${index + 1}/${count}`);
          return mutantsForShard(
            runnerOrder,
            spec,
            (mutant) => `m${mutant.id}`,
            (mutant) => mutant.slow,
          );
        });
        expect(sortedIds(shards.flat())).toEqual(mutants.map((mutant) => mutant.id));
        const slow = shards.map((shard) => shard.filter((mutant) => mutant.slow).length);
        expect(Math.max(...slow) - Math.min(...slow)).toBeLessThanOrEqual(1);
      },
    });
    runProperty({
      name: "module-grouped mutation shards keep every module intact, disjoint, complete, and order-independent",
      runs: 60,
      baseSeed: 0x51c7_9a22,
      generate: (rng) => {
        const moduleCount = rng.int(1, 16);
        const mutants: { id: number; rel: string; slow: boolean }[] = [];
        let id = 0;
        for (let m = 0; m < moduleCount; m += 1) {
          const size = rng.int(1, 20);
          for (let k = 0; k < size; k += 1) {
            mutants.push({ id: id++, rel: `src/tax/mod-${m}.ts`, slow: rng.bool(0.15) });
          }
        }
        return { mutants, count: rng.int(1, 6) };
      },
      check: ({ mutants, count }) => {
        const shards = Array.from({ length: count }, (_, index) => {
          const cut = Math.floor((mutants.length * index) / count);
          const runnerOrder = [...mutants.slice(cut), ...mutants.slice(0, cut)];
          const spec = parseShardSpec(`${index + 1}/${count}`);
          return mutantsForShard(
            runnerOrder,
            spec,
            (mutant) => `${mutant.rel}|m${mutant.id}`,
            (mutant) => mutant.slow,
            (mutant) => mutant.rel,
          );
        });
        expect(sortedIds(shards.flat())).toEqual(mutants.map((mutant) => mutant.id));
        const seenModules = new Set<string>();
        for (const shard of shards) {
          const shardModules = new Set(shard.map((mutant) => mutant.rel));
          for (const rel of shardModules) {
            expect(seenModules.has(rel)).toBe(false);
            seenModules.add(rel);
          }
        }
      },
    });
    for (const bad of ["", "1", "0/3", "4/3", "1/0", "a/b", "1/3/5"]) expect(() => parseShardSpec(bad)).toThrow(/Invalid --shard/);
  });

  it("partitions mutants disjointly, completely, and order-independently across 1..6 shards with hot-module splitting and slow-first order", () => {
    runProperty({
      name: "cost-weighted LPT with hot-module splitting is a complete order-independent partition",
      runs: 60,
      baseSeed: 0x7071_5a4d,
      generate: (rng) => {
        const moduleCount = rng.int(2, 14);
        const mutants: { id: number; rel: string; slow: boolean }[] = [];
        let id = 0;
        for (let m = 0; m < moduleCount; m += 1) {
          const rel = `src/tax/mod-${m}.ts`;
          const hot = m === 0;
          const size = hot ? rng.int(30, 80) : rng.int(1, 18);
          for (let k = 0; k < size; k += 1) {
            mutants.push({ id: id++, rel, slow: rng.bool(hot ? 0.2 : 0.1) });
          }
        }
        return { mutants, count: rng.int(1, 6) };
      },
      check: ({ mutants, count }) => {
        const options = { moduleCost: (_rel: string, liveCount: number) => liveCount, splitBudgetRatio: DEFAULT_HOT_MODULE_SPLIT_RATIO };
        const shards = Array.from({ length: count }, (_, index) => {
          const cut = Math.floor((mutants.length * index) / count);
          const rotated = [...mutants.slice(cut), ...mutants.slice(0, cut)];
          return mutantsForShard(
            rotated,
            parseShardSpec(`${index + 1}/${count}`),
            (mutant) => `${mutant.rel}|m${mutant.id}`,
            (mutant) => mutant.slow,
            (mutant) => mutant.rel,
            undefined,
            options,
          );
        });
        expect(sortedIds(shards.flat())).toEqual(mutants.map((mutant) => mutant.id));
        const reversed = Array.from({ length: count }, (_, index) =>
          mutantsForShard(
            [...mutants].reverse(),
            parseShardSpec(`${index + 1}/${count}`),
            (mutant) => `${mutant.rel}|m${mutant.id}`,
            (mutant) => mutant.slow,
            (mutant) => mutant.rel,
            undefined,
            options,
          ),
        );
        expect(reversed).toEqual(shards);
        for (const shard of shards) {
          const firstNormal = shard.findIndex((mutant) => !mutant.slow);
          if (firstNormal >= 0) {
            expect(shard.slice(firstNormal).every((mutant) => !mutant.slow)).toBe(true);
          }
        }
      },
    });
  });

  it("detects every per-module ast-check ceiling regression across split shards and enforces global ratchets on full sweeps", () => {
    runProperty({
      name: "cross-shard aggregation catches split-module ceiling breaches",
      runs: 50,
      baseSeed: 0xce11_1a66,
      generate: (rng) => {
        const shardCount = rng.int(2, 6);
        const ceiling = rng.int(2, 12);
        const totalAst = ceiling + rng.int(1, shardCount);
        const rel = "src/tax/core/money.ts";
        const perShard = Array.from({ length: shardCount }, () => 0);
        for (let k = 0; k < totalAst; k += 1) {
          const idx = k % shardCount;
          perShard[idx] = (perShard[idx] ?? 0) + 1;
        }
        return { shardCount, ceiling, totalAst, rel, perShard };
      },
      check: ({ shardCount, ceiling, totalAst, rel, perShard }) => {
        const summaries: MutationShardSummary[] = perShard.map((astCount, idx) => {
          const outcomes: Outcome[] = Array.from({ length: astCount }, (_, k) => ({
            mutant: {
              id: `m-${idx}-${k}`,
              rel,
              fn: "sumSafeCents",
              line: 10 + k,
              operator: "binary",
              before: "+",
              after: "-",
              lineText: "return a + b;",
              occurrence: 1,
              at: 0,
              text: "",
            },
            killer: "ast-check",
            detail: "probe",
            anchor: null,
          }));
          const evaluation = evaluateReport(outcomes, [], [{ rel, excludeFunctions: {}, slice: [] }], { [rel]: ceiling });
          return parseShardSummary(
            buildShardSummary(evaluation, { shard: { index: idx + 1, count: shardCount }, fullSweep: false, staleEquivalents: 0 }),
            `shard-${idx + 1}`,
          );
        });
        const aggregated = aggregateShardSummaries(summaries, { ceilings: { [rel]: ceiling }, expectedShards: shardCount });
        expect(aggregated.ok).toBe(false);
        expect(aggregated.totalAstCheck).toBe(totalAst);
        expect(aggregated.ceilingViolations).toEqual([`${rel}: ast-check kills ${totalAst} exceeded shrink-only ceiling ${ceiling}`]);
      },
    });

    const passingFull: MutationShardSummary[] = [1, 2].map((index) => ({
      version: 1,
      shard: { index, count: 2 },
      fullSweep: true,
      staleEquivalents: 0,
      modules: [
        {
          rel: "src/tax/form-8801.ts",
          live: Math.ceil(MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills / 2),
          z3Replay: Math.ceil(MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills / 2),
          gapSweep: 0,
          astCheck: 0,
          equiv: 0,
          survived: 0,
        },
      ],
    }));
    const fullOk = aggregateShardSummaries(passingFull, { expectedShards: 2, requireFullSweep: true });
    expect(fullOk.ok).toBe(true);

    const regressedFull: MutationShardSummary[] = passingFull.map((summary) => ({
      ...summary,
      modules: summary.modules.map((mod) => ({ ...mod, z3Replay: 10 })),
    }));
    const fullBad = aggregateShardSummaries(regressedFull, { expectedShards: 2, requireFullSweep: true });
    expect(fullBad.ok).toBe(false);
    expect(fullBad.globalFloorErrors.some((err) => err.includes("z3CertifiedKills"))).toBe(true);
  });

  it("balances 6-shard mutant counts across all MUTATION_TARGETS and spreads hot modules across shards", () => {
    const equivByRel = new Map<string, number>();
    for (const key of Object.keys(EQUIVALENT_MUTANT_ENTRIES)) {
      const rel = key.split("|")[0] ?? "";
      equivByRel.set(rel, (equivByRel.get(rel) ?? 0) + 1);
    }
    const heavyProbeLoad: Readonly<Record<string, number>> = {
      "src/tax/schedule-d.ts": 418,
      "src/tax/core/params.ts": 415,
      "src/tax/foreign-tax-credit.ts": 412,
      "src/tax/core/self-employment.ts": 402,
    };
    for (const minShardsWithHot of [0, 4]) {
      const probeLoad: Readonly<Record<string, number>> = minShardsWithHot > 0 ? heavyProbeLoad : {};
      const syntheticMutants: { id: string; rel: string; slow: boolean }[] = [];
      const costByRel = new Map<string, number>();
      for (const target of MUTATION_TARGETS) {
        const equivCount = equivByRel.get(target.rel) ?? 0;
        const astCheckCeiling = Math.max(AST_CHECK_KILL_CEILINGS[target.rel] ?? 0, probeLoad[target.rel] ?? 0);
        const liveCount = Math.max(40, equivCount + astCheckCeiling + 30);
        costByRel.set(target.rel, liveCount);
        for (let i = 0; i < liveCount; i += 1) {
          syntheticMutants.push({ id: `${target.rel}#${i}`, rel: target.rel, slow: i < equivCount });
        }
      }
      const totalCountByRel = new Map<string, number>();
      for (const mutant of syntheticMutants) {
        totalCountByRel.set(mutant.rel, (totalCountByRel.get(mutant.rel) ?? 0) + 1);
      }
      const options = { moduleCost: (rel: string) => costByRel.get(rel) ?? 0, splitBudgetRatio: DEFAULT_HOT_MODULE_SPLIT_RATIO };
      const shards = Array.from({ length: 6 }, (_, index) =>
        mutantsForShard(
          syntheticMutants,
          parseShardSpec(`${index + 1}/6`),
          (m) => m.id,
          (m) => m.slow,
          (m) => m.rel,
          undefined,
          options,
        ),
      );
      expect(shards.flat().length).toBe(syntheticMutants.length);
      const shardCosts = shards.map((shard) => {
        const counts = new Map<string, number>();
        for (const m of shard) counts.set(m.rel, (counts.get(m.rel) ?? 0) + 1);
        let cost = 0;
        for (const [rel, count] of counts) {
          cost += (costByRel.get(rel) ?? 0) * (count / (totalCountByRel.get(rel) ?? 1));
        }
        return cost;
      });
      const ratio = Math.max(...shardCosts) / Math.min(...shardCosts);
      expect(ratio).toBeLessThan(1.35);

      const splitThreshold = ([...costByRel.values()].reduce((sum, cost) => sum + cost, 0) / 6) * DEFAULT_HOT_MODULE_SPLIT_RATIO;
      const hotModules = [...costByRel].filter(([, cost]) => cost > splitThreshold).map(([rel]) => rel);
      const unsplit = hotModules.filter((rel) => shards.filter((shard) => shard.some((m) => m.rel === rel)).length < 2);
      expect(unsplit).toEqual([]);
      const shardsWithHot = shards.filter((shard) => shard.some((m) => hotModules.includes(m.rel))).length;
      expect(shardsWithHot).toBeGreaterThanOrEqual(minShardsWithHot);
    }
  });

  it("runs every affected test across the test lanes, for scoped and full-suite selections", async () => {
    const files = Array.from({ length: 9 }, (_, index) => `tests/case-${index}.test.ts`);
    for (const fullSuite of [false, true]) {
      const root = mkdtempSync(join(tmpdir(), "taxharness-lanes-"));
      workspaces.push(root);
      const write = (file: string, text: string) => {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), text);
      };
      for (const [index, file] of files.entries()) write(file, "x".repeat(index * 7));
      write("scripts/verify/run-tests-fast.ts", "console.log(JSON.stringify(process.argv.slice(2)));\n");
      const affected = JSON.stringify({ fullSuite, affected: fullSuite ? [] : files });
      write("scripts/verify/affected-tests.ts", `console.log(${JSON.stringify(affected)});\n`);
      const ran: string[] = [];
      for (const lane of workflowLanes().filter((candidate) => candidate.name === "tests")) {
        const results = await executePlan(filterPlanByLane(planFor(["src/tax/engine.ts"]), lane), root);
        const tests = results.find((result) => result.name === "tests");
        expect(tests?.status).toBe("passed");
        ran.push(...z.array(z.string()).parse(JSON.parse(tests?.output ?? "")));
      }
      expect(ran.sort()).toEqual(files);
    }
  });
});

describe("pr-check uses the runner's cores", () => {
  it("gives sharded formal gates several workers and honours an explicit setting", async () => {
    const print = [{ command: process.execPath, args: ["-e", "process.stdout.write(String(process.env.TAXHARNESS_FORMAL_WORKERS))"] }];
    const previous = process.env.TAXHARNESS_FORMAL_WORKERS;
    try {
      for (const kind of ["export-gates", "formal-states-txf"] as const) {
        delete process.env.TAXHARNESS_FORMAL_WORKERS;
        const automatic = Number((await executePlan(onlyStep(kind, print), process.cwd()))[0]?.output);
        expect(automatic).toBeGreaterThanOrEqual(1);
        expect(automatic).toBeLessThanOrEqual(4);
        process.env.TAXHARNESS_FORMAL_WORKERS = "7";
        expect((await executePlan(onlyStep(kind, print), process.cwd()))[0]?.output).toBe("7");
      }
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_FORMAL_WORKERS;
      else process.env.TAXHARNESS_FORMAL_WORKERS = previous;
    }
  });

  it("overlaps export-gates and formal-states-txf with split worker budgets without overlapping other heavy gates", async () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-formal-parallel-"));
    workspaces.push(root);
    const logFile = join(root, "events.log");
    const stepScript = [
      'const fs = require("node:fs");',
      "const [logPath, stepName, delay] = process.argv.slice(1);",
      'fs.appendFileSync(logPath, "start:" + stepName + "\\n");',
      'setTimeout(() => { fs.appendFileSync(logPath, "end:" + stepName + "\\n"); process.stdout.write(String(process.env.TAXHARNESS_FORMAL_WORKERS ?? "")); }, Number(delay));',
    ].join(" ");
    const makeStep = (kind: PrCheckStepPlan["kind"], delayMs: number): PrCheckStepPlan => ({
      name: kind,
      kind,
      commands: [{ command: process.execPath, args: ["-e", stepScript, "--", logFile, kind, String(delayMs)] }],
      after: [],
      skipped: false,
      skipReason: null,
    });
    const plan: PrCheckPlan = {
      base: "HEAD",
      changed: [],
      diffFailed: false,
      steps: [makeStep("formal-z3", 40), makeStep("export-gates", 120), makeStep("formal-states-txf", 120)],
    };
    const previous = process.env.TAXHARNESS_FORMAL_WORKERS;
    try {
      delete process.env.TAXHARNESS_FORMAL_WORKERS;
      const results = await executePlan(plan, root);
      for (const result of results) expect(result.status, result.name).toBe("passed");
      const events = readFileSync(logFile, "utf8").trim().split("\n");
      const at = (event: string) => events.indexOf(event);
      expect(at("start:export-gates")).toBeGreaterThan(at("end:formal-z3"));
      expect(at("start:formal-states-txf")).toBeGreaterThan(at("end:formal-z3"));
      expect(Math.max(at("start:export-gates"), at("start:formal-states-txf"))).toBeLessThan(
        Math.min(at("end:export-gates"), at("end:formal-states-txf")),
      );
      const expectedSplit = resolveFormalWorkers(availableParallelism(), 2);
      expect(Number(results.find((r) => r.name === "export-gates")?.output)).toBe(expectedSplit);
      expect(Number(results.find((r) => r.name === "formal-states-txf")?.output)).toBe(expectedSplit);
      expect(expectedSplit * 2).toBeLessThanOrEqual(Math.max(2, Math.min(4, availableParallelism())));
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_FORMAL_WORKERS;
      else process.env.TAXHARNESS_FORMAL_WORKERS = previous;
    }
  });

  const seedSuites = (entries: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-weights-"));
    workspaces.push(root);
    for (const [file, text] of Object.entries(entries)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  };
  it("weights isolated, export, and mcp tests heavier than standard tests during shard selection", () => {
    const files = ["tests/isolated/heavy.test.ts", "tests/export/pdf.test.ts", "tests/mcp/session.test.ts", "tests/tax/unit.test.ts"];
    const root = seedSuites(Object.fromEntries(files.map((file) => [file, "x".repeat(4_000)])));
    const [isolated, exportW, mcpW, standardW] = files.map((file) => estimateTestWeight(file, root));
    expect(isolated).toBeGreaterThan(exportW!);
    expect(exportW).toBeGreaterThan(mcpW!);
    expect(mcpW).toBeGreaterThan(standardW!);
    expect([1, 2, 3].flatMap((index) => selectShardTests(files, { index, count: 3 }, root)).sort()).toEqual([...files].sort());
  });

  it("weights fast-check property suites and PDF export suites heavier than plain suites of equal size", () => {
    const suite = (imports: string, body: string) =>
      `${imports}\nimport { expect, it, vi } from "vitest";\nit("a", () => { ${body} });\n`.padEnd(2_000, " ");
    const plain = "vi.fn(); expect(Math.floor(1.5)).toBe(1);";
    const root = seedSuites({
      "tests/tax/plain-pure.test.ts": suite("", plain),
      "tests/tax/prop-pure.test.ts": suite('import * as fc from "fast-check";', "fc.assert(fc.property(fc.integer(), () => true));"),
      "tests/export/plain-export.test.ts": suite("", plain),
      "tests/export/pdf-export.test.ts": suite('import { PDFDocument } from "pdf-lib";', 'expect(typeof PDFDocument).toBe("function");'),
    });
    const weight = (file: string) => estimateTestWeight(file, root);
    expect(weight("tests/tax/prop-pure.test.ts")).toBeGreaterThan(weight("tests/tax/plain-pure.test.ts"));
    expect(weight("tests/export/pdf-export.test.ts")).toBeGreaterThan(weight("tests/export/plain-export.test.ts"));
  });

  it("strips Vitest runner variables from viteBuildEnv without mutating the source environment", () => {
    const kept = { PATH: "/usr/bin", NODE_ENV: "production" as const, TAXHARNESS_FAIL_ON_STDERR: "1" };
    const runnerVars = { VITEST: "true", VITEST_POOL_ID: "1", VITEST_WORKER_ID: "2" };
    const source: NodeJS.ProcessEnv = { ...kept, ...runnerVars };
    const cleaned = viteBuildEnv(source);
    expect(cleaned).toEqual(kept);
    for (const name of Object.keys(runnerVars)) expect(name in cleaned, name).toBe(false);
    expect(source.VITEST).toBe("true");
    expect(viteBuildEnv({ PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });
});
