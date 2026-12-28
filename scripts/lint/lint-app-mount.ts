import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import type ts from "typescript5";
import { isNullishOrInvalidLiteral, releaseTracked, resolveConstExpr } from "./app-mount-scope.js";

export interface BareAppMountViolation {
  file: string;
  line: number;
  snippet: string;
}

export const APP_MOUNT_ALLOWLIST: ReadonlySet<string> = new Set(["tests/isolated/ui-error-boundaries-and-chunk-recovery.test.ts"]);

const REQUIRED_LAZY_LOADERS = ["workspaceBoundary", "workspace"] as const;
const REQUIRED_LAZY_LOADERS_SET: ReadonlySet<string> = new Set(REQUIRED_LAZY_LOADERS);
const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", ".git", ".cache", "reports", "__pycache__"]);

type LoaderStatus = "valid" | "invalid";
interface LazyLoadersEval {
  opaque: boolean;
  keys: Map<string, LoaderStatus>;
}
interface PropsEval {
  opaque: boolean;
  hasLazyLoaders: boolean;
  lazyLoadersValid: boolean;
}

let cachedTs: typeof ts | null = null;

function loadTs(): typeof ts {
  if (cachedTs === null) {
    const mod: typeof ts = createRequire(import.meta.url)("typescript5");
    cachedTs = mod;
  }
  return cachedTs;
}

function listTestFiles(root: string): string[] {
  const files: string[] = [];
  function walk(dir: string): void {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) walk(fullPath);
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
      files.push(relative(root, fullPath).split(sep).join("/"));
    }
  }
  walk(join(root, "tests"));
  return files.sort();
}

function isCreateElementCallee(tsMod: typeof ts, expr: ts.Expression): boolean {
  if (tsMod.isIdentifier(expr)) return expr.text === "createElement";
  if (tsMod.isPropertyAccessExpression(expr)) return expr.name.text === "createElement";
  return false;
}

function propertyNameText(tsMod: typeof ts, name: ts.PropertyName): string | null {
  if (tsMod.isIdentifier(name) || tsMod.isStringLiteral(name) || tsMod.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return null;
}

function resolveSpreadObject(
  tsMod: typeof ts,
  expr: ts.Expression,
  visited: Set<ts.Node>,
  onOpaque: () => void,
  onObject: (obj: ts.ObjectLiteralExpression) => void,
): void {
  const target = resolveConstExpr(tsMod, expr, visited);
  if (target.kind === "cycle") return;
  if (target.kind === "opaque") {
    onOpaque();
    return;
  }
  try {
    if (isNullishOrInvalidLiteral(tsMod, target.expr)) return;
    if (tsMod.isObjectLiteralExpression(target.expr)) {
      onObject(target.expr);
      return;
    }
    onOpaque();
  } finally {
    releaseTracked(visited, target.added);
  }
}

function isInvalidLoaderEntry(tsMod: typeof ts, expr: ts.Expression, visited: Set<ts.Node>): boolean {
  const target = resolveConstExpr(tsMod, expr, visited);
  if (target.kind !== "expr") return false;
  try {
    if (isNullishOrInvalidLiteral(tsMod, target.expr)) return true;
    if (tsMod.isConditionalExpression(target.expr)) {
      return isInvalidLoaderEntry(tsMod, target.expr.whenTrue, visited) || isInvalidLoaderEntry(tsMod, target.expr.whenFalse, visited);
    }
    return false;
  } finally {
    releaseTracked(visited, target.added);
  }
}

function evaluateLazyLoadersObject(tsMod: typeof ts, obj: ts.ObjectLiteralExpression, visited: Set<ts.Node>): LazyLoadersEval {
  const state: LazyLoadersEval = { opaque: false, keys: new Map() };
  const resetOpaque = () => {
    state.opaque = true;
    state.keys.clear();
  };
  for (const prop of obj.properties) {
    if (tsMod.isSpreadAssignment(prop)) {
      resolveSpreadObject(tsMod, prop.expression, visited, resetOpaque, (spreadObj) => {
        const sub = evaluateLazyLoadersObject(tsMod, spreadObj, visited);
        if (sub.opaque) resetOpaque();
        for (const [k, v] of sub.keys) state.keys.set(k, v);
      });
      continue;
    }
    const name = propertyNameText(tsMod, prop.name);
    if (name === null || !REQUIRED_LAZY_LOADERS_SET.has(name)) continue;
    if (tsMod.isShorthandPropertyAssignment(prop)) {
      state.keys.set(name, isInvalidLoaderEntry(tsMod, prop.name, visited) ? "invalid" : "valid");
    } else if (tsMod.isPropertyAssignment(prop)) {
      state.keys.set(name, isInvalidLoaderEntry(tsMod, prop.initializer, visited) ? "invalid" : "valid");
    } else if (tsMod.isMethodDeclaration(prop)) {
      state.keys.set(name, "valid");
    }
  }
  return state;
}

function isLazyLoadersEvalValid(result: LazyLoadersEval): boolean {
  return REQUIRED_LAZY_LOADERS.every((key) => {
    const status = result.keys.get(key);
    return status !== "invalid" && (status === "valid" || result.opaque);
  });
}

function isValidLazyLoadersValue(tsMod: typeof ts, expr: ts.Expression, visited: Set<ts.Node>): boolean {
  const target = resolveConstExpr(tsMod, expr, visited);
  if (target.kind === "opaque") return true;
  if (target.kind === "cycle") return false;
  try {
    if (isNullishOrInvalidLiteral(tsMod, target.expr)) return false;
    if (tsMod.isObjectLiteralExpression(target.expr)) {
      return isLazyLoadersEvalValid(evaluateLazyLoadersObject(tsMod, target.expr, visited));
    }
    if (tsMod.isConditionalExpression(target.expr)) {
      return (
        isValidLazyLoadersValue(tsMod, target.expr.whenTrue, visited) && isValidLazyLoadersValue(tsMod, target.expr.whenFalse, visited)
      );
    }
    return true;
  } finally {
    releaseTracked(visited, target.added);
  }
}

function setPropsOpaque(state: PropsEval): void {
  state.opaque = true;
  state.hasLazyLoaders = false;
  state.lazyLoadersValid = false;
}

function applyPropsSpread(tsMod: typeof ts, expr: ts.Expression, state: PropsEval, visited: Set<ts.Node>): void {
  resolveSpreadObject(
    tsMod,
    expr,
    visited,
    () => setPropsOpaque(state),
    (spreadObj) => {
      const sub = evaluatePropsObject(tsMod, spreadObj, visited);
      if (sub.hasLazyLoaders) {
        state.hasLazyLoaders = true;
        state.lazyLoadersValid = sub.lazyLoadersValid;
      } else if (sub.opaque) {
        setPropsOpaque(state);
      }
    },
  );
}

function evaluatePropsObject(tsMod: typeof ts, obj: ts.ObjectLiteralExpression, visited: Set<ts.Node>): PropsEval {
  const state: PropsEval = { opaque: false, hasLazyLoaders: false, lazyLoadersValid: false };
  for (const prop of obj.properties) {
    if (tsMod.isSpreadAssignment(prop)) {
      applyPropsSpread(tsMod, prop.expression, state, visited);
    } else if (tsMod.isShorthandPropertyAssignment(prop) && prop.name.text === "lazyLoaders") {
      state.hasLazyLoaders = true;
      state.lazyLoadersValid = isValidLazyLoadersValue(tsMod, prop.name, visited);
    } else if (tsMod.isPropertyAssignment(prop) && propertyNameText(tsMod, prop.name) === "lazyLoaders") {
      state.hasLazyLoaders = true;
      state.lazyLoadersValid = isValidLazyLoadersValue(tsMod, prop.initializer, visited);
    }
  }
  return state;
}

function isPropsResultValid(result: PropsEval): boolean {
  return result.hasLazyLoaders ? result.lazyLoadersValid : result.opaque;
}

function propsArgHasLazyLoaders(tsMod: typeof ts, propsArg: ts.Expression | undefined, visited: Set<ts.Node> = new Set()): boolean {
  if (propsArg === undefined) return false;
  const target = resolveConstExpr(tsMod, propsArg, visited);
  if (target.kind === "opaque") return true;
  if (target.kind === "cycle") return false;
  try {
    if (isNullishOrInvalidLiteral(tsMod, target.expr)) return false;
    if (tsMod.isObjectLiteralExpression(target.expr)) return isPropsResultValid(evaluatePropsObject(tsMod, target.expr, visited));
    if (tsMod.isConditionalExpression(target.expr)) {
      return propsArgHasLazyLoaders(tsMod, target.expr.whenTrue, visited) && propsArgHasLazyLoaders(tsMod, target.expr.whenFalse, visited);
    }
    return true;
  } finally {
    releaseTracked(visited, target.added);
  }
}

function jsxAttributesHaveLazyLoaders(tsMod: typeof ts, attributes: ts.JsxAttributes): boolean {
  const visited = new Set<ts.Node>();
  const state: PropsEval = { opaque: false, hasLazyLoaders: false, lazyLoadersValid: false };
  for (const prop of attributes.properties) {
    if (tsMod.isJsxSpreadAttribute(prop)) {
      applyPropsSpread(tsMod, prop.expression, state, visited);
    } else if (tsMod.isJsxAttribute(prop) && tsMod.isIdentifier(prop.name) && prop.name.text === "lazyLoaders") {
      state.hasLazyLoaders = true;
      const expr = prop.initializer && tsMod.isJsxExpression(prop.initializer) ? prop.initializer.expression : undefined;
      state.lazyLoadersValid = expr !== undefined && isValidLazyLoadersValue(tsMod, expr, visited);
    }
  }
  return isPropsResultValid(state);
}

export function findBareAppMounts(root: string, allowlist: ReadonlySet<string> = APP_MOUNT_ALLOWLIST): BareAppMountViolation[] {
  const tsMod = loadTs();
  const violations: BareAppMountViolation[] = [];

  for (const file of listTestFiles(root)) {
    if (allowlist.has(file)) continue;
    const text = readFileSync(join(root, file), "utf8");
    if (!/\bApp\b/.test(text)) continue;
    const scriptKind = file.endsWith(".tsx") ? tsMod.ScriptKind.TSX : tsMod.ScriptKind.TS;
    const sf = tsMod.createSourceFile(file, text, tsMod.ScriptTarget.Latest, true, scriptKind);

    const record = (node: ts.Node) => {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push({ file, line: line + 1, snippet: node.getText(sf).replace(/\s+/g, " ").slice(0, 80) });
    };

    const visit = (node: ts.Node): void => {
      if (tsMod.isCallExpression(node) && isCreateElementCallee(tsMod, node.expression)) {
        const firstArg = node.arguments[0];
        if (firstArg && tsMod.isIdentifier(firstArg) && firstArg.text === "App" && !propsArgHasLazyLoaders(tsMod, node.arguments[1])) {
          record(node);
        }
      } else if (tsMod.isJsxOpeningElement(node) || tsMod.isJsxSelfClosingElement(node)) {
        if (tsMod.isIdentifier(node.tagName) && node.tagName.text === "App" && !jsxAttributesHaveLazyLoaders(tsMod, node.attributes)) {
          record(node);
        }
      }
      tsMod.forEachChild(node, visit);
    };

    visit(sf);
  }

  return violations;
}

function main(): number {
  const root = process.cwd();
  const violations = findBareAppMounts(root);
  for (const { file, line, snippet } of violations) {
    console.error(
      `lint:app-mount ${file}:${line}: App mount missing required lazyLoaders (workspaceBoundary, workspace) (${snippet}); use renderPreloadedApp from tests/helpers/app-mount.ts`,
    );
  }
  if (violations.length > 0) return 1;
  console.log("lint:app-mount ok: all test App mounts supply required preloaded lazyLoaders");
  return 0;
}

if (import.meta.main) process.exit(main());
