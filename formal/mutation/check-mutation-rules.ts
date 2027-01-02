#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSourceFile, selectTargetConstants, selectTargetFunctions } from "./mutants.ts";
import * as generator from "./mutants.ts";
import { assertSupportedBun } from "./bun-version.ts";
import { readClaimFinds } from "./claim-finds.ts";
import { changeRoot, isDelegatedJudge, mergeBase, runMainsJudge, withTree } from "./main-judge.ts";
import type { MutationTarget } from "./mutation-targets.ts";
import {
  canUseFastPath,
  compareRules,
  disprovedClaimErrors,
  type HeadFacts,
  type LimitSnapshot,
  type ModuleSnapshot,
  type TreeSnapshot,
} from "./mutation-rules.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = "formal/mutation/check-mutation-rules.ts";

const GUARD_TESTS = ["harmless-claims", "mutation-rules", "pr-plan", "pr-check-lanes"].map(
  (name) => `tests/infra/properties-${name}.test.ts`,
);

type Generator = typeof generator;

interface ParsedTarget {
  readonly source: string;
  readonly sf: ReturnType<typeof parseSourceFile>;
}

function gitLines(root: string, args: readonly string[]): string[] | null {
  const run = spawnSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error !== undefined || run.status !== 0 || typeof run.stdout !== "string") return null;
  const out = run.stdout.trim();
  return out.length === 0 ? [] : out.split("\n").filter((line) => line.length > 0);
}

function changedFiles(root: string, base: string): string[] | null {
  const tracked = gitLines(root, ["diff", "--no-renames", "--name-only", base]);
  if (tracked === null) return null;
  const untracked = gitLines(root, ["ls-files", "--others", "--exclude-standard"]);
  if (untracked === null) return null;
  return [...new Set([...tracked, ...untracked])];
}

async function load(root: string, rel: string): Promise<Record<string, unknown>> {
  const module: Record<string, unknown> = await import(path.join(root, "formal/mutation", rel));
  return module;
}

function pick<T>(module: Record<string, unknown>, rel: string, name: string): T {
  const value: T | undefined = Reflect.get(module, name);
  if (value === undefined) throw new Error(`${rel} no longer exports ${name}. The check on main reads it, so keep the old name until the next change.`);
  return value;
}

function failureCounts(budget: Readonly<Record<string, { readonly failures: number }>>): Record<string, number> {
  return Object.fromEntries(Object.entries(budget).map(([rel, entry]) => [rel, entry.failures]));
}

async function loadLimits(root: string): Promise<LimitSnapshot> {
  const manifest = await load(root, "manifest-allowlist.ts");
  const equivalents = await load(root, "equivalent-mutants.ts");
  const replay = await load(root, "replay-assertion-guard.ts");
  const claims = existsSync(path.join(root, "formal/mutation/mutation-limits.ts")) ? await load(root, "mutation-limits.ts") : null;
  return {
    probeCeilings: pick(manifest, "manifest-allowlist.ts", "AST_CHECK_KILL_CEILINGS"),
    floors: pick(manifest, "manifest-allowlist.ts", "MUTATION_COVERAGE_FLOORS"),
    categoryCeilings: pick(equivalents, "equivalent-mutants.ts", "EQUIVALENCE_CATEGORY_CEILINGS"),
    replayFailures: failureCounts(pick(replay, "replay-assertion-guard.ts", "REPLAY_FAILURE_BUDGET")),
    claimBudget: claims === null ? {} : pick(claims, "mutation-limits.ts", "CLAIM_BUDGET"),
  };
}

function isZodSchema(text: string): boolean {
  return /^z\s*\.\s*\w+\(/.test(text.trim());
}

async function loadTree(root: string, parsed?: Map<string, ParsedTarget>): Promise<TreeSnapshot> {
  const targets = pick<readonly MutationTarget[]>(await load(root, "mutation-targets.ts"), "mutation-targets.ts", "MUTATION_TARGETS");
  const modules = new Map<string, ModuleSnapshot>();
  for (const target of targets) {
    const source = readFileSync(path.join(root, target.rel), "utf8");
    const sf = parseSourceFile(target.rel, source);
    parsed?.set(target.rel, { source, sf });
    const { discovered } = selectTargetFunctions(target.rel, source, target.excludeFunctions, sf);
    const constants = selectTargetConstants(target.rel, source, target.excludeConstants, sf);
    modules.set(target.rel, {
      target,
      functions: discovered.map((fn) => fn.name),
      schemaConstants: new Set(constants.discovered.filter((c) => isZodSchema(c.initializer.getText(sf))).map((c) => c.name)),
    });
  }
  return { limits: await loadLimits(root), modules };
}

function mutantKeys(
  from: Generator,
  root: string,
  targets: Iterable<MutationTarget>,
  parsed?: ReadonlyMap<string, ParsedTarget>,
): string[] {
  return [...targets].flatMap((target) => {
    const cached = parsed?.get(target.rel);
    const source = cached?.source ?? readFileSync(path.join(root, target.rel), "utf8");
    return from
      .generateMutants(target.rel, source, target.excludeFunctions, {
        excludeConstants: target.excludeConstants,
        categories: from.resolveTargetCategories(target),
        existingSf: cached?.sf,
      })
      .map(from.equivalenceKey);
  });
}

function sourceFiles(root: string): string[] {
  return readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => `src/${file.split(path.sep).join("/")}`);
}

function findHomes(root: string, files: readonly string[], names: ReadonlySet<string>): Map<string, string[]> {
  const homes = new Map<string, string[]>();
  if (names.size === 0) return homes;
  const pattern = new RegExp(`\\b(?:function\\*?|const|let)\\s+(${[...names].join("|")})\\b`, "g");
  for (const rel of files) {
    const found = new Set([...readFileSync(path.join(root, rel), "utf8").matchAll(pattern)].map((match) => match[1] ?? ""));
    for (const name of found) homes.set(name, [...(homes.get(name) ?? []), rel]);
  }
  return homes;
}

async function headFacts(
  main: TreeSnapshot,
  head: TreeSnapshot,
  parsed?: ReadonlyMap<string, ParsedTarget>,
): Promise<HeadFacts> {
  const files = sourceFiles(ROOT);
  const targets = [...head.modules.values()].map((module) => module.target);
  const claims = new Set(Object.keys(pick<Record<string, string>>(await load(ROOT, "equivalent-mutants.ts"), "equivalent-mutants.ts", "EQUIVALENT_MUTANTS")));
  const keys = mutantKeys(generator, ROOT, targets, parsed);
  const own = changeRoot(ROOT);
  let missingMutants: string[] = [];
  if (own !== ROOT) {
    const changed: Generator = await import(path.join(own, "formal/mutation/mutants.ts"));
    const kept = new Set(mutantKeys(changed, ROOT, targets));
    missingMutants = keys.filter((key) => !kept.has(key));
  }
  const lost = new Set<string>();
  for (const [rel, before] of main.modules) {
    const kept = new Set(head.modules.get(rel)?.functions ?? []);
    for (const name of before.functions) if (!kept.has(name)) lost.add(name);
  }
  return {
    files: new Set([...files, ...readdirSync(path.join(ROOT, "formal/z3"), { encoding: "utf8" }).map((file) => `formal/z3/${file}`)]),
    functionHomes: findHomes(ROOT, files, lost),
    killable: keys.filter((key) => !claims.has(key)).length,
    missingMutants,
    claims,
  };
}

interface PlanStep {
  readonly name: string;
  readonly skipped: boolean;
  readonly commands: readonly { readonly args: readonly string[] }[];
}

interface LanePlan {
  readonly lanes: readonly string[];
  readonly run_mutation: boolean;
}

async function planErrors(own: string): Promise<string[]> {
  const rel = "scripts/verify/pr-check-plan.ts";
  const module: Record<string, unknown> = await import(path.join(own, rel));
  const plan = pick<(input: { base: string; changed: string[]; root: string }) => { steps: PlanStep[] }>(module, rel, "planPrCheck");
  const needed: [string, string, string[]][] = [
    ["NOTICE", "mutation-rules", [SCRIPT]],
    ["src/tax/engine.ts", "formal-mutation", ["formal/mutation/coverage-manifest.ts", "formal/mutation/check-mutation-fidelity.ts"]],
    ["formal/mutation/mutation-limits.ts", "formal-mutation", ["formal/mutation/coverage-manifest.ts", "formal/mutation/check-mutation-fidelity.ts"]],
  ];
  const errors = needed.flatMap(([changed, name, scripts]) => {
    const step = plan({ base: "origin/main", changed: [changed], root: own }).steps.find((candidate) => candidate.name === name);
    const ran = new Set(step === undefined || step.skipped ? [] : step.commands.flatMap((command) => [...command.args]));
    return scripts.filter((script) => !ran.has(script)).map((script) => `The PR check no longer runs ${script} when ${changed} changes.`);
  });

  const prPlanRel = "scripts/verify/pr-plan.ts";
  const prPlanModule: Record<string, unknown> = await import(path.join(own, prPlanRel));
  const planPrLanes = pick<(input: { base: string; changed: readonly string[] | null; affected: null; root: string }) => LanePlan>(
    prPlanModule,
    prPlanRel,
    "planPrLanes",
  );
  const laneCases: readonly [readonly string[] | null, string, boolean][] = [
    [["NOTICE"], "NOTICE", false],
    [["src/tax/engine.ts"], "src/tax/engine.ts", true],
    [["formal/mutation/mutation-limits.ts"], "formal/mutation/mutation-limits.ts", true],
    [null, "changed: null", true],
  ];
  for (const [changed, label, needsMutation] of laneCases) {
    const lanePlan = planPrLanes({ base: "origin/main", changed, affected: null, root: own });
    if (!Array.isArray(lanePlan.lanes) || !lanePlan.lanes.includes("checks")) {
      errors.push(`${prPlanRel} omits the "checks" lane for ${label}.`);
    }
    if (needsMutation && lanePlan.run_mutation !== true) {
      errors.push(`${prPlanRel} sets run_mutation to ${String(lanePlan.run_mutation)} for ${label}.`);
    }
  }

  const lanesRel = "scripts/verify/pr-check-lanes.ts";
  const lanesModule: Record<string, unknown> = await import(path.join(own, lanesRel));
  const laneForStep = pick<(kind: string) => string>(lanesModule, lanesRel, "laneForStep");
  const requiredLanes: readonly [string, string][] = [
    ["mutation-rules", "checks"],
    ["formal-mutation", "mutation"],
  ];
  for (const [stepKind, expectedLane] of requiredLanes) {
    const actualLane = laneForStep(stepKind);
    if (actualLane !== expectedLane) {
      errors.push(`${lanesRel} maps ${stepKind} to "${actualLane}" instead of "${expectedLane}".`);
    }
  }
  return errors;
}

function testTitles(source: string): string[] {
  return [...source.matchAll(/\bit(?:\.each\([^)]*\))?\(\s*(["'`])((?:(?!\1).)+)\1/g)].map((match) => match[2] ?? "");
}

async function guardTestErrors(own: string, base: string): Promise<string[]> {
  const show = (ref: string, file: string): string | null => {
    const run = spawnSync("git", ["show", `${ref}:${file}`], { cwd: own, encoding: "utf8" });
    return run.status === 0 ? run.stdout : null;
  };
  const files = GUARD_TESTS.filter((file) => show(base, file) !== null);
  const lost = files.flatMap((file) => {
    const kept = new Set(testTitles(show("HEAD", file) ?? ""));
    return testTitles(show(base, file) ?? "")
      .filter((title) => !kept.has(title))
      .map((title) => `${file} loses the test "${title}", which checks that the guards still catch a bad change.`);
  });
  if (own === ROOT || files.length === 0) return lost;
  const status = await withTree(own, "HEAD", { ref: base, files }, (dir) => {
    const env = { ...process.env };
    delete env.TAXHARNESS_MAIN_JUDGE;
    return spawnSync("bunx", ["vitest", "run", "--maxWorkers=2", ...files], { cwd: dir, stdio: "inherit", env }).status;
  });
  return status === 0 ? lost : [...lost, "The edited judge fails main's own guard tests, so it no longer catches a change that it must reject."];
}

function manifestErrors(): string[] {
  const run = spawnSync(process.execPath, [path.join(ROOT, "formal/mutation/coverage-manifest.ts")], { cwd: ROOT, stdio: "inherit" });
  return run.status === 0 ? [] : ["Main's coverage-manifest.ts rejects this change."];
}

function argValue(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

async function main(): Promise<number> {
  const baseRef = argValue("--base");
  if (baseRef === undefined || baseRef.length === 0) throw new Error(`usage: bun ${SCRIPT} --base <ref> [--finds <dir>]`);
  const delegated = await runMainsJudge(ROOT, SCRIPT, baseRef, process.argv.slice(2));
  if (delegated !== null) return delegated;
  const base = mergeBase(ROOT, baseRef);
  const own = changeRoot(ROOT);
  const findsDir = argValue("--finds");
  const finds = readClaimFinds(findsDir === undefined ? undefined : path.resolve(own, findsDir));
  const changed = changedFiles(ROOT, base);
  const headTargets = pick<readonly MutationTarget[]>(await load(ROOT, "mutation-targets.ts"), "mutation-targets.ts", "MUTATION_TARGETS");
  const delegatedJudge = isDelegatedJudge();
  if (changed !== null && canUseFastPath(changed, headTargets, own, ROOT, delegatedJudge)) {
    const claims =
      finds.length > 0
        ? new Set(Object.keys(pick<Record<string, string>>(await load(ROOT, "equivalent-mutants.ts"), "equivalent-mutants.ts", "EQUIVALENT_MUTANTS")))
        : new Set<string>();
    const errors = [
      ...disprovedClaimErrors(finds, claims),
      ...(await planErrors(own)),
      ...(await guardTestErrors(own, base)),
    ];
    for (const error of errors) console.error(`RULE: ${error}`);
    console.log(
      `rules: fast path (${changed.length} changed file(s), no formal/mutation or target edits compared with ${base.slice(0, 8)}); ` +
        `${finds.length} nightly find(s) read`,
    );
    if (errors.length > 0) {
      console.log(`FAIL rules: ${errors.length} problem(s)`);
      return 1;
    }
    console.log("RESULT ok");
    return 0;
  }
  const before = await withTree(ROOT, base, null, (dir) => loadTree(dir));
  const headParsed = new Map<string, ParsedTarget>();
  const head = await loadTree(ROOT, headParsed);
  const facts = await headFacts(before, head, headParsed);
  const errors = [
    ...compareRules(before, head, facts),
    ...disprovedClaimErrors(finds, facts.claims),
    ...(await planErrors(own)),
    ...(own === ROOT ? [] : manifestErrors()),
    ...(await guardTestErrors(own, base)),
  ];
  for (const error of errors) console.error(`RULE: ${error}`);
  console.log(
    `rules: ${head.modules.size} targets, ${facts.killable} killable mutants and ${facts.claims.size} harmless claims compared with ${base.slice(0, 8)}; ` +
      `${finds.length} nightly find(s) read`,
  );
  if (errors.length > 0) {
    console.log(`FAIL rules: ${errors.length} problem(s)`);
    return 1;
  }
  console.log("RESULT ok");
  return 0;
}

if (import.meta.main) {
  try {
    assertSupportedBun();
    process.exitCode = await main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
