import { changedFilesForBase } from "./pr-check.js";
import { type PrCheckStepKind, planPrCheck } from "./pr-check-plan.js";

export const CHECKS_Z3_STEP_KINDS: readonly PrCheckStepKind[] = [
  "formal-z3",
  "formal-return-merge",
  "formal-source-conservation",
  "formal-conservation",
];

const CHECKS_Z3_STEP_KIND_SET: ReadonlySet<PrCheckStepKind> = new Set(CHECKS_Z3_STEP_KINDS);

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
  const run_z3 = plan.steps.some((step) => !step.skipped && CHECKS_Z3_STEP_KIND_SET.has(step.kind));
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
      process.stderr.write(`pr-checks-setup-plan: git diff against ${base} failed; enabling Node and Z3 setup\n`);
      return allChecksSetupPlan();
    }
    return planChecksSetup({ base, changed, root });
  } catch (error) {
    process.stderr.write(`pr-checks-setup-plan: ${error instanceof Error ? error.message : String(error)}; enabling Node and Z3 setup\n`);
    return allChecksSetupPlan();
  }
}

if (import.meta.main) {
  const [flag, base] = process.argv.slice(2);
  const plan = flag === "--base" && base ? planChecksSetupForBase(base, process.cwd()) : allChecksSetupPlan();
  process.stdout.write(formatChecksSetupOutputs(plan));
}
