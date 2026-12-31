import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { aggregateShardSummaries } from "../../formal/mutation/aggregate-shard-summaries.js";
import { validateOracleCaptureDir } from "../../formal/mutation/certify-oracles.ts";
import { AST_CHECK_KILL_CEILINGS } from "../../formal/mutation/manifest-allowlist.js";
import { CERTIFIED_SIDECAR_RUNNERS, resolveOracleCapturePaths } from "../../formal/mutation/oracles.ts";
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
  .object({ jobs: z.object({ "pr-mutation": jobSchema, "formal-mutation": jobSchema, "formal-mutation-summary": jobSchema }) })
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
  const step = workflow.jobs["pr-mutation"].steps.find((candidate) => candidate.name === name);
  if (step === undefined) throw new Error(`missing pr-mutation step ${name}`);
  return step;
}

function laneEnvironment(index: number, runnerTemp: string, total = 2): Record<string, string> {
  const githubEnv = join(runnerTemp, `github-env-${index}`);
  writeFileSync(githubEnv, "");
  const run = spawnSync("bash", ["-c", prStep("Prepare mutation shard summary path").run ?? "exit 1"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PR_CHECK_LANE: `mutation:${index}/${total}`, RUNNER_TEMP: runnerTemp, GITHUB_ENV: githubEnv },
  });
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  return Object.fromEntries(
    readFileSync(githubEnv, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=", 2) as [string, string]),
  );
}

function aggregate(directory: string, expectedShards = 2): { status: number | null; output: string } {
  const run = spawnSync("bun", [AGGREGATOR, "--dir", directory, "--expected-shards", String(expectedShards)], { encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function shardSummary(index: number, astCheck: number, count = 2): MutationShardSummary {
  return {
    version: 1,
    shard: { index, count },
    fullSweep: false,
    staleEquivalents: 0,
    modules: [{ rel: HOT_MODULE, live: astCheck, z3Replay: 0, gapSweep: 0, astCheck, equiv: 0, survived: 0 }],
  };
}

describe("pull_request mutation lanes enforce whole-module kill ceilings", () => {
  it("writes one uploadable summary per lane when no mutation is planned, and they aggregate cleanly", () => {
    const runnerTemp = tempDir();
    const upload = prStep("Upload mutation shard summary");
    for (let index = 1; index <= 2; index += 1) {
      const environment = laneEnvironment(index, runnerTemp, 2);
      const run = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--lane", `mutation:${index}/2`], {
        encoding: "utf8",
        env: { ...process.env, ...environment },
      });
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
      const expand = (value: unknown) => String(value).replace(/\$\{\{ env\.(\w+) \}\}/g, (_, key: string) => environment[key] ?? "");
      expect(expand(upload.with?.name)).toBe(`mutation-summary-${index}`);
      expect(existsSync(expand(upload.with?.path))).toBe(true);
    }
    rmSync(join(runnerTemp, "github-env-1"));
    const result = aggregate(runnerTemp, 2);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("aggregated 2 shard summary file(s)");
  }, 60_000);

  it("hands the lane's summary path to the fidelity script without a --summary-out flag", () => {
    const summaryOut = join(tempDir(), "mutation-summary-2.json");
    const run = spawnSync("bun", ["formal/mutation/check-mutation-fidelity.ts", "--changed-from", "HEAD", "--shard", "2/2"], {
      encoding: "utf8",
      env: { ...process.env, TAXHARNESS_MUTATION_SUMMARY_OUT: summaryOut },
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(JSON.parse(readFileSync(summaryOut, "utf8"))).toMatchObject({ shard: { index: 2, count: 2 }, modules: [] });
  }, 60_000);

  it("rejects a split module whose shards each pass alone but exceed the ceiling together, and any missing shard", () => {
    runProperty({
      name: "aggregate kill ceiling across PR mutation shards",
      runs: 60,
      baseSeed: 0x2890_ce11,
      generate: (rng) => {
        const count = rng.pick([2, 6] as const);
        return { count, ceiling: rng.int(7, 120), excess: rng.int(-3, 3), parts: rng.int(2, count), dropped: rng.int(1, count) };
      },
      check: ({ count, ceiling, excess, parts, dropped }) => {
        const total = ceiling + excess;
        const summaries = Array.from({ length: count }, (_, position) => {
          const index = position + 1;
          const astCheck = index > parts ? 0 : Math.floor(total / parts) + (index <= total % parts ? 1 : 0);
          expect(astCheck).toBeLessThanOrEqual(ceiling);
          return shardSummary(index, astCheck, count);
        });
        const options = { ceilings: { [HOT_MODULE]: ceiling }, expectedShards: count };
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
        expect(partial.shardErrors).toContain(`missing shard summary ${dropped}/${count}`);
      },
    });
  });

  it("fails the aggregation command on a single kill over the committed ceiling and on a missing shard", () => {
    const ceiling = AST_CHECK_KILL_CEILINGS[HOT_MODULE] ?? -1;
    expect(ceiling).toBeGreaterThanOrEqual(0);
    const directory = tempDir();
    const write = (index: number, astCheck: number) =>
      writeFileSync(join(directory, `mutation-summary-${index}.json`), JSON.stringify(shardSummary(index, astCheck, 2)));
    for (let index = 1; index <= 2; index += 1) write(index, index === 1 ? ceiling : 0);
    const within = aggregate(directory, 2);
    expect(within.status, within.output).toBe(0);
    write(2, 1);
    const over = aggregate(directory, 2);
    expect(over.status, over.output).toBe(2);
    expect(over.output).toContain(`ast-check kills ${ceiling + 1} exceeded shrink-only ceiling ${ceiling}`);
    write(2, 0);
    rmSync(join(directory, "mutation-summary-2.json"));
    expect(readdirSync(directory)).toHaveLength(1);
    const partial = aggregate(directory, 2);
    expect(partial.status, partial.output).toBe(2);
    expect(partial.output).toContain("missing shard summary 2/2");
  }, 60_000);

  it("runs the same aggregation job after either mutation path and downloads what both upload", () => {
    const summary = workflow.jobs["formal-mutation-summary"];
    expect(summary.needs).toEqual(["pr-mutation", "formal-mutation"]);
    expect(summary.if).toBe(
      "$" + "{{ !cancelled() && (needs.pr-mutation.result == 'success' || needs.formal-mutation.result == 'success') }}",
    );
    const download = summary.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with?.pattern).toBe("mutation-summary-*");
    expect(prStep("Upload mutation shard summary").if).toBe("$" + "{{ !cancelled() }}");
    for (const job of [workflow.jobs["pr-mutation"], workflow.jobs["formal-mutation"]]) {
      const upload = job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
      expect(String(upload?.with?.name)).toMatch(/^mutation-summary-/);
      expect(upload?.with?.overwrite).toBe(true);
    }
  });

  it("validates complete 4-file oracle capture directories and rejects missing, corrupt, or invalid captures", () => {
    const writeValid = (dir: string) => {
      const paths = resolveOracleCapturePaths(dir);
      writeFileSync(paths.replayPath, JSON.stringify({ payload: { qdcg: [{ id: 1 }] }, certified: { qdcg: [{ tax: 100 }] } }));
      for (const spec of CERTIFIED_SIDECAR_RUNNERS) {
        const filePath = paths.sidecarPaths[spec.id];
        if (filePath !== undefined) writeFileSync(filePath, JSON.stringify([{ runner: spec.id }]));
      }
    };
    const validDir = tempDir();
    writeValid(validDir);
    expect(validateOracleCaptureDir(validDir).certified.qdcg).toEqual([{ tax: 100 }]);
    const cliOk = spawnSync("bun", ["formal/mutation/certify-oracles.ts", "--validate-only", "--out-dir", validDir], { encoding: "utf8" });
    expect(cliOk.status, `${cliOk.stdout}${cliOk.stderr}`).toBe(0);
    expect(cliOk.stdout).toContain("RESULT ok");
    const missingArg = spawnSync("bun", ["formal/mutation/certify-oracles.ts", "--validate-only"], { encoding: "utf8" });
    expect(missingArg.status).toBe(2);

    const fileNames = ["replay-oracle.json", ...CERTIFIED_SIDECAR_RUNNERS.map((spec) => spec.captureFile)];
    runProperty({
      name: "any missing or corrupt oracle capture file fails validation closed",
      runs: 24,
      baseSeed: 0x04ac_1e55,
      generate: (rng) => ({ targetFile: rng.pick(fileNames), mode: rng.pick(["missing", "corrupt", "wrong-shape"] as const) }),
      check: ({ targetFile, mode }) => {
        const dir = tempDir();
        writeValid(dir);
        const fullPath = join(dir, targetFile);
        if (mode === "missing") rmSync(fullPath);
        else if (mode === "corrupt") writeFileSync(fullPath, "{invalid-json");
        else writeFileSync(fullPath, JSON.stringify({ wrong: true }));
        expect(() => validateOracleCaptureDir(dir)).toThrow(/invalid or incomplete oracle captures/);
      },
    });
  });

  it("uploads 1-day mutation-oracles artifacts in CI and nightly prep jobs and wires all four nightly captures", () => {
    type Step = { uses?: string; env?: Record<string, string>; with?: Record<string, unknown>; run?: string };
    type Job = { env?: Record<string, string>; steps?: Step[] };
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> };
    const nightly = parse(readFileSync(".github/workflows/formal-nightly.yml", "utf8")) as { jobs: Record<string, Job> };
    for (const [label, job] of [
      ["ci.yml/pr-mutation-oracles", ci.jobs["pr-mutation-oracles"]],
      ["ci.yml/formal-mutation-oracles", ci.jobs["formal-mutation-oracles"]],
      ["formal-nightly.yml/formal-reference", nightly.jobs["formal-reference"]],
    ] as const) {
      expect(job?.env?.TAXHARNESS_Z3_RETRY_TIMEOUT_MS, label).toBe("0");
      const upload = (job?.steps ?? []).find(
        (step) => step.uses?.startsWith("actions/upload-artifact@") && step.with?.name === "mutation-oracles",
      );
      expect(upload, `${label} missing mutation-oracles upload`).not.toBeUndefined();
      expect(upload?.with?.["retention-days"], label).toBe(1);
    }
    const z3Step = (nightly.jobs["formal-reference"]?.steps ?? []).find((step) => step.run === "make verify-formal-z3");
    expect(z3Step?.env).toEqual({
      TAXHARNESS_BUN_SYNC_CAPTURE: "$" + "{{ runner.temp }}/mutation-oracles/replay-oracle.json",
      TAXHARNESS_GAPS_SWEEP_CAPTURE: "$" + "{{ runner.temp }}/mutation-oracles/gap-oracle.json",
      TAXHARNESS_FEDERAL_WORKSHEETS_CAPTURE: "$" + "{{ runner.temp }}/mutation-oracles/federal-worksheets-oracle.json",
      TAXHARNESS_DEDUCTION_ELECTIONS_CAPTURE: "$" + "{{ runner.temp }}/mutation-oracles/deduction-elections-oracle.json",
    });
    expect(
      (nightly.jobs["formal-reference"]?.steps ?? []).some((step) =>
        step.run?.includes("formal/mutation/certify-oracles.ts --validate-only"),
      ),
    ).toBe(true);
  });

  it("gates pr-mutation and formal-mutation on oracle needed output and enables proof cache on formal-mutation-oracles", () => {
    type Step = { name?: string; if?: string; uses?: string; env?: Record<string, string>; with?: Record<string, unknown>; run?: string };
    type Job = { if?: string; env?: Record<string, string>; steps?: Step[] };
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> };

    expect(ci.jobs["pr-mutation"]?.if).toBe(
      "github.event_name == 'pull_request' && !cancelled() && needs.pr-mutation-oracles.result == 'success'",
    );
    expect(ci.jobs["pr-mutation-oracles"]?.if).toBe(
      "github.event_name == 'pull_request' && !cancelled() && needs.pr-plan.outputs.run_mutation != 'false'",
    );
    expect(ci.jobs["formal-mutation"]?.if).toBe(
      "github.event_name != 'pull_request' && needs.formal-mutation-oracles.outputs.needed == 'true'",
    );

    const oracles = ci.jobs["formal-mutation-oracles"];
    expect(oracles?.env?.TAXHARNESS_FORMAL_NOCACHE).toBeUndefined();
    const steps = oracles?.steps ?? [];
    const restoreIdx = steps.findIndex(
      (step) =>
        step.uses === "actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9" && step.with?.path === "~/.cache/taxharness-formal",
    );
    const reuseIdx = steps.findIndex((step) => step.run?.includes("TAXHARNESS_PROOF_CACHE=read-write"));
    const certifyIdx = steps.findIndex((step) => step.run?.includes("formal/mutation/certify-oracles.ts"));
    expect(restoreIdx).toBeGreaterThan(-1);
    expect(reuseIdx).toBeGreaterThan(restoreIdx);
    expect(certifyIdx).toBeGreaterThan(reuseIdx);
    expect(steps[restoreIdx]?.if).toBe("steps.check-needed.outputs.needed == 'true'");
    expect(steps[reuseIdx]?.if).toBe("steps.check-needed.outputs.needed == 'true'");
    const restoreKeys = String(steps[restoreIdx]?.with?.["restore-keys"] ?? "")
      .trim()
      .split("\n");
    expect(restoreKeys).toEqual(["formal-cache-formal-verify-$" + "{{ runner.os }}-", "formal-cache-pr-checks-$" + "{{ runner.os }}-"]);
  });

  it("accepts skipped mutation jobs in verify only when the planner or main oracle job succeeded and said no and fails closed otherwise", () => {
    type Step = { name?: string; env?: Record<string, string>; run?: string };
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: { verify: { steps: Step[] } } };
    const verifyStep = ci.jobs.verify.steps.find((step) => step.name === "Verify all required checks succeeded");
    expect(verifyStep?.env?.PR_RUN_MUTATION).toBe("$" + "{{ needs.pr-plan.outputs.run_mutation }}");
    expect(verifyStep?.env?.PR_LANES).toBe("$" + "{{ needs.pr-plan.outputs.lanes }}");
    expect(verifyStep?.env?.FORMAL_MUTATION_NEEDED).toBe("$" + "{{ needs.formal-mutation-oracles.outputs.needed }}");
    const script = verifyStep?.run ?? "exit 1";

    const runVerify = (eventName: string, overrides: Record<string, string>) => {
      const isPr = eventName === "pull_request";
      const baseEnv: Record<string, string> = {
        PATH: process.env.PATH ?? "",
        EVENT_NAME: eventName,
        PR_PLAN: isPr ? "success" : "skipped",
        PR_CHECK: isPr ? "success" : "skipped",
        PR_MUTATION_ORACLES: isPr ? "success" : "skipped",
        PR_MUTATION: isPr ? "success" : "skipped",
        BUILD: isPr ? "skipped" : "success",
        STATIC_CHECKS: isPr ? "skipped" : "success",
        UNIT_AND_ACROFORM: isPr ? "skipped" : "success",
        FORMAL_AND_EVAL: isPr ? "skipped" : "success",
        EXPORT_GATES: isPr ? "skipped" : "success",
        E2E_BROWSER: isPr ? "skipped" : "success",
        MCP_CONTRACTS: isPr ? "skipped" : "success",
        FORMAL_VERIFY: isPr ? "skipped" : "success",
        LAST_PASSED: isPr ? "skipped" : "success",
        FORMAL_MUTATION_ORACLES: isPr ? "skipped" : "success",
        FORMAL_MUTATION: isPr ? "skipped" : "success",
        FORMAL_MUTATION_SUMMARY: "success",
        PR_RUN_MUTATION: isPr ? "true" : "",
        PR_LANES: isPr ? '["checks","tests:1/1"]' : "",
        FORMAL_MUTATION_NEEDED: isPr ? "" : "true",
        ...overrides,
      };
      const run = spawnSync("bash", ["-c", script], { encoding: "utf8", env: baseEnv });
      return { status: run.status, output: `${run.stdout}${run.stderr}` };
    };

    const planSkipped = {
      PR_RUN_MUTATION: "false",
      PR_MUTATION_ORACLES: "skipped",
      PR_MUTATION: "skipped",
      FORMAL_MUTATION_SUMMARY: "skipped",
    };

    expect(runVerify("pull_request", { ...planSkipped }).status).toBe(0);
    expect(
      runVerify("push", { FORMAL_MUTATION_NEEDED: "false", FORMAL_MUTATION: "skipped", FORMAL_MUTATION_SUMMARY: "skipped" }).status,
    ).toBe(0);
    expect(runVerify("pull_request", { PR_RUN_MUTATION: "true" }).status).toBe(0);
    expect(runVerify("push", { FORMAL_MUTATION_NEEDED: "true" }).status).toBe(0);

    const failCases: Array<[string, Record<string, string>]> = [
      ["pull_request", { PR_RUN_MUTATION: "", PR_MUTATION: "skipped", FORMAL_MUTATION_SUMMARY: "skipped" }],
      ["pull_request", { PR_RUN_MUTATION: "true", PR_MUTATION: "skipped", FORMAL_MUTATION_SUMMARY: "skipped" }],
      ["pull_request", { ...planSkipped, PR_MUTATION_ORACLES: "failure" }],
      ["pull_request", { PR_RUN_MUTATION: "false" }],
      ["pull_request", { ...planSkipped, PR_PLAN: "failure" }],
      ["pull_request", { ...planSkipped, PR_PLAN: "cancelled" }],
      ["pull_request", { PR_LANES: "" }],
      ["pull_request", { PR_LANES: '["tests:1/1"]' }],
      ["pull_request", { PR_LANES: "[]" }],
      ["pull_request", { PR_LANES: '{"checks":true}' }],
      ["push", { FORMAL_MUTATION_NEEDED: "", FORMAL_MUTATION: "skipped", FORMAL_MUTATION_SUMMARY: "skipped" }],
      ["push", { FORMAL_MUTATION_NEEDED: "true", FORMAL_MUTATION: "skipped", FORMAL_MUTATION_SUMMARY: "skipped" }],
      [
        "push",
        {
          FORMAL_MUTATION_ORACLES: "cancelled",
          FORMAL_MUTATION_NEEDED: "false",
          FORMAL_MUTATION: "skipped",
          FORMAL_MUTATION_SUMMARY: "skipped",
        },
      ],
      ["push", { FORMAL_MUTATION_NEEDED: "false", FORMAL_MUTATION: "success", FORMAL_MUTATION_SUMMARY: "success" }],
    ];
    for (const [eventName, overrides] of failCases) {
      const result = runVerify(eventName, overrides);
      expect(result.status, `${eventName} ${JSON.stringify(overrides)} -> ${result.output}`).toBe(1);
    }
  });
});
