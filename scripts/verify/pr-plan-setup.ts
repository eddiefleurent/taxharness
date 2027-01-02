import { changedFilesForBase } from "./pr-check.js";
import { normalizeChangedFiles, type PrCheckStepKind, planPrCheck } from "./pr-check-plan.js";

export const CHECKS_Z3_STEP_KINDS: readonly PrCheckStepKind[] = [
  "formal-z3",
  "formal-return-merge",
  "formal-source-conservation",
  "formal-conservation",
];

const CHECKS_Z3_STEP_KIND_SET: ReadonlySet<PrCheckStepKind> = new Set(CHECKS_Z3_STEP_KINDS);
const JUDGE_DIR = "formal/mutation/";
const PLANNER_JUDGE_FILES = ["scripts/verify/pr-plan.ts", "scripts/verify/pr-check-lanes.ts"] as const;
const PLANNER_JUDGE_SET: ReadonlySet<string> = new Set(PLANNER_JUDGE_FILES);
const JUDGE_DATA_FILES =
  /^formal\/mutation\/(?:equivalent-mutants[^/]*|mutation-limits|mutation-targets|replay-sections|state-mutation-roster|year-coincidence-guards|z3-target-groups|z3-target-manifest)\.ts$/;

export function isDelegatedJudgeFile(rel: string): boolean {
  if (PLANNER_JUDGE_SET.has(rel)) return true;
  return rel.startsWith(JUDGE_DIR) && rel.endsWith(".ts") && !JUDGE_DATA_FILES.test(rel);
}

export interface ChecksSetupPlan {
  run_e2e: boolean;
  run_z3: boolean;
}

interface ChecksSetupPlanInput {
  base: string;
  changed: readonly string[] | null;
  root?: string;
}

export function allChecksSetupPlan(): ChecksSetupPlan {
  return { run_e2e: true, run_z3: true };
}

export function planChecksSetup(input: ChecksSetupPlanInput): ChecksSetupPlan {
  if (input.changed === null) return allChecksSetupPlan();
  const root = input.root ?? process.cwd();
  const plan = planPrCheck({ base: input.base, changed: input.changed, root });
  const run_e2e = plan.steps.some((step) => !step.skipped && step.kind === "e2e");
  const delegatedJudge = normalizeChangedFiles(input.changed).some(isDelegatedJudgeFile);
  const run_z3 = delegatedJudge || plan.steps.some((step) => !step.skipped && CHECKS_Z3_STEP_KIND_SET.has(step.kind));
  return { run_e2e, run_z3 };
}

export function formatChecksSetupOutputs(plan: ChecksSetupPlan): string {
  return Object.entries(plan)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}\n`)
    .join("");
}

function planChecksSetupForBase(base: string, root: string): ChecksSetupPlan {
  try {
    const changed = changedFilesForBase(base, root);
    if (changed === null) {
      process.stderr.write(`pr-plan-setup: git diff against ${base} failed; enabling Node and Z3 setup\n`);
      return allChecksSetupPlan();
    }
    return planChecksSetup({ base, changed, root });
  } catch (error) {
    process.stderr.write(`pr-plan-setup: ${error instanceof Error ? error.message : String(error)}; enabling Node and Z3 setup\n`);
    return allChecksSetupPlan();
  }
}

if (import.meta.main) {
  const [flag, base] = process.argv.slice(2);
  const plan = flag === "--base" && base ? planChecksSetupForBase(base, process.cwd()) : allChecksSetupPlan();
  process.stdout.write(formatChecksSetupOutputs(plan));
}
