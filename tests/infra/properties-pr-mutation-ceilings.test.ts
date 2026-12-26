import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { aggregateShardSummaries } from "../../formal/mutation/aggregate-shard-summaries.js";
import { AST_CHECK_KILL_CEILINGS } from "../../formal/mutation/manifest-allowlist.js";
import type { MutationShardSummary } from "../../formal/mutation/report.js";
import { runProperty } from "../helpers/property-harness.js";

const HOT_MODULE = "src/tax/core/self-employment.ts";
const AGGREGATOR = "formal/mutation/aggregate-shard-summaries.ts";

const stepSchema = z.object({
  name: z.string().optional(),
  if: z.string().optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});
const jobSchema = z.object({ if: z.string().optional(), needs: z.array(z.string()).optional(), steps: z.array(stepSchema) });
const workflow = z
  .object({ jobs: z.object({ "pr-check": jobSchema, "formal-mutation": jobSchema, "formal-mutation-summary": jobSchema }) })
  .parse(parse(readFileSync(".github/workflows/ci.yml", "utf8")));

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-pr-ceilings-"));
  directories.push(directory);
  return directory;
}

function prStep(name: string) {
  const step = workflow.jobs["pr-check"].steps.find((candidate) => candidate.name === name);
  if (step === undefined) throw new Error(`missing pr-check step ${name}`);
  return step;
}

function laneEnvironment(index: number, runnerTemp: string): Record<string, string> {
  const githubEnv = join(runnerTemp, `github-env-${index}`);
  writeFileSync(githubEnv, "");
  const run = spawnSync("bash", ["-c", prStep("Prepare mutation shard summary path").run ?? "exit 1"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PR_CHECK_LANE: `mutation:${index}/6`, RUNNER_TEMP: runnerTemp, GITHUB_ENV: githubEnv },
  });
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  return Object.fromEntries(
    readFileSync(githubEnv, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=", 2) as [string, string]),
  );
}

function aggregate(directory: string): { status: number | null; output: string } {
  const run = spawnSync("bun", [AGGREGATOR, "--dir", directory, "--expected-shards", "6"], { encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function shardSummary(index: number, astCheck: number): MutationShardSummary {
  return {
    version: 1,
    shard: { index, count: 6 },
    fullSweep: false,
    staleEquivalents: 0,
    modules: [{ rel: HOT_MODULE, live: astCheck, z3Replay: 0, gapSweep: 0, astCheck, equiv: 0, survived: 0 }],
  };
}

describe("pull_request mutation lanes enforce whole-module kill ceilings", () => {
  it("writes one uploadable summary per lane when no mutation is planned, and they aggregate cleanly", () => {
    const runnerTemp = tempDir();
    const upload = prStep("Upload mutation shard summary");
    for (let index = 1; index <= 6; index += 1) {
      const environment = laneEnvironment(index, runnerTemp);
      const run = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--lane", `mutation:${index}/6`], {
        encoding: "utf8",
        env: { ...process.env, ...environment },
      });
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
      const expand = (value: unknown) => String(value).replace(/\$\{\{ env\.(\w+) \}\}/g, (_, key: string) => environment[key] ?? "");
      expect(expand(upload.with?.name)).toBe(`mutation-summary-${index}`);
      expect(existsSync(expand(upload.with?.path))).toBe(true);
    }
    rmSync(join(runnerTemp, "github-env-1"));
    const result = aggregate(runnerTemp);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("aggregated 6 shard summary file(s)");
  }, 60_000);

  it("hands the lane's summary path to the fidelity script without a --summary-out flag", () => {
    const summaryOut = join(tempDir(), "mutation-summary-3.json");
    const run = spawnSync("bun", ["formal/mutation/check-mutation-fidelity.ts", "--changed-from", "HEAD", "--shard", "3/6"], {
      encoding: "utf8",
      env: { ...process.env, TAXHARNESS_MUTATION_SUMMARY_OUT: summaryOut },
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(JSON.parse(readFileSync(summaryOut, "utf8"))).toMatchObject({ shard: { index: 3, count: 6 }, modules: [] });
  }, 60_000);

  it("rejects a split module whose shards each pass alone but exceed the ceiling together, and any missing shard", () => {
    runProperty({
      name: "aggregate kill ceiling across PR mutation shards",
      runs: 60,
      baseSeed: 0x2890_ce11,
      generate: (rng) => ({ ceiling: rng.int(7, 120), excess: rng.int(-3, 3), parts: rng.int(2, 6), dropped: rng.int(1, 6) }),
      check: ({ ceiling, excess, parts, dropped }) => {
        const total = ceiling + excess;
        const summaries = Array.from({ length: 6 }, (_, position) => {
          const index = position + 1;
          const astCheck = index > parts ? 0 : Math.floor(total / parts) + (index <= total % parts ? 1 : 0);
          expect(astCheck).toBeLessThanOrEqual(ceiling);
          return shardSummary(index, astCheck);
        });
        const options = { ceilings: { [HOT_MODULE]: ceiling }, expectedShards: 6 };
        const complete = aggregateShardSummaries(summaries, options);
        expect(complete.ok).toBe(excess <= 0);
        expect(complete.totalAstCheck).toBe(total);
        expect(complete.ceilingViolations).toEqual(
          excess > 0 ? [`${HOT_MODULE}: ast-check kills ${total} exceeded shrink-only ceiling ${ceiling}`] : [],
        );
        const partial = aggregateShardSummaries(
          summaries.filter((_, position) => position !== dropped - 1),
          options,
        );
        expect(partial.ok).toBe(false);
        expect(partial.shardErrors).toContain(`missing shard summary ${dropped}/6`);
      },
    });
  });

  it("fails the aggregation command on a single kill over the committed ceiling and on a missing shard", () => {
    const ceiling = AST_CHECK_KILL_CEILINGS[HOT_MODULE] ?? -1;
    expect(ceiling).toBeGreaterThanOrEqual(0);
    const directory = tempDir();
    const write = (index: number, astCheck: number) =>
      writeFileSync(join(directory, `mutation-summary-${index}.json`), JSON.stringify(shardSummary(index, astCheck)));
    for (let index = 1; index <= 6; index += 1) write(index, index === 1 ? ceiling : 0);
    const within = aggregate(directory);
    expect(within.status, within.output).toBe(0);
    write(4, 1);
    const over = aggregate(directory);
    expect(over.status, over.output).toBe(2);
    expect(over.output).toContain(`ast-check kills ${ceiling + 1} exceeded shrink-only ceiling ${ceiling}`);
    write(4, 0);
    rmSync(join(directory, "mutation-summary-5.json"));
    expect(readdirSync(directory)).toHaveLength(5);
    const partial = aggregate(directory);
    expect(partial.status, partial.output).toBe(2);
    expect(partial.output).toContain("missing shard summary 5/6");
  }, 60_000);

  it("runs the same aggregation job after either mutation path and downloads what both upload", () => {
    const summary = workflow.jobs["formal-mutation-summary"];
    expect(summary.needs).toEqual(["pr-check", "formal-mutation"]);
    expect(summary.if).toBe(
      "$" + "{{ !cancelled() && (needs.pr-check.result == 'success' || needs.formal-mutation.result == 'success') }}",
    );
    const download = summary.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with?.pattern).toBe("mutation-summary-*");
    expect(prStep("Upload mutation shard summary").if).toContain("startsWith(matrix.lane, 'mutation:')");
    for (const job of [workflow.jobs["pr-check"], workflow.jobs["formal-mutation"]]) {
      const upload = job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
      expect(String(upload?.with?.name)).toMatch(/^mutation-summary-/);
      expect(upload?.with?.overwrite).toBe(true);
    }
  });
});
