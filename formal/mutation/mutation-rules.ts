import type { MutationTarget } from "./mutation-targets.ts";

export interface LimitSnapshot {
  readonly probeCeilings: Readonly<Record<string, number>>;
  readonly floors: Readonly<Record<string, number>>;
  readonly categoryCeilings: Readonly<Record<string, number>>;
  readonly replayFailures: Readonly<Record<string, number>>;
  readonly claimBudget: Readonly<Record<string, number>>;
}

export interface ModuleSnapshot {
  readonly target: MutationTarget;
  readonly functions: readonly string[];
  readonly schemaConstants: ReadonlySet<string>;
}

export interface TreeSnapshot {
  readonly limits: LimitSnapshot;
  readonly modules: ReadonlyMap<string, ModuleSnapshot>;
}

export interface HeadFacts {
  readonly files: ReadonlySet<string>;
  readonly functionHomes: ReadonlyMap<string, readonly string[]>;
  readonly killable: number;
  readonly missingMutants: readonly string[];
  readonly claims: ReadonlySet<string>;
}

const SHRINK_ONLY = ["maxAstCheckKills", "maxAllowlistedCount"] as const;

function risen(before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>): [string, number, number][] {
  return Object.entries(after)
    .map(([name, value]): [string, number, number] => [name, before[name] ?? 0, value])
    .filter(([, old, value]) => value > old);
}

function dropped(before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>): [string, number, number][] {
  return Object.entries(before)
    .map(([name, old]): [string, number, number] => [name, old, after[name] ?? 0])
    .filter(([, old, value]) => !(value >= old));
}

function floorErrors(main: TreeSnapshot, head: TreeSnapshot, facts: HeadFacts): string[] {
  const errors: string[] = [];
  const before = main.limits.floors;
  const after = head.limits.floors;
  for (const name of SHRINK_ONLY) {
    if (!((after[name] ?? Number.NaN) <= (before[name] ?? 0))) errors.push(`${name} rises from ${before[name]} to ${after[name]}. This limit may only go down.`);
  }
  const deletedTargets = [...main.modules.keys()].filter((rel) => !facts.files.has(rel)).length;
  const allowed: Record<string, number> = {
    killableLiveCount: facts.killable,
    minZ3CertifiedKills: facts.killable - (after.maxAstCheckKills ?? 0),
    targetCount: (before.targetCount ?? 0) - deletedTargets,
    coveredAnchoredCount: (before.coveredAnchoredCount ?? 0) - deletedTargets,
  };
  for (const [name, floor] of Object.entries(before)) {
    if (SHRINK_ONLY.some((other) => other === name)) continue;
    const lowest = Math.min(floor, allowed[name] ?? floor);
    if (!((after[name] ?? Number.NaN) >= lowest)) {
      errors.push(`${name} drops from ${floor} to ${after[name]}. The tax code in this change supports ${lowest}, so the floor can't go below that.`);
    }
  }
  return errors;
}

function targetErrors(main: TreeSnapshot, head: TreeSnapshot, facts: HeadFacts): string[] {
  const errors: string[] = [];
  for (const [rel, before] of main.modules) {
    const after = head.modules.get(rel);
    if (after === undefined && facts.files.has(rel)) errors.push(`${rel} leaves MUTATION_TARGETS but the file is still there.`);
    const excluded = new Set(Object.keys(before.target.excludeFunctions ?? {}));
    const kept = new Set(after?.functions ?? []);
    for (const name of before.functions) {
      if (excluded.has(name) || kept.has(name)) continue;
      const homes = facts.functionHomes.get(name) ?? [];
      if (homes.length > 0 && !homes.some((home) => head.modules.has(home))) {
        errors.push(`${name} moves out of ${rel} into ${homes.join(", ")}, which no mutation target covers. Add that file to MUTATION_TARGETS.`);
      }
    }
  }
  for (const [rel, after] of head.modules) {
    const before = main.modules.get(rel)?.target;
    for (const name of Object.keys(after.target.excludeFunctions ?? {})) {
      if (!Object.hasOwn(before?.excludeFunctions ?? {}, name)) errors.push(`${rel} newly excludes the function ${name} from mutation. Certify it with replay rows.`);
    }
    for (const name of Object.keys(after.target.excludeConstants ?? {})) {
      if (Object.hasOwn(before?.excludeConstants ?? {}, name) || after.schemaConstants.has(name)) continue;
      errors.push(`${rel} newly excludes the constant ${name} from mutation. Only a Zod schema may be excluded.`);
    }
    for (const category of after.target.disabledCategories ?? []) {
      if (!before?.disabledCategories?.includes(category)) errors.push(`${rel} newly turns off ${category} mutants.`);
    }
  }
  return errors;
}

function replayFailureErrors(before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>, files: ReadonlySet<string>): string[] {
  const total = (budget: Readonly<Record<string, number>>): number => Object.values(budget).reduce((sum, value) => sum + value, 0);
  const errors: string[] = [];
  for (const [rel, old, value] of risen(before, after)) {
    const renamed = !Object.hasOwn(before, rel) && Object.entries(before).some(([gone, count]) => !files.has(gone) && count >= value);
    if (!renamed) errors.push(`REPLAY_FAILURE_BUDGET for ${rel} rises from ${old} to ${value}. Return the value in a row and certify it with Z3.`);
  }
  if (errors.length === 0 && total(after) > total(before)) errors.push(`REPLAY_FAILURE_BUDGET rises from ${total(before)} to ${total(after)} in total.`);
  return errors;
}

export function compareRules(main: TreeSnapshot, head: TreeSnapshot, facts: HeadFacts): string[] {
  return [
    ...risen(main.limits.probeCeilings, head.limits.probeCeilings).map(
      ([rel, old, value]) => `AST_CHECK_KILL_CEILINGS for ${rel} rises from ${old} to ${value}. Certify the mutants with replay rows.`,
    ),
    ...floorErrors(main, head, facts),
    ...risen(main.limits.categoryCeilings, head.limits.categoryCeilings).map(
      ([name, old, value]) => `EQUIVALENCE_CATEGORY_CEILINGS for ${name} rises from ${old} to ${value}.`,
    ),
    ...replayFailureErrors(main.limits.replayFailures, head.limits.replayFailures, facts.files),
    ...dropped(main.limits.claimBudget, head.limits.claimBudget).map(([name, old, value]) => `CLAIM_BUDGET.${name} drops from ${old} to ${value}.`),
    ...targetErrors(main, head, facts),
    ...facts.missingMutants.slice(0, 20).map((key) => `The mutant generator on main finds ${key} and this change's generator does not.`),
    ...(facts.missingMutants.length > 20 ? [`The generator loses ${facts.missingMutants.length} mutants in total.`] : []),
  ];
}

export function disprovedClaimErrors(finds: readonly { key: string; input: string }[], claims: ReadonlySet<string>): string[] {
  return finds
    .filter((find) => claims.has(find.key))
    .map((find) => `A nightly run disproved a harmless claim that is still declared: ${find.key}\n  Input: ${find.input.slice(0, 2_000)}\n  Remove the claim and certify the mutant with a replay row.`);
}

export function canUseFastPath(
  changed: readonly string[] | null,
  targets: readonly Pick<MutationTarget, "rel">[],
  ownRoot: string,
  currentRoot: string,
  delegated = false,
): boolean {
  if (delegated || changed === null || ownRoot !== currentRoot) return false;
  const targetRels = new Set(targets.map((target) => target.rel));
  return !changed.some((file) => file.startsWith("formal/mutation/") || targetRels.has(file));
}
