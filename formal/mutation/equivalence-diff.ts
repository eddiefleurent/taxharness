import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import { mergeBase, withTree } from "./main-judge.ts";

const compiler: typeof ts = createRequire(import.meta.url)("typescript5");
const EQUIVALENCE_FILE = /^formal\/mutation\/equivalent-mutants[^/]*\.ts$/;
const ENTRY_MAP_NAME = /^EQUIVALENT_MUTANTS?_[A-Z_]+$/;

export function isEquivalenceFile(rel: string): boolean {
  return EQUIVALENCE_FILE.test(rel);
}

function isTextNode(node: ts.Node): boolean {
  return compiler.isStringLiteralLike(node) || compiler.isTemplateExpression(node);
}

function isDataEntry(property: ts.ObjectLiteralElementLike): boolean {
  if (!compiler.isPropertyAssignment(property)) return false;
  const value = property.initializer;
  if (!compiler.isCallExpression(value) || !compiler.isIdentifier(value.expression)) return false;
  return value.arguments.every((arg) => isTextNode(arg) || compiler.isIdentifier(arg));
}

function textConstantName(statement: ts.Statement): string | null {
  if (!compiler.isVariableStatement(statement) || statement.modifiers !== undefined) return null;
  const [declaration, ...others] = statement.declarationList.declarations;
  if (others.length > 0 || declaration?.initializer === undefined || !compiler.isIdentifier(declaration.name)) return null;
  return isTextNode(declaration.initializer) ? declaration.name.text : null;
}

function logicOf(statement: ts.Statement, source: ts.SourceFile): { text: string; uses: ts.Node[] } {
  if (compiler.isVariableStatement(statement)) {
    const [declaration, ...others] = statement.declarationList.declarations;
    const value = declaration?.initializer;
    if (others.length === 0 && declaration && value && compiler.isObjectLiteralExpression(value) && ENTRY_MAP_NAME.test(declaration.name.getText(source))) {
      const kept = value.properties.filter((property) => !isDataEntry(property));
      return { text: [declaration.name, ...kept].map((node) => node.getText(source)).join("\n"), uses: [...kept] };
    }
  }
  return { text: statement.getText(source), uses: [statement] };
}

export function equivalenceLogic(rel: string, text: string): string {
  const source = compiler.createSourceFile(rel, text, compiler.ScriptTarget.Latest, true);
  const logic = source.statements.filter((statement) => textConstantName(statement) === null).map((statement) => logicOf(statement, source));
  const used = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (compiler.isIdentifier(node)) used.add(node.text);
    compiler.forEachChild(node, visit);
  };
  for (const part of logic) part.uses.forEach(visit);
  const usedConstants = source.statements.filter((statement) => used.has(textConstantName(statement) ?? ""));
  return [...usedConstants.map((statement) => statement.getText(source)), ...logic.map((part) => part.text)].join("\n");
}

interface EquivalenceEntryData {
  readonly category: string;
  readonly reason: string;
}

interface EquivalenceModule {
  readonly EQUIVALENT_MUTANT_ENTRIES: Readonly<Record<string, EquivalenceEntryData>>;
}

function entrySignatures(entries: Readonly<Record<string, EquivalenceEntryData>>): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, `${entry.category}\u0000${entry.reason}`]));
}

export function loadEquivalences(root: string, ref: string): Promise<Record<string, string>> {
  return withTree(root, ref, null, async (dir) => {
    const module: { EQUIVALENT_MUTANTS: Record<string, string> } = await import(path.join(dir, "formal/mutation/equivalent-mutants.ts"));
    return module.EQUIVALENT_MUTANTS;
  });
}

export function loadEquivalenceSignatures(root: string, ref: string): Promise<Record<string, string>> {
  return withTree(root, ref, null, async (dir) => {
    const module: EquivalenceModule = await import(path.join(dir, "formal/mutation/equivalent-mutants.ts"));
    return entrySignatures(module.EQUIVALENT_MUTANT_ENTRIES);
  });
}

export async function loadWorkingEquivalenceSignatures(root: string): Promise<Record<string, string>> {
  const module: EquivalenceModule = await import(path.join(root, "formal/mutation/equivalent-mutants.ts"));
  return entrySignatures(module.EQUIVALENT_MUTANT_ENTRIES);
}

function textAt(root: string, ref: string, rel: string): string {
  return execFileSync("git", ["show", `${ref}:${rel}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function workingText(root: string, rel: string): string {
  return readFileSync(path.join(root, rel), "utf8");
}

export async function changedEquivalenceModules(root: string, baseRef: string, changedFiles: readonly string[]): Promise<string[] | null> {
  const files = changedFiles.filter(isEquivalenceFile);
  if (files.length === 0) return [];
  try {
    const base = mergeBase(root, baseRef);
    if (files.some((rel) => equivalenceLogic(rel, textAt(root, base, rel)) !== equivalenceLogic(rel, workingText(root, rel)))) return null;
    const before = await loadEquivalenceSignatures(root, base);
    const after = await loadWorkingEquivalenceSignatures(root);
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => before[key] !== after[key]);
    return [...new Set(keys.map((key) => key.split("|")[0] ?? ""))].sort();
  } catch (error: unknown) {
    console.log(`equivalence diff unavailable, running the full suite: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
