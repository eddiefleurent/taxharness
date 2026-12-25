import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import {
  enumerateCliffTasks,
  mergeCliffReports,
  resolveFormalWorkerCount,
  runCliffShardTask,
  sweepTaxCliffs,
} from "../../formal/states/cliff-catalog.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const execFileAsync = promisify(execFile);

async function runBunEval(code: string, workers: string): Promise<unknown> {
  const { stdout } = await execFileAsync("bun", ["-e", code], {
    cwd: process.cwd(),
    env: { ...process.env, TAXHARNESS_FORMAL_WORKERS: workers },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

const runSerialAndSharded = (code: string) => Promise.all([runBunEval(code, "1"), runBunEval(code, "4")]);

const cliffScript = (seed: number) => `
  import { sweepTaxCliffsSharded } from "./formal/states/cliff-catalog.ts";
  import { candidateAmounts } from "./formal/states/state-thresholds.ts";
  const fed = await sweepTaxCliffsSharded("federal", {
    taxYears: [2025],
    filingStatuses: ["mfj"],
    seed: ${seed},
    additionalCentersCents: [25_000_055],
  });
  const state = await sweepTaxCliffsSharded("state", {
    taxYears: [2025],
    filingStatuses: ["single"],
    states: ["AZ", "NE", "MD", "VT", "TX"],
    seed: ${seed},
    stateCenters: candidateAmounts,
    additionalCentersCents: [1_250_001],
  });
  console.log(JSON.stringify({ fed, state }));
`;

const STATE_TAX_SCRIPT = `
  import { verifyStateTax } from "./formal/states/check-state-tax.ts";
  const report = await verifyStateTax({ taxYears: [2025], filingStatuses: ["single"] });
  console.log(JSON.stringify({
    ...report,
    authorities: [...report.authorities].sort(),
  }));
`;

describe("formal check Bun worker sharding parity", () => {
  let stateTax: Promise<{ runs: unknown[] } | { error: unknown }> = Promise.resolve({ error: new Error("not started") });
  beforeAll(() => {
    stateTax = runSerialAndSharded(STATE_TAX_SCRIPT).then(
      (runs) => ({ runs }),
      (error: unknown) => ({ error }),
    );
  });

  it("enumerates identical seeds and produces identical federal and state cliff reports for workers=1 vs workers=4", async () => {
    await runAsyncProperty({
      name: "cliff sharding seed and report parity",
      runs: 1,
      baseSeed: 0x51_a7_d1,
      generate: (rng) => rng.int(1, 0x7fff_ffff),
      check: async (seed) => {
        const fedTasks = enumerateCliffTasks("federal", { taxYears: [2025], filingStatuses: ["single"], seed });
        expect(fedTasks.length).toBeGreaterThan(2);
        expect(fedTasks.map((task) => (task.scope === "federal" ? task.seed : -1))).toEqual(fedTasks.map((_, index) => seed + index));

        const stateTasks = enumerateCliffTasks("state", {
          taxYears: [2025],
          filingStatuses: ["single"],
          states: ["NE", "MD", "VT", "TX"],
          seed,
        });
        expect(stateTasks).toHaveLength(4);
        expect(stateTasks.map((task) => (task.scope === "state" ? task.startSeed : -1))).toEqual([seed, seed + 2, seed + 7, seed + 9]);

        const script = cliffScript(seed);
        const runs = runSerialAndSharded(script);
        const inProcessMerged = mergeCliffReports(stateTasks.map(runCliffShardTask));
        const directSync = sweepTaxCliffs("state", {
          taxYears: [2025],
          filingStatuses: ["single"],
          states: ["NE", "MD", "VT", "TX"],
          seed,
        });
        expect(inProcessMerged).toEqual(directSync);

        const [serial, sharded] = await runs;
        expect(sharded).toEqual(serial);
      },
    });
  }, 120_000);

  it("produces identical state tax verification counts, authorities, and apportionmentChecks for workers=1 vs workers=4", async () => {
    const outcome = await stateTax;
    if ("error" in outcome) throw outcome.error;
    const [serial, sharded] = outcome.runs;
    expect(sharded).toEqual(serial);
    if (typeof sharded !== "object" || sharded === null) throw new Error("expected state tax report object");
    expect(Reflect.get(sharded, "schedulesChecked")).toBeGreaterThanOrEqual(42);
    expect(Reflect.get(sharded, "noIncomeTaxCases")).toBeGreaterThanOrEqual(116);
    expect(Reflect.get(sharded, "apportionmentChecks")).toBeGreaterThanOrEqual(30_800);
  }, 120_000);

  it("scales default worker count across core counts and preserves override and cap invariants", () => {
    const previousEnv = process.env.TAXHARNESS_FORMAL_WORKERS;
    try {
      delete process.env.TAXHARNESS_FORMAL_WORKERS;
      expect(resolveFormalWorkerCount(16, 4)).toBeGreaterThanOrEqual(2);
      expect(resolveFormalWorkerCount(16, 4)).toBeLessThanOrEqual(4);
      runProperty({
        name: "formal worker count scaling across core counts",
        runs: 200,
        baseSeed: 0x7a_40_01,
        generate: (rng) => ({ taskCount: rng.int(0, 64), cpuCount: rng.int(1, 32) }),
        check: ({ taskCount, cpuCount }) => {
          const workers = resolveFormalWorkerCount(taskCount, cpuCount);
          if (taskCount <= 1) {
            expect(workers).toBe(taskCount);
            return;
          }
          expect(workers).toBeGreaterThanOrEqual(1);
          expect(workers).toBeLessThanOrEqual(Math.min(4, taskCount));
          if (cpuCount >= 4 && taskCount >= 2) {
            expect(workers).toBeGreaterThanOrEqual(2);
          }
          expect(workers).toBe(Math.min(Math.max(1, cpuCount - 1), 4, taskCount));
        },
      });
      process.env.TAXHARNESS_FORMAL_WORKERS = "3";
      expect(resolveFormalWorkerCount(16, 1)).toBe(3);
      expect(resolveFormalWorkerCount(2, 16)).toBe(2);
      process.env.TAXHARNESS_FORMAL_WORKERS = "1";
      expect(resolveFormalWorkerCount(16, 16)).toBe(1);
    } finally {
      if (previousEnv === undefined) {
        delete process.env.TAXHARNESS_FORMAL_WORKERS;
      } else {
        process.env.TAXHARNESS_FORMAL_WORKERS = previousEnv;
      }
    }
  });

  it("fails apportionment oracle coverage gate with a clear error if any calculated state is omitted", async () => {
    const outcome = await runBunEval(
      `
        import { assertApportionmentOracleCoverage } from "./formal/states/check-state-tax.ts";
        import { NORTHEAST_PLAINS_MOUNTAIN_STATES } from "./formal/states/state-apportionment-northeast-plains-mountain-oracle.ts";
        import { STATUTORY_BASELINE_STATES } from "./formal/states/state-apportionment-oracle.ts";
        import { COASTAL_INTERIOR_STATES } from "./formal/states/state-apportionment-coastal-interior-oracle.ts";
        import { GREAT_LAKES_SOUTHWEST_STATES } from "./formal/states/state-apportionment-great-lakes-southwest-oracle.ts";
        assertApportionmentOracleCoverage();
        let errorMessage = "";
        try {
          assertApportionmentOracleCoverage([STATUTORY_BASELINE_STATES, GREAT_LAKES_SOUTHWEST_STATES, COASTAL_INTERIOR_STATES, NORTHEAST_PLAINS_MOUNTAIN_STATES.slice(1)]);
        } catch (error) {
          errorMessage = error instanceof Error ? error.message : String(error);
        }
        console.log(JSON.stringify({ errorMessage }));
      `,
      "1",
    );
    expect(outcome).toMatchObject({ errorMessage: expect.stringMatching(/missing independent apportionment oracle: AR/) });
  });
});
