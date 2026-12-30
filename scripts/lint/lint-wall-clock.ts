import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import type ts from "typescript5";
import { parseRatchet } from "./ratchet.js";

interface Ratchet {
  files: Record<string, number>;
}

interface WallClockHit {
  line: number;
  text: string;
}

interface RatchetViolation {
  file: string;
  count: number;
  ceiling: number;
  hits: WallClockHit[];
}

const RATCHET_PATH = "config/.wall-clock-ratchet.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", "reports"]);

let cachedTs: typeof ts | null = null;
function loadTs(): typeof ts {
  if (cachedTs !== null) return cachedTs;
  const mod: typeof ts = createRequire(import.meta.url)("typescript5");
  cachedTs = mod;
  return mod;
}

function unwrap(tsMod: typeof ts, node: ts.Expression): ts.Expression {
  let cur = node;
  for (;;) {
    if (tsMod.isParenthesizedExpression(cur)) cur = cur.expression;
    else if (tsMod.isAwaitExpression(cur)) cur = cur.expression;
    else if (tsMod.isAsExpression(cur)) cur = cur.expression;
    else if (tsMod.isNonNullExpression(cur)) cur = cur.expression;
    else if (tsMod.isSatisfiesExpression(cur)) cur = cur.expression;
    else return cur;
  }
}

function isClockCall(tsMod: typeof ts, raw: ts.Expression): boolean {
  const node = unwrap(tsMod, raw);
  if (!tsMod.isCallExpression(node) || !tsMod.isPropertyAccessExpression(node.expression)) return false;
  if (node.expression.name.text !== "now") return false;
  const target = unwrap(tsMod, node.expression.expression);
  if (tsMod.isIdentifier(target)) return target.text === "performance" || target.text === "Date";
  if (tsMod.isPropertyAccessExpression(target) && tsMod.isIdentifier(target.expression) && target.expression.text === "globalThis") {
    return target.name.text === "performance" || target.name.text === "Date";
  }
  return false;
}

function collectIdentifiers(tsMod: typeof ts, sf: ts.SourceFile) {
  const clockVars = new Set<string>();
  const elapsedVars = new Set<string>();
  const elapsedHelpers = new Set<string>();
  const elapsedHelperProps = new Map<string, Set<string>>();
  const elapsedObjVars = new Map<string, Set<string>>();

  const isClockExpr = (raw: ts.Expression): boolean => {
    const node = unwrap(tsMod, raw);
    return isClockCall(tsMod, node) || (tsMod.isIdentifier(node) && clockVars.has(node.text));
  };

  const isElapsedExpr = (raw: ts.Expression): boolean => {
    const node = unwrap(tsMod, raw);
    if (tsMod.isIdentifier(node)) return elapsedVars.has(node.text);
    if (tsMod.isBinaryExpression(node) && node.operatorToken.kind === tsMod.SyntaxKind.MinusToken) {
      return isClockExpr(node.left) || isClockExpr(node.right);
    }
    if (tsMod.isBinaryExpression(node) && node.operatorToken.kind === tsMod.SyntaxKind.SlashToken) {
      return isElapsedExpr(node.left) || isElapsedExpr(node.right);
    }
    if (tsMod.isPropertyAccessExpression(node) && tsMod.isIdentifier(node.expression)) {
      return Boolean(elapsedObjVars.get(node.expression.text)?.has(node.name.text));
    }
    if (tsMod.isCallExpression(node)) {
      const callee = unwrap(tsMod, node.expression);
      if (tsMod.isIdentifier(callee) && elapsedHelpers.has(callee.text)) return true;
      if (
        tsMod.isPropertyAccessExpression(callee) &&
        tsMod.isIdentifier(callee.expression) &&
        callee.expression.text === "Math" &&
        (callee.name.text === "min" || callee.name.text === "max")
      ) {
        return node.arguments.some((arg) => (tsMod.isSpreadElement(arg) ? isElapsedExpr(arg.expression) : isElapsedExpr(arg)));
      }
    }
    return false;
  };

  const recordFunction = (name: string, body: ts.ConciseBody) => {
    const inspectReturn = (expr: ts.Expression) => {
      const inner = unwrap(tsMod, expr);
      if (isElapsedExpr(inner)) elapsedHelpers.add(name);
      if (tsMod.isObjectLiteralExpression(inner)) {
        for (const prop of inner.properties) {
          if (tsMod.isPropertyAssignment(prop) && tsMod.isIdentifier(prop.name) && isElapsedExpr(prop.initializer)) {
            const set = elapsedHelperProps.get(name) ?? new Set<string>();
            set.add(prop.name.text);
            elapsedHelperProps.set(name, set);
          } else if (tsMod.isShorthandPropertyAssignment(prop) && elapsedVars.has(prop.name.text)) {
            const set = elapsedHelperProps.get(name) ?? new Set<string>();
            set.add(prop.name.text);
            elapsedHelperProps.set(name, set);
          }
        }
      }
    };
    if (!tsMod.isBlock(body)) {
      inspectReturn(body);
      return;
    }
    const walkBody = (node: ts.Node) => {
      if (tsMod.isReturnStatement(node) && node.expression) inspectReturn(node.expression);
      tsMod.forEachChild(node, walkBody);
    };
    walkBody(body);
  };

  const visit = (node: ts.Node) => {
    if (tsMod.isVariableDeclaration(node) && node.initializer) {
      const init = unwrap(tsMod, node.initializer);
      if (tsMod.isIdentifier(node.name)) {
        if (isClockCall(tsMod, init)) clockVars.add(node.name.text);
        if (isElapsedExpr(init)) elapsedVars.add(node.name.text);
        if (tsMod.isArrowFunction(init) || tsMod.isFunctionExpression(init)) recordFunction(node.name.text, init.body);
        if (tsMod.isCallExpression(init)) {
          const callee = unwrap(tsMod, init.expression);
          if (tsMod.isIdentifier(callee)) {
            const props = elapsedHelperProps.get(callee.text);
            if (props) elapsedObjVars.set(node.name.text, props);
          }
        }
      } else if (tsMod.isObjectBindingPattern(node.name) && tsMod.isCallExpression(init)) {
        const callee = unwrap(tsMod, init.expression);
        const props = tsMod.isIdentifier(callee) ? elapsedHelperProps.get(callee.text) : undefined;
        if (props) {
          for (const el of node.name.elements) {
            const key = el.propertyName ?? el.name;
            if (tsMod.isIdentifier(key) && tsMod.isIdentifier(el.name) && props.has(key.text)) elapsedVars.add(el.name.text);
          }
        }
      }
    } else if (tsMod.isFunctionDeclaration(node) && node.name && node.body) {
      recordFunction(node.name.text, node.body);
    } else if (
      tsMod.isBinaryExpression(node) &&
      node.operatorToken.kind === tsMod.SyntaxKind.EqualsToken &&
      tsMod.isIdentifier(node.left)
    ) {
      if (isClockCall(tsMod, node.right)) clockVars.add(node.left.text);
      if (isElapsedExpr(node.right)) elapsedVars.add(node.left.text);
    } else if (
      tsMod.isCallExpression(node) &&
      tsMod.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "push" &&
      tsMod.isIdentifier(node.expression.expression) &&
      node.arguments.some((arg) => isElapsedExpr(arg))
    ) {
      elapsedVars.add(node.expression.expression.text);
    }
    tsMod.forEachChild(node, visit);
  };

  for (let pass = 0; pass < 3; pass++) visit(sf);
  return { isElapsedExpr };
}

function extractExpectArg(tsMod: typeof ts, expr: ts.Expression): ts.Expression | null {
  const node = unwrap(tsMod, expr);
  if (!tsMod.isCallExpression(node) || node.arguments.length === 0) return null;
  const callee = unwrap(tsMod, node.expression);
  const isExpect =
    (tsMod.isIdentifier(callee) && callee.text === "expect") ||
    (tsMod.isPropertyAccessExpression(callee) &&
      tsMod.isIdentifier(callee.expression) &&
      callee.expression.text === "expect" &&
      callee.name.text === "soft");
  if (!isExpect) return null;
  const first = node.arguments[0];
  return first && !tsMod.isSpreadElement(first) ? first : null;
}

function scanWallClockAssertions(file: string, text: string): WallClockHit[] {
  const tsMod = loadTs();
  const kind = file.endsWith(".tsx") ? tsMod.ScriptKind.TSX : tsMod.ScriptKind.TS;
  const sf = tsMod.createSourceFile(file, text, tsMod.ScriptTarget.Latest, true, kind);
  const { isElapsedExpr } = collectIdentifiers(tsMod, sf);
  const hits: WallClockHit[] = [];

  const isUpperBoundComparison = (raw: ts.Expression): boolean => {
    const node = unwrap(tsMod, raw);
    if (!tsMod.isBinaryExpression(node)) return false;
    const op = node.operatorToken.kind;
    if (op === tsMod.SyntaxKind.LessThanToken || op === tsMod.SyntaxKind.LessThanEqualsToken) {
      return isElapsedExpr(node.left);
    }
    if (op === tsMod.SyntaxKind.GreaterThanToken || op === tsMod.SyntaxKind.GreaterThanEqualsToken) {
      return isElapsedExpr(node.right);
    }
    return false;
  };

  const visit = (node: ts.Node) => {
    if (tsMod.isCallExpression(node) && tsMod.isPropertyAccessExpression(node.expression)) {
      const matcher = node.expression.name.text;
      const expectArg = extractExpectArg(tsMod, node.expression.expression);
      let matched = false;
      if (expectArg) {
        if ((matcher === "toBeLessThan" || matcher === "toBeLessThanOrEqual") && isElapsedExpr(expectArg)) {
          matched = true;
        } else if (
          (matcher === "toBeGreaterThan" || matcher === "toBeGreaterThanOrEqual") &&
          node.arguments[0] &&
          !tsMod.isSpreadElement(node.arguments[0]) &&
          isElapsedExpr(node.arguments[0])
        ) {
          matched = true;
        } else if (
          (matcher === "toBeTruthy" || (matcher === "toBe" && node.arguments[0]?.kind === tsMod.SyntaxKind.TrueKeyword)) &&
          isUpperBoundComparison(expectArg)
        ) {
          matched = true;
        }
      }
      if (matched) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push({ line: line + 1, text: node.getText(sf).replace(/\s+/g, " ") });
      }
    }
    tsMod.forEachChild(node, visit);
  };

  visit(sf);
  return hits;
}

function listTestFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        out.push(relative(root, join(dir, entry.name)).split(sep).join("/"));
      }
    }
  };
  walk(join(root, "tests"));
  return out.sort();
}

function readRatchet(path: string): Ratchet {
  return existsSync(path) ? parseRatchet(path) : { files: {} };
}

function updateRatchet(counts: Record<string, number>, ratchet: Ratchet, allowIncrease: boolean): Ratchet {
  const files: Record<string, number> = {};
  const names = new Set([...Object.keys(ratchet.files), ...Object.keys(counts)]);
  for (const file of [...names].sort()) {
    const count = counts[file] ?? 0;
    const ceiling = ratchet.files[file] ?? 0;
    const next = allowIncrease ? count : Math.min(count, ceiling);
    if (next > 0) files[file] = next;
  }
  return { files };
}

function checkRatchet(counts: Record<string, number>, hitsByFile: Record<string, WallClockHit[]>, ratchet: Ratchet): RatchetViolation[] {
  const violations: RatchetViolation[] = [];
  for (const file of Object.keys(counts).sort()) {
    const count = counts[file] ?? 0;
    const ceiling = ratchet.files[file] ?? 0;
    if (count > ceiling) {
      violations.push({ file, count, ceiling, hits: hitsByFile[file] ?? [] });
    }
  }
  return violations;
}

function main(argv: string[]): number {
  const root = process.cwd();
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const ratchetPath = join(root, RATCHET_PATH);
  let ratchet = readRatchet(ratchetPath);
  const files = listTestFiles(root);
  const counts: Record<string, number> = {};
  const hitsByFile: Record<string, WallClockHit[]> = {};
  let total = 0;

  for (const file of files) {
    const hits = scanWallClockAssertions(file, readFileSync(join(root, file), "utf8"));
    counts[file] = hits.length;
    hitsByFile[file] = hits;
    total += hits.length;
  }

  if (flags.has("--update-ratchet")) {
    ratchet = updateRatchet(counts, ratchet, flags.has("--allow-increase"));
    writeFileSync(ratchetPath, `${JSON.stringify(ratchet, null, 2)}\n`);
    const allowed = Object.values(ratchet.files).reduce((a, b) => a + b, 0);
    console.log(`lint:wall-clock ratchet updated: ${Object.keys(ratchet.files).length} files, ${allowed} checks frozen`);
  }

  const violations = checkRatchet(counts, hitsByFile, ratchet);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`lint:wall-clock ${v.file}: ${v.count} wall-clock ceiling assertion(s) exceeds ratchet ceiling ${v.ceiling}`);
      for (const hit of v.hits) {
        console.error(`  ${v.file}:${hit.line}: ${hit.text}`);
      }
    }
    console.error("Replace wall-clock ceiling assertions with deterministic work or budget counters.");
    return 1;
  }

  const allowed = Object.values(ratchet.files).reduce((a, b) => a + b, 0);
  console.log(`lint:wall-clock ok: ${total} wall-clock ceiling checks in ${files.length} test files (ratchet allows ${allowed})`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
