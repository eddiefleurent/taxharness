import { activeStep, type PrCheckStepPlan, skippedStep } from "./pr-check-steps.js";

const FORMAL_PYTHON = "formal/.venv/bin/python";
export const CLAIM_FINDS_DIR = "formal/.claim-finds";

export function planFormalMutation(
  base: string,
  changed: readonly string[],
  diffFailed: boolean,
  triggers: readonly RegExp[],
): PrCheckStepPlan[] {
  const triggered = diffFailed || changed.some((file) => triggers.some((pattern) => pattern.test(file)));
  if (!triggered) {
    const reason = "no formal or tax changes";
    return [skippedStep("formal-mutation", "formal-mutation", reason), skippedStep("formal-conservation", "formal-conservation", reason)];
  }
  const fidelityArgs =
    !diffFailed && base.trim().length > 0
      ? ["formal/mutation/check-mutation-fidelity.ts", "--python", FORMAL_PYTHON, "--changed-from", base]
      : ["formal/mutation/check-mutation-fidelity.ts", "--python", FORMAL_PYTHON];
  return [
    activeStep("formal-mutation", "formal-mutation", [
      { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", FORMAL_PYTHON] },
      { command: "bun", args: fidelityArgs },
    ]),
    activeStep("formal-conservation", "formal-conservation", [
      { command: "bun", args: ["formal/mutation/federal-conservation.ts", FORMAL_PYTHON] },
    ]),
  ];
}

export function planMutationRules(base: string): PrCheckStepPlan {
  return activeStep("mutation-rules", "mutation-rules", [
    { command: "bun", args: ["formal/mutation/check-mutation-rules.ts", "--base", base, "--finds", CLAIM_FINDS_DIR] },
  ]);
}
