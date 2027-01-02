import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activeStep, type PrCheckStepPlan, skippedStep } from "./pr-check-steps.js";

const FORMAL_PYTHON = "formal/.venv/bin/python";
export const CLAIM_FINDS_DIR = "formal/.claim-finds";
const TRANSITIVE_SOURCE_ROOTS = ["src/pipeline/", "src/ai/native-pdf/"] as const;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TARGET_SELECTION_SCRIPT = path.join(REPO_ROOT, "formal/mutation/target-selection.ts");
let cachedRepoSelectingSources: ReadonlySet<string> | null = null;

export function seedRepoSelectingSources(sources: ReadonlySet<string> | null): void {
  cachedRepoSelectingSources = sources;
}

function loadRepoSelectingSources(): ReadonlySet<string> | null {
  if (cachedRepoSelectingSources !== null) return cachedRepoSelectingSources;
  const result = spawnSync("bun", [TARGET_SELECTION_SCRIPT, "--root", REPO_ROOT, "--list-selecting-sources-json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (result.status !== 0) return null;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === "string")) return null;
    cachedRepoSelectingSources = new Set(parsed);
    return cachedRepoSelectingSources;
  } catch {
    return null;
  }
}

export function hasSelectedMutationTargets(
  changed: readonly string[],
  root: string,
  hasTargetSelection?: (candidates: readonly string[]) => boolean,
): boolean {
  const candidates = changed.filter((file) => TRANSITIVE_SOURCE_ROOTS.some((prefix) => file.startsWith(prefix)));
  if (candidates.length === 0) return false;
  if (hasTargetSelection !== undefined) return hasTargetSelection(candidates);
  if (path.resolve(root) === REPO_ROOT) {
    const selecting = loadRepoSelectingSources();
    if (selecting === null) return true;
    return candidates.some((file) => selecting.has(file));
  }
  const result = spawnSync("bun", [TARGET_SELECTION_SCRIPT, "--root", root, "--changed-files-json", JSON.stringify(candidates)], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) return true;
  return result.stdout.trim() !== "needed=false";
}

export function planFormalMutation(
  base: string,
  changed: readonly string[],
  diffFailed: boolean,
  triggers: readonly RegExp[],
  hasTargetSelection = false,
): PrCheckStepPlan[] {
  const triggered = diffFailed || hasTargetSelection || changed.some((file) => triggers.some((pattern) => pattern.test(file)));
  if (!triggered) {
    const reason = "no formal or tax changes";
    return [skippedStep("formal-mutation", "formal-mutation", reason), skippedStep("formal-conservation", "formal-conservation", reason)];
  }
  const fidelityArgs =
    !diffFailed && base.trim().length > 0
      ? ["formal/mutation/check-mutation-fidelity.ts", "--changed-from", base]
      : ["formal/mutation/check-mutation-fidelity.ts"];
  return [
    activeStep("formal-mutation", "formal-mutation", [
      { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "python3"] },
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
