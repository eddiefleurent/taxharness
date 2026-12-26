import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import { CERTIFIED_SIDECAR_RUNNERS, REPLAY_RUNNER } from "./oracles.ts";
import { extractRuntimeRelativeImports, resolveModuleSpecifier } from "./reachability.ts";

const loadedTs: typeof ts = createRequire(import.meta.url)("typescript5");

export const REPLAY_FAILURE_BUDGET: Readonly<Record<string, { readonly failures: number; readonly reason: string }>> = {
  "formal/z3/bun_sync_business_loss_credit_rows.js": { failures: 1, reason: "rejects a row that names an unknown Form 5695 field" },
  "formal/z3/bun_sync_deduction_elections.js": { failures: 2, reason: "compares a certified row and rejects an unknown row kind" },
  "formal/z3/bun_sync_federal_gaps_sweep.js": { failures: 2, reason: "compares a certified row and rejects an unknown row kind" },
  "formal/z3/bun_sync_federal_state_allocations.js": { failures: 2, reason: "compares a certified row when run on its own and rejects an unknown row kind" },
  "formal/z3/bun_sync_federal_worksheets.js": { failures: 1, reason: "compares a certified row" },
  "formal/z3/bun_sync_form_collection_expansion.js": { failures: 1, reason: "compares a certified row when run on its own" },
  "formal/z3/bun_sync_runner_business_property.js": { failures: 1, reason: "stops a row that does not converge" },
  "formal/z3/bun_sync_runner_credits_forms.js": { failures: 1, reason: "passes on an engine error that the row does not expect" },
  "formal/z3/bun_sync_runner_individual_return.js": {
    failures: 2,
    reason: "stops a row that does not converge and passes on an engine error that the row does not expect",
  },
  "formal/z3/money_sync.js": { failures: 1, reason: "stops a row that does not converge" },
  "formal/z3/student_records_sync.js": { failures: 1, reason: "stops a row that does not converge" },
  "formal/z3/wash_index_sync.js": { failures: 1, reason: "stops a row that does not converge" },
};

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
        `${rel} can fail in ${found} places and ${allowed} are allowed. A hard-coded check in the replay counts its kills as certified. Return the value in a row and certify it with Z3.`,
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
