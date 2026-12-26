import {
  ALL_SCANNER_CATEGORIES,
  type AstScanOptions,
  collectAstEdits,
  type DiscoveredConstant,
  type DiscoveredFunction,
  discoverTopLevelConstants,
  discoverTopLevelFunctions,
  parseSourceFile,
  type ScannerCategory,
} from "./ast-mutants.ts";
import { MUTATION_TARGETS, type MutationTarget } from "./mutation-targets.ts";

export {
  ALL_SCANNER_CATEGORIES,
  type AstEdit,
  type AstScanOptions,
  collectAstEdits,
  type DiscoveredConstant,
  type DiscoveredFunction,
  discoverTopLevelConstants,
  discoverTopLevelFunctions,
  parseSourceFile,
  type ScannerCategory,
} from "./ast-mutants.ts";
export { MUTATION_TARGETS, type MutationTarget };

export interface GenerateMutantsOptions {
  excludeConstants?: Readonly<Record<string, string>>;
  categories?: ReadonlySet<ScannerCategory>;
  existingSf?: ReturnType<typeof parseSourceFile>;
}

export interface Mutant {
  id: string;
  rel: string;
  fn: string;
  at: number;
  line: number;
  operator: string;
  before: string;
  after: string;
  lineText: string;
  occurrence: number;
  text: string;
}

export function resolveTargetCategories(
  target: Pick<MutationTarget, "disabledCategories">,
  baseCategories?: ReadonlySet<ScannerCategory>,
): ReadonlySet<ScannerCategory> | undefined {
  if (baseCategories === undefined && (!target.disabledCategories || target.disabledCategories.length === 0)) {
    return undefined;
  }
  const active = new Set<ScannerCategory>(baseCategories ?? ALL_SCANNER_CATEGORIES);
  for (const disabled of target.disabledCategories ?? []) {
    active.delete(disabled);
  }
  return active;
}

export function selectTargetFunctions(
  rel: string,
  source: string,
  excludeFunctions?: Readonly<Record<string, string>>,
  existingSf?: ReturnType<typeof parseSourceFile>,
): { discovered: DiscoveredFunction[]; selected: DiscoveredFunction[]; excluded: DiscoveredFunction[] } {
  const sf = existingSf ?? parseSourceFile(rel, source);
  const discovered = discoverTopLevelFunctions(rel, source, sf);
  const discoveredNames = new Set(discovered.map((fn) => fn.name));
  if (excludeFunctions) {
    for (const [name, reason] of Object.entries(excludeFunctions)) {
      if (!discoveredNames.has(name)) {
        throw new Error(`stale excludeFunctions entry in ${rel}: ${name} is not a top-level function`);
      }
      if (reason.trim().length === 0) {
        throw new Error(`missing justification for excludeFunctions entry ${rel}:${name}`);
      }
    }
  }
  const excludedSet = new Set(Object.keys(excludeFunctions ?? {}));
  const selected = discovered.filter((fn) => !excludedSet.has(fn.name));
  const excluded = discovered.filter((fn) => excludedSet.has(fn.name));
  return { discovered, selected, excluded };
}

export function selectTargetConstants(
  rel: string,
  source: string,
  excludeConstants?: Readonly<Record<string, string>>,
  existingSf?: ReturnType<typeof parseSourceFile>,
): { discovered: DiscoveredConstant[]; selected: DiscoveredConstant[]; excluded: DiscoveredConstant[] } {
  const sf = existingSf ?? parseSourceFile(rel, source);
  const discovered = discoverTopLevelConstants(rel, source, sf);
  const discoveredNames = new Set(discovered.map((c) => c.name));
  if (excludeConstants) {
    for (const [name, reason] of Object.entries(excludeConstants)) {
      if (!discoveredNames.has(name)) {
        throw new Error(`stale excludeConstants entry in ${rel}: ${name} is not a top-level constant`);
      }
      if (reason.trim().length === 0) {
        throw new Error(`missing justification for excludeConstants entry ${rel}:${name}`);
      }
    }
  }
  const excludedSet = new Set(Object.keys(excludeConstants ?? {}));
  const selected = discovered.filter((c) => !excludedSet.has(c.name));
  const excluded = discovered.filter((c) => excludedSet.has(c.name));
  return { discovered, selected, excluded };
}

export function generateMutants(
  rel: string,
  source: string,
  excludeFunctions?: Readonly<Record<string, string>>,
  options?: GenerateMutantsOptions,
): Mutant[] {
  const sf = options?.existingSf ?? parseSourceFile(rel, source);
  const scanOptions: AstScanOptions | undefined = options?.categories ? { categories: options.categories } : undefined;
  const enableDefaultParams = options?.categories === undefined || options.categories.has("default-params");
  const enableModuleConstants = options?.categories === undefined || options.categories.has("module-constants");
  const { selected } = selectTargetFunctions(rel, source, excludeFunctions, sf);
  const mutants: Mutant[] = [];
  const lines = source.split("\n");

  const appendEdits = (scopeName: string, edits: ReturnType<typeof collectAstEdits>): void => {
    edits.sort((a, b) => a.at - b.at || a.operator.localeCompare(b.operator));
    for (const edit of edits) {
      const line = source.slice(0, edit.at).split("\n").length;
      const text = source.slice(0, edit.at) + edit.after + source.slice(edit.at + edit.before.length);
      mutants.push({
        id: `${rel}:${line}:${edit.operator}:${edit.before}->${edit.after}`,
        rel,
        fn: scopeName,
        at: edit.at,
        line,
        operator: edit.operator,
        before: edit.before,
        after: edit.after,
        lineText: (lines[line - 1] ?? "").trim(),
        occurrence: 1,
        text,
      });
    }
  };

  for (const fn of selected) {
    const edits = collectAstEdits(sf, source, fn.body, scanOptions);
    if (enableDefaultParams) {
      for (const param of fn.parameters) {
        if (param.initializer) {
          edits.push(...collectAstEdits(sf, source, param.initializer, scanOptions));
        }
      }
    }
    appendEdits(fn.name, edits);
  }

  if (enableModuleConstants) {
    const { selected: selectedConstants } = selectTargetConstants(rel, source, options?.excludeConstants, sf);
    for (const constant of selectedConstants) {
      const edits = collectAstEdits(sf, source, constant.initializer, scanOptions);
      appendEdits(constant.name, edits);
    }
  }
  const seenId = new Map<string, number>();
  const seenKey = new Map<string, number>();
  for (const mutant of mutants) {
    const idCount = (seenId.get(mutant.id) ?? 0) + 1;
    seenId.set(mutant.id, idCount);
    if (idCount > 1) mutant.id = `${mutant.id}#${idCount}`;
    const baseKey = `${mutant.rel}|${mutant.fn}|${mutant.lineText}|${mutant.before}->${mutant.after}`;
    const keyCount = (seenKey.get(baseKey) ?? 0) + 1;
    seenKey.set(baseKey, keyCount);
    mutant.occurrence = keyCount;
  }
  return mutants;
}

export function equivalenceKey(mutant: Mutant): string {
  return `${mutant.rel}|${mutant.fn}|${mutant.lineText}|${mutant.before}->${mutant.after}#${mutant.occurrence}`;
}

export function assertUniqueEquivalenceKeys(mutants: readonly Mutant[]): void {
  const seen = new Map<string, Mutant>();
  const collisions: string[] = [];
  for (const mutant of mutants) {
    const key = equivalenceKey(mutant);
    const prior = seen.get(key);
    if (prior) {
      collisions.push(`${key} (lines ${prior.line} and ${mutant.line})`);
    } else {
      seen.set(key, mutant);
    }
  }
  if (collisions.length > 0) {
    throw new Error(`DUPLICATE equivalenceKey(s):\n${collisions.join("\n")}`);
  }
}
