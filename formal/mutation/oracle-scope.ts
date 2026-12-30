import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";
import { CERTIFIED_SIDECAR_RUNNERS } from "./oracles.ts";
import { buildStaticReachability } from "./reachability.ts";
import { buildReverseTaxImportGraph, selectTargetsForChangedFiles } from "./target-selection.ts";

export interface OracleScope {
  targets: MutationTarget[];
  sidecarIds: string[];
}

export function sidecarIdsForTargets(root: string, targets: readonly MutationTarget[]): string[] {
  const all = CERTIFIED_SIDECAR_RUNNERS.map((spec) => spec.id);
  if (targets.length === 0) return [];
  const reachability = buildStaticReachability(root, []);
  const needed = new Set(targets.flatMap((target) => reachability.reachableSidecarsFor?.(target.rel) ?? all));
  return all.filter((id) => needed.has(id));
}

export function oracleScopeForChangedFiles(root: string, changedFiles: readonly string[]): OracleScope {
  const { targets } = selectTargetsForChangedFiles(changedFiles, MUTATION_TARGETS, buildReverseTaxImportGraph(root));
  return { targets, sidecarIds: sidecarIdsForTargets(root, targets) };
}
