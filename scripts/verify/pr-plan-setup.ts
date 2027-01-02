import { spawnSync } from "node:child_process";
import { allTestFiles } from "../../vitest-projects.js";
import { changedFilesForBase } from "./pr-check.js";
import { selectShardTests } from "./pr-check-lanes.js";
import { normalizeChangedFiles, type PrCheckStepKind, planPrCheck } from "./pr-check-plan.js";
import { type AffectedSelection, FULL_TEST_SHARDS, selectTestShards } from "./pr-plan.js";
import { parseShardSpec } from "./shard-spec.js";

export const CHECKS_Z3_STEP_KINDS: readonly PrCheckStepKind[] = [
  "formal-z3",
  "formal-return-merge",
  "formal-source-conservation",
  "formal-conservation",
];
export const POPPLER_TESTS: readonly string[] = ["tests/isolated/parsers.test.ts"];
export const MAX_AFFECTED_TESTS_BYTES = 16 * 1024;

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
  poppler_lanes: string[];
  affected_tests: string;
}

interface ChecksSetupPlanInput {
  base: string;
  changed: readonly string[] | null;
  affected?: AffectedSelection | null;
  root?: string;
}

export function selectPopplerLanes(affected: AffectedSelection | null, shards: readonly string[], root: string): string[] {
  if (shards.length === 0) return [];
  if (affected === null) return shards.map((shard) => `tests:${shard}`);
  const files = affected.fullSuite ? allTestFiles(root) : affected.affected;
  return shards
    .filter((shard) => selectShardTests(files, parseShardSpec(shard), root).some((file) => POPPLER_TESTS.includes(file)))
    .map((shard) => `tests:${shard}`);
}

export function serializeAffectedTests(affected: AffectedSelection | null): string {
  if (affected === null) return "";
  if (affected.fullSuite) return JSON.stringify({ fullSuite: true, affected: [] });
  const json = JSON.stringify({ fullSuite: false, affected: affected.affected });
  return Buffer.byteLength(json, "utf8") <= MAX_AFFECTED_TESTS_BYTES ? json : "";
}

export function allChecksSetupPlan(): ChecksSetupPlan {
  return { run_e2e: true, run_z3: true, poppler_lanes: FULL_TEST_SHARDS.map((shard) => `tests:${shard}`), affected_tests: "" };
}

export function planChecksSetup(input: ChecksSetupPlanInput): ChecksSetupPlan {
  if (input.changed === null) return allChecksSetupPlan();
  const root = input.root ?? process.cwd();
  const plan = planPrCheck({ base: input.base, changed: input.changed, root });
  const run_e2e = plan.steps.some((step) => !step.skipped && step.kind === "e2e");
  const delegatedJudge = normalizeChangedFiles(input.changed).some(isDelegatedJudgeFile);
  const run_z3 = delegatedJudge || plan.steps.some((step) => !step.skipped && CHECKS_Z3_STEP_KIND_SET.has(step.kind));
  const affected = input.affected ?? null;
  const shards = selectTestShards(affected, root);
  return { run_e2e, run_z3, poppler_lanes: selectPopplerLanes(affected, shards, root), affected_tests: serializeAffectedTests(affected) };
}

export function formatChecksSetupOutputs(plan: ChecksSetupPlan): string {
  return Object.entries(plan)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}\n`)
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

function planChecksSetupForBase(base: string, root: string): ChecksSetupPlan {
  try {
    const changed = changedFilesForBase(base, root);
    if (changed === null) {
      process.stderr.write(`pr-plan-setup: git diff against ${base} failed; enabling Node and Z3 setup\n`);
      return allChecksSetupPlan();
    }
    return planChecksSetup({ base, changed, affected: resolveAffected(base, root), root });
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
