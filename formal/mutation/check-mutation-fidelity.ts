#!/usr/bin/env bun
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertSupportedBun } from "./bun-version.ts";
import { checkClaims, type ClaimReport, DEFAULT_CLAIM_SEED, reportWithFallbacks, scaleBudget } from "./claim-check.ts";
import { readClaimFinds, writeClaimFinds } from "./claim-finds.ts";
import { assertLiveEquivalences, EQUIVALENT_MUTANTS } from "./equivalent-mutants.ts";
import { AST_CHECK_KILL_CEILINGS, checkGlobalKillRatchets } from "./manifest-allowlist.ts";
import { mergeBase, runMainsJudge, withTree } from "./main-judge.ts";
import { CLAIM_BUDGET } from "./mutation-limits.ts";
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
import { sidecarIdsForTargets } from "./oracle-scope.ts";
import {
  CERTIFIED_SIDECAR_RUNNERS,
  type CertifiedReplay,
  certify,
  loadReplayCapture,
  REPLAY_RUNNER,
  resolveOracleCapturePaths,
  run,
} from "./oracles.ts";
import { buildStaticReachability, SLOW_SECTIONS } from "./reachability.ts";
import { buildShardSummary, type MutationShardSummary, type Outcome, reportMutationRun } from "./report.ts";
import { parseShardSpec } from "../../scripts/verify/shard-spec.ts";
import { DEFAULT_HOT_MODULE_SPLIT_RATIO, estimateModuleCost, mutantsForShard } from "./shard.ts";
import { buildReverseTaxImportGraph, gitChangedFiles, selectTargetsByOnlyFilters, selectTargetsForChangedFiles } from "./target-selection.ts";
import { runPersistentMutationEvaluation } from "./worker-pool.ts";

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

async function resolveCertifiedOracles(
  pythonPath: string,
  firstDir: string,
  scratch: string,
  sidecarIds: readonly string[],
  oracleDir?: string,
): Promise<{ replay: CertifiedReplay; replayPath: string; gapPath: string; sidecarPaths: Record<string, string>; fromCaptureDir?: string }> {
  if (oracleDir !== undefined && oracleDir.length > 0) {
    const resolvedDir = path.resolve(oracleDir);
    const { replayPath, gapPath, sidecarPaths } = resolveOracleCapturePaths(resolvedDir, sidecarIds);
    const loaded = loadReplayCapture(replayPath, gapPath, sidecarPaths);
    if (loaded !== null) {
      return { replay: loaded, replayPath, gapPath, sidecarPaths, fromCaptureDir: resolvedDir };
    }
  }
  const replay = await certify(pythonPath, firstDir, scratch, sidecarIds);
  return {
    replay,
    ...resolveOracleCapturePaths(scratch, sidecarIds),
  };
}

function writeSummaryIfRequested(summaryOut: string | undefined, summary: MutationShardSummary): void {
  if (summaryOut === undefined) return;
  mkdirSync(path.dirname(summaryOut), { recursive: true });
  writeFileSync(summaryOut, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
}

async function claimsAddedSince(baseRef: string | undefined): Promise<ReadonlySet<string>> {
  if (baseRef === undefined) return new Set();
  const main = await withTree(ROOT, mergeBase(ROOT, baseRef), null, async (dir) => {
    const module: { EQUIVALENT_MUTANTS: Record<string, string> } = await import(path.join(dir, "formal/mutation/equivalent-mutants.ts"));
    return module.EQUIVALENT_MUTANTS;
  });
  return new Set(Object.keys(EQUIVALENT_MUTANTS).filter((key) => !Object.hasOwn(main, key)));
}

async function testClaims(claimed: readonly Mutant[], replayPath: string, workers: number): Promise<ClaimReport> {
  const seed = Number(argValue("--claim-seed") ?? DEFAULT_CLAIM_SEED);
  if (!Number.isSafeInteger(seed)) throw new Error("--claim-seed requires a whole number");
  const budget = scaleBudget(CLAIM_BUDGET, Number(argValue("--claim-scale") ?? 1));
  const started = performance.now();
  const saved = readClaimFinds(argValue("--claim-finds-in"));
  const added = await claimsAddedSince(argValue("--changed-from"));
  const report = reportWithFallbacks(await checkClaims(claimed, { root: ROOT, replayPath, workers, budget, seed, saved, added }), seed);
  for (const error of report.errors) console.log(error);
  console.log(`${report.summary} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
  const findsOut = argValue("--claim-finds-out");
  if (findsOut !== undefined) writeClaimFinds(path.resolve(findsOut), report.finds);
  return report;
}

async function main(): Promise<number> {
  const started = performance.now();
  const python = argValue("--python") ?? (existsSync(path.join(ROOT, "formal/.venv/bin/python")) ? "formal/.venv/bin/python" : "python3");
  const pythonPath = python.includes("/") && !path.isAbsolute(python) ? path.join(ROOT, python) : python;
  const onlyFilters = argValues("--only");
  const changedFrom = argValue("--changed-from");
  if (changedFrom !== undefined) {
    const delegated = await runMainsJudge(ROOT, "formal/mutation/check-mutation-fidelity.ts", changedFrom, process.argv.slice(2));
    if (delegated !== null) return delegated;
  }
  const oracleDir = argValue("--oracle-dir") ?? process.env.TAXHARNESS_ORACLE_CAPTURE_DIR;
  const verbose = process.argv.includes("--verbose");
  const cliCategories = parseCategorySelection();
  const shard = process.argv.includes("--shard") ? parseShardSpec(argValue("--shard") ?? "") : undefined;
  const summaryOutFlag = process.argv.includes("--summary-out");
  const summaryOutRaw = summaryOutFlag ? argValue("--summary-out") : process.env.TAXHARNESS_MUTATION_SUMMARY_OUT || undefined;
  if (summaryOutFlag && (summaryOutRaw === undefined || summaryOutRaw.trim().length === 0)) {
    throw new Error("--summary-out requires a non-empty file path");
  }
  const summaryOut = summaryOutRaw !== undefined ? path.resolve(summaryOutRaw) : undefined;
  const fullSweepRequested = onlyFilters.length === 0 && changedFrom === undefined && cliCategories === undefined;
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
      writeSummaryIfRequested(summaryOut, {
        version: 1,
        ...(shard !== undefined ? { shard: { index: shard.index, count: shard.count } } : {}),
        fullSweep: false,
        staleEquivalents: 0,
        modules: [],
      });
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
  const slowSectionList = [...SLOW_SECTIONS];
  const staticReachability = shard !== undefined ? buildStaticReachability(ROOT, slowSectionList) : undefined;
  const live =
    shard === undefined
      ? allLive
      : mutantsForShard(
          allLive,
          shard,
          equivalenceKey,
          (m) => equivalenceKey(m) in EQUIVALENT_MUTANTS,
          (m) => m.rel,
          undefined,
          {
            moduleCost: (rel, liveCount, equivCount) =>
              estimateModuleCost({
                liveCount,
                equivCount,
                astCheckCeiling: AST_CHECK_KILL_CEILINGS[rel] ?? 0,
                slowSectionCount: staticReachability?.reachableSectionsFor(rel, slowSectionList).length ?? 0,
                reloadFanOut: staticReachability?.reloadFilesFor(rel).length ?? 0,
              }),
            splitBudgetRatio: DEFAULT_HOT_MODULE_SPLIT_RATIO,
          },
        );
  if (shard !== undefined) console.log(`shard ${shard.index}/${shard.count}: ${live.length} of ${allLive.length} live mutants`);
  if (live.length === 0 && allLive.length > 0) {
    writeSummaryIfRequested(summaryOut, {
      version: 1,
      ...(shard !== undefined ? { shard: { index: shard.index, count: shard.count } } : {}),
      fullSweep: fullSweepRequested,
      staleEquivalents: 0,
      modules: [],
    });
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
    const [{ replay, replayPath, gapPath, sidecarPaths, fromCaptureDir }, anchors] = await Promise.all([
      resolveCertifiedOracles(pythonPath, firstDir, scratch, sidecarIdsForTargets(ROOT, targets), oracleDir),
      anchorVerdicts(pythonPath, live),
    ]);
    const liveRels = new Set(live.map((m) => m.rel));
    const activeTargets = targets.filter((t) => liveRels.has(t.rel));
    const rows = Object.values(replay.certified).reduce((acc, list) => acc + list.length, 0);
    const verdicts = await runPersistentMutationEvaluation(
      { dirs, controlDir, replayPath, gapPath, sidecarPaths, replay, activeTargets },
      live,
    );
    const sidecarSummary = CERTIFIED_SIDECAR_RUNNERS.map(
      (spec) => `${replay.sidecarCases?.[spec.id]?.length ?? 0} ${spec.id}`,
    ).join(", ");
    const oracleSource = fromCaptureDir !== undefined ? ` loaded from ${fromCaptureDir}` : "";
    console.log(`oracle: ${rows} Z3-certified rows from ${REPLAY_RUNNER} and sidecar rows (${sidecarSummary})${oracleSource}; pristine engine agrees`);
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
    const fullUnshardedSweep = shard === undefined && fullSweepRequested;
    const globalFloorErrors = fullUnshardedSweep
      ? checkGlobalKillRatchets(runReport.z3Certified, runReport.astCheckKills)
      : [];
    writeSummaryIfRequested(
      summaryOut,
      buildShardSummary(runReport, {
        ...(shard !== undefined ? { shard: { index: shard.index, count: shard.count } } : {}),
        fullSweep: fullSweepRequested,
        staleEquivalents: stale.length,
      }),
    );
    const claims = await testClaims(
      live.filter((m) => equivalentIds.has(m.id)),
      replayPath,
      dirs.length,
    );
    for (const err of globalFloorErrors) console.log(`GLOBAL RATCHET VIOLATION: ${err}`);
    for (const [rel, text] of originals) {
      if (readFileSync(path.join(ROOT, rel), "utf8") !== text) throw new Error(`${rel} changed during the run`);
    }
    console.log(`time: ${((performance.now() - started) / 1000).toFixed(1)}s with ${dirs.length} isolated worker copies; src/ untouched`);
    if (runReport.survivors > 0 || stale.length > 0 || runReport.ceilingViolations.length > 0 || globalFloorErrors.length > 0 || claims.errors.length > 0) {
      console.log(
        `FAIL mutant: ${runReport.survivors} live mutant(s) survived, ${stale.length} stale equivalence entries, ` +
          `${runReport.ceilingViolations.length} probe ceiling violation(s), ${globalFloorErrors.length} global ratchet violation(s), ` +
          `${claims.errors.length} harmless claim problem(s)`,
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
    assertSupportedBun();
    process.exitCode = await main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
