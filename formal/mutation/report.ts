import { AST_CHECK_KILL_CEILINGS } from "./manifest-allowlist.ts";
import { equivalenceKey, MUTATION_TARGETS, type Mutant, type MutationTarget } from "./mutants.ts";
import { CERTIFIED_SIDECAR_IDS } from "./oracles.ts";

export interface Outcome {
  mutant: Mutant;
  killer: string | null;
  detail: string;
  anchor: string | null;
}

export interface ModuleReportStats {
  rel: string;
  live: number;
  z3Replay: number;
  gapSweep: number;
  astCheck: number;
  anchored: number;
  anchorOnly: number;
  equiv: number;
  survived: number;
  astCheckCeiling?: number;
}

export interface ReportEvaluation {
  survivors: number;
  total: number;
  killed: number;
  z3Certified: number;
  astCheckKills: number;
  anchorOnlyTotal: number;
  ceilingViolations: string[];
  modules: ModuleReportStats[];
}

export interface ModuleSummaryCounts {
  rel: string;
  live: number;
  z3Replay: number;
  gapSweep: number;
  astCheck: number;
  equiv: number;
  survived: number;
}

export interface MutationShardSummary {
  version: 1;
  shard?: { index: number; count: number };
  fullSweep: boolean;
  staleEquivalents: number;
  modules: ModuleSummaryCounts[];
}

export function buildShardSummary(
  evaluation: ReportEvaluation,
  metadata: { shard?: { index: number; count: number }; fullSweep: boolean; staleEquivalents: number },
): MutationShardSummary {
  return {
    version: 1,
    ...(metadata.shard !== undefined ? { shard: { index: metadata.shard.index, count: metadata.shard.count } } : {}),
    fullSweep: metadata.fullSweep,
    staleEquivalents: metadata.staleEquivalents,
    modules: evaluation.modules.map(({ rel, live, z3Replay, gapSweep, astCheck, equiv, survived }) => ({
      rel,
      live,
      z3Replay,
      gapSweep,
      astCheck,
      equiv,
      survived,
    })),
  };
}

const pad = (value: string | number, width: number): string => String(value).padEnd(width);

export function evaluateReport(
  outcomes: Outcome[],
  equivalents: Outcome[],
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
  ceilings: Readonly<Record<string, number>> = AST_CHECK_KILL_CEILINGS,
): ReportEvaluation {
  let total = 0;
  let killed = 0;
  let z3Certified = 0;
  let astCheckKills = 0;
  let anchorOnlyTotal = 0;
  const ceilingViolations: string[] = [];
  const modules: ModuleReportStats[] = [];

  for (const { rel } of targets) {
    const mine = outcomes.filter((o) => o.mutant.rel === rel);
    if (mine.length === 0) continue;
    const by = (name: string) => mine.filter((o) => o.killer === name).length;
    const z3Replay = by("z3-replay");
    const gapSweep = mine.filter((o) => o.killer !== null && CERTIFIED_SIDECAR_IDS.has(o.killer)).length;
    const astCheck = by("ast-check");
    const anchorOnly = mine.filter((o) => o.killer === null && o.anchor !== null).length;
    const survived = mine.filter((o) => o.killer === null).length;
    const anchored = mine.filter((o) => o.anchor !== null).length;
    const equiv = equivalents.filter((o) => o.mutant.rel === rel).length;
    const ceiling = ceilings[rel];
    modules.push({
      rel,
      live: mine.length,
      z3Replay,
      gapSweep,
      astCheck,
      anchored,
      anchorOnly,
      equiv,
      survived,
      astCheckCeiling: ceiling,
    });
    if (ceiling === undefined) {
      ceilingViolations.push(`${rel}: missing ast-check kill ceiling in AST_CHECK_KILL_CEILINGS (observed ${astCheck} ast-check kill(s))`);
    } else if (!Number.isInteger(ceiling) || ceiling < 0) {
      ceilingViolations.push(`${rel}: invalid ast-check ceiling ${String(ceiling)} (must be a non-negative integer)`);
    } else if (astCheck > ceiling) {
      ceilingViolations.push(`${rel}: ast-check kills ${astCheck} exceeded shrink-only ceiling ${ceiling}`);
    }
    total += mine.length;
    killed += mine.length - survived;
    z3Certified += z3Replay + gapSweep;
    astCheckKills += astCheck;
    anchorOnlyTotal += anchorOnly;
  }

  return {
    survivors: total - killed,
    total,
    killed,
    z3Certified,
    astCheckKills,
    anchorOnlyTotal,
    ceilingViolations,
    modules,
  };
}

export function reportMutationRun(
  outcomes: Outcome[],
  equivalents: Outcome[],
  verbose: boolean,
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
  ceilings: Readonly<Record<string, number>> = AST_CHECK_KILL_CEILINGS,
): ReportEvaluation {
  const evaluation = evaluateReport(outcomes, equivalents, targets, ceilings);
  console.log(
    `\n${pad("module", 36)}${pad("live", 6)}${pad("z3-replay", 11)}${pad("gap-sweep", 11)}${pad("ast-check", 11)}${pad("ast-max", 9)}${pad("anchored", 10)}${pad("anchor-only", 13)}${pad("equiv", 7)}survived`,
  );
  for (const mod of evaluation.modules) {
    console.log(
      `${pad(mod.rel, 36)}${pad(mod.live, 6)}${pad(mod.z3Replay, 11)}${pad(mod.gapSweep, 11)}${pad(mod.astCheck, 11)}${pad(mod.astCheckCeiling ?? "-", 9)}${pad(mod.anchored, 10)}${pad(mod.anchorOnly, 13)}${pad(mod.equiv, 7)}${mod.survived}`,
    );
  }
  console.log(
    `\nkill rate: ${evaluation.killed}/${evaluation.total} live mutants (${evaluation.z3Certified} by certified Z3 replay, ${evaluation.astCheckKills} by isolated AST contract probes, ${evaluation.anchorOnlyTotal} anchor-only survivors)`,
  );
  const violatedRels = new Set(
    evaluation.modules
      .filter(
        (mod) =>
          mod.astCheckCeiling === undefined ||
          !Number.isInteger(mod.astCheckCeiling) ||
          mod.astCheckCeiling < 0 ||
          mod.astCheck > mod.astCheckCeiling,
      )
      .map((mod) => mod.rel),
  );
  for (const o of outcomes) {
    const showProbeRegression = o.killer === "ast-check" && violatedRels.has(o.mutant.rel);
    if (o.killer !== null && !verbose && !showProbeRegression) continue;
    const tag = o.killer !== null ? `killed[${o.killer}]` : o.anchor === null ? "SURVIVED" : "SURVIVED[anchor-only]";
    const { rel, line, fn, operator, before, after, lineText } = o.mutant;
    console.log(`${tag} ${rel}:${line} [${fn}] ${operator} \`${before}\` -> \`${after}\` :: ${lineText}${o.killer ? ` :: ${o.detail}` : ""}`);
    if (o.killer === null) console.log(`  key: ${JSON.stringify(equivalenceKey(o.mutant))}`);
  }
  for (const violation of evaluation.ceilingViolations) {
    console.log(`CEILING VIOLATION: ${violation}`);
  }
  return evaluation;
}

export function report(
  outcomes: Outcome[],
  equivalents: Outcome[],
  verbose: boolean,
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
): number {
  return reportMutationRun(outcomes, equivalents, verbose, targets).survivors;
}
