import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isIsolatedTest } from "../../vitest-projects.js";
import type { PrCheckCommand, PrCheckPlan, PrCheckStepKind, PrCheckStepPlan } from "./pr-check-plan.js";
import { parseShardSpec, type TestShard } from "./shard-spec.js";
import { eligible } from "./test-fast-eligibility.js";
import { measuredTestWeight } from "./test-weights.js";

export type PrCheckLaneName = "checks" | "tests" | "formal" | "cliffs" | "mutation";

export interface PrCheckLane {
  name: PrCheckLaneName;
  shard: TestShard;
}

const SHARDED_LANES: ReadonlySet<PrCheckLaneName> = new Set(["tests", "mutation"]);
const LANE_BY_KIND: Partial<Record<PrCheckStepKind, PrCheckLaneName>> = {
  "affected-tests": "tests",
  tests: "tests",
  "export-gates": "formal",
  "formal-states-txf": "formal",
  "formal-state-cliffs": "cliffs",
  "formal-mutation": "mutation",
};
const COVERAGE_MANIFEST_SCRIPT = "formal/mutation/coverage-manifest.ts";
const MUTATION_FIDELITY_SCRIPT = "formal/mutation/check-mutation-fidelity.ts";

function isLaneName(value: string): value is PrCheckLaneName {
  return value === "checks" || value === "tests" || value === "formal" || value === "cliffs" || value === "mutation";
}

export function parseLane(raw: string): PrCheckLane | null {
  const [name = "", spec, ...rest] = raw.split(":");
  if (!isLaneName(name) || rest.length > 0) return null;
  if (!SHARDED_LANES.has(name)) return spec === undefined ? { name, shard: { index: 1, count: 1 } } : null;
  if (spec === undefined) return null;
  try {
    return { name, shard: parseShardSpec(spec) };
  } catch {
    return null;
  }
}

export function laneForStep(kind: PrCheckStepKind): PrCheckLaneName {
  return LANE_BY_KIND[kind] ?? "checks";
}

function shardMutationCommands(commands: readonly PrCheckCommand[], shard: TestShard): PrCheckCommand[] {
  if (!commands.some((command) => command.args.includes(MUTATION_FIDELITY_SCRIPT))) {
    throw new Error(`formal-mutation no longer runs ${MUTATION_FIDELITY_SCRIPT}; update its lane sharding`);
  }
  return commands
    .filter((command) => shard.index === 1 || !command.args.includes(COVERAGE_MANIFEST_SCRIPT))
    .map((command) =>
      command.args.includes(MUTATION_FIDELITY_SCRIPT)
        ? { command: command.command, args: [...command.args, "--shard", `${shard.index}/${shard.count}`] }
        : command,
    );
}

function shardStep(step: PrCheckStepPlan, shard: TestShard): PrCheckStepPlan {
  if (step.skipped) return step;
  if (step.kind === "tests") return { ...step, shard };
  if (step.kind === "formal-mutation") return { ...step, commands: shardMutationCommands(step.commands, shard) };
  return step;
}

export function filterPlanByLane(plan: PrCheckPlan, lane: PrCheckLane | null): PrCheckPlan {
  if (lane === null) return plan;
  return { ...plan, steps: plan.steps.filter((step) => laneForStep(step.kind) === lane.name).map((step) => shardStep(step, lane.shard)) };
}

export function writeSkippedMutationSummary(plan: PrCheckPlan, lane: PrCheckLane | null, summaryOut: string | undefined): void {
  if (lane?.name !== "mutation" || !summaryOut) return;
  if (!plan.steps.some((step) => step.kind === "formal-mutation" && step.skipped)) return;
  const summary = { version: 1, shard: lane.shard, fullSweep: false, staleEquivalents: 0, modules: [] };
  mkdirSync(dirname(summaryOut), { recursive: true });
  writeFileSync(summaryOut, `${JSON.stringify(summary)}\n`, "utf8");
}

export function balancedTestShard(files: readonly string[], shard: TestShard, sizeOf: (file: string) => number): string[] {
  const loads = Array.from({ length: shard.count }, () => 0);
  const weighted = [...new Set(files)].map((file) => ({ file, size: sizeOf(file) }));
  weighted.sort((a, b) => b.size - a.size || (a.file < b.file ? -1 : 1));
  const mine: string[] = [];
  for (const { file, size } of weighted) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] = (loads[lightest] ?? 0) + size;
    if (lightest === shard.index - 1) mine.push(file);
  }
  return mine.sort();
}

const FAST_CHECK_PATTERN = /from\s+["']fast-check["']|\bfc\.assert\s*\(|\brunProperty\s*\(/;
const PDF_EXPORT_PATTERN = /\b(?:pdf-lib|pdfjs-dist|pdftoppm|pdftotext|HAS_TEMPLATES|fillAcroForm)\b|assets\/forms/;

export function estimateTestWeight(file: string, root: string): number {
  const measured = measuredTestWeight(file);
  if (measured !== undefined) return measured;
  const fullPath = join(root, file);
  const exists = existsSync(fullPath);
  const bytes = exists ? statSync(fullPath).size : 0;
  const source = exists && file.endsWith(".test.ts") ? readFileSync(fullPath, "utf8") : "";
  const isProperty = FAST_CHECK_PATTERN.test(source);
  if (isIsolatedTest(file)) return bytes * 4 + 12_000 + (isProperty ? bytes + 6_000 : 0);
  if (file.endsWith(".test.ts") && source.length > 0 && eligible(file, source, root)) {
    const base = Math.max(1, Math.round(bytes * (isProperty ? 0.6 : 0.25)));
    return isProperty ? base + 1_500 : base;
  }
  if (file.startsWith("tests/export/")) {
    const pdfBoost = PDF_EXPORT_PATTERN.test(source) ? bytes * 2 + 16_000 : 0;
    return bytes * 3 + 8_000 + pdfBoost + (isProperty ? bytes + 6_000 : 0);
  }
  if (file.startsWith("tests/mcp/")) return bytes * 2 + 4_000 + (isProperty ? bytes + 4_000 : 0);
  return bytes + 2_000 + (isProperty ? bytes + 4_000 : 0);
}

export function selectShardTests(files: readonly string[], shard: TestShard | undefined, root: string): string[] {
  if (shard === undefined || shard.count === 1) return [...files];
  return balancedTestShard(files, shard, (file) => estimateTestWeight(file, root));
}
