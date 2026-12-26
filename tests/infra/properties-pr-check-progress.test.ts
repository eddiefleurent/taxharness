import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { PrCheckPlan, PrCheckStepPlan } from "../../scripts/verify/pr-check-plan.js";
import { mutationSummaryLines } from "../../scripts/verify/pr-check-progress.js";
import { type ExecutePlanOptions, executePlan } from "../../scripts/verify/pr-check-run.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-pr-progress-"));
  dirs.push(dir);
  return dir;
}

function activeStep(name: string, kind: PrCheckStepPlan["kind"], script: string, scriptArgs: readonly string[] = []): PrCheckStepPlan {
  return {
    name,
    kind,
    commands: [{ command: process.execPath, args: ["-e", script, ...scriptArgs] }],
    after: [],
    skipped: false,
    skipReason: null,
  };
}

function skippedStep(name: string, kind: PrCheckStepPlan["kind"], reason: string): PrCheckStepPlan {
  return { name, kind, commands: [], after: [], skipped: true, skipReason: reason };
}

function planOf(steps: PrCheckStepPlan[]): PrCheckPlan {
  return { base: "HEAD", changed: [], diffFailed: false, steps };
}

function maxConcurrent(events: readonly string[]): number {
  let active = 0;
  let max = 0;
  for (const event of events) {
    if (event.startsWith("start:")) active += 1;
    else if (event.startsWith("end:")) active -= 1;
    max = Math.max(max, active);
  }
  return max;
}

describe("pr-check progress and bounded concurrency", () => {
  it("never exceeds the configured light-step concurrency and completes every step", async () => {
    await runAsyncProperty({
      name: "light concurrency stays within the bound",
      runs: 3,
      baseSeed: 0x9a11_c0de,
      generate: (rng) => ({ steps: rng.int(2, 5), limit: rng.int(1, 3), delayMs: rng.int(20, 50) }),
      check: async ({ steps, limit, delayMs }) => {
        const dir = tempDir();
        const logFile = join(dir, "events.log");
        writeFileSync(logFile, "");
        const script = `const fs = require("node:fs"); const log = process.argv[1]; const name = process.argv[2]; const delayMs = Number(process.argv[3]); fs.appendFileSync(log, "start:" + name + "\\n"); setTimeout(() => fs.appendFileSync(log, "end:" + name + "\\n"), delayMs);`;
        const plans = Array.from({ length: steps }, (_, index) => {
          const name = `light-${index}`;
          return activeStep(name, "lint", script, [logFile, name, String(delayMs)]);
        });
        const results = await executePlan(planOf(plans), dir, { lightConcurrency: limit });
        expect(results).toHaveLength(steps);
        expect(results.every((result) => result.status === "passed")).toBe(true);
        const events = readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .filter((line) => line.length > 0);
        expect(events).toHaveLength(steps * 2);
        const observed = maxConcurrent(events);
        expect(observed).toBeLessThanOrEqual(limit);
        expect(observed).toBeGreaterThanOrEqual(1);
      },
    });
  });

  it("emits start and finish progress for active steps and finish for skipped steps", async () => {
    await runAsyncProperty({
      name: "progress events cover each planned step once",
      runs: 3,
      baseSeed: 0x9a11_e0e0,
      generate: (rng) => ({ active: rng.int(1, 3), skipped: rng.int(0, 2) }),
      check: async ({ active, skipped }) => {
        const dir = tempDir();
        const steps: PrCheckStepPlan[] = [];
        for (let index = 0; index < active; index++) {
          const name = `run-${index}`;
          steps.push(activeStep(name, "lint", `setTimeout(() => {}, 10);`));
        }
        for (let index = 0; index < skipped; index++) {
          steps.push(skippedStep(`skip-${index}`, "lint", "not applicable"));
        }
        const starts: string[] = [];
        const finishes: string[] = [];
        const options: ExecutePlanOptions = {
          onStepStart: (step) => starts.push(step.name),
          onStepFinish: (_step, outcome) => finishes.push(`${outcome.name}:${outcome.status}`),
        };
        const results = await executePlan(planOf(steps), dir, options);
        expect(results).toHaveLength(steps.length);
        expect(starts).toHaveLength(active);
        expect(finishes).toHaveLength(steps.length);
        for (let index = 0; index < active; index++) {
          expect(starts).toContain(`run-${index}`);
          expect(finishes).toContain(`run-${index}:passed`);
        }
        for (let index = 0; index < skipped; index++) {
          expect(starts).not.toContain(`skip-${index}`);
          expect(finishes).toContain(`skip-${index}:skipped`);
        }
      },
    });
  });

  it("emits heartbeats with the latest output line while a command is running", async () => {
    const dir = tempDir();
    const sentinel = join(dir, "heartbeat.done");
    const heartbeats: string[] = [];
    const script = `const fs = require("node:fs"); process.stdout.write("working line\\n"); const sentinel = process.argv[1]; const timer = setInterval(() => { if (fs.existsSync(sentinel)) { clearInterval(timer); process.exit(0); } }, 10);`;
    const results = await executePlan(planOf([activeStep("slow", "lint", script, [sentinel])]), dir, {
      heartbeatMs: 20,
      onHeartbeat: (_step, _command, _elapsed, lastOutput) => {
        heartbeats.push(lastOutput);
        if (lastOutput.includes("working line")) writeFileSync(sentinel, "ok");
      },
    });
    expect(results[0]?.status).toBe("passed");
    expect(heartbeats.length).toBeGreaterThan(0);
    expect(heartbeats.at(-1)).toContain("working line");
  });

  it("gives the PR check job enough timeout headroom for cold serial gates", () => {
    const workflow = parse(readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { "timeout-minutes"?: number }>;
    };
    expect(workflow.jobs["pr-check"]?.["timeout-minutes"]).toBeGreaterThanOrEqual(45);
  });

  it("keeps only the module table and kill rate from a passing mutation run", () => {
    runProperty({
      name: "mutation summary lines",
      runs: 60,
      baseSeed: 0x5a11_ab1e,
      generate: (rng) => ({ kills: Array.from({ length: rng.int(1, 6) }, () => rng.int(0, 400)), crlf: rng.bool() }),
      check: ({ kills, crlf }) => {
        const total = kills.reduce((sum, count) => sum + count, 0);
        const table = [
          "module                 live  z3-replay",
          ...kills.map((count, index) => `src/tax/module-${index}.ts  ${count}  ${count}`),
          `kill rate: ${total}/${total} live mutants`,
        ];
        const output = ["mutants: 80 generated", ...table, "src/tax/module-0.ts is untouched", "time: 9s", "RESULT ok"];
        expect(mutationSummaryLines(output.join(crlf ? "\r\n" : "\n"))).toEqual(table);
      },
    });
  });
});
