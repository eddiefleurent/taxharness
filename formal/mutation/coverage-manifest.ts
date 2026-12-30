import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertSupportedBun } from "./bun-version.ts";
import {
  assertLiveEquivalences,
  checkEquivalenceCategoryCeilings,
  EQUIVALENCE_CATEGORY_CEILINGS,
  EQUIVALENT_MUTANT_ENTRIES,
  EQUIVALENT_MUTANTS,
} from "./equivalent-mutants.ts";
import {
  AST_CHECK_KILL_CEILINGS,
  type AllowlistEntry,
  type AllowlistDomain,
  checkAstCheckCeilingManifest,
  checkDocContent,
  checkGlobalKillRatchets,
  checkMutationFloors,
  evaluateCoverageManifest,
  evaluateStateRoster,
  type ManifestEvaluation,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
  STATE_PENDING_CEILING_RELS,
  UNCOVERED_ANCHORED_ALLOWLIST,
} from "./manifest-allowlist.ts";
import {
  assertUniqueEquivalenceKeys,
  equivalenceKey,
  generateMutants,
  MUTATION_TARGETS,
  type Mutant,
  parseSourceFile,
  resolveTargetCategories,
  selectTargetConstants,
  selectTargetFunctions,
} from "./mutants.ts";
import {
  buildStaticReachability,
  evaluateTargetSliceReachability,
  REPLAY_SECTION_ROOTS,
} from "./reachability.ts";
import { checkReplayAssertions, replayRunnerFiles } from "./replay-assertion-guard.ts";
import { STATE_PENDING_ANCHORS } from "./state-mutation-roster.ts";
import { checkYearTableCoincidences } from "./year-coincidence-guards.ts";
import { evaluateZ3TargetManifest, loadZ3ManifestMetadata } from "./z3-manifest-check.ts";
import { Z3_TARGET_MANIFEST } from "./z3-target-manifest.ts";

export {
  AST_CHECK_KILL_CEILINGS,
  type AllowlistEntry,
  type AllowlistDomain,
  checkAstCheckCeilingManifest,
  checkDocContent,
  checkEquivalenceCategoryCeilings,
  checkGlobalKillRatchets,
  checkMutationFloors,
  checkYearTableCoincidences,
  EQUIVALENCE_CATEGORY_CEILINGS,
  evaluateCoverageManifest,
  evaluateStateRoster,
  type ManifestEvaluation,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
  STATE_PENDING_CEILING_RELS,
  UNCOVERED_ANCHORED_ALLOWLIST,
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function loadAnchoredFiles(python: string, repoRoot: string): string[] {
  const snippet = [
    "import json, sys",
    "sys.path.insert(0, 'formal/z3')",
    "from anchor_definitions import _ordered",
    "print(json.dumps(sorted(_ordered().keys())))",
  ].join("; ");
  const out = execFileSync(python, ["-S", "-c", snippet], { cwd: repoRoot, encoding: "utf8" });
  const parsed: unknown = JSON.parse(out);
  if (!isStringArray(parsed)) {
    throw new Error("anchor_definitions._ordered() did not return a JSON string array");
  }
  return parsed;
}

export function computeMutationSummary(repoRoot: string, anchoredFiles: readonly string[]): MutationSummary {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  let generatedCount = 0;
  let unparsableCount = 0;
  let typeOnlyCount = 0;
  let liveCount = 0;
  let equivalentCount = 0;
  let discoveredFunctionCount = 0;
  let mutatedFunctionCount = 0;
  let excludedFunctionCount = 0;
  let discoveredConstantCount = 0;
  let mutatedConstantCount = 0;
  let excludedConstantCount = 0;
  const liveKeys = new Set<string>();
  const allGenerated: Mutant[] = [];
  for (const target of MUTATION_TARGETS) {
    const source = readFileSync(path.resolve(repoRoot, target.rel), "utf8");
    const pristineJs = transpiler.transformSync(source);
    const sf = parseSourceFile(target.rel, source);
    const { discovered, selected, excluded } = selectTargetFunctions(target.rel, source, target.excludeFunctions, sf);
    discoveredFunctionCount += discovered.length;
    mutatedFunctionCount += selected.length;
    excludedFunctionCount += excluded.length;
    const constants = selectTargetConstants(target.rel, source, target.excludeConstants, sf);
    discoveredConstantCount += constants.discovered.length;
    mutatedConstantCount += constants.selected.length;
    excludedConstantCount += constants.excluded.length;
    const categories = resolveTargetCategories(target);
    const mutants = generateMutants(target.rel, source, target.excludeFunctions, {
      excludeConstants: target.excludeConstants,
      categories,
      existingSf: sf,
    });
    allGenerated.push(...mutants);
    generatedCount += mutants.length;
    for (const mutant of mutants) {
      let mutatedJs: string;
      try {
        mutatedJs = transpiler.transformSync(mutant.text);
      } catch {
        unparsableCount++;
        continue;
      }
      if (mutatedJs === pristineJs) {
        typeOnlyCount++;
        continue;
      }
      liveCount++;
      liveKeys.add(equivalenceKey(mutant));
      if (EQUIVALENT_MUTANTS[equivalenceKey(mutant)] !== undefined) {
        equivalentCount++;
      }
    }
  }
  if (unparsableCount > 0) {
    throw new Error(`AST mutant generator produced ${unparsableCount} unparsable mutant(s)`);
  }
  assertUniqueEquivalenceKeys(allGenerated);
  assertLiveEquivalences(liveKeys);
  const manifest = evaluateCoverageManifest(anchoredFiles);
  return {
    targetCount: manifest.targetCount,
    anchoredCount: manifest.anchoredCount,
    coveredAnchoredCount: manifest.coveredAnchoredCount,
    allowlistedCount: manifest.allowlistedCount,
    discoveredFunctionCount,
    mutatedFunctionCount,
    excludedFunctionCount,
    discoveredConstantCount,
    mutatedConstantCount,
    excludedConstantCount,
    generatedCount,
    unparsableCount,
    typeOnlyCount,
    liveCount,
    equivalentCount,
    killableLiveCount: liveCount - equivalentCount,
  };
}

export function checkMutationDocs(repoRoot: string, summary: MutationSummary): string[] {
  const docs = ["formal/README.md", "formal/TAX_PROOFS.md"];
  const errors: string[] = [];
  const ratchetBounds = {
    minZ3CertifiedKills: MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills,
    maxAstCheckKills: MUTATION_COVERAGE_FLOORS.maxAstCheckKills,
  };
  for (const rel of docs) {
    const content = readFileSync(path.resolve(repoRoot, rel), "utf8");
    errors.push(...checkDocContent(rel, content, summary, ratchetBounds));
  }
  return errors;
}

function parseArgs(argv: readonly string[]): { python: string; skipDocs: boolean } {
  let python = process.env.PYTHON ?? "formal/.venv/bin/python";
  let skipDocs = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--python") {
      const next = argv[++i];
      if (!next) throw new Error("--python requires a path");
      python = next;
    } else if (arg === "--skip-docs") {
      skipDocs = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { python, skipDocs };
}

function main(): void {
  const { python, skipDocs } = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const { anchoredFiles, stateAnchoredFiles, anchoredFileVerification, taskModules, pythonImports } = loadZ3ManifestMetadata(python, repoRoot);
  const manifest = evaluateCoverageManifest(anchoredFiles);
  console.log(
    `manifest: ${manifest.coveredAnchoredCount}/${manifest.anchoredCount} anchored modules in MUTATION_TARGETS ` +
      `(${manifest.targetCount} total targets, ${manifest.allowlistedCount} allowlisted)`,
  );
  if (!manifest.ok) {
    for (const rel of manifest.missingFromManifest) {
      console.error(`MISSING: ${rel} is anchored in formal/z3/anchor_definitions.py but not covered by MUTATION_TARGETS or the frozen allowlist`);
    }
    for (const rel of manifest.disallowedAllowlistAdditions) {
      console.error(`DISALLOWED: ${rel} is not in the frozen allowlist; newly anchored modules require MUTATION_TARGETS mutation coverage`);
    }
    for (const rel of manifest.redundantAllowlist) {
      console.error(`REDUNDANT: ${rel} is already in MUTATION_TARGETS; remove it from UNCOVERED_ANCHORED_ALLOWLIST`);
    }
    for (const rel of manifest.staleAllowlist) {
      console.error(`STALE: ${rel} is in UNCOVERED_ANCHORED_ALLOWLIST but not in formal/z3/anchor_definitions.py`);
    }
    for (const rel of manifest.duplicateAllowlist) {
      console.error(`DUPLICATE: ${rel} appears more than once in UNCOVERED_ANCHORED_ALLOWLIST`);
    }
    for (const rel of manifest.invalidAllowlistMetadata) {
      console.error(`INVALID METADATA: ${rel} in UNCOVERED_ANCHORED_ALLOWLIST must specify non-empty domain and targetSlice`);
    }
    process.exit(1);
  }
  const stateErrors = evaluateStateRoster(stateAnchoredFiles);
  if (stateErrors.length > 0) {
    for (const err of stateErrors) console.error(`STATE ROSTER: ${err}`);
    process.exit(1);
  }
  console.log(
    `state-roster: ${stateAnchoredFiles.length - STATE_PENDING_ANCHORS.length}/${stateAnchoredFiles.length} state anchors graduated ` +
      `(${STATE_PENDING_ANCHORS.length} pending)`,
  );
  const z3Manifest = evaluateZ3TargetManifest({ repoRoot, anchoredFileVerification, taskModules, pythonImports });
  if (!z3Manifest.ok) {
    for (const key of z3Manifest.invalidKeys) {
      console.error(`Z3 MANIFEST INVALID KEY: ${key} must be a canonical formal/z3/ file path`);
    }
    for (const key of z3Manifest.missingFiles) {
      console.error(`Z3 MANIFEST MISSING FILE: ${key} does not exist on disk`);
    }
    for (const key of z3Manifest.unmappedFiles) {
      console.error(`Z3 MANIFEST UNMAPPED FILE: ${key} exists on disk but is missing from Z3_TARGET_MANIFEST`);
    }
    for (const key of z3Manifest.emptyEntries) {
      console.error(`Z3 MANIFEST EMPTY ENTRY: ${key} must specify at least one target, "none", or "full-suite"`);
    }
    for (const { file, target } of z3Manifest.unknownTargets) {
      console.error(`Z3 MANIFEST UNKNOWN TARGET: ${file} references ${target}, which is not in MUTATION_TARGETS`);
    }
    for (const { file, target } of z3Manifest.duplicateTargets) {
      console.error(`Z3 MANIFEST DUPLICATE TARGET: ${file} lists ${target} more than once`);
    }
    for (const { runner, target } of z3Manifest.omittedRunnerTargets) {
      console.error(`Z3 MANIFEST OMITTED RUNNER TARGET: ${runner} imports or verifies ${target} but omits it from Z3_TARGET_MANIFEST`);
    }
    for (const { task, file, target } of z3Manifest.omittedTaskTargets) {
      console.error(`Z3 MANIFEST OMITTED TASK TARGET: ${file} (task ${task}) verifies ${target} but omits it from Z3_TARGET_MANIFEST`);
    }
    for (const { importer, imported, target } of z3Manifest.omittedPythonImportTargets) {
      console.error(
        `Z3 MANIFEST OMITTED PYTHON IMPORT TARGET: ${importer} imports ${imported}, which omits ${target} from Z3_TARGET_MANIFEST`,
      );
    }
    process.exit(1);
  }
  console.log(`z3-manifest: ${Object.keys(Z3_TARGET_MANIFEST).length} formal/z3/ entries validated`);
  const staticReachability = buildStaticReachability(repoRoot, Object.keys(REPLAY_SECTION_ROOTS));
  const sliceReachabilityErrors = evaluateTargetSliceReachability(MUTATION_TARGETS, staticReachability);
  if (sliceReachabilityErrors.length > 0) {
    for (const err of sliceReachabilityErrors) console.error(`SLICE REACHABILITY ERROR: ${err}`);
    process.exit(1);
  }
  console.log(`reachability: ${MUTATION_TARGETS.length} MUTATION_TARGETS slices statically verified`);
  const assertionErrors = checkReplayAssertions(repoRoot);
  if (assertionErrors.length > 0) {
    for (const err of assertionErrors) console.error(`HARD-CODED REPLAY CHECK: ${err}`);
    process.exit(1);
  }
  console.log(`replay: ${replayRunnerFiles(repoRoot).length} runner files hold no hard-coded checks`);
  const summary = computeMutationSummary(repoRoot, anchoredFiles);
  console.log(
    `summary: ${summary.targetCount} targets, ${summary.generatedCount} generated, ${summary.typeOnlyCount} type-only, ` +
      `${summary.liveCount} live (${summary.equivalentCount} declared equivalent, ${summary.killableLiveCount} killable)`,
  );
  const floorErrors = checkMutationFloors(summary);
  if (floorErrors.length > 0) {
    for (const err of floorErrors) console.error(`FLOOR REGRESSION: ${err}`);
    process.exit(1);
  }
  const probeCeilingErrors = checkAstCheckCeilingManifest();
  if (probeCeilingErrors.length > 0) {
    for (const err of probeCeilingErrors) console.error(`PROBE CEILING ERROR: ${err}`);
    process.exit(1);
  }
  const totalProbeCeiling = Object.values(AST_CHECK_KILL_CEILINGS).reduce((acc, value) => acc + value, 0);
  const zeroProbeModules = Object.values(AST_CHECK_KILL_CEILINGS).filter((value) => value === 0).length;
  console.log(
    `probes: ${MUTATION_TARGETS.length} targets bounded (${zeroProbeModules} at 0, sum ceiling ${totalProbeCeiling} <= ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills}, ` +
      `min Z3-certified floor ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills})`,
  );
  const categoryErrors = checkEquivalenceCategoryCeilings(EQUIVALENT_MUTANT_ENTRIES);
  if (categoryErrors.length > 0) {
    for (const err of categoryErrors) console.error(`EQUIVALENCE TIER CEILING: ${err}`);
    process.exit(1);
  }
  const coincidenceErrors = checkYearTableCoincidences();
  if (coincidenceErrors.length > 0) {
    for (const err of coincidenceErrors) console.error(`YEAR COINCIDENCE FAILURE: ${err}`);
    process.exit(1);
  }
  console.log(
    `equivalences: js-sort-quirk <= ${EQUIVALENCE_CATEGORY_CEILINGS["js-sort-quirk"]}, ` +
      `year-table-coincidence <= ${EQUIVALENCE_CATEGORY_CEILINGS["year-table-coincidence"]} (all parameter guards verified)`,
  );
  if (!skipDocs) {
    const docErrors = checkMutationDocs(repoRoot, summary);
    if (docErrors.length > 0) {
      for (const err of docErrors) console.error(`DOC MISMATCH: ${err}`);
      process.exit(2);
    }
    console.log("docs: formal/README.md and formal/TAX_PROOFS.md satisfy mutation coverage floors");
  }
  console.log("RESULT ok");
}

if (import.meta.main) {
  assertSupportedBun();
  main();
}
