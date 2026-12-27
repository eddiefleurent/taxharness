import { availableParallelism } from "node:os";
import { parsePositiveInt } from "./pr-check-progress.js";
import { defaultConcurrency, reportGraph, runGraph, STATIC_CHECK_STEPS, type Step, type StepResult } from "./run-graph.js";

export { runGraph, type Step, type StepResult };

export function resolveMaxWorkers(env: NodeJS.ProcessEnv = process.env, cores: number = availableParallelism()): number {
  const maxCores = Math.max(1, cores);
  const parsed = parsePositiveInt(env.TAXHARNESS_MAX_WORKERS);
  if (parsed === undefined) return maxCores;
  return Math.min(maxCores, parsed);
}

export function buildVerifyAllSteps(maxWorkers: number = resolveMaxWorkers()): Step[] {
  return [
    { name: "build", cmd: ["make", "build"] },
    { name: "secret-scan", cmd: ["make", "secret-scan"] },
    ...STATIC_CHECK_STEPS,
    { name: "verify-formal-z3", cmd: ["make", "verify-formal-z3"], after: ["tests:shared+golden"] },
    { name: "verify-export-gates", cmd: ["make", "verify-export-gates"], after: ["tests:shared+golden"] },
    { name: "verify-formal-states-txf", cmd: ["make", "verify-formal-states-txf"], after: ["tests:shared+golden"] },
    { name: "bundle-budget", cmd: ["make", "bundle-budget"], after: ["build"] },
    {
      name: "tests:isolated",
      cmd: ["bun", "scripts/verify/run-tests-cached.ts", "--group=isolated", `--maxWorkers=${maxWorkers}`],
      after: ["build"],
    },
    {
      name: "tests:shared+golden",
      cmd: ["bun", "scripts/verify/run-tests-cached.ts", "--group=shared", `--maxWorkers=${maxWorkers}`],
      after: ["tests:isolated"],
    },
  ];
}

export const VERIFY_ALL_STEPS: Step[] = buildVerifyAllSteps();

if (import.meta.main) {
  const started = Date.now();
  console.log("=== verify-all: static, build, tests and formal checks as one dependency graph ===");
  const results = await runGraph(VERIFY_ALL_STEPS, { maxConcurrency: defaultConcurrency() });
  if (!reportGraph("verify-all", results, Date.now() - started)) process.exit(1);
}
