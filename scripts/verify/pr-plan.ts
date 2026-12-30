import { spawnSync } from "node:child_process";
import { changedFilesForBase } from "./pr-check.js";
import { estimateTestWeight, laneForStep, type PrCheckLaneName } from "./pr-check-lanes.js";
import { planPrCheck } from "./pr-check-plan.js";
import { WEIGHT_PER_SECOND } from "./test-weights.js";

export const FULL_TEST_SHARDS: readonly string[] = ["1/3", "2/3", "3/3"];
export const SINGLE_SHARD_BUDGET_SECONDS = 300;

export interface AffectedSelection {
  fullSuite: boolean;
  affected: readonly string[];
}

export interface PrLanePlan {
  run_formal: boolean;
  run_cliffs: boolean;
  run_mutation: boolean;
  test_shards: string[];
  lanes: string[];
}

export interface PrLanePlanInput {
  base: string;
  changed: readonly string[] | null;
  affected: AffectedSelection | null;
  root?: string;
}

function assemble(runFormal: boolean, runCliffs: boolean, runMutation: boolean, shards: readonly string[]): PrLanePlan {
  const lanes = ["checks"];
  if (runFormal) lanes.push("formal");
  if (runCliffs) lanes.push("cliffs");
  lanes.push(...shards.map((shard) => `tests:${shard}`));
  return { run_formal: runFormal, run_cliffs: runCliffs, run_mutation: runMutation, test_shards: [...shards], lanes };
}

export function allLanesPlan(): PrLanePlan {
  return assemble(true, true, true, FULL_TEST_SHARDS);
}

export function selectTestShards(affected: AffectedSelection | null, root: string): string[] {
  if (affected === null) return [...FULL_TEST_SHARDS];
  if (affected.affected.length === 0) return affected.fullSuite ? [...FULL_TEST_SHARDS] : [];
  const weight = affected.affected.reduce((total, file) => total + estimateTestWeight(file, root), 0);
  return weight <= SINGLE_SHARD_BUDGET_SECONDS * WEIGHT_PER_SECOND ? ["1/1"] : [...FULL_TEST_SHARDS];
}

export function planPrLanes(input: PrLanePlanInput): PrLanePlan {
  if (input.changed === null) return allLanesPlan();
  const root = input.root ?? process.cwd();
  const plan = planPrCheck({ base: input.base, changed: input.changed, root });
  const needs = (lane: PrCheckLaneName) => plan.steps.some((step) => !step.skipped && laneForStep(step.kind) === lane);
  return assemble(needs("formal"), needs("cliffs"), needs("mutation"), selectTestShards(input.affected, root));
}

export function formatOutputs(plan: PrLanePlan): string {
  return Object.entries(plan)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}\n`)
    .join("");
}

function resolveAffected(base: string, root: string): AffectedSelection | null {
  const result = spawnSync("bun", ["scripts/verify/affected-tests.ts", "--base", base, "--json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  const parsed: { fullSuite?: unknown; affected?: unknown } = JSON.parse(result.stdout);
  const { fullSuite, affected } = parsed;
  if (typeof fullSuite !== "boolean" || !Array.isArray(affected)) return null;
  if (!affected.every((file): file is string => typeof file === "string")) return null;
  return { fullSuite, affected };
}

function planForBase(base: string, root: string): PrLanePlan {
  try {
    const changed = changedFilesForBase(base, root);
    if (changed === null) {
      process.stderr.write(`pr-plan: git diff against ${base} failed; running all lanes\n`);
      return allLanesPlan();
    }
    return planPrLanes({ base, changed, affected: resolveAffected(base, root), root });
  } catch (error) {
    process.stderr.write(`pr-plan: ${error instanceof Error ? error.message : String(error)}; running all lanes\n`);
    return allLanesPlan();
  }
}

if (import.meta.main) {
  const [flag, base] = process.argv.slice(2);
  const plan = flag === "--base" && base ? planForBase(base, process.cwd()) : allLanesPlan();
  process.stdout.write(formatOutputs(plan));
}
