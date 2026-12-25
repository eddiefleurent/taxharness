import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  type AllowlistWave,
  checkAstCheckCeilingManifest,
  checkDocContent,
  checkGlobalKillRatchets,
  checkMutationFloors,
  evaluateCoverageManifest,
  type ManifestEvaluation,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
  UNCOVERED_ANCHORED_ALLOWLIST,
} from "./manifest-allowlist.ts";
import { assertUniqueEquivalenceKeys, equivalenceKey, generateMutants, MUTATION_TARGETS, type Mutant, selectTargetFunctions } from "./mutants.ts";
import { checkYearTableCoincidences } from "./year-coincidence-guards.ts";

export {
  AST_CHECK_KILL_CEILINGS,
  type AllowlistEntry,
  type AllowlistWave,
  checkAstCheckCeilingManifest,
  checkDocContent,
  checkEquivalenceCategoryCeilings,
  checkGlobalKillRatchets,
  checkMutationFloors,
  checkYearTableCoincidences,
  EQUIVALENCE_CATEGORY_CEILINGS,
  evaluateCoverageManifest,
  type ManifestEvaluation,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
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
  const out = execFileSync(python, ["-c", snippet], { cwd: repoRoot, encoding: "utf8" });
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
  const liveKeys = new Set<string>();
  const allGenerated: Mutant[] = [];
  for (const target of MUTATION_TARGETS) {
    const source = readFileSync(path.resolve(repoRoot, target.rel), "utf8");
    const pristineJs = transpiler.transformSync(source);
    const { discovered, selected, excluded } = selectTargetFunctions(target.rel, source, target.excludeFunctions);
    discoveredFunctionCount += discovered.length;
    mutatedFunctionCount += selected.length;
    excludedFunctionCount += excluded.length;
    const mutants = generateMutants(target.rel, source, target.excludeFunctions);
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
  for (const rel of docs) {
    const content = readFileSync(path.resolve(repoRoot, rel), "utf8");
    errors.push(...checkDocContent(rel, content, summary));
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
  const anchoredFiles = loadAnchoredFiles(python, repoRoot);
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
      console.error(`INVALID METADATA: ${rel} in UNCOVERED_ANCHORED_ALLOWLIST must specify non-empty wave and targetSlice`);
    }
    process.exit(1);
  }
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
  main();
}
