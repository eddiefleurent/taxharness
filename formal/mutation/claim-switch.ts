import { createRequire } from "node:module";
import type ts from "typescript5";
import type { Mutant } from "./mutants.ts";
import { parseSourceFile } from "./mutants.ts";

const tsMod: typeof ts = createRequire(import.meta.url)("typescript5");

export interface SwitchSite {
  readonly id: number;
  readonly key: string;
  readonly mutant: Mutant;
}

export interface SwitchedSource {
  readonly text: string;
  readonly untestable: SwitchSite[];
  readonly fallbacks: ReadonlySet<number>;
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a value");
  return value;
}

interface Swap {
  readonly start: number;
  readonly end: number;
  readonly mutated: string;
  readonly site: SwitchSite;
  readonly pure: boolean;
  readonly sides?: string;
}

interface Wrap {
  readonly start: number;
  readonly end: number;
  readonly open: string;
  readonly close: string;
  readonly inner: boolean;
}

const MUTATING_CALL_RE = /\.(?:push|pop|shift|unshift|splice|sort|reverse|set|add|delete|clear|fill)$/;

function isPure(node: ts.Node, sf: ts.SourceFile): boolean {
  let pure = true;
  const visit = (child: ts.Node): void => {
    if (!pure) return;
    if (tsMod.isBinaryExpression(child)) {
      const kind = child.operatorToken.kind;
      if (kind >= tsMod.SyntaxKind.FirstAssignment && kind <= tsMod.SyntaxKind.LastAssignment) pure = false;
    } else if (tsMod.isPostfixUnaryExpression(child) || tsMod.isDeleteExpression(child)) {
      pure = false;
    } else if (tsMod.isPrefixUnaryExpression(child)) {
      if (child.operator === tsMod.SyntaxKind.PlusPlusToken || child.operator === tsMod.SyntaxKind.MinusMinusToken) pure = false;
    } else if (tsMod.isCallExpression(child) && MUTATING_CALL_RE.test(child.expression.getText(sf))) {
      pure = false;
    }
    tsMod.forEachChild(child, visit);
  };
  visit(node);
  return pure;
}

function smallestNode(sf: ts.SourceFile, start: number, end: number): ts.Node {
  let best: ts.Node = sf;
  const visit = (node: ts.Node): void => {
    if (node.getStart(sf) > start || node.getEnd() < end) return;
    best = node;
    tsMod.forEachChild(node, visit);
  };
  tsMod.forEachChild(sf, visit);
  return best;
}

function isLoadTime(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (tsMod.isFunctionLike(current)) return false;
  }
  return true;
}

function hostStatement(node: ts.Node): ts.Node {
  let current = node;
  while (current.parent !== undefined) {
    const parent = current.parent;
    if (tsMod.isArrowFunction(parent) && parent.body === current && !tsMod.isBlock(current)) return current;
    if (tsMod.isParameter(current) && tsMod.isFunctionLike(parent) && "body" in parent && parent.body !== undefined) return parent.body;
    if (tsMod.isStatement(current) && !tsMod.isBlock(current)) return current;
    current = parent;
  }
  return current;
}

function swapFor(sf: ts.SourceFile, source: string, site: SwitchSite): { swap: Swap; node: ts.Node } {
  const { at, before, after, operator } = site.mutant;
  const end = at + before.length;
  let node = smallestNode(sf, at, end);
  if (operator === "branch-flip") {
    if (!tsMod.isIfStatement(node)) throw new Error(`no if statement at ${site.key}`);
    const cond = node.expression;
    const range = { start: cond.getStart(sf), end: cond.getEnd() };
    const swap = { ...range, mutated: `!(${cond.getText(sf)})`, site, pure: isPure(cond, sf) };
    return { swap, node: cond };
  }
  while (!tsMod.isExpression(node) || tsMod.isPropertyName(node) && tsMod.isPropertyAssignment(node.parent) && node.parent.name === node) {
    if (node.parent === undefined) throw new Error(`no expression encloses ${site.key}`);
    node = node.parent;
  }
  const start = node.getStart(sf);
  const mutated = source.slice(start, at) + after + source.slice(end, node.getEnd());
  return { swap: { start, end: node.getEnd(), mutated, site, pure: isPure(node, sf), ...comparedSides(sf, node) }, node };
}

const ORDER_TOKENS: ReadonlySet<ts.SyntaxKind> = new Set([
  tsMod.SyntaxKind.LessThanToken,
  tsMod.SyntaxKind.LessThanEqualsToken,
  tsMod.SyntaxKind.GreaterThanToken,
  tsMod.SyntaxKind.GreaterThanEqualsToken,
  tsMod.SyntaxKind.EqualsEqualsEqualsToken,
  tsMod.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const CHOICE_CALL_RE = /^Math\.(?:min|max)$/;

function comparedSides(sf: ts.SourceFile, node: ts.Node): { sides: string } | undefined {
  for (let current = node; current.parent !== undefined && !tsMod.isStatement(current) && !tsMod.isFunctionLike(current); current = current.parent) {
    if (tsMod.isBinaryExpression(current) && ORDER_TOKENS.has(current.operatorToken.kind) && isPure(current, sf)) {
      return { sides: `[(${current.left.getText(sf)}),(${current.right.getText(sf)})]` };
    }
    if (tsMod.isCallExpression(current) && CHOICE_CALL_RE.test(current.expression.getText(sf)) && current.arguments.length === 2 && !current.arguments.some(tsMod.isSpreadElement) && isPure(current, sf)) {
      return { sides: `[${current.arguments.map((argument) => `(${argument.getText(sf)})`).join(",")}]` };
    }
  }
  return undefined;
}

const PURE_CALLEE_RE = /^(?:Math\.\w+|math\.\w+|BigInt|Number)$/;

function alwaysEvaluates(parent: ts.Node, child: ts.Node, sf: ts.SourceFile): parent is ts.Expression {
  if (tsMod.isParenthesizedExpression(parent)) return true;
  if (tsMod.isConditionalExpression(parent)) return parent.condition === child;
  if (tsMod.isCallExpression(parent)) return parent.expression !== child && PURE_CALLEE_RE.test(parent.expression.getText(sf));
  if (tsMod.isPrefixUnaryExpression(parent)) return true;
  if (!tsMod.isBinaryExpression(parent)) return false;
  const kind = parent.operatorToken.kind;
  if (kind >= tsMod.SyntaxKind.FirstAssignment && kind <= tsMod.SyntaxKind.LastAssignment) return false;
  const lazy = [tsMod.SyntaxKind.AmpersandAmpersandToken, tsMod.SyntaxKind.BarBarToken, tsMod.SyntaxKind.QuestionQuestionToken, tsMod.SyntaxKind.CommaToken];
  return parent.left === child || !lazy.includes(kind);
}

function widen(sf: ts.SourceFile, source: string, placed: { swap: Swap; node: ts.Node }): { swap: Swap; node: ts.Node } {
  let { swap, node } = placed;
  while (swap.pure && alwaysEvaluates(node.parent, node, sf) && isPure(node.parent, sf)) {
    const { parent } = node;
    const start = parent.getStart(sf);
    const mutated = `${source.slice(start, swap.start)}(${swap.mutated})${source.slice(swap.end, parent.getEnd())}`;
    swap = { ...swap, start, end: parent.getEnd(), mutated };
    node = parent;
  }
  return { swap, node };
}

function isFallbackValue(node: ts.Node): boolean {
  for (let current = node; current.parent !== undefined && !tsMod.isStatement(current) && !tsMod.isFunctionLike(current); current = current.parent) {
    const { parent } = current;
    if (tsMod.isBinaryExpression(parent) && parent.operatorToken.kind === tsMod.SyntaxKind.QuestionQuestionToken && parent.right === current) return true;
    if ((tsMod.isBindingElement(parent) || tsMod.isParameter(parent)) && parent.initializer === current) return true;
  }
  return false;
}

function enclosingConstant(node: ts.Node): ts.VariableDeclaration | null {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (tsMod.isVariableDeclaration(current) && tsMod.isIdentifier(current.name) && current.initializer !== undefined) return current;
  }
  return null;
}

function constantReads(sf: ts.SourceFile, declaration: ts.VariableDeclaration): ts.Identifier[] | null {
  const statement = declaration.parent.parent;
  const exported = tsMod.isVariableStatement(statement) && statement.modifiers?.some((m) => m.kind === tsMod.SyntaxKind.ExportKeyword) === true;
  if (exported) return null;
  const name = declaration.name.getText(sf);
  const reads: ts.Identifier[] = [];
  let readable = true;
  const visit = (node: ts.Node): void => {
    if (tsMod.isIdentifier(node) && node.text === name && node !== declaration.name) {
      const parent = node.parent;
      const isName =
        (tsMod.isPropertyAccessExpression(parent) && parent.name === node) || (tsMod.isPropertyAssignment(parent) && parent.name === node);
      if (tsMod.isShorthandPropertyAssignment(parent) || tsMod.isExportSpecifier(parent) || (!isName && isLoadTime(node))) readable = false;
      else if (!isName) reads.push(node);
    }
    tsMod.forEachChild(node, visit);
  };
  visit(sf);
  return readable && reads.length > 0 ? reads : null;
}

function constantSwaps(sf: ts.SourceFile, source: string, site: SwitchSite, node: ts.Node): { swap: Swap; node: ts.Node }[] {
  const declaration = enclosingConstant(node);
  const initializer = declaration?.initializer;
  if (declaration === null || initializer === undefined) return [];
  const { at, before, after } = site.mutant;
  const mutated = source.slice(initializer.getStart(sf), at) + after + source.slice(at + before.length, initializer.getEnd());
  return (constantReads(sf, declaration) ?? []).map((read) => ({
    swap: { start: read.getStart(sf), end: read.getEnd(), mutated, site, pure: true },
    node: read,
  }));
}

function hostWrap(host: ts.Node, sf: ts.SourceFile, ids: readonly number[]): Wrap {
  const mark = `globalThis.__eqAt(${ids.join(",")})`;
  if (tsMod.isBlock(host)) return { start: host.getStart(sf) + 1, end: host.getStart(sf) + 1, open: ` ${mark};`, close: "", inner: false };
  const range = { start: host.getStart(sf), end: host.getEnd(), inner: false };
  if (!tsMod.isStatement(host)) return { ...range, open: `(${mark},`, close: ")" };
  const parent = host.parent;
  if (tsMod.isBlock(parent) || tsMod.isSourceFile(parent) || tsMod.isCaseOrDefaultClause(parent)) return { ...range, open: `${mark};`, close: "" };
  return { ...range, open: `{${mark};`, close: "}" };
}

function swapWrap(source: string, group: readonly Swap[]): Wrap {
  const { start, end } = required(group[0]);
  const original = source.slice(start, end);
  const arms = group.map((swap) => {
    const sides = swap.sides === undefined ? "" : `,()=>${swap.sides}`;
    const compare = swap.pure ? `,()=>(${swap.mutated}),()=>(${original})${sides}` : "";
    return `globalThis.__eqIs(${swap.site.id}${compare})?(${swap.mutated}):`;
  });
  return { start, end, open: `(${arms.join("")}(`, close: "))", inner: true };
}

function applyWraps(source: string, wraps: readonly Wrap[]): string {
  const opening = [...wraps].sort((a, b) => a.start - b.start || b.end - a.end || Number(a.inner) - Number(b.inner));
  const stack: Wrap[] = [];
  let out = "";
  let cursor = 0;
  const closeUntil = (limit: number): void => {
    for (let top = stack.at(-1); top !== undefined && top.end <= limit; top = stack.at(-1)) {
      out += source.slice(cursor, top.end) + top.close;
      cursor = top.end;
      stack.pop();
    }
  };
  for (const wrap of opening) {
    closeUntil(wrap.start);
    out += source.slice(cursor, wrap.start) + wrap.open;
    cursor = wrap.start;
    stack.push(wrap);
  }
  closeUntil(source.length);
  return out + source.slice(cursor);
}

export function switchSource(rel: string, source: string, sites: readonly SwitchSite[]): SwitchedSource {
  const sf = parseSourceFile(rel, source);
  const untestable: SwitchSite[] = [];
  const fallbacks = new Set<number>();
  const groups = new Map<string, Swap[]>();
  const hosts = new Map<ts.Node, Set<number>>();
  for (const site of sites) {
    const direct = swapFor(sf, source, site);
    const placed = isLoadTime(direct.node) ? constantSwaps(sf, source, site, direct.node) : [direct];
    if (placed.length === 0) untestable.push(site);
    if (isFallbackValue(direct.node)) fallbacks.add(site.id);
    for (const { swap, node } of placed.map((one) => widen(sf, source, one))) {
      const range = `${swap.start}:${swap.end}`;
      groups.set(range, [...(groups.get(range) ?? []), swap]);
      const host = hostStatement(node);
      hosts.set(host, (hosts.get(host) ?? new Set<number>()).add(site.id));
    }
  }
  const wraps = [
    ...[...hosts].map(([host, ids]) => hostWrap(host, sf, [...ids])),
    ...[...groups.values()].map((group) => swapWrap(source, group)),
  ];
  return { text: applyWraps(source, wraps), untestable, fallbacks };
}
