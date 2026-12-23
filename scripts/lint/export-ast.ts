import { createRequire } from "node:module";
import type ts from "typescript5";
import type { ScannedExport } from "./export-scan.js";

export type ParsedSrcFile = { sf: ts.SourceFile; declNameNodes: Set<ts.Node> };

export const WILDCARD_ALL = "*";
export const WILDCARD_VALUE = "*value";

let cachedTs: typeof ts | null = null;
let cachedNamedMemberKinds: Set<ts.SyntaxKind> | null = null;

function loadTs(): typeof ts {
  if (cachedTs === null) {
    const mod: typeof ts = createRequire(import.meta.url)("typescript5");
    cachedTs = mod;
  }
  return cachedTs;
}

function getNamedMemberKinds(tsMod: typeof ts): Set<ts.SyntaxKind> {
  if (cachedNamedMemberKinds === null) {
    cachedNamedMemberKinds = new Set<ts.SyntaxKind>([
      tsMod.SyntaxKind.PropertyAssignment,
      tsMod.SyntaxKind.PropertySignature,
      tsMod.SyntaxKind.MethodSignature,
      tsMod.SyntaxKind.MethodDeclaration,
      tsMod.SyntaxKind.PropertyDeclaration,
      tsMod.SyntaxKind.GetAccessor,
      tsMod.SyntaxKind.SetAccessor,
      tsMod.SyntaxKind.EnumMember,
    ]);
  }
  return cachedNamedMemberKinds;
}

function scriptKindFor(tsMod: typeof ts, file: string): ts.ScriptKind {
  return file.endsWith(".tsx") ? tsMod.ScriptKind.TSX : file.endsWith(".ts") ? tsMod.ScriptKind.TS : tsMod.ScriptKind.JS;
}

function addToMapSet(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

function collectDynamicBindingNames(tsMod: typeof ts, call: ts.CallExpression): string[] | null {
  const expr: ts.Node = call.parent && tsMod.isAwaitExpression(call.parent) ? call.parent : call;
  const parent = expr.parent;
  if (!parent || !tsMod.isVariableDeclaration(parent) || parent.initializer !== expr || !tsMod.isObjectBindingPattern(parent.name)) {
    return null;
  }
  const names: string[] = [];
  for (const el of parent.name.elements) {
    const key = el.propertyName ?? el.name;
    if (el.dotDotDotToken || !tsMod.isIdentifier(key)) return null;
    names.push(key.text);
  }
  return names;
}

function collectBindingIdentifiers(tsMod: typeof ts, name: ts.BindingName, out: ts.Identifier[]): void {
  if (tsMod.isIdentifier(name)) out.push(name);
  else for (const el of name.elements) if (tsMod.isBindingElement(el)) collectBindingIdentifiers(tsMod, el.name, out);
}

function isNonReferenceIdentifier(tsMod: typeof ts, namedMemberKinds: ReadonlySet<ts.SyntaxKind>, node: ts.Identifier): boolean {
  const p = node.parent;
  if (!p) return false;
  if ((tsMod.isPropertyAccessExpression(p) || namedMemberKinds.has(p.kind)) && "name" in p && p.name === node) return true;
  return (
    (tsMod.isBindingElement(p) && p.propertyName === node) ||
    tsMod.isExportSpecifier(p) ||
    (tsMod.isImportSpecifier(p) && p.propertyName === node) ||
    (tsMod.isQualifiedName(p) && p.right === node)
  );
}

export function parseSourceFile(file: string, source: string): ts.SourceFile {
  const tsMod = loadTs();
  return tsMod.createSourceFile(file, source, tsMod.ScriptTarget.Latest, true, scriptKindFor(tsMod, file));
}

export function collectAstReferences(
  file: string,
  sf: ts.SourceFile,
  resolveSpec: (from: string, spec: string) => string | null,
  refs: Map<string, Set<string>>,
  starExports: Map<string, Set<string>>,
): void {
  const tsMod = loadTs();
  for (const stmt of sf.statements) {
    if (tsMod.isImportDeclaration(stmt) && tsMod.isStringLiteral(stmt.moduleSpecifier)) {
      const target = resolveSpec(file, stmt.moduleSpecifier.text);
      const bindings = target ? stmt.importClause?.namedBindings : undefined;
      if (target && bindings && tsMod.isNamedImports(bindings)) {
        for (const el of bindings.elements) addToMapSet(refs, target, (el.propertyName ?? el.name).text);
      } else if (target && bindings && tsMod.isNamespaceImport(bindings)) addToMapSet(refs, target, WILDCARD_ALL);
    } else if (tsMod.isExportDeclaration(stmt) && stmt.moduleSpecifier && tsMod.isStringLiteral(stmt.moduleSpecifier)) {
      const target = resolveSpec(file, stmt.moduleSpecifier.text);
      if (!target) continue;
      if (!stmt.exportClause) addToMapSet(starExports, file, target);
      else if (tsMod.isNamespaceExport(stmt.exportClause)) addToMapSet(refs, target, WILDCARD_ALL);
      else if (tsMod.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) addToMapSet(refs, target, (el.propertyName ?? el.name).text);
      }
    }
  }
  const visit = (node: ts.Node): void => {
    const arg0 = tsMod.isCallExpression(node) ? node.arguments[0] : undefined;
    if (tsMod.isCallExpression(node) && node.expression.kind === tsMod.SyntaxKind.ImportKeyword && arg0 && tsMod.isStringLiteral(arg0)) {
      const target = resolveSpec(file, arg0.text);
      if (target) {
        const bound = collectDynamicBindingNames(tsMod, node);
        if (bound) for (const name of bound) addToMapSet(refs, target, name);
        else addToMapSet(refs, target, WILDCARD_VALUE);
      }
    } else if (tsMod.isImportTypeNode(node) && tsMod.isLiteralTypeNode(node.argument) && tsMod.isStringLiteral(node.argument.literal)) {
      const target = resolveSpec(file, node.argument.literal.text);
      if (target) addToMapSet(refs, target, node.qualifier && tsMod.isIdentifier(node.qualifier) ? node.qualifier.text : WILDCARD_ALL);
    }
    tsMod.forEachChild(node, visit);
  };
  visit(sf);
}

export function collectFileExports(file: string, sf: ts.SourceFile): { exports: ScannedExport[]; declNameNodes: Set<ts.Node> } {
  const tsMod = loadTs();
  const byName = new Map<string, ScannedExport>();
  const declNameNodes = new Set<ts.Node>();
  const record = (name: string, localName: string, pos: number, kind: "value" | "type"): void => {
    if (!byName.has(name)) byName.set(name, { file, name, localName, line: sf.getLineAndCharacterOfPosition(pos).line + 1, kind });
  };
  for (const stmt of sf.statements) {
    const mods = tsMod.canHaveModifiers(stmt) ? tsMod.getModifiers(stmt) : undefined;
    const isExport = mods?.some((m) => m.kind === tsMod.SyntaxKind.ExportKeyword) ?? false;
    const isDefault = mods?.some((m) => m.kind === tsMod.SyntaxKind.DefaultKeyword) ?? false;
    if (isExport && !isDefault) {
      if (
        (tsMod.isFunctionDeclaration(stmt) ||
          tsMod.isClassDeclaration(stmt) ||
          tsMod.isInterfaceDeclaration(stmt) ||
          tsMod.isTypeAliasDeclaration(stmt) ||
          tsMod.isEnumDeclaration(stmt)) &&
        stmt.name
      ) {
        declNameNodes.add(stmt.name);
        const kind = tsMod.isInterfaceDeclaration(stmt) || tsMod.isTypeAliasDeclaration(stmt) ? "type" : "value";
        record(stmt.name.text, stmt.name.text, stmt.name.getStart(sf), kind);
      } else if (tsMod.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          const ids: ts.Identifier[] = [];
          collectBindingIdentifiers(tsMod, decl.name, ids);
          for (const id of ids) {
            declNameNodes.add(id);
            record(id.text, id.text, id.getStart(sf), "value");
          }
        }
      }
    } else if (tsMod.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && tsMod.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        record(el.name.text, (el.propertyName ?? el.name).text, el.name.getStart(sf), stmt.isTypeOnly || el.isTypeOnly ? "type" : "value");
      }
    }
  }
  return { exports: [...byName.values()], declNameNodes };
}

export function countInternalUses(sf: ts.SourceFile, declNameNodes: ReadonlySet<ts.Node>): Map<string, number> {
  const tsMod = loadTs();
  const namedMemberKinds = getNamedMemberKinds(tsMod);
  const internalUses = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    if (tsMod.isIdentifier(node) && !declNameNodes.has(node) && !isNonReferenceIdentifier(tsMod, namedMemberKinds, node)) {
      internalUses.set(node.text, (internalUses.get(node.text) ?? 0) + 1);
    }
    tsMod.forEachChild(node, visit);
  };
  visit(sf);
  return internalUses;
}
