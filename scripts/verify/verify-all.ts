import { availableParallelism } from "node:os";
import { defaultConcurrency, reportGraph, runGraph, STATIC_CHECK_STEPS, type Step, type StepResult } from "./run-graph.js";

export { runGraph, type Step, type StepResult };

const CORES = availableParallelism();

export const VERIFY_ALL_STEPS: Step[] = [
  { name: "build", cmd: ["make", "build"] },
  { name: "secret-scan", cmd: ["make", "secret-scan"] },
  ...STATIC_CHECK_STEPS,
  { name: "verify-formal-z3", cmd: ["make", "verify-formal-z3"], after: ["tests:shared+golden"] },
  { name: "verify-export-gates", cmd: ["make", "verify-export-gates"], after: ["tests:shared+golden"] },
  { name: "verify-formal-states-txf", cmd: ["make", "verify-formal-states-txf"], after: ["tests:shared+golden"] },
  { name: "bundle-budget", cmd: ["make", "bundle-budget"], after: ["build"] },
  {
    name: "tests:isolated",
    cmd: ["bun", "scripts/verify/run-tests-cached.ts", "--group=isolated", `--maxWorkers=${CORES}`],
    after: ["build"],
  },
  {
    name: "tests:shared+golden",
    cmd: ["bun", "scripts/verify/run-tests-cached.ts", "--group=shared", `--maxWorkers=${CORES}`],
    after: ["tests:isolated"],
  },
];

if (import.meta.main) {
  const started = Date.now();
  console.log("=== verify-all: static, build, tests and formal checks as one dependency graph ===");
  const results = await runGraph(VERIFY_ALL_STEPS, { maxConcurrency: defaultConcurrency() });
  if (!reportGraph("verify-all", results, Date.now() - started)) process.exit(1);
}
