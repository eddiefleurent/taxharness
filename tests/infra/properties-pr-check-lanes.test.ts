import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { mutantsForShard } from "../../formal/mutation/shard.js";
import { resolveFormalWorkers } from "../../scripts/verify/pr-check-commands.js";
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
import { parseShardSpec } from "../../scripts/verify/shard-spec.js";
import { runProperty } from "../helpers/property-harness.js";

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
  const workflow = z
    .object({
      jobs: z.object({
        "pr-check": z.object({ strategy: z.object({ "fail-fast": z.literal(false), matrix: z.object({ lane: z.array(z.string()) }) }) }),
      }),
    })
    .parse(parse(readFileSync(".github/workflows/ci.yml", "utf8")));
  return workflow.jobs["pr-check"].strategy.matrix.lane.map((raw) => {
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

describe("CI lanes cover the whole pr-check plan", () => {
  it("lists every shard of every lane exactly once in the pull_request matrix", () => {
    const all = workflowLanes();
    expect([...new Set(all.map((lane) => lane.name))].sort()).toEqual(["checks", "formal", "mutation", "tests"]);
    expect(all.filter((lane) => lane.name === "mutation").length).toBeGreaterThanOrEqual(6);
    for (const name of ["checks", "formal", "mutation", "tests"]) {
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
            expect(step.commands).toEqual(
              original?.commands.map((command) =>
                command.args.includes(FIDELITY) ? { ...command, args: [...command.args, ...shardArgs] } : command,
              ),
            );
            if (step.kind === "tests" && !step.skipped) expect(step.shard).toEqual(lane.shard);
          }
        }
      },
    });
  });

  it("refuses to shard a mutation step that no longer runs the fidelity script", () => {
    const plan = onlyStep("formal-mutation", [{ command: "bun", args: ["renamed.ts"] }]);
    expect(() => filterPlanByLane(plan, parseLane("mutation:1/3"))).toThrow(/lane sharding/);
  });

  it("exits 2 on an unknown, unsharded, or out-of-range lane instead of running a partial check", () => {
    for (const lane of ["bogus", "tests", "tests:0/2", "tests:3/2", "mutation:1", "checks:1/2", "tests:1/2:3", ""]) {
      const run = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--dry-run", "--lane", lane], { encoding: "utf8" });
      expect(run.status, lane).toBe(2);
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
        expect(
          shards
            .flat()
            .map((mutant) => mutant.id)
            .sort((a, b) => a - b),
        ).toEqual(mutants.map((mutant) => mutant.id));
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
        expect(
          shards
            .flat()
            .map((mutant) => mutant.id)
            .sort((a, b) => a - b),
        ).toEqual(mutants.map((mutant) => mutant.id));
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
      const z3End = events.indexOf("end:formal-z3");
      const exportStart = events.indexOf("start:export-gates");
      const exportEnd = events.indexOf("end:export-gates");
      const statesStart = events.indexOf("start:formal-states-txf");
      const statesEnd = events.indexOf("end:formal-states-txf");
      expect(exportStart).toBeGreaterThan(z3End);
      expect(statesStart).toBeGreaterThan(z3End);
      expect(Math.max(exportStart, statesStart)).toBeLessThan(Math.min(exportEnd, statesEnd));
      const expectedSplit = resolveFormalWorkers(availableParallelism(), 2);
      expect(Number(results.find((r) => r.name === "export-gates")?.output)).toBe(expectedSplit);
      expect(Number(results.find((r) => r.name === "formal-states-txf")?.output)).toBe(expectedSplit);
      expect(expectedSplit * 2).toBeLessThanOrEqual(Math.max(2, Math.min(4, availableParallelism())));
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_FORMAL_WORKERS;
      else process.env.TAXHARNESS_FORMAL_WORKERS = previous;
    }
  });

  it("weights isolated, export, and mcp tests heavier than standard tests during shard selection", () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-weights-"));
    workspaces.push(root);
    const body = "x".repeat(4_000);
    const files = ["tests/isolated/heavy.test.ts", "tests/export/pdf.test.ts", "tests/mcp/session.test.ts", "tests/tax/unit.test.ts"];
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), body);
    }
    const [isolated, exportW, mcpW, standardW] = files.map((file) => estimateTestWeight(file, root));
    expect(isolated).toBeGreaterThan(exportW!);
    expect(exportW).toBeGreaterThan(mcpW!);
    expect(mcpW).toBeGreaterThan(standardW!);
    const sharded = [1, 2, 3].flatMap((index) => selectShardTests(files, { index, count: 3 }, root));
    expect(sharded.sort()).toEqual([...files].sort());
  });

  it("weights fast-check property suites and PDF export suites heavier than plain suites of equal size", () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-weights-refined-"));
    workspaces.push(root);
    const pad = (text: string) => text.padEnd(2_000, " ");
    const entries: Record<string, string> = {
      "tests/tax/plain-pure.test.ts": pad('import { expect, it } from "vitest";\nit("a", () => { expect(Math.floor(1.5)).toBe(1); });\n'),
      "tests/tax/prop-pure.test.ts": pad(
        'import * as fc from "fast-check";\nimport { expect, it } from "vitest";\nit("a", () => { fc.assert(fc.property(fc.integer(), () => true)); });\n',
      ),
      "tests/export/plain-export.test.ts": pad(
        'import { expect, it, vi } from "vitest";\nit("a", () => { vi.fn(); expect(Math.floor(1.5)).toBe(1); });\n',
      ),
      "tests/export/pdf-export.test.ts": pad(
        'import { PDFDocument } from "pdf-lib";\nimport { expect, it } from "vitest";\nit("a", () => { expect(typeof PDFDocument).toBe("function"); });\n',
      ),
    };
    for (const [file, text] of Object.entries(entries)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    expect(estimateTestWeight("tests/tax/prop-pure.test.ts", root)).toBeGreaterThan(
      estimateTestWeight("tests/tax/plain-pure.test.ts", root),
    );
    expect(estimateTestWeight("tests/export/pdf-export.test.ts", root)).toBeGreaterThan(
      estimateTestWeight("tests/export/plain-export.test.ts", root),
    );
  });
});
