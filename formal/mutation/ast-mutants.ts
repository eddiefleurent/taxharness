import { createRequire } from "node:module";
import type ts from "typescript5";

let cachedTs: typeof ts | null = null;

function loadTs(): typeof ts {
  if (cachedTs === null) {
    const mod: typeof ts = createRequire(import.meta.url)("typescript5");
    cachedTs = mod;
  }
  return cachedTs;
}

export type ScannerCategory = "unary-minus" | "float-literal" | "default-params" | "module-constants";

export const ALL_SCANNER_CATEGORIES: readonly ScannerCategory[] = [
  "unary-minus",
  "float-literal",
  "default-params",
  "module-constants",
];

export interface AstScanOptions {
  categories?: ReadonlySet<ScannerCategory>;
}

export interface DiscoveredFunction {
  name: string;
  kind: "declaration" | "arrow" | "expression";
  exported: boolean;
  start: number;
  end: number;
  parameters: readonly ts.ParameterDeclaration[];
  body: ts.Node;
}

export interface DiscoveredConstant {
  name: string;
  exported: boolean;
  start: number;
  end: number;
  initializer: ts.Expression;
}

export interface AstEdit {
  at: number;
  before: string;
  after: string;
  operator: string;
}

const BINARY_SWAPS: Readonly<Record<string, string>> = {
  "<": "<=",
  "<=": "<",
  ">": ">=",
  ">=": ">",
  "===": "!==",
  "!==": "===",
  "&&": "||",
  "||": "&&",
  "+": "-",
  "-": "+",
  "*": "/",
  "/": "*",
  "%": "/",
};

const COMPOUND_SWAPS: Readonly<Record<string, string>> = {
  "+=": "-=",
  "-=": "+=",
};

const ROUNDING_SWAPS: Readonly<Record<string, string>> = {
  floor: "ceil",
  ceil: "floor",
  halfUp: "wholeDollar",
  wholeDollar: "halfUp",
};

const DECIMAL_INT_RE = /^\d[\d_]*$/;
const DECIMAL_BIGINT_RE = /^\d[\d_]*n$/;
const DECIMAL_FLOAT_RE = /^\d[\d_]*\.\d[\d_]*$/;

function formatScaledDecimal(scaled: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = scaled / scale;
  const frac = (scaled % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}.${frac.length > 0 ? frac : "0"}`;
}

function isCategoryEnabled(options: AstScanOptions | undefined, category: ScannerCategory): boolean {
  return options?.categories === undefined || options.categories.has(category);
}

export function parseSourceFile(rel: string, source: string): ts.SourceFile {
  const tsMod = loadTs();
  return tsMod.createSourceFile(rel, source, tsMod.ScriptTarget.Latest, true, tsMod.ScriptKind.TS);
}

function hasExportModifier(tsMod: typeof ts, node: ts.Node): boolean {
  if (!tsMod.canHaveModifiers(node)) return false;
  const modifiers = tsMod.getModifiers(node);
  return modifiers?.some((m) => m.kind === tsMod.SyntaxKind.ExportKeyword) ?? false;
}

export function discoverTopLevelFunctions(rel: string, source: string, existingSf?: ts.SourceFile): DiscoveredFunction[] {
  const tsMod = loadTs();
  const sf = existingSf ?? parseSourceFile(rel, source);
  const found: DiscoveredFunction[] = [];

  for (const stmt of sf.statements) {
    const exported = hasExportModifier(tsMod, stmt);
    if (tsMod.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
      found.push({
        name: stmt.name.text,
        kind: "declaration",
        exported,
        start: stmt.getStart(sf),
        end: stmt.getEnd(),
        parameters: stmt.parameters,
        body: stmt.body,
      });
      continue;
    }
    if (tsMod.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!tsMod.isIdentifier(decl.name) || !decl.initializer) continue;
        if (tsMod.isArrowFunction(decl.initializer)) {
          found.push({
            name: decl.name.text,
            kind: "arrow",
            exported,
            start: decl.getStart(sf),
            end: decl.getEnd(),
            parameters: decl.initializer.parameters,
            body: decl.initializer.body,
          });
        } else if (tsMod.isFunctionExpression(decl.initializer)) {
          found.push({
            name: decl.name.text,
            kind: "expression",
            exported,
            start: decl.getStart(sf),
            end: decl.getEnd(),
            parameters: decl.initializer.parameters,
            body: decl.initializer.body,
          });
        }
      }
    }
  }
  return found;
}

export function discoverTopLevelConstants(rel: string, source: string, existingSf?: ts.SourceFile): DiscoveredConstant[] {
  const tsMod = loadTs();
  const sf = existingSf ?? parseSourceFile(rel, source);
  const found: DiscoveredConstant[] = [];

  for (const stmt of sf.statements) {
    if (!tsMod.isVariableStatement(stmt)) continue;
    const exported = hasExportModifier(tsMod, stmt);
    for (const decl of stmt.declarationList.declarations) {
      if (!tsMod.isIdentifier(decl.name) || !decl.initializer) continue;
      if (tsMod.isArrowFunction(decl.initializer) || tsMod.isFunctionExpression(decl.initializer)) continue;
      found.push({
        name: decl.name.text,
        exported,
        start: decl.getStart(sf),
        end: decl.getEnd(),
        initializer: decl.initializer,
      });
    }
  }
  return found;
}

function isThrowGuard(tsMod: typeof ts, stmt: ts.Statement): boolean {
  if (tsMod.isThrowStatement(stmt)) return true;
  if (tsMod.isBlock(stmt) && stmt.statements.length > 0) {
    const first = stmt.statements[0];
    return first !== undefined && tsMod.isThrowStatement(first);
  }
  return false;
}

function mathMethodCall(tsMod: typeof ts, node: ts.CallExpression): string | null {
  if (!tsMod.isPropertyAccessExpression(node.expression)) return null;
  if (!tsMod.isIdentifier(node.expression.expression) || node.expression.expression.text !== "Math") return null;
  return node.expression.name.text;
}

export function collectAstEdits(sf: ts.SourceFile, source: string, root: ts.Node, options?: AstScanOptions): AstEdit[] {
  const tsMod = loadTs();
  const edits: AstEdit[] = [];
  const enableUnaryMinus = isCategoryEnabled(options, "unary-minus");
  const enableFloatLiteral = isCategoryEnabled(options, "float-literal");

  const visit = (node: ts.Node, inLoopIncrementor = false): void => {
    if (
      tsMod.isTypeNode(node) ||
      tsMod.isTypeAliasDeclaration(node) ||
      tsMod.isInterfaceDeclaration(node) ||
      tsMod.isTypeParameterDeclaration(node) ||
      tsMod.isImportDeclaration(node) ||
      tsMod.isExportDeclaration(node)
    ) {
      return;
    }

    if (tsMod.isAsExpression(node) || tsMod.isSatisfiesExpression(node) || tsMod.isTypeAssertionExpression(node)) {
      visit(node.expression, inLoopIncrementor);
      return;
    }

    if (tsMod.isPropertyAssignment(node)) {
      if (tsMod.isComputedPropertyName(node.name)) visit(node.name.expression, inLoopIncrementor);
      visit(node.initializer, inLoopIncrementor);
      return;
    }

    if (tsMod.isForStatement(node)) {
      if (node.initializer) visit(node.initializer, false);
      if (node.condition) visit(node.condition, false);
      if (node.incrementor) visit(node.incrementor, true);
      visit(node.statement, false);
      return;
    }

    if (tsMod.isIfStatement(node)) {
      if (isThrowGuard(tsMod, node.thenStatement)) {
        if (node.elseStatement) visit(node.elseStatement, false);
        return;
      }
      const start = node.getStart(sf);
      const closeParen = source.lastIndexOf(")", node.thenStatement.getStart(sf));
      if (closeParen > start) {
        const cond = node.expression.getText(sf);
        edits.push({
          at: start,
          before: source.slice(start, closeParen + 1),
          after: `if (!(${cond}))`,
          operator: "branch-flip",
        });
      }
      visit(node.expression, false);
      visit(node.thenStatement, false);
      if (node.elseStatement) visit(node.elseStatement, false);
      return;
    }

    if (tsMod.isBinaryExpression(node)) {
      const opKind = node.operatorToken.kind;
      const opText = node.operatorToken.getText(sf);
      if (opKind === tsMod.SyntaxKind.QuestionQuestionToken) {
        edits.push({
          at: node.getStart(sf),
          before: node.getText(sf),
          after: node.left.getText(sf),
          operator: "nullish",
        });
      } else if (opText in COMPOUND_SWAPS) {
        const isStringConcat =
          opKind === tsMod.SyntaxKind.PlusEqualsToken &&
          (tsMod.isStringLiteral(node.right) || tsMod.isNoSubstitutionTemplateLiteral(node.right) || tsMod.isTemplateExpression(node.right));
        if (!isStringConcat && !inLoopIncrementor) {
          edits.push({
            at: node.operatorToken.getStart(sf),
            before: opText,
            after: COMPOUND_SWAPS[opText] ?? opText,
            operator: "compound",
          });
        }
      } else if (opText in BINARY_SWAPS) {
        edits.push({
          at: node.operatorToken.getStart(sf),
          before: opText,
          after: BINARY_SWAPS[opText] ?? opText,
          operator: "binary",
        });
      }
    } else if (tsMod.isConditionalExpression(node)) {
      const whenTrueText = node.whenTrue.getText(sf);
      const whenFalseText = node.whenFalse.getText(sf);
      if (whenTrueText !== whenFalseText) {
        const swapStart = node.whenTrue.getStart(sf);
        const swapEnd = node.whenFalse.getEnd();
        const lhs = tsMod.isConditionalExpression(node.whenFalse) ? `(${whenFalseText})` : whenFalseText;
        edits.push({
          at: swapStart,
          before: source.slice(swapStart, swapEnd),
          after: `${lhs} : ${whenTrueText}`,
          operator: "ternary-swap",
        });
      }
    } else if (tsMod.isPrefixUnaryExpression(node) && node.operator === tsMod.SyntaxKind.ExclamationToken) {
      const parentIsNot =
        node.parent !== undefined &&
        tsMod.isPrefixUnaryExpression(node.parent) &&
        node.parent.operator === tsMod.SyntaxKind.ExclamationToken;
      if (!parentIsNot) {
        const start = node.getStart(sf);
        const operandText = node.operand.getText(sf);
        const needsParens = /[\w$]/.test(source[start - 1] ?? "");
        edits.push({
          at: start,
          before: node.getText(sf),
          after: needsParens ? `(${operandText})` : operandText,
          operator: "unary-not",
        });
      }
    } else if (enableUnaryMinus && tsMod.isPrefixUnaryExpression(node) && node.operator === tsMod.SyntaxKind.MinusToken) {
      const parentIsMinus =
        node.parent !== undefined &&
        tsMod.isPrefixUnaryExpression(node.parent) &&
        node.parent.operator === tsMod.SyntaxKind.MinusToken;
      const isLiteralOperand = tsMod.isNumericLiteral(node.operand) || tsMod.isBigIntLiteral(node.operand);
      if (!parentIsMinus && !isLiteralOperand) {
        const start = node.getStart(sf);
        const operandText = node.operand.getText(sf);
        const prevChar = source[start - 1] ?? "";
        const needsParens =
          /[\w$]/.test(prevChar) ||
          (prevChar === "-" && operandText.startsWith("-")) ||
          (prevChar === "+" && operandText.startsWith("+")) ||
          (prevChar === "/" && operandText.startsWith("/"));
        edits.push({
          at: start,
          before: node.getText(sf),
          after: needsParens ? `(${operandText})` : operandText,
          operator: "unary-minus",
        });
      }
    } else if (node.kind === tsMod.SyntaxKind.TrueKeyword || node.kind === tsMod.SyntaxKind.FalseKeyword) {
      const isTrue = node.kind === tsMod.SyntaxKind.TrueKeyword;
      edits.push({
        at: node.getStart(sf),
        before: isTrue ? "true" : "false",
        after: isTrue ? "false" : "true",
        operator: "boolean",
      });
    } else if (tsMod.isCallExpression(node)) {
      const method = mathMethodCall(tsMod, node);
      if (method === "max" || method === "min") {
        const start = node.expression.getStart(sf);
        const openParen = source.indexOf("(", node.expression.getEnd());
        if (openParen >= node.expression.getEnd()) {
          edits.push({
            at: start,
            before: source.slice(start, openParen + 1),
            after: method === "max" ? "Math.min(" : "Math.max(",
            operator: "max-min",
          });
        }
      } else if (method === "floor" || method === "ceil" || method === "round") {
        const start = node.expression.getStart(sf);
        const openParen = source.indexOf("(", node.expression.getEnd());
        if (openParen >= node.expression.getEnd()) {
          edits.push({
            at: start,
            before: source.slice(start, openParen + 1),
            after: method === "floor" ? "Math.ceil(" : "Math.floor(",
            operator: "rounding",
          });
        }
      } else if ((method === "abs" || method === "trunc") && node.arguments.length === 1) {
        const arg = node.arguments[0];
        if (arg) {
          edits.push({
            at: node.getStart(sf),
            before: node.getText(sf),
            after: `(${arg.getText(sf)})`,
            operator: "math-unwrap",
          });
        }
      }
    } else if (tsMod.isNumericLiteral(node)) {
      const raw = node.getText(sf);
      if (DECIMAL_INT_RE.test(raw)) {
        const value = BigInt(raw.replaceAll("_", ""));
        const start = node.getStart(sf);
        edits.push({ at: start, before: raw, after: `${value + 1n}`, operator: "literal+1" });
        if (value > 0n && !inLoopIncrementor) {
          edits.push({ at: start, before: raw, after: `${value - 1n}`, operator: "literal-1" });
        }
      } else if (enableFloatLiteral && DECIMAL_FLOAT_RE.test(raw)) {
        const [intPart = "0", fracPart = "0"] = raw.split(".");
        const cleanInt = intPart.replaceAll("_", "");
        const cleanFrac = fracPart.replaceAll("_", "");
        const decimals = cleanFrac.length;
        const scale = 10n ** BigInt(decimals);
        const scaled = BigInt(cleanInt) * scale + BigInt(cleanFrac);
        const originalNum = Number(`${cleanInt}.${cleanFrac}`);
        const start = node.getStart(sf);
        const plusAfter = formatScaledDecimal(scaled + 1n, decimals);
        if (Number(plusAfter) !== originalNum) {
          edits.push({
            at: start,
            before: raw,
            after: plusAfter,
            operator: "float+step",
          });
        }
        if (scaled > 0n && !inLoopIncrementor) {
          const minusAfter = formatScaledDecimal(scaled - 1n, decimals);
          if (Number(minusAfter) !== originalNum) {
            edits.push({
              at: start,
              before: raw,
              after: minusAfter,
              operator: "float-step",
            });
          }
        }
      }
    } else if (tsMod.isBigIntLiteral(node)) {
      const raw = node.getText(sf);
      if (DECIMAL_BIGINT_RE.test(raw)) {
        const value = BigInt(raw.slice(0, -1).replaceAll("_", ""));
        const start = node.getStart(sf);
        edits.push({ at: start, before: raw, after: `${value + 1n}n`, operator: "literal+1" });
        if (value > 0n && !inLoopIncrementor) {
          edits.push({ at: start, before: raw, after: `${value - 1n}n`, operator: "literal-1" });
        }
      }
    } else if (tsMod.isStringLiteral(node)) {
      const swapped = ROUNDING_SWAPS[node.text];
      if (swapped) {
        edits.push({
          at: node.getStart(sf),
          before: node.getText(sf),
          after: `"${swapped}"`,
          operator: "rounding-mode",
        });
      }
    }

    tsMod.forEachChild(node, (child) => visit(child, inLoopIncrementor));
  };

  visit(root);
  return edits;
}
