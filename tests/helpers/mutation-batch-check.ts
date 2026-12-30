import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import { generateMutants, MUTATION_TARGETS, resolveTargetCategories } from "../../formal/mutation/mutants.ts";

const tsMod: typeof ts = createRequire(import.meta.url)("typescript5");

export function syntaxErrorCount(rel: string, text: string): number {
  const sf = tsMod.createSourceFile(rel, text, tsMod.ScriptTarget.ESNext, false, tsMod.ScriptKind.TS) as ts.SourceFile & {
    parseDiagnostics?: readonly ts.Diagnostic[];
  };
  return (sf.parseDiagnostics ?? []).filter((d) => d.category === tsMod.DiagnosticCategory.Error).length;
}

export function checkMutationBatch(rels: readonly string[], root: string): { totalMutants: number; invalid: string[] } {
  let totalMutants = 0;
  const invalid: string[] = [];
  for (const target of MUTATION_TARGETS.filter(({ rel }) => rels.includes(rel))) {
    const source = readFileSync(path.resolve(root, target.rel), "utf8");
    const mutants = generateMutants(target.rel, source, target.excludeFunctions, {
      excludeConstants: target.excludeConstants,
      categories: resolveTargetCategories(target),
    });
    totalMutants += mutants.length;
    for (const mutant of mutants) if (syntaxErrorCount(target.rel, mutant.text) > 0) invalid.push(mutant.id);
  }
  return { totalMutants, invalid };
}
