import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { enumerateCliffTasks, resolveFormalWorkerCount, sweepTaxCliffs } from "../../formal/states/cliff-catalog.js";
import { candidateAmounts } from "../../formal/states/state-thresholds.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const execFileAsync = promisify(execFile);

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function settle<T>(promise: Promise<T>): Promise<Outcome<T>> {
  return promise.then(
    (value): Outcome<T> => ({ ok: true, value }),
    (error: unknown): Outcome<T> => ({ ok: false, error }),
  );
}

async function runBunEval(code: string, workers: string): Promise<unknown> {
  const { stdout } = await execFileAsync("bun", ["-e", code], {
    cwd: process.cwd(),
    env: { ...process.env, TAXHARNESS_FORMAL_WORKERS: workers },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

const cliffScript = (seed: number) => `
  import { sweepTaxCliffsSharded } from "./formal/states/cliff-catalog.ts";
  import { candidateAmounts } from "./formal/states/state-thresholds.ts";
  async function run() {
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
    return { fed, state };
  }
`;

const STATE_TAX_SCRIPT = `
  import { verifyStateTax } from "./formal/states/check-state-tax.ts";
  async function run() {
    const report = await verifyStateTax({ taxYears: [2025], filingStatuses: ["single"], manifestPath: null });
    return {
      ...report,
      authorities: [...report.authorities].sort(),
    };
  }
`;

describe("formal check Bun worker sharding parity", () => {
  let stateTaxSerial: Promise<Outcome<unknown>> = Promise.resolve({ ok: false, error: new Error("not started") });
  let stateTaxSharded: Promise<Outcome<unknown>> = Promise.resolve({ ok: false, error: new Error("not started") });

  beforeAll(() => {
    const script = `${STATE_TAX_SCRIPT}\nconsole.log(JSON.stringify(await run()));`;
    stateTaxSerial = settle(runBunEval(script, "1"));
    stateTaxSharded = settle(runBunEval(script, "2"));
  });

  it("enumerates identical seeds and produces identical federal and state cliff reports for workers=1 vs workers=2", async () => {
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

        const script = `${cliffScript(seed)}\nconsole.log(JSON.stringify(await run()));`;
        const serialRun = runBunEval(script, "1");
        const shardedRun = stateTaxSharded.then(() => runBunEval(script, "2"));
        const directSync = sweepTaxCliffs("state", {
          taxYears: [2025],
          filingStatuses: ["single"],
          states: ["AZ", "NE", "MD", "VT", "TX"],
          seed,
          stateCenters: candidateAmounts,
          additionalCentersCents: [1_250_001],
        });
        const [serial, sharded] = await Promise.all([serialRun, shardedRun]);
        expect(sharded).toEqual(serial);
        if (typeof serial !== "object" || serial === null) throw new Error("expected cliff report object");
        expect(Reflect.get(serial, "state")).toEqual(JSON.parse(JSON.stringify(directSync)));
      },
    });
  }, 120_000);

  it("produces identical state tax verification counts, authorities, and apportionmentChecks for workers=1 vs workers=2", async () => {
    const [serialOutcome, shardedOutcome] = await Promise.all([stateTaxSerial, stateTaxSharded]);
    if (!serialOutcome.ok) throw serialOutcome.error;
    if (!shardedOutcome.ok) throw shardedOutcome.error;
    const serial = serialOutcome.value;
    const sharded = shardedOutcome.value;
    expect(sharded).toEqual(serial);
    if (typeof sharded !== "object" || sharded === null) throw new Error("expected state tax report object");
    expect(Reflect.get(sharded, "schedulesChecked")).toBeGreaterThanOrEqual(42);
    expect(Reflect.get(sharded, "noIncomeTaxCases")).toBeGreaterThanOrEqual(116);
    expect(Reflect.get(sharded, "apportionmentChecks")).toBeGreaterThanOrEqual(30_800);
  }, 240_000);

  it("scales default worker count safely across core counts and enforces override bounds", () => {
    const previousEnv = process.env.TAXHARNESS_FORMAL_WORKERS;
    try {
      delete process.env.TAXHARNESS_FORMAL_WORKERS;
      expect(resolveFormalWorkerCount(16, 1)).toBe(1);
      expect(resolveFormalWorkerCount(16, 2)).toBe(1);
      expect(resolveFormalWorkerCount(16, 3)).toBe(2);
      expect(resolveFormalWorkerCount(16, 4)).toBe(3);
      expect(resolveFormalWorkerCount(16, 5)).toBe(4);
      expect(resolveFormalWorkerCount(16, 32)).toBe(4);
      expect(resolveFormalWorkerCount(-5, 8)).toBe(0);
      expect(resolveFormalWorkerCount(Number.NaN, 8)).toBe(0);
      expect(resolveFormalWorkerCount(16, Number.NaN)).toBe(1);
      runProperty({
        name: "formal worker count scaling bounds and monotonicity",
        runs: 200,
        baseSeed: 0x7a_40_01,
        generate: (rng) => ({ taskCount: rng.int(0, 64), cpuCount: rng.int(1, 32), extraTasks: rng.int(0, 16), extraCpus: rng.int(0, 16) }),
        check: ({ taskCount, cpuCount, extraTasks, extraCpus }) => {
          const workers = resolveFormalWorkerCount(taskCount, cpuCount);
          if (taskCount <= 1) {
            expect(workers).toBe(taskCount);
            return;
          }
          expect(workers).toBeGreaterThanOrEqual(1);
          expect(workers).toBeLessThanOrEqual(4);
          expect(workers).toBeLessThanOrEqual(taskCount);
          if (cpuCount >= 2) {
            expect(workers).toBeLessThan(cpuCount);
          }
          if (cpuCount >= 3 && taskCount >= 2) {
            expect(workers).toBeGreaterThanOrEqual(2);
          }
          expect(resolveFormalWorkerCount(taskCount + extraTasks, cpuCount)).toBeGreaterThanOrEqual(workers);
          expect(resolveFormalWorkerCount(taskCount, cpuCount + extraCpus)).toBeGreaterThanOrEqual(workers);
        },
      });
      process.env.TAXHARNESS_FORMAL_WORKERS = "3";
      expect(resolveFormalWorkerCount(16, 1)).toBe(3);
      expect(resolveFormalWorkerCount(2, 16)).toBe(2);
      process.env.TAXHARNESS_FORMAL_WORKERS = "1";
      expect(resolveFormalWorkerCount(16, 16)).toBe(1);
      process.env.TAXHARNESS_FORMAL_WORKERS = "999";
      expect(resolveFormalWorkerCount(64, 4)).toBe(16);
      process.env.TAXHARNESS_FORMAL_WORKERS = "3abc";
      expect(resolveFormalWorkerCount(16, 1)).toBe(1);
      process.env.TAXHARNESS_FORMAL_WORKERS = "0";
      expect(resolveFormalWorkerCount(16, 4)).toBe(3);
    } finally {
      if (previousEnv === undefined) {
        delete process.env.TAXHARNESS_FORMAL_WORKERS;
      } else {
        process.env.TAXHARNESS_FORMAL_WORKERS = previousEnv;
      }
    }
  });

  it("rejects deterministically without hanging when a pooled worker exits or throws", async () => {
    const outcome = await runBunEval(
      `
        import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { pathToFileURL } from "node:url";
        import { runWorkerPool } from "./formal/states/cliff-catalog.ts";

        const dir = mkdtempSync(join(tmpdir(), "taxharness-worker-pool-"));
        try {
          const errorWorker = join(dir, "error-worker.ts");
          writeFileSync(
            errorWorker,
            'globalThis.addEventListener("message", (event) => { const { index } = event.data; globalThis.postMessage({ index, error: "boom-" + index }); });',
          );
          let errMsg = "";
          try {
            await runWorkerPool(pathToFileURL(errorWorker), [0, 1, 2], 2);
          } catch (error) {
            errMsg = error instanceof Error ? error.message : String(error);
          }

          const exitWorker = join(dir, "exit-worker.ts");
          writeFileSync(
            exitWorker,
            'globalThis.addEventListener("message", () => { process.exit(0); });',
          );
          let exitMsg = "";
          try {
            await runWorkerPool(pathToFileURL(exitWorker), [0, 1], 2);
          } catch (error) {
            exitMsg = error instanceof Error ? error.message : String(error);
          }

          console.log(JSON.stringify({ errMsg, exitMsg }));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      `,
      "2",
    );
    expect(outcome).toMatchObject({
      errMsg: expect.stringMatching(/^boom-\d+$/),
      exitMsg: expect.stringMatching(/Worker exited unexpectedly during task \d+/),
    });
  }, 30_000);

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
