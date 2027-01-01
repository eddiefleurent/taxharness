import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import { REPLAY_FAILURE_BUDGET } from "./mutation-limits.ts";
import { CERTIFIED_SIDECAR_RUNNERS, REPLAY_RUNNER } from "./oracles.ts";
import { extractRuntimeRelativeImports, resolveModuleSpecifier } from "./reachability.ts";

export { REPLAY_FAILURE_BUDGET };

const loadedTs: typeof ts = createRequire(import.meta.url)("typescript5");

const ASSERTION_MODULE_RE = /^(?:node:)?assert(?:\/strict)?$|^(?:bun:test|vitest)$/;
const PROCESS_EXITS = new Set(["process.exit", "process.abort", "process.reallyExit"]);

export function countReplayFailures(fileName: string, text: string): number {
  const sf = loadedTs.createSourceFile(fileName, text, loadedTs.ScriptTarget.Latest, true, loadedTs.ScriptKind.JS);
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (loadedTs.isThrowStatement(node)) count++;
    else if (loadedTs.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if (PROCESS_EXITS.has(callee) || callee === "Promise.reject" || callee === "console.assert") count++;
    } else if (loadedTs.isImportDeclaration(node) && loadedTs.isStringLiteral(node.moduleSpecifier)) {
      if (ASSERTION_MODULE_RE.test(node.moduleSpecifier.text)) count++;
    } else if (
      loadedTs.isBinaryExpression(node) &&
      node.operatorToken.kind === loadedTs.SyntaxKind.EqualsToken &&
      node.left.getText(sf) === "process.exitCode"
    ) {
      count++;
    }
    loadedTs.forEachChild(node, visit);
  };
  visit(sf);
  return count;
}

export function replayRunnerFiles(
  repoRoot: string,
  entries: readonly string[] = [REPLAY_RUNNER, ...CERTIFIED_SIDECAR_RUNNERS.map((spec) => spec.runnerPath)],
): string[] {
  const seen = new Set(entries);
  for (const rel of seen) {
    const text = readFileSync(path.resolve(repoRoot, rel), "utf8");
    for (const specifier of extractRuntimeRelativeImports(rel, text)) {
      const imported = resolveModuleSpecifier(repoRoot, rel, specifier);
      if (imported?.startsWith("formal/z3/")) seen.add(imported);
    }
  }
  return [...seen].sort();
}

export function checkReplayAssertions(
  repoRoot: string,
  budget: Readonly<Record<string, { readonly failures: number }>> = REPLAY_FAILURE_BUDGET,
  entries?: readonly string[],
): string[] {
  const errors: string[] = [];
  const files = replayRunnerFiles(repoRoot, entries);
  for (const rel of files) {
    const found = countReplayFailures(rel, readFileSync(path.resolve(repoRoot, rel), "utf8"));
    const allowed = budget[rel]?.failures ?? 0;
    if (found > allowed) {
      errors.push(
        `${rel} can fail in ${found} places and ${allowed} are allowed. A hard-coded check in the replay counts its kills as certified. Do not put parity throws, asserts, or process exits in bun_sync_runner*.js: emit the engine's direct values in a row and let Z3 verify them in formal/z3/*.py.`,
      );
    } else if (found < allowed) {
      errors.push(`${rel} can fail in ${found} places, so lower its REPLAY_FAILURE_BUDGET from ${allowed}.`);
    }
  }
  const reachable = new Set(files);
  for (const rel of Object.keys(budget)) {
    if (!reachable.has(rel)) errors.push(`${rel} is in REPLAY_FAILURE_BUDGET but the replay no longer runs it.`);
  }
  return errors;
}
