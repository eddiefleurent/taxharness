import { spawnSync } from "node:child_process";
import { filterPlanByLane, type PrCheckLane, parseLane, selectShardTests, writeSkippedMutationSummary } from "./pr-check-lanes.js";
import { type PrCheckCommand, type PrCheckPlan, planPrCheck } from "./pr-check-plan.js";
import { createStderrProgress } from "./pr-check-progress.js";
import {
  allTopLevelTests,
  capFailureOutput,
  executePlan,
  HEAVY_GATE_KINDS,
  type PrCheckMode,
  type PrCheckStepResult,
  parseAffected,
} from "./pr-check-run.js";

export function filterPlanByMode(plan: PrCheckPlan, mode: PrCheckMode): PrCheckPlan {
  if (mode === "all") return plan;
  if (mode === "tests") {
    return { ...plan, steps: plan.steps.filter((step) => !HEAVY_GATE_KINDS.has(step.kind)) };
  }
  const byName = new Map(plan.steps.map((step) => [step.name, step]));
  const included = new Set<string>();
  const stack = plan.steps.filter((step) => {
    if (!HEAVY_GATE_KINDS.has(step.kind)) return false;
    included.add(step.name);
    return !step.skipped;
  });
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    for (const depName of current.after) {
      if (included.has(depName)) continue;
      const dep = byName.get(depName);
      if (dep === undefined) continue;
      included.add(depName);
      if (!dep.skipped) stack.push(dep);
    }
  }
  return { ...plan, steps: plan.steps.filter((step) => included.has(step.name)) };
}

export interface PrCheckSummary {
  ok: boolean;
  base: string;
  diffFailed: boolean;
  changed: string[];
  totalMs: number;
  steps: PrCheckStepResult[];
}

interface CliOptions {
  base: string;
  mode: PrCheckMode;
  lane: PrCheckLane | null;
  json: boolean;
  dryRun: boolean;
}

function parseMode(value: string): PrCheckMode | null {
  if (value === "all" || value === "tests" || value === "gates") return value;
  return null;
}

function parseCli(argv: readonly string[]): CliOptions | null {
  let base: string | undefined;
  let mode: PrCheckMode = "all";
  let lane: PrCheckLane | null = null;
  let json = false;
  let dryRun = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) return null;
    if (arg === "--json") json = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--base") {
      const value = argv[index + 1];
      if (value === undefined) return null;
      base = value;
      index++;
    } else if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
    else if (arg === "--mode") {
      const value = argv[index + 1];
      if (value === undefined) return null;
      const parsed = parseMode(value);
      if (parsed === null) return null;
      mode = parsed;
      index++;
    } else if (arg === "--lane") {
      lane = parseLane(argv[++index] ?? "");
      if (lane === null) return null;
    } else if (arg.startsWith("--mode=")) {
      const parsed = parseMode(arg.slice("--mode=".length));
      if (parsed === null) return null;
      mode = parsed;
    } else return null;
  }
  if (base === undefined || base.length === 0) return null;
  return { base, mode, lane, json, dryRun };
}

export function changedFilesForBase(base: string, root: string): string[] | null {
  const result = spawnSync("git", ["diff", "--name-only", "-z", `${base}...HEAD`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  return result.stdout.split("\0").filter((file) => file.length > 0);
}

function formatCommand(command: PrCheckCommand): string {
  return [command.command, ...command.args].join(" ");
}

function printPlan(plan: PrCheckPlan, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(plan)}\n`);
    return;
  }
  const suffix = plan.diffFailed ? " (git diff failed; full static + full tests)" : "";
  console.log(`pr-check plan: base ${plan.base}, ${plan.changed.length} changed file(s)${suffix}`);
  for (const step of plan.steps) {
    const detail = step.skipped
      ? `SKIP (${step.skipReason ?? "skipped"})`
      : step.commands.length > 0
        ? step.commands.map(formatCommand).join(" && ")
        : `dynamic after ${step.after.join(", ")}`;
    console.log(`  ${step.name.padEnd(18)} ${detail}`);
  }
}

function printSummary(summary: PrCheckSummary): void {
  const suffix = summary.diffFailed ? " (git diff failed; full static + full tests)" : "";
  console.log(`pr-check: base ${summary.base}, ${summary.changed.length} changed file(s)${suffix}`);
  for (const step of summary.steps) {
    const label = step.status === "passed" ? "PASS" : step.status === "failed" ? "FAIL" : "SKIP";
    const reason = step.reason === null ? "" : `  (${step.reason})`;
    console.log(`  ${label}  ${step.name.padEnd(18)} ${String(step.durationMs).padStart(6)} ms${reason}`);
  }
  console.log(`pr-check ${summary.ok ? "PASS" : "FAIL"} (total wall ${summary.totalMs} ms)`);
}

function printFailures(steps: readonly PrCheckStepResult[]): void {
  for (const step of steps) {
    if (step.status !== "failed") continue;
    const output = capFailureOutput(step.output);
    const trailing = output.length === 0 || output.endsWith("\n") ? "" : "\n";
    process.stderr.write(`\n--- ${step.name} failed (${step.durationMs} ms) ---\n${output}${trailing}`);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const started = performance.now();
  const options = parseCli(argv);
  if (options === null) {
    process.stderr.write(
      "usage: bun scripts/verify/pr-check.ts --base <ref> [--mode all|tests|gates] [--lane checks|formal|cliffs|tests:<i>/<n>|mutation:<i>/<n>] [--json] [--dry-run]\n",
    );
    return 2;
  }
  const root = process.cwd();
  const precomputedRaw = process.env.TAXHARNESS_AFFECTED_TESTS_JSON;
  delete process.env.TAXHARNESS_AFFECTED_TESTS_JSON;
  const precomputedAffected = precomputedRaw !== undefined && precomputedRaw.length > 0 ? parseAffected(precomputedRaw) : null;
  const changed = changedFilesForBase(options.base, root);
  const diffFailed = changed === null;
  const testShard = options.lane?.name === "tests" ? options.lane.shard : undefined;
  const fullPlan = planPrCheck({
    base: options.base,
    changed: changed ?? [],
    diffFailed,
    root,
    allTests: diffFailed ? selectShardTests(allTopLevelTests(root), testShard, root) : undefined,
  });
  const plan = filterPlanByLane(filterPlanByMode(fullPlan, options.mode), options.lane);
  if (options.dryRun) {
    printPlan(plan, options.json);
    return 0;
  }
  writeSkippedMutationSummary(plan, options.lane, process.env.TAXHARNESS_MUTATION_SUMMARY_OUT);
  const progress = options.json ? {} : createStderrProgress();
  const steps = await executePlan(plan, root, { ...progress, precomputedAffected });
  const totalMs = Math.round(performance.now() - started);
  const summary: PrCheckSummary = {
    ok: steps.every((step) => step.status !== "failed"),
    base: options.base,
    diffFailed,
    changed: plan.changed,
    totalMs,
    steps,
  };
  if (options.json) process.stdout.write(`${JSON.stringify(summary)}\n`);
  else printSummary(summary);
  if (!summary.ok) printFailures(steps);
  return summary.ok ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
