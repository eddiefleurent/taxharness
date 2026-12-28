import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import type ts from "typescript5";

export interface BareAppMountViolation {
  file: string;
  line: number;
  snippet: string;
}

export const APP_MOUNT_ALLOWLIST: ReadonlySet<string> = new Set(["tests/isolated/ui-error-boundaries-and-chunk-recovery.test.ts"]);

const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", ".git", ".cache", "reports", "__pycache__"]);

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

function propsArgHasLazyLoaders(tsMod: typeof ts, propsArg: ts.Expression | undefined): boolean {
  if (propsArg === undefined) return false;
  if (propsArg.kind === tsMod.SyntaxKind.NullKeyword) return false;
  if (tsMod.isIdentifier(propsArg) && propsArg.text === "undefined") return false;
  if (!tsMod.isObjectLiteralExpression(propsArg)) return true;
  return propsArg.properties.some((prop) => {
    if (tsMod.isSpreadAssignment(prop)) return true;
    if (tsMod.isShorthandPropertyAssignment(prop)) return prop.name.text === "lazyLoaders";
    if (tsMod.isPropertyAssignment(prop)) return propertyNameText(tsMod, prop.name) === "lazyLoaders";
    return false;
  });
}

function jsxAttributesHaveLazyLoaders(tsMod: typeof ts, attributes: ts.JsxAttributes): boolean {
  return attributes.properties.some((prop) => {
    if (tsMod.isJsxSpreadAttribute(prop)) return true;
    if (tsMod.isJsxAttribute(prop) && tsMod.isIdentifier(prop.name)) return prop.name.text === "lazyLoaders";
    return false;
  });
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
        if (firstArg && tsMod.isIdentifier(firstArg) && firstArg.text === "App") {
          if (!propsArgHasLazyLoaders(tsMod, node.arguments[1])) record(node);
        }
      } else if (tsMod.isJsxOpeningElement(node) || tsMod.isJsxSelfClosingElement(node)) {
        if (tsMod.isIdentifier(node.tagName) && node.tagName.text === "App") {
          if (!jsxAttributesHaveLazyLoaders(tsMod, node.attributes)) record(node);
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
      `lint:app-mount ${file}:${line}: bare App mount without lazyLoaders (${snippet}); use renderPreloadedApp from tests/helpers/app-mount.ts`,
    );
  }
  if (violations.length > 0) return 1;
  console.log("lint:app-mount ok: all test App mounts supply preloaded lazyLoaders");
  return 0;
}

if (import.meta.main) process.exit(main());
