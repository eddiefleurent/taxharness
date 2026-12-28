import type ts from "typescript5";

export type ConstResolution = { kind: "expr"; expr: ts.Expression; added: ts.Node[] } | { kind: "opaque" } | { kind: "cycle" };

export function unwrapExpression(tsMod: typeof ts, expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    tsMod.isParenthesizedExpression(current) ||
    tsMod.isAsExpression(current) ||
    tsMod.isSatisfiesExpression(current) ||
    tsMod.isTypeAssertionExpression(current) ||
    tsMod.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

export function isNullishOrInvalidLiteral(tsMod: typeof ts, expr: ts.Expression): boolean {
  const v = unwrapExpression(tsMod, expr);
  return (
    v.kind === tsMod.SyntaxKind.NullKeyword ||
    (tsMod.isIdentifier(v) && v.text === "undefined") ||
    tsMod.isVoidExpression(v) ||
    v.kind === tsMod.SyntaxKind.TrueKeyword ||
    v.kind === tsMod.SyntaxKind.FalseKeyword ||
    tsMod.isStringLiteralLike(v) ||
    tsMod.isNumericLiteral(v) ||
    tsMod.isBigIntLiteral(v)
  );
}

function bindingNameDeclares(tsMod: typeof ts, binding: ts.BindingName, name: string): boolean {
  if (tsMod.isIdentifier(binding)) return binding.text === name;
  return binding.elements.some((el) => !tsMod.isOmittedExpression(el) && bindingNameDeclares(tsMod, el.name, name));
}

function lookupBindingInStatements(
  tsMod: typeof ts,
  statements: ts.NodeArray<ts.Statement>,
  name: string,
): { found: true; initializer: ts.Expression | undefined } | { found: false } {
  for (const stmt of statements) {
    if (tsMod.isVariableStatement(stmt)) {
      const isConst = (stmt.declarationList.flags & tsMod.NodeFlags.Const) !== 0;
      for (const decl of stmt.declarationList.declarations) {
        if (tsMod.isIdentifier(decl.name) && decl.name.text === name) {
          return { found: true, initializer: isConst ? decl.initializer : undefined };
        }
        if (bindingNameDeclares(tsMod, decl.name, name)) return { found: true, initializer: undefined };
      }
    } else if ((tsMod.isFunctionDeclaration(stmt) || tsMod.isClassDeclaration(stmt)) && stmt.name?.text === name) {
      return { found: true, initializer: undefined };
    } else if (tsMod.isImportDeclaration(stmt) && stmt.importClause !== undefined) {
      if (stmt.importClause.name?.text === name) return { found: true, initializer: undefined };
      const b = stmt.importClause.namedBindings;
      if (b !== undefined && tsMod.isNamespaceImport(b) && b.name.text === name) return { found: true, initializer: undefined };
      if (b !== undefined && tsMod.isNamedImports(b) && b.elements.some((el) => el.name.text === name)) {
        return { found: true, initializer: undefined };
      }
    }
  }
  return { found: false };
}

function resolveConstInitializer(tsMod: typeof ts, ident: ts.Identifier): ts.Expression | undefined {
  const name = ident.text;
  let current: ts.Node | undefined = ident.parent;
  while (current !== undefined) {
    if (
      tsMod.isFunctionDeclaration(current) ||
      tsMod.isFunctionExpression(current) ||
      tsMod.isArrowFunction(current) ||
      tsMod.isMethodDeclaration(current) ||
      tsMod.isConstructorDeclaration(current) ||
      tsMod.isSetAccessorDeclaration(current)
    ) {
      if (current.parameters.some((p) => bindingNameDeclares(tsMod, p.name, name))) return undefined;
      if ((tsMod.isFunctionExpression(current) || tsMod.isFunctionDeclaration(current)) && current.name?.text === name) {
        return undefined;
      }
    } else if (tsMod.isCatchClause(current)) {
      if (current.variableDeclaration && bindingNameDeclares(tsMod, current.variableDeclaration.name, name)) return undefined;
    } else if (
      (tsMod.isForStatement(current) || tsMod.isForInStatement(current) || tsMod.isForOfStatement(current)) &&
      current.initializer &&
      tsMod.isVariableDeclarationList(current.initializer)
    ) {
      const isConst = (current.initializer.flags & tsMod.NodeFlags.Const) !== 0;
      for (const decl of current.initializer.declarations) {
        if (bindingNameDeclares(tsMod, decl.name, name)) {
          return isConst && tsMod.isIdentifier(decl.name) ? decl.initializer : undefined;
        }
      }
    } else if (
      tsMod.isSourceFile(current) ||
      tsMod.isBlock(current) ||
      tsMod.isModuleBlock(current) ||
      tsMod.isCaseClause(current) ||
      tsMod.isDefaultClause(current)
    ) {
      const lookup = lookupBindingInStatements(tsMod, current.statements, name);
      if (lookup.found) return lookup.initializer;
    }
    current = current.parent;
  }
  return undefined;
}

export function releaseTracked(visited: Set<ts.Node>, added: ts.Node[]): void {
  for (const node of added) visited.delete(node);
}

export function resolveConstExpr(tsMod: typeof ts, expr: ts.Expression, visited: Set<ts.Node>): ConstResolution {
  const added: ts.Node[] = [];
  let current = unwrapExpression(tsMod, expr);
  while (tsMod.isIdentifier(current) && current.text !== "undefined") {
    const resolved = resolveConstInitializer(tsMod, current);
    if (resolved === undefined) {
      releaseTracked(visited, added);
      return { kind: "opaque" };
    }
    if (visited.has(resolved)) {
      releaseTracked(visited, added);
      return { kind: "cycle" };
    }
    visited.add(resolved);
    added.push(resolved);
    current = unwrapExpression(tsMod, resolved);
  }
  return { kind: "expr", expr: current, added };
}
