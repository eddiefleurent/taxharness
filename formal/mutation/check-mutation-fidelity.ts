#!/usr/bin/env bun
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLiveEquivalences, EQUIVALENT_MUTANTS } from "./equivalent-mutants.ts";
import { AST_CHECK_KILL_CEILINGS, checkGlobalKillRatchets } from "./manifest-allowlist.ts";
import {
  ALL_SCANNER_CATEGORIES,
  assertUniqueEquivalenceKeys,
  equivalenceKey,
  generateMutants,
  MUTATION_TARGETS,
  type Mutant,
  type MutationTarget,
  resolveTargetCategories,
  type ScannerCategory,
} from "./mutants.ts";
import { astCheckOracle, type CertifiedReplay, certify, gapSweepOracle, judge, type Oracle, REPLAY_RUNNER, replayOracle, run } from "./oracles.ts";
import { type Outcome, reportMutationRun } from "./report.ts";
import { parseShardSpec } from "../../scripts/verify/shard-spec.ts";
import { mutantsForShard } from "./shard.ts";
import { buildReverseTaxImportGraph, gitChangedFiles, selectTargetsByOnlyFilters, selectTargetsForChangedFiles } from "./target-selection.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function argValues(name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] === name) {
      const next = process.argv[i + 1];
      if (next !== undefined) values.push(next);
    }
  }
  return values;
}

function parseCategoryList(raw: string, flag: string): ScannerCategory[] {
  const byName = new Map<string, ScannerCategory>(ALL_SCANNER_CATEGORIES.map((category) => [category, category]));
  const items = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (items.length === 0) throw new Error(`${flag} requires at least one category (${ALL_SCANNER_CATEGORIES.join(", ")})`);
  const parsed: ScannerCategory[] = [];
  for (const item of items) {
    const category = byName.get(item);
    if (category === undefined) {
      throw new Error(`unknown category "${item}" for ${flag}; expected one of: ${ALL_SCANNER_CATEGORIES.join(", ")}`);
    }
    parsed.push(category);
  }
  return parsed;
}

function parseCategorySelection(): ReadonlySet<ScannerCategory> | undefined {
  const hasInclude = process.argv.includes("--categories");
  const hasSkip = process.argv.includes("--skip-categories");
  if (!hasInclude && !hasSkip) return undefined;
  const active = new Set<ScannerCategory>(
    hasInclude ? parseCategoryList(argValue("--categories") ?? "", "--categories") : ALL_SCANNER_CATEGORIES,
  );
  if (hasSkip) {
    for (const skipped of parseCategoryList(argValue("--skip-categories") ?? "", "--skip-categories")) {
      active.delete(skipped);
    }
  }
  return active;
}

function prepareCopy(dir: string): void {
  mkdirSync(path.join(dir, "formal"), { recursive: true });
  cpSync(path.join(ROOT, "src"), path.join(dir, "src"), { recursive: true });
  cpSync(path.join(ROOT, "formal/z3"), path.join(dir, "formal/z3"), { recursive: true, filter: (from) => !from.includes("__pycache__") });
  for (const file of ["package.json", "tsconfig.json"]) cpSync(path.join(ROOT, file), path.join(dir, file));
  symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
  symlinkSync(path.join(ROOT, "config"), path.join(dir, "config"), "dir");
}

function transpileFilter(mutants: Mutant[], originals: Map<string, string>): { live: Mutant[]; invalid: number; typeOnly: number } {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const baseline = new Map([...originals].map(([rel, text]) => [rel, transpiler.transformSync(text)]));
  const live: Mutant[] = [];
  let invalid = 0;
  let typeOnly = 0;
  for (const mutant of mutants) {
    let emitted: string;
    try {
      emitted = transpiler.transformSync(mutant.text);
    } catch {
      invalid++;
      continue;
    }
    if (emitted === baseline.get(mutant.rel)) typeOnly++;
    else live.push(mutant);
  }
  return { live, invalid, typeOnly };
}

function parseAnchorVerdicts(stdout: string): Map<string, string | null> {
  const parsed: unknown = JSON.parse(stdout);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("expected JSON object from anchor_mutants.py");
  }
  const map = new Map<string, string | null>();
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== null && typeof value !== "string") {
      throw new Error(`invalid anchor verdict for ${key}`);
    }
    map.set(key, value);
  }
  return map;
}

async function anchorVerdicts(python: string, mutants: Mutant[]): Promise<Map<string, string | null>> {
  const payload = JSON.stringify(mutants.map(({ id, rel, text }) => ({ id, rel, text })));
  const result = await run(python, ["formal/z3/anchor_mutants.py"], ROOT, payload, { ...process.env, PYTHONDONTWRITEBYTECODE: "1" });
  if (result.code !== 0) throw new Error(`anchor check failed:\n${result.stderr}${result.stdout}`);
  return parseAnchorVerdicts(result.stdout);
}

function oracleChains(targets: readonly MutationTarget[], replay: CertifiedReplay): Map<string, Oracle[]> {
  const full = replayOracle("z3-replay", replay);
  const gaps = gapSweepOracle(replay);
  const probes = astCheckOracle(replay);
  return new Map(
    targets.map((t) => [
      t.rel,
      t.slice.length > 0 ? [replayOracle("z3-replay", replay, t.slice), gaps, full, probes] : [gaps, full, probes],
    ]),
  );
}

function assertIsolatedRegularFile(dir: string, file: string): void {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`refusing to mutate non-regular file ${file}`);
  const rootReal = realpathSync(dir);
  const fileReal = realpathSync(file);
  if (!fileReal.startsWith(`${rootReal}${path.sep}`)) throw new Error(`refusing to mutate path outside ${rootReal}: ${fileReal}`);
}

async function verifyPristineOracles(dirs: string[], chains: Map<string, Oracle[]>, controlDir: string): Promise<void> {
  const seen = new Set<Oracle>();
  const checks: { rel: string; oracle: Oracle }[] = [];
  for (const [rel, oracles] of chains) {
    for (const oracle of oracles) {
      if (seen.has(oracle)) continue;
      seen.add(oracle);
      checks.push({ rel, oracle });
    }
  }
  let next = 0;
  const worker = async (dir: string): Promise<void> => {
    while (next < checks.length) {
      const check = checks[next];
      next += 1;
      if (check === undefined) return;
      const pristine = await judge(dir, [check.oracle], controlDir);
      if (pristine.killer !== null) {
        throw new Error(`pristine ${check.rel} disagrees with certified oracle ${pristine.killer}: ${pristine.detail}`);
      }
    }
  };
  await Promise.all(dirs.map(worker));
}

async function replayMutants(dirs: string[], mutants: Mutant[], chains: Map<string, Oracle[]>, controlDir: string) {
  const results = new Map<string, { killer: string | null; detail: string }>();
  let next = 0;
  const worker = async (dir: string): Promise<void> => {
    while (next < mutants.length) {
      const mutant = mutants[next];
      next += 1;
      if (mutant === undefined) return;
      const file = path.join(dir, mutant.rel);
      assertIsolatedRegularFile(dir, file);
      const original = readFileSync(file, "utf8");
      writeFileSync(file, mutant.text);
      try {
        results.set(mutant.id, await judge(dir, required(chains.get(mutant.rel), `oracle chain for ${mutant.rel}`), controlDir));
      } finally {
        writeFileSync(file, original);
      }
    }
  };
  await Promise.all(dirs.map(worker));
  return results;
}

async function main(): Promise<number> {
  const started = performance.now();
  const python = argValue("--python") ?? (existsSync(path.join(ROOT, "formal/.venv/bin/python")) ? "formal/.venv/bin/python" : "python3");
  const pythonPath = python.includes("/") && !path.isAbsolute(python) ? path.join(ROOT, python) : python;
  const onlyFilters = argValues("--only");
  const changedFrom = argValue("--changed-from");
  const verbose = process.argv.includes("--verbose");
  const cliCategories = parseCategorySelection();
  const shard = process.argv.includes("--shard") ? parseShardSpec(argValue("--shard") ?? "") : undefined;
  const defaultWorkers = availableParallelism() <= 4 ? availableParallelism() : Math.max(2, Math.min(12, availableParallelism() - 1));
  const workerCount = Number(argValue("--workers") ?? defaultWorkers);

  let targets: MutationTarget[];
  if (onlyFilters.length > 0) {
    targets = selectTargetsByOnlyFilters(onlyFilters, MUTATION_TARGETS);
  } else if (changedFrom !== undefined) {
    const changed = gitChangedFiles(ROOT, changedFrom);
    const reverse = buildReverseTaxImportGraph(ROOT);
    const selection = selectTargetsForChangedFiles(changed, MUTATION_TARGETS, reverse);
    targets = selection.targets;
    if (targets.length === 0) {
      console.log(`No mutation targets affected by ${changed.length} changed file(s) from ${changedFrom}; skipping.`);
      console.log("RESULT ok");
      return 0;
    }
    console.log(`selected ${targets.length} ${selection.reason} from ${changedFrom}: ${targets.map((t) => t.rel).join(", ")}`);
  } else {
    targets = [...MUTATION_TARGETS];
  }
  for (const t of targets) {
    const stat = lstatSync(path.join(ROOT, t.rel));
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`target ${t.rel} must be a regular file`);
  }
  const originals = new Map(targets.map((t) => [t.rel, readFileSync(path.join(ROOT, t.rel), "utf8")]));
  const generated = targets.flatMap((t) =>
    generateMutants(t.rel, required(originals.get(t.rel), `original ${t.rel}`), t.excludeFunctions, {
      excludeConstants: t.excludeConstants,
      categories: resolveTargetCategories(t, cliCategories),
    }),
  );
  assertUniqueEquivalenceKeys(generated);
  const { live: allLive, invalid, typeOnly } = transpileFilter(generated, originals);
  if (cliCategories === undefined) {
    assertLiveEquivalences(new Set(allLive.map(equivalenceKey)), targets.length === MUTATION_TARGETS.length ? undefined : new Set(originals.keys()));
  }
  const live =
    shard === undefined
      ? allLive
      : mutantsForShard(
          allLive,
          shard,
          equivalenceKey,
          (m) => equivalenceKey(m) in EQUIVALENT_MUTANTS,
          (m) => m.rel,
          (rel) => (AST_CHECK_KILL_CEILINGS[rel] ?? 0) * 2,
        );
  if (shard !== undefined) console.log(`shard ${shard.index}/${shard.count}: ${live.length} of ${allLive.length} live mutants`);
  if (live.length === 0 && allLive.length > 0) {
    console.log("RESULT ok");
    return 0;
  }
  const equivalentIds = new Set(live.filter((m) => equivalenceKey(m) in EQUIVALENT_MUTANTS).map((m) => m.id));
  console.log(`mutants: ${generated.length} generated, ${invalid} unparsable, ${typeOnly} type-only, ${live.length} live (${equivalentIds.size} declared equivalent)`);

  const scratch = mkdtempSync(path.join(tmpdir(), "taxharness-mutation-"));
  const cleanup = (): void => rmSync(scratch, { recursive: true, force: true });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      cleanup();
      process.exitCode = 130;
      process.kill(process.pid, signal);
    });
  }
  try {
    const dirs = Array.from({ length: Math.max(1, Math.min(workerCount, live.length)) }, (_, i) => path.join(scratch, `w${i}`));
    for (const dir of dirs) prepareCopy(dir);
    const controlDir = path.join(scratch, "control");
    prepareCopy(controlDir);
    const firstDir = required(dirs[0], "first worker dir");
    const [replay, anchors] = await Promise.all([certify(pythonPath, firstDir, scratch), anchorVerdicts(pythonPath, live)]);
    const chains = oracleChains(targets, replay);
    await verifyPristineOracles(dirs, chains, controlDir);
    const rows = Object.values(replay.certified).reduce((acc, list) => acc + list.length, 0);
    console.log(`oracle: ${rows} Z3-certified rows from ${REPLAY_RUNNER} and ${replay.gapCases.length} federal gap-sweep rows; pristine engine agrees`);
    const verdicts = await replayMutants(dirs, live, chains, controlDir);
    const outcomes: Outcome[] = live.map((mutant) => ({ mutant, ...required(verdicts.get(mutant.id), `verdict for ${mutant.id}`), anchor: anchors.get(mutant.id) ?? null }));
    const equivalents = outcomes.filter((o) => equivalentIds.has(o.mutant.id));
    const stale = equivalents.filter((o) => o.killer !== null);
    for (const o of stale) console.log(`STALE equivalent (now killed; remove it): ${equivalenceKey(o.mutant)}`);
    const runReport = reportMutationRun(
      outcomes.filter((o) => !equivalentIds.has(o.mutant.id)),
      equivalents,
      verbose,
      targets,
      AST_CHECK_KILL_CEILINGS,
    );
    const fullUnshardedSweep =
      shard === undefined && onlyFilters.length === 0 && changedFrom === undefined && cliCategories === undefined;
    const globalFloorErrors = fullUnshardedSweep
      ? checkGlobalKillRatchets(runReport.z3Certified, runReport.astCheckKills)
      : [];
    for (const err of globalFloorErrors) console.log(`GLOBAL RATCHET VIOLATION: ${err}`);
    for (const [rel, text] of originals) {
      if (readFileSync(path.join(ROOT, rel), "utf8") !== text) throw new Error(`${rel} changed during the run`);
    }
    console.log(`time: ${((performance.now() - started) / 1000).toFixed(1)}s with ${dirs.length} isolated worker copies; src/ untouched`);
    if (runReport.survivors > 0 || stale.length > 0 || runReport.ceilingViolations.length > 0 || globalFloorErrors.length > 0) {
      console.log(
        `FAIL mutant: ${runReport.survivors} live mutant(s) survived, ${stale.length} stale equivalence entries, ` +
          `${runReport.ceilingViolations.length} probe ceiling violation(s), ${globalFloorErrors.length} global ratchet violation(s)`,
      );
      return 2;
    }
    console.log("RESULT ok");
    return 0;
  } finally {
    cleanup();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
